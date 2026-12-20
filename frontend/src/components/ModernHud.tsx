// ModernHud.tsx [PATCH atm_modern_secure_v1]
// Glass status strip (cash gauges, throughput, host health) and toast notifications driven by the engine state.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import { DEFAULT_CAPACITY } from '../atm/cash';
import { useAtm } from '../scene/hooks';
import { buildConversations, computeStats } from '../atm/ndcAnalysis';

const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 0 });

const ACCENTS: { id: string; color: string }[] = [
  { id: 'cyan', color: '#22d3ee' },
  { id: 'indigo', color: '#818cf8' },
  { id: 'emerald', color: '#34d399' },
  { id: 'amber', color: '#fbbf24' }
];
const applyAccent = (id: string) => {
  if (typeof document !== 'undefined') document.documentElement.setAttribute('data-accent', id);
};
const savedAccent = (): string => {
  try { return window.localStorage.getItem('qcash_accent') || 'cyan'; } catch { return 'cyan'; }
};
applyAccent(savedAccent());

export function HudBar({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  const stats = useMemo(() => computeStats(st.trace, buildConversations(st.trace, { luno: st.luno })), [st.trace, st.luno]);
  const dispensed = useMemo(() => st.cashLog.filter((r) => r.event === 'DISPENSE').reduce((s, r) => s + r.amount, 0), [st.cashLog]);
  const deposited = useMemo(() => st.cashLog.filter((r) => r.event === 'DEPOSIT').reduce((s, r) => s + r.amount, 0), [st.cashLog]);
  const cashTotal = st.cassettes.reduce((s, c) => s + c.count * c.denom, 0);
  const [accent, setAccent] = useState(savedAccent());
  const pick = (id: string) => {
    setAccent(id);
    applyAccent(id);
    try { window.localStorage.setItem('qcash_accent', id); } catch { /* ignore */ }
  };
  return (
    <div className="mq-hud" aria-label="Terminal status">
      <div className="mq-hud-group">
        {st.cassettes.map((c) => {
          const cap = c.capacity ?? DEFAULT_CAPACITY;
          const pct = Math.min(100, Math.round((c.count / cap) * 100));
          const state = c.disabled ? 'off' : c.count === 0 ? 'empty' : c.count <= c.low ? 'low' : 'ok';
          return (
            <div key={c.id} className={`mq-gauge ${state}`} title={`Cassette ${c.id}: ${fmt(c.count)} x ${c.denom} BDT (${state.toUpperCase()})`}>
              <div className="mq-gauge-bar"><i style={{ height: `${Math.max(3, pct)}%` }} /></div>
              <span>{c.denom}</span>
              <small>{fmt(c.count)}</small>
            </div>
          );
        })}
      </div>
      <div className="mq-hud-sep" />
      <div className="mq-stat"><span>CASH ON HAND</span><b>{fmt(cashTotal)}</b></div>
      <div className="mq-stat"><span>DISPENSED</span><b>{fmt(dispensed)}</b></div>
      <div className="mq-stat"><span>DEPOSITED</span><b>{fmt(deposited)}</b></div>
      <div className="mq-hud-sep" />
      <div className="mq-stat"><span>APPROVAL</span><b className={stats.approvalRate !== null && stats.approvalRate < 70 ? 'bad' : 'good'}>{stats.approvalRate === null ? '-' : stats.approvalRate + '%'}</b></div>
      <div className="mq-stat"><span>HOST RTT</span><b>{stats.latency ? stats.latency.avg + ' ms' : '-'}</b></div>
      <div className="mq-stat"><span>HOST</span><b className={st.hostOnline ? 'good' : 'bad'}>{st.hostOnline ? st.hostMode : 'DOWN'}</b></div>
      <div className="mq-stat"><span>EMV</span><b style={{ color: '#67e8f9' }}>{st.entryModePref || '05'}</b></div>
      <div className="mq-hud-sep" />
      <div className="mq-accent" title="Accent colour">
        {ACCENTS.map((a) => <i key={a.id} className={accent === a.id ? 'on' : ''} style={{ background: a.color }} onClick={() => pick(a.id)} />)}
      </div>
    </div>
  );
}

interface Toast { id: number; kind: 'ok' | 'bad' | 'info' | 'warn'; title: string; text: string }

export function Toasts({ engine }: { engine: AtmEngine }) {
  const [list, setList] = useState<Toast[]>([]);
  const seq = useRef(0);
  const prev = useRef<{ result: string; online: boolean; mode: string; slot: string; low: string; faults: string; chip: string } | null>(null);
  const push = (kind: Toast['kind'], title: string, text: string) => {
    const id = ++seq.current;
    setList((l) => [...l.slice(-3), { id, kind, title, text }]);
    window.setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), 4200);
  };
  useEffect(() => {
    const snap = () => {
      const s = engine.getState();
      return {
        result: s.result ? `${s.result.ok ? 'OK' : 'NO'}|${s.result.title}` : '', online: s.hostOnline, mode: s.mode, slot: s.cardSlot,
        low: s.cassettes.map((c) => (c.disabled ? 'D' : c.count === 0 ? 'E' : c.count <= c.low ? 'L' : 'K')).join(''), faults: JSON.stringify(s.faults),
        chip: s.chip.reader
      };
    };
    prev.current = snap();
    return engine.subscribe(() => {
      const c = snap();
      const p = prev.current;
      prev.current = c;
      if (!p) return;
      const s = engine.getState();
      if (c.result && c.result !== p.result && s.result) push(s.result.ok ? 'ok' : 'bad', s.result.title, s.result.lines.slice(0, 2).join(' · '));
      if (c.online !== p.online) push(c.online ? 'ok' : 'bad', c.online ? 'Host online' : 'Host offline', `${s.hostMode} ${s.hostUrl}`);
      if (c.mode !== p.mode) push('info', 'Terminal mode', c.mode.replace(/_/g, ' '));
      if (c.slot !== p.slot && c.slot === 'INSIDE') push('info', 'Card accepted', 'Chip / magstripe read started');
      if (c.chip !== p.chip && (c.chip === 'FALLBACK' || c.chip === 'ERROR')) push('warn', 'Chip problem', c.chip === 'FALLBACK' ? 'Fell back to magstripe' : s.chip.error || 'Chip read error');
      if (c.low !== p.low) {
        const idx = c.low.split('').findIndex((ch, i) => ch !== p.low[i] && (ch === 'E' || ch === 'L' || ch === 'D'));
        if (idx >= 0) push('warn', `Cassette ${idx + 1} ${c.low[idx] === 'E' ? 'empty' : c.low[idx] === 'D' ? 'out of service' : 'low'}`, `${s.cassettes[idx].count} notes of ${s.cassettes[idx].denom} BDT left`);
      }
      if (c.faults !== p.faults) push('warn', 'Fault configuration changed', c.faults.replace(/[{}"]/g, ''));
    });
  }, [engine]);
  return (
    <div className="mq-toasts" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`mq-toast ${t.kind}`}>
          <b>{t.title}</b>
          {t.text && <span>{t.text}</span>}
        </div>
      ))}
    </div>
  );
}
