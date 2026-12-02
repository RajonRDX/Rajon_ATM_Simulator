import { useSyncExternalStore } from 'react';
import { nowStamp } from './util';

export type PingStatus = 'IDLE' | 'PINGING' | 'WAKING' | 'ONLINE' | 'OFFLINE';

export interface PingSample {
  ts: string;
  ok: boolean;
  ms: number;
  target: 'BACKEND' | 'HOST';
  status?: number;
}

export interface KeepAliveState {
  enabled: boolean;
  backendUrl: string;
  hostUrl: string;
  pingHostToo: boolean;
  intervalSec: number;
  status: PingStatus;
  latencyMs: number | null;
  lastPingAt: string;
  okCount: number;
  failCount: number;
  consecutiveFails: number;
  lastError: string;
  hostStatus: PingStatus;
  hostLatencyMs: number | null;
  history: PingSample[];
}

const STORE_KEY = 'qcash-atm-keepalive.v1';

function envStr(key: 'VITE_BACKEND_URL' | 'VITE_HOST_URL' | 'VITE_KEEPALIVE_INTERVAL_SEC'): string {
  try {
    return (import.meta.env?.[key] ?? '').trim();
  } catch {
    return '';
  }
}

function cleanUrl(u: string): string {
  return u.trim().replace(/\/+$/, '');
}

class KeepAliveService {
  private state: KeepAliveState;
  private listeners = new Set<() => void>();
  private timer: number | null = null;
  private inflight = false;

  constructor() {
    this.state = this.load();
  }

  private load(): KeepAliveState {
    const envBackend = cleanUrl(envStr('VITE_BACKEND_URL'));
    const envHost = cleanUrl(envStr('VITE_HOST_URL'));
    const envInterval = parseInt(envStr('VITE_KEEPALIVE_INTERVAL_SEC') || '45', 10);
    const defaultInterval = Number.isFinite(envInterval) && envInterval >= 10 ? envInterval : 45;

    let saved: Partial<KeepAliveState> = {};
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) saved = JSON.parse(raw) as Partial<KeepAliveState>;
    } catch {
      /* ignore */
    }

    return {
      enabled: typeof saved.enabled === 'boolean' ? saved.enabled : true,
      backendUrl: cleanUrl(saved.backendUrl ?? (envBackend || 'http://127.0.0.1:8002')),
      hostUrl: cleanUrl(saved.hostUrl ?? envHost),
      pingHostToo: typeof saved.pingHostToo === 'boolean' ? saved.pingHostToo : Boolean(envHost),
      intervalSec: typeof saved.intervalSec === 'number' && saved.intervalSec >= 10 ? saved.intervalSec : defaultInterval,
      status: 'IDLE',
      latencyMs: null,
      lastPingAt: '',
      okCount: 0,
      failCount: 0,
      consecutiveFails: 0,
      lastError: '',
      hostStatus: 'IDLE',
      hostLatencyMs: null,
      history: []
    };
  }

  private persist() {
    try {
      const { enabled, backendUrl, hostUrl, pingHostToo, intervalSec } = this.state;
      localStorage.setItem(STORE_KEY, JSON.stringify({ enabled, backendUrl, hostUrl, pingHostToo, intervalSec }));
    } catch {
      /* ignore */
    }
  }

  private patch(p: Partial<KeepAliveState>) {
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l());
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  getState = () => this.state;

  start() {
    this.stop();
    if (!this.state.enabled) return;
    void this.pingNow();
    if (typeof window !== 'undefined') {
      this.timer = window.setInterval(() => {
        if (this.state.enabled) void this.pingNow();
      }, this.state.intervalSec * 1000);
    }
  }

  stop() {
    if (this.timer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  configure(opts: { enabled?: boolean; backendUrl?: string; hostUrl?: string; pingHostToo?: boolean; intervalSec?: number }) {
    const next: Partial<KeepAliveState> = {};
    if (typeof opts.enabled === 'boolean') next.enabled = opts.enabled;
    if (opts.backendUrl !== undefined) next.backendUrl = cleanUrl(opts.backendUrl);
    if (opts.hostUrl !== undefined) next.hostUrl = cleanUrl(opts.hostUrl);
    if (typeof opts.pingHostToo === 'boolean') next.pingHostToo = opts.pingHostToo;
    if (typeof opts.intervalSec === 'number' && opts.intervalSec >= 10) next.intervalSec = opts.intervalSec;
    this.patch(next);
    this.persist();
    if (this.state.enabled) this.start();
    else {
      this.stop();
      this.patch({ status: 'IDLE' });
    }
  }

  private async probe(baseUrl: string): Promise<{ ok: boolean; ms: number; status?: number; err?: string }> {
    const t0 = performance.now();
    const ctl = new AbortController();
    const timeout = window.setTimeout(() => ctl.abort(), 15000);
    try {
      const res = await fetch(`${baseUrl}/health?t=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
        signal: ctl.signal
      });
      const ms = Math.max(1, Math.round(performance.now() - t0));
      if (res.ok) return { ok: true, ms, status: res.status };
      return { ok: false, ms, status: res.status, err: `HTTP ${res.status}` };
    } catch (e: unknown) {
      const ms = Math.max(1, Math.round(performance.now() - t0));
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, ms, err: msg.includes('abort') ? 'Timeout (Render waking?)' : msg };
    } finally {
      window.clearTimeout(timeout);
    }
  }

  async pingNow() {
    if (this.inflight) return;
    const base = this.state.backendUrl;
    if (!base) {
      this.patch({ status: 'IDLE', lastError: 'No backend URL configured' });
      return;
    }
    this.inflight = true;
    const wakeHint = window.setTimeout(() => {
      if (this.inflight) this.patch({ status: 'WAKING' });
    }, 2400);
    if (this.state.status === 'IDLE' || this.state.status === 'OFFLINE') {
      this.patch({ status: 'PINGING' });
    }
    try {
      const r = await this.probe(base);
      const ts = nowStamp();
      const sample: PingSample = { ts, ok: r.ok, ms: r.ms, target: 'BACKEND', status: r.status };
      this.patch({
        status: r.ok ? 'ONLINE' : 'OFFLINE',
        latencyMs: r.ok ? r.ms : null,
        lastPingAt: ts,
        okCount: this.state.okCount + (r.ok ? 1 : 0),
        failCount: this.state.failCount + (r.ok ? 0 : 1),
        consecutiveFails: r.ok ? 0 : this.state.consecutiveFails + 1,
        lastError: r.ok ? '' : r.err || 'Unreachable',
        history: [...this.state.history, sample].slice(-24)
      });

      if (this.state.pingHostToo && this.state.hostUrl && this.state.hostUrl !== base) {
        const hr = await this.probe(this.state.hostUrl);
        this.patch({
          hostStatus: hr.ok ? 'ONLINE' : 'OFFLINE',
          hostLatencyMs: hr.ok ? hr.ms : null,
          history: [...this.state.history, { ts: nowStamp(), ok: hr.ok, ms: hr.ms, target: 'HOST' as const, status: hr.status }].slice(-24) // [atm_keepalive_ts_fix]
        });
      }
    } finally {
      window.clearTimeout(wakeHint);
      this.inflight = false;
    }
  }
}

export const keepAlive = new KeepAliveService();

export function useKeepAlive(): KeepAliveState {
  return useSyncExternalStore(keepAlive.subscribe, keepAlive.getState);
}
