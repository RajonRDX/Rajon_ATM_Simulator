import { useEffect, useRef, useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import type { FaultId } from '../atm/types';
import { useAtm } from '../scene/hooks';
import { bdt, maskPan } from '../atm/util';
import { enforceDesOddParity, isHex, kcv, xorHex } from '../atm/crypto';
import { BDT_DENOMS, DEFAULT_CAPACITY, cassetteStatusCode, countOfNotes, statusLabel, totalOfNotes } from '../atm/cash';
import { noteDataUrl } from '../atm/notes';
import { ALL_PERMS, ROLE_PRESETS, authStore, useAuth, type PermKey, type RoleId } from '../atm/auth';
import { keepAlive, useKeepAlive } from '../atm/keepalive';

export type SupTab = 'HOST' | 'KEYS' | 'CASSETTES' | 'FAULTS' | 'JOURNAL' | 'CASHLOG' | 'TRACE' | 'EMV' | 'USERS';

const TABS: { id: SupTab; perm: PermKey; label: string }[] = [
  { id: 'HOST', perm: 'HOST', label: '1. Host & Cloud' },
  { id: 'KEYS', perm: 'KEYS', label: '2. Key Ceremony' },
  { id: 'CASSETTES', perm: 'CASSETTES', label: '3. Cassettes' },
  { id: 'FAULTS', perm: 'FAULTS', label: '4. Faults / Mode' },
  { id: 'JOURNAL', perm: 'JOURNAL', label: '5. EJ Journal' },
  { id: 'CASHLOG', perm: 'CASHLOG', label: '6. Cash Log' },
  { id: 'TRACE', perm: 'TRACE', label: '7. NDC Trace' },
  { id: 'EMV', perm: 'EMV', label: '8. EMV / DE 55' },
  { id: 'USERS', perm: 'USERS', label: '9. Users & Access' }
];

const FAULTS: { id: FaultId; title: string; desc: string }[] = [
  { id: 'CASH_JAM', title: 'Cash handler jam', desc: 'Next withdrawal fails at pick; ATM sends status 12 and a reversal (0400), host re-credits the account.' },
  { id: 'PRINTER_PAPER', title: 'Printer out of paper', desc: 'Receipts are not printed; ATM raises an unsolicited status.' },
  { id: 'CARD_READER', title: 'Card reader fault', desc: 'Card cannot be read and is retained.' },
  { id: 'DEPOSIT_JAM', title: 'Deposit module jam', desc: 'Notes inserted in a cash deposit jam; the ATM returns them to the customer and sends status 12.' },
  { id: 'HOST_DOWN', title: 'Host link down', desc: 'Requests time out; customer sees SERVICE UNAVAILABLE.' }
];

function Scroll({ children, follow }: { children: React.ReactNode; follow: unknown }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [follow]);
  return (
    <div ref={ref} className="scroll">
      {children}
    </div>
  );
}

function compKcvBadge(hexStr: string) {
  const clean = hexStr.replace(/\s/g, '').toUpperCase();
  if (!isHex(clean, 32)) {
    return <span className="pill EMPTY">{clean.length}/32 HEX</span>;
  }
  return <span className="pill OK">KCV {kcv(clean)}</span>;
}

export function Supervisor({
  engine,
  initialTab,
  onClose,
  onLock
}: {
  engine: AtmEngine;
  initialTab?: SupTab;
  onClose?: () => void;
  onLock?: () => void;
}) {
  const st = useAtm(engine);
  const auth = useAuth();
  const ka = useKeepAlive();
  const session = auth.session;

  const allowedTabs = TABS.filter((t) => session?.perms.includes(t.perm));
  const [tab, setTab] = useState<SupTab>(initialTab || allowedTabs[0]?.id || 'JOURNAL');
  const [edit, setEdit] = useState({ id: 1, denom: 1000, count: 2000, low: 100, capacity: DEFAULT_CAPACITY });

  // 2 or 3 Component Key Ceremony state
  const [numComps, setNumComps] = useState<2 | 3>(3);
  const [c1, setC1] = useState('0123456789ABCDEF0123456789ABCDEF');
  const [c2, setC2] = useState('FEDCBA9876543210FEDCBA9876543210');
  const [c3, setC3] = useState('FEDCBA9876543210FEDCBA9876543210');
  const [expectedTmkKcv, setExpectedTmkKcv] = useState('');
  const [tpkManual, setTpkManual] = useState('00112233445566778899AABBCCDDEEFF');

  // Host Sync & Cloud Keep-Alive state
  // [atm_env_defaults] Fall back to Vite .env defaults when opening in a fresh browser
  const [url, setUrl] = useState(st.hostUrl || (import.meta.env?.VITE_HOST_URL || 'http://127.0.0.1:8000').trim().replace(/\/+$/, ''));
  const [atmIdInput, setAtmIdInput] = useState(st.atmId || (import.meta.env?.VITE_ATM_ID || 'BASIA001').trim());
  const [hostMode, setHostMode] = useState<'LOCAL' | 'HTTP'>(st.hostMode);
  const [hostTerminals, setHostTerminals] = useState<any[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [renderUrlInput, setRenderUrlInput] = useState(ka.backendUrl);
  const [pingIntervalInput, setPingIntervalInput] = useState(ka.intervalSec);

  // User Management (RBAC) state
  const [newUser, setNewUser] = useState({
    username: '',
    displayName: '',
    password: '',
    role: 'HOST_ENGINEER' as RoleId,
    perms: [...ROLE_PRESETS.HOST_ENGINEER.perms] as PermKey[]
  });
  const [editUserId, setEditUserId] = useState<string | null>(null);
  const [editUserRole, setEditUserRole] = useState<RoleId>('AUDITOR');
  const [editUserPerms, setEditUserPerms] = useState<PermKey[]>([]);
  const [editUserName, setEditUserName] = useState('');
  const [resetPwUserId, setResetPwUserId] = useState<string | null>(null);
  const [resetPwVal, setResetPwVal] = useState('');
  const [ownCurPw, setOwnCurPw] = useState('');
  const [ownNewPw, setOwnNewPw] = useState('');

  const [msg, setMsg] = useState('');
  const [msgOk, setMsgOk] = useState(true);
  const [open, setOpen] = useState<number | null>(null);
  const [emvIdx, setEmvIdx] = useState<number>(-1);

  useEffect(() => {
    if (initialTab && allowedTabs.some((t) => t.id === initialTab)) {
      setTab(initialTab);
    } else if (allowedTabs.length > 0 && !allowedTabs.some((t) => t.id === tab)) {
      setTab(allowedTabs[0].id);
    }
  }, [initialTab, session?.userId]); // eslint-disable-line

  const previewTmk = (() => {
    const a = c1.replace(/\s/g, '').toUpperCase();
    const b = c2.replace(/\s/g, '').toUpperCase();
    const d = c3.replace(/\s/g, '').toUpperCase();
    if (!isHex(a, 32) || !isHex(b, 32)) return null;
    if (numComps === 3 && !isHex(d, 32)) return null;
    const x1 = xorHex(a, b);
    const rawComb = numComps === 3 ? xorHex(x1, d) : x1;
    const comb = enforceDesOddParity(rawComb);
    return { hex: comb, rawHex: rawComb, kcv: kcv(comb), kcvRaw: kcv(rawComb) };
  })();

  const fetchAvailableHostTerminals = async (baseUrl: string) => {
    try {
      const r = await fetch(`${baseUrl.replace(/\/$/, '')}/api/atm-terminals`);
      if (r.ok) {
        const d = await r.json();
        setHostTerminals(d.items || []);
      }
    } catch {
      /* ignore offline */
    }
  };

  useEffect(() => {
    if (session?.perms.includes('HOST')) {
      void fetchAvailableHostTerminals(url);
    }
  }, [session?.userId]); // eslint-disable-line

  const showFeedback = (ok: boolean, text: string) => {
    setMsgOk(ok);
    setMsg(text);
  };

  if (!session) {
    return (
      <div className="sup" style={{ justifyContent: 'center', alignItems: 'center', padding: 24, textAlign: 'center' }}>
        <div style={{ fontSize: 34, marginBottom: 8 }}>🔒</div>
        <b style={{ color: '#ffd27a', fontSize: 15 }}>Console Locked</b>
        <p className="note">Authenticate with your operator credentials to access Supervisor &amp; Host Sync controls.</p>
        {onClose && (
          <button className="btn sm ghost" onClick={onClose}>
            Close
          </button>
        )}
      </div>
    );
  }

  const roleMeta = ROLE_PRESETS[session.role];
  const canRevealKeys = session.perms.includes('KEY_REVEAL');
  const canToggleMode = session.perms.includes('MODE_TOGGLE');
  const safeCash = st.cassettes.reduce((sum, c) => sum + c.count * c.denom, 0);

  return (
    <div className="sup" onMouseDown={() => authStore.touch()} onKeyDown={() => authStore.touch()}>
      {/* Top Supervisor Header */}
      <div className="sup-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <b style={{ color: '#ffd27a', fontSize: 13.5, letterSpacing: 0.4 }}>SUPERVISOR / VDM CONSOLE</b>
            <span
              className="pill"
              style={{ background: roleMeta.color + '24', color: roleMeta.color, border: `1px solid ${roleMeta.color}55` }}
            >
              {session.username} · {roleMeta.label}
            </span>
          </div>
          <div className="dim" style={{ fontSize: 10.5, marginTop: 2 }}>
            {st.bankName} · ATM <b style={{ color: '#7bf0b4' }}>{st.atmId}</b> · LUNO {st.luno} · Safe {bdt(safeCash)}
          </div>
        </div>
        <div className="btns">
          {st.mode !== 'IN_SERVICE' && canToggleMode && (
            <button
              className="btn sm"
              style={{ background: '#16a34a' }}
              onClick={() => {
                const ok = engine.setMode('IN_SERVICE');
                if (ok && onClose) onClose();
              }}
            >
              Go In-Service
            </button>
          )}
          <button
            className="btn sm ghost"
            title="Lock Supervisor Console"
            onClick={() => {
              authStore.logout();
              onLock?.();
            }}
          >
            🔒 Lock
          </button>
          {onClose && (
            <button className="btn sm warn" onClick={onClose}>
              ✕
            </button>
          )}
        </div>
      </div>

      {/* RBAC-Filtered Tab Bar */}
      <div className="tabs">
        {TABS.map((t) => {
          const allowed = session.perms.includes(t.perm);
          return (
            <button
              key={t.id}
              className={`${tab === t.id ? 'on' : ''} ${allowed ? '' : 'locked'}`}
              disabled={!allowed}
              title={allowed ? t.label : `Locked — requires ${t.perm} permission`}
              onClick={() => allowed && setTab(t.id)}
            >
              {allowed ? t.label : `🔒 ${t.label}`}
            </button>
          );
        })}
      </div>

      {msg && (
        <div
          style={{
            margin: '8px 12px 0',
            padding: '8px 10px',
            borderRadius: 8,
            background: msgOk ? '#0f3a28' : '#3d1519',
            border: `1px solid ${msgOk ? '#1f8a5b' : '#a33'}`,
            color: msgOk ? '#7bf0b4' : '#ff9a9a',
            fontSize: 11,
            fontFamily: 'Consolas, monospace'
          }}
        >
          {msg}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 1: HOST SYNC & CLOUD RENDER KEEP-ALIVE                          */}
      {/* =================================================================== */}
      {tab === 'HOST' && session.perms.includes('HOST') && (
        <div className="pane">
          <h4>Cloud / Render Backend Keep-Alive Heartbeat (Netlify → Render)</h4>
          <div className="cc wide" style={{ gap: 8, borderColor: ka.status === 'ONLINE' ? '#1f8a5b' : '#2c415c' }}>
            <div className="row">
              <b>Continuous Backend Ping</b>
              <span className={`pill ${ka.status === 'ONLINE' ? 'OK' : ka.status === 'WAKING' || ka.status === 'PINGING' ? 'LOW' : 'EMPTY'}`}>
                {ka.status}
                {ka.latencyMs !== null ? ` · ${ka.latencyMs}ms` : ''}
              </span>
            </div>
            <div className="mono dim">
              OK: <b style={{ color: '#7bf0b4' }}>{ka.okCount}</b> · Failed: <b style={{ color: '#ff9a9a' }}>{ka.failCount}</b> · Last:{' '}
              {ka.lastPingAt ? ka.lastPingAt.slice(11) : 'Not yet'}
              {ka.lastError ? ` · ${ka.lastError}` : ''}
            </div>

            {/* Mini Latency Sparkline */}
            {ka.history.length > 0 && (
              <div className="ka-spark">
                {ka.history.map((h, i) => (
                  <span
                    key={i}
                    title={`${h.ts.slice(11)} [${h.target}] ${h.ok ? `${h.ms}ms` : 'FAILED'}`}
                    style={{
                      height: `${Math.max(20, Math.min(100, Math.round((h.ms / 500) * 100)))}%`,
                      background: h.ok ? (h.ms < 250 ? '#10b981' : '#f59e0b') : '#ef4444'
                    }}
                  />
                ))}
              </div>
            )}

            <div className="form">
              <label style={{ gridColumn: '1 / -1' }}>
                ATM Render Backend URL (GET /health)
                <input
                  value={renderUrlInput}
                  onChange={(e) => setRenderUrlInput(e.target.value)}
                  placeholder="https://your-atm-backend.onrender.com"
                />
              </label>
              <label>
                Ping Interval
                <select value={pingIntervalInput} onChange={(e) => setPingIntervalInput(Number(e.target.value))}>
                  <option value={15}>Every 15 sec</option>
                  <option value={30}>Every 30 sec</option>
                  <option value={45}>Every 45 sec (Recommended)</option>
                  <option value={60}>Every 60 sec</option>
                  <option value={120}>Every 2 min</option>
                  <option value={300}>Every 5 min</option>
                </select>
              </label>
              <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  checked={ka.enabled}
                  onChange={(e) => keepAlive.configure({ enabled: e.target.checked })}
                />
                <span>Keep-Alive Enabled</span>
              </label>
            </div>
            <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={ka.pingHostToo}
                onChange={(e) => keepAlive.configure({ pingHostToo: e.target.checked, hostUrl: url })}
              />
              <span>Also ping Host URL ({url}) to keep Host awake on Render</span>
            </label>
            <div className="btns">
              <button
                className="btn sm"
                onClick={() => {
                  keepAlive.configure({
                    backendUrl: renderUrlInput,
                    hostUrl: url,
                    intervalSec: pingIntervalInput,
                    enabled: true
                  });
                  showFeedback(true, `Keep-Alive updated: pinging ${renderUrlInput}/health every ${pingIntervalInput}s`);
                }}
              >
                Save &amp; Start Keep-Alive
              </button>
              <button className="btn sm ghost" onClick={() => void keepAlive.pingNow()}>
                ⚡ Ping Now
              </button>
            </div>
          </div>

          <h4>Tag ATM ID &amp; Live Sync from Baobab Host Terminal Definition</h4>
          <div className="cc wide" style={{ gap: 8 }}>
            <div className="row">
              <b>Current Tagged Terminal</b>
              <span className={`pill ${st.hostOnline ? 'OK' : 'EMPTY'}`}>
                {st.hostMode} · {st.hostOnline ? 'ONLINE' : 'OFFLINE'}
              </span>
            </div>
            <div className="mono">
              Bank: <b style={{ color: '#7bf0b4' }}>{st.bankName}</b> · ATM ID: <b style={{ color: '#ffd27a' }}>{st.atmId}</b> · LUNO:{' '}
              <b>{st.luno}</b>
            </div>
            <div className="dim">
              {st.terminalName} — {st.location}, {st.city}
            </div>
          </div>

          <div className="form col">
            <label>
              Baobab Host Base URL (Port 8000 or Render URL)
              <div className="row">
                <input style={{ flex: 1 }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://127.0.0.1:8000" />
                <button
                  className="btn sm ghost"
                  onClick={async () => {
                    await fetchAvailableHostTerminals(url);
                    showFeedback(true, `Fetched ATM list from ${url}`);
                  }}
                >
                  Load ATMs
                </button>
              </div>
            </label>

            {hostTerminals.length > 0 && (
              <label>
                Select Configured ATM from Baobab Host ({hostTerminals.length} found)
                <select value={atmIdInput} onChange={(e) => setAtmIdInput(e.target.value)}>
                  {hostTerminals.map((ht) => (
                    <option key={ht.id} value={ht.atm_id}>
                      {ht.atm_id} (LUNO {ht.luno}) — {ht.institution_name} · {ht.terminal_name} ({ht.city})
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label>
              Or Type ATM Terminal ID Directly (DE41)
              <input value={atmIdInput} onChange={(e) => setAtmIdInput(e.target.value.toUpperCase())} placeholder="BASIA001" />
            </label>

            <label>
              Host Connection Mode
              <select
                value={hostMode}
                onChange={(e) => {
                  const m = e.target.value as 'LOCAL' | 'HTTP';
                  setHostMode(m);
                  engine.setHost(m, url, atmIdInput);
                  showFeedback(true, `Switched Host Mode to ${m}`);
                }}
              >
                <option value="HTTP">LIVE BAOBAB HOST (HTTP POST /ndc — Codes 90, 10, 20, 31, 71, 91)</option>
                <option value="LOCAL">EMBEDDED STANDALONE HOST (Offline Sandbox)</option>
              </select>
            </label>

            <div className="btns">
              <button
                className="btn"
                disabled={syncing}
                onClick={async () => {
                  setSyncing(true);
                  const res = await engine.syncFromHost(atmIdInput, url);
                  setHostMode('HTTP');
                  keepAlive.configure({ hostUrl: url });
                  setSyncing(false);
                  showFeedback(res.ok, res.message);
                }}
              >
                {syncing ? 'Syncing from Host...' : '⚡ Sync ATM Profile & Go Live'}
              </button>
              <button
                className="btn ghost"
                onClick={() => {
                  engine.setHost(hostMode, url, atmIdInput);
                  keepAlive.configure({ hostUrl: url });
                  showFeedback(true, `Saved Host Link (${hostMode} -> ${url}, ATM=${atmIdInput})`);
                }}
              >
                Save Link Settings
              </button>
            </div>
          </div>

          <h4>Synced Host Accounts ({engine.host.state.accounts.length})</h4>
          {engine.host.state.accounts.map((a) => (
            <div key={a.pan} className="cc wide">
              <div className="row">
                <b>{a.name}</b>
                <span className={`pill ${a.status === 'ACTIVE' ? 'OK' : 'EMPTY'}`}>{a.status}</span>
              </div>
              <div className="mono">
                {maskPan(a.pan)} · Bad Tries {a.badTries}
              </div>
              <div>Balance {bdt(a.balance)}</div>
            </div>
          ))}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: PRODUCTION 2 OR 3 COMPONENT TMK KEY CEREMONY                 */}
      {/* =================================================================== */}
      {tab === 'KEYS' && session.perms.includes('KEYS') && (
        <div className="pane">
          <h4>Active EPP Cryptographic Key Store</h4>
          <div className="row" style={{ marginBottom: 4 }}>
            <b>TEK (Track 2 Encryption Key)</b>
            {st.tek ? (
              <span className="pill OK">LOADED · KCV {st.tek.kcv} · TEK1 Active</span>
            ) : (
              <span className="pill LOW">NOT USED · Track 2 Clear</span>
            )}
          </div>
          {(['TMK', 'TPK', 'TAK'] as const).map((k) => {
            const e = st.keys[k];
            return (
              <div key={k} className="cc wide">
                <div className="row">
                  <b>
                    {k} <small>({k === 'TMK' ? 'Terminal Master Key' : k === 'TPK' ? 'PIN Working Key / AWK' : 'MAC Working Key'})</small>
                  </b>
                  <span className={`pill ${e.valid ? 'OK' : 'EMPTY'}`}>{e.valid ? `VALID · KCV ${e.kcv}` : 'NOT LOADED'}</span>
                </div>
                <div className="mono">
                  {e.method} · Updated {e.updated.slice(11)}
                </div>
                <div className="mono dim">{canRevealKeys ? e.clear : '•••••••••••••••••••••••••••••••• (KEY_REVEAL masked)'}</div>
              </div>
            );
          })}

          <h4>Step 1: Production TMK Key Ceremony (2 or 3 Key Components + KCV Check)</h4>
          <p className="note">
            Enter 2 or 3 clear 32-hex components from printed Baobab Host TMK PIN Mailers. Verify each custodian KCV before loading into EPP.
          </p>

          <div className="btns" style={{ marginBottom: 6 }}>
            <button className={`btn sm ${numComps === 3 ? '' : 'ghost'}`} onClick={() => setNumComps(3)}>
              3 Key Custodians (C1 ⊕ C2 ⊕ C3)
            </button>
            <button className={`btn sm ${numComps === 2 ? '' : 'ghost'}`} onClick={() => setNumComps(2)}>
              2 Key Custodians (C1 ⊕ C2)
            </button>
          </div>

          <div className="form col">
            <label>
              <div className="row">
                <span>Custodian 1 — Component 1 (32 Hex)</span>
                {compKcvBadge(c1)}
              </div>
              <input value={c1} onChange={(e) => setC1(e.target.value)} placeholder="32 hex chars" />
            </label>

            <label>
              <div className="row">
                <span>Custodian 2 — Component 2 (32 Hex)</span>
                {compKcvBadge(c2)}
              </div>
              <input value={c2} onChange={(e) => setC2(e.target.value)} placeholder="32 hex chars" />
            </label>

            {numComps === 3 && (
              <label>
                <div className="row">
                  <span>Custodian 3 — Component 3 (32 Hex)</span>
                  {compKcvBadge(c3)}
                </div>
                <input value={c3} onChange={(e) => setC3(e.target.value)} placeholder="32 hex chars" />
              </label>
            )}

            <div className="cc wide" style={{ background: '#0a131f', borderColor: '#1d7fd6' }}>
              <div className="row">
                <b>Combined TMK Preview ({numComps === 3 ? 'C1 ⊕ C2 ⊕ C3' : 'C1 ⊕ C2'})</b>
                <span className={`pill ${previewTmk ? 'OK' : 'EMPTY'}`}>
                  {previewTmk
                    ? previewTmk.kcv === previewTmk.kcvRaw
                      ? `FINAL TMK KCV: ${previewTmk.kcv}`
                      : `TMK KCV: ${previewTmk.kcv} (RAW: ${previewTmk.kcvRaw})`
                    : 'INCOMPLETE HEX'}
                </span>
              </div>
              <div className="mono dim">
                {previewTmk ? (canRevealKeys ? previewTmk.hex : 'MASKED (KCV verified)') : 'Enter valid 32-hex components above'}
              </div>
            </div>

            <label>
              Optional: Expected Final TMK KCV from Printed Mailer (6 Hex)
              <input
                value={expectedTmkKcv}
                onChange={(e) => setExpectedTmkKcv(e.target.value.toUpperCase())}
                placeholder="Leave blank or enter 6-hex KCV to enforce check"
              />
            </label>

            <div className="btns">
              <button
                className="btn"
                onClick={() => {
                  const res = engine.loadTmkComponents(c1, c2, numComps === 3 ? c3 : undefined, expectedTmkKcv);
                  showFeedback(res.ok, res.message);
                }}
              >
                1. Combine &amp; Load TMK into EPP
              </button>
              <button
                className="btn ghost"
                onClick={async () => {
                  const res = await engine.syncHostTmk();
                  showFeedback(res.ok, res.message);
                }}
              >
                2. Set Host TMK to Match
              </button>
            </div>
          </div>

          <h4>Step 2: Download Working Keys (TPK + TAK under TMK) &amp; Go In-Service</h4>
          <div className="btns">
            <button
              className="btn"
              onClick={() => {
                const res = engine.hostSendsNewKeys();
                showFeedback(res.ok, res.message);
              }}
            >
              3. Host: Send Extended Key Change (TPK + TAK)
            </button>
            {canToggleMode && (
              <button
                className="btn"
                style={{ background: '#16a34a' }}
                onClick={() => {
                  const ok = engine.setMode('IN_SERVICE');
                  showFeedback(ok, ok ? 'ATM is now IN_SERVICE!' : 'Cannot go IN_SERVICE: Load valid TPK & TAK first.');
                }}
              >
                4. Put ATM In-Service
              </button>
            )}
          </div>

          <h4>Chaos Testing: Key Mismatch Simulation</h4>
          <div className="form col">
            <label>
              Force Mismatched TPK on Terminal Only
              <input value={tpkManual} onChange={(e) => setTpkManual(e.target.value)} />
            </label>
            <div className="btns">
              <button
                className="btn warn"
                onClick={() => {
                  const err = engine.loadTpkClearOnTerminal(tpkManual);
                  showFeedback(!err, err ?? 'Loaded mismatched TPK on terminal only — next PIN check will fail with RC 55!');
                }}
              >
                Load Mismatched TPK
              </button>
              <button
                className="btn ghost"
                onClick={() => {
                  engine.resetKeysToDefault();
                  showFeedback(true, 'Keys reset to factory defaults.');
                }}
              >
                Reset Keys
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: CASSETTES                                                    */}
      {/* =================================================================== */}
      {tab === 'CASSETTES' && session.perms.includes('CASSETTES') && (
        <div className="pane">
          <div className="cards">
            {st.cassettes.map((c) => {
              const cap = c.capacity ?? DEFAULT_CAPACITY;
              const pct = Math.min(100, (c.count / Math.max(cap, 1)) * 100);
              const status = statusLabel(cassetteStatusCode(c));
              return (
                <div key={c.id} className="cc" onClick={() => setEdit({ id: c.id, denom: c.denom, count: c.count, low: c.low, capacity: cap })}>
                  <div className="row">
                    <b>{c.label}</b>
                    <span className={`pill ${status === 'OK' || status === 'FULL' ? 'OK' : status === 'LOW' ? 'LOW' : 'EMPTY'}`}>{status}</span>
                  </div>
                  <img src={noteDataUrl(c.denom)} alt="" style={{ width: '100%', borderRadius: 4 }} />
                  <div className="bar">
                    <i style={{ width: `${pct}%` }} />
                  </div>
                  <small>
                    {c.count} / {cap} notes · {c.dispensed} out · {c.deposited ?? 0} in
                  </small>
                  <button
                    className={`btn sm ${c.disabled ? '' : 'ghost'}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      engine.setCassetteDisabled(c.id, !c.disabled);
                    }}
                  >
                    {c.disabled ? 'Put in service' : 'Take out of service'}
                  </button>
                </div>
              );
            })}
            <div className="cc">
              <div className="row">
                <b>REJECT / RETRACT BIN</b>
              </div>
              <div>{st.rejectBin} notes</div>
              <button className="btn sm" onClick={() => engine.clearRejectBin()}>
                Empty bin
              </button>
            </div>
            <div className="cc">
              <div className="row">
                <b>DEPOSIT BIN</b>
              </div>
              <div>
                {countOfNotes(st.depositBin)} notes · BDT {totalOfNotes(st.depositBin).toLocaleString('en-US')}
              </div>
              <small>
                {Object.entries(st.depositBin)
                  .map(([d, n]) => `${n}x${d}`)
                  .join('  ') || 'empty'}
              </small>
              <button className="btn sm" onClick={() => engine.clearDepositBin()}>
                Empty bin
              </button>
            </div>
          </div>
          <div className="btns">
            <button className="btn sm" onClick={() => engine.reportSupplies('SUPERVISOR')}>
              Send cassette status to host
            </button>
          </div>
          <h4>Local Replenish / Reconfigure (Click a cassette above to edit)</h4>
          <div className="form">
            <label>
              Cassette
              <select value={edit.id} onChange={(e) => setEdit({ ...edit, id: +e.target.value })}>
                {st.cassettes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Denomination (BDT note)
              <select value={edit.denom} onChange={(e) => setEdit({ ...edit, denom: +e.target.value })}>
                {BDT_DENOMS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Notes loaded
              <input type="number" value={edit.count} onChange={(e) => setEdit({ ...edit, count: +e.target.value })} />
            </label>
            <label>
              Low threshold
              <input type="number" value={edit.low} onChange={(e) => setEdit({ ...edit, low: +e.target.value })} />
            </label>
            <label>
              Capacity (notes)
              <input type="number" value={edit.capacity} onChange={(e) => setEdit({ ...edit, capacity: +e.target.value })} />
            </label>
            <button className="btn" onClick={() => engine.replenish(edit.id, edit.denom, edit.count, edit.low, edit.capacity)}>
              Save cassette
            </button>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 4: FAULTS & SERVICE MODE                                        */}
      {/* =================================================================== */}
      {tab === 'FAULTS' && session.perms.includes('FAULTS') && (
        <div className="pane">
          <h4>Terminal Service Mode</h4>
          <div className="btns" style={{ marginBottom: 10 }}>
            <button className="btn" style={{ background: '#16a34a' }} onClick={() => engine.setMode('IN_SERVICE')}>
              Go In-Service
            </button>
            <button className="btn" style={{ background: '#d97706' }} onClick={() => engine.setMode('SUPERVISOR')}>
              Supervisor Mode (Screen C03)
            </button>
            <button className="btn warn" onClick={() => engine.setMode('OUT_OF_SERVICE')}>
              Out of Service (Screen C02)
            </button>
            <button className="btn ghost" onClick={() => engine.returnRetainedCards()}>
              Return Retained Cards ({st.retained.length})
            </button>
          </div>
          <h4>Simulate Central Host Terminal Commands (Class 1)</h4>
          <div className="btns" style={{ marginBottom: 10 }}>
            <button className="btn ghost" onClick={() => engine.hostCommand('1')}>
              Host Cmd 1: Go In-Service
            </button>
            <button className="btn ghost" onClick={() => engine.hostCommand('2')}>
              Host Cmd 2: Go Out-of-Service
            </button>
            <button className="btn ghost" onClick={() => engine.hostCommand('4')}>
              Host Cmd 4: Send Supply Counters
            </button>
          </div>
          <h4>Hardware Fault Injection (Fires NDC Unsolicited 12)</h4>
          {FAULTS.map((f) => (
            <div key={f.id} className="cc wide">
              <div className="row">
                <b>{f.title}</b>
                <button className={`btn sm ${st.faults[f.id] ? 'warn' : ''}`} onClick={() => engine.toggleFault(f.id)}>
                  {st.faults[f.id] ? 'Clear Fault' : 'Inject Fault'}
                </button>
              </div>
              <small>{f.desc}</small>
            </div>
          ))}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 5: ELECTRONIC JOURNAL                                           */}
      {/* =================================================================== */}
      {tab === 'JOURNAL' && session.perms.includes('JOURNAL') && (
        <div className="pane">
          <div className="row">
            <b>NCR APTRA Electronic Journal (ejdata.log)</b>
            <button className="btn sm ghost" onClick={() => engine.clearJournal()}>
              Clear
            </button>
          </div>
          <Scroll follow={st.journal.length}>
            {st.journal.map((j) => (
              <div key={j.id} className={`jl ${j.level}`}>
                {j.ts.slice(11)} {j.text}
              </div>
            ))}
          </Scroll>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 6: CASSETTE CASH LOG                                            */}
      {/* =================================================================== */}
      {tab === 'CASHLOG' && session.perms.includes('CASHLOG') && (
        <div className="pane">
          <b>Cassette Cash Audit Log</b>
          <Scroll follow={st.cashLog.length}>
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Event</th>
                  <th>Card</th>
                  <th>Amount</th>
                  <th>C1</th>
                  <th>C2</th>
                  <th>C3</th>
                  <th>C4</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {st.cashLog.map((r) => (
                  <tr key={r.id} title={r.detail}>
                    <td>{r.ts.slice(11)}</td>
                    <td>{r.event}</td>
                    <td>{r.card}</td>
                    <td>{r.amount ? bdt(r.amount) : '-'}</td>
                    <td>{r.notes[0]}</td>
                    <td>{r.notes[1]}</td>
                    <td>{r.notes[2]}</td>
                    <td>{r.notes[3]}</td>
                    <td className={r.status === 'OK' ? 'okc' : 'badc'}>{r.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Scroll>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 7: NDC PACKET INSPECTOR                                         */}
      {/* =================================================================== */}
      {tab === 'TRACE' && session.perms.includes('TRACE') && (
        <div className="pane">
          <b>Live NDC Wire Packet Inspector</b> <small>(Click any packet for 2-byte framed TCP Hex)</small>
          <Scroll follow={st.trace.length}>
            {st.trace.map((t) => (
              <div key={t.id} className={`pk ${t.dir === 'ATM→HOST' ? 'up' : 'down'}`} onClick={() => setOpen(open === t.id ? null : t.id)}>
                <div className="row">
                  <span>
                    {t.ts.slice(11)} {t.dir}
                  </span>
                  <span className="pill OK">Class {t.cls}</span>
                </div>
                <div>{t.summary}</div>
                <div className="mono raw">{t.raw}</div>
                {open === t.id && <div className="mono dim raw">{t.hex}</div>}
              </div>
            ))}
          </Scroll>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 8: EMV 4.4 CHIP, APDU & DE 55 TRACE INSPECTOR                   */}
      {/* =================================================================== */}
      {tab === 'EMV' && session.perms.includes('EMV') && (() => {
        const activeEmv = emvIdx >= 0 && st.emvHistory[emvIdx] ? st.emvHistory[emvIdx] : st.emv ?? st.emvHistory[0] ?? null;
        const ccd = st.chip;
        return (
          <div className="pane">
            {ccd.reader !== 'IDLE' && (
              <>
                <h4>Live EMV 4.4 CCD CV5 Contact Chip Session</h4>
                <div className="cc wide" style={{ gap: 5, borderColor: ccd.reader === 'OK' ? '#1f8a5b' : '#c28b1c' }}>
                  <div className="row">
                    <b>{ccd.card ? `${ccd.card.label} (${ccd.card.aid})` : 'EMV CCD Session'}</b>
                    <span className={`pill ${ccd.reader === 'OK' ? 'OK' : 'LOW'}`}>
                      {ccd.reader} · ATC {ccd.atc}
                      {ccd.secondAc ? ` · ${ccd.secondAc}` : ''}
                    </span>
                  </div>
                  <div className="mono">
                    ARQC (9F26): <b style={{ color: '#7dd3fc' }}>{ccd.arqc || '-'}</b> · ARPC (91):{' '}
                    <b style={{ color: ccd.arpcValid ? '#7bf0b4' : '#ffd27a' }}>{ccd.arpc || '-'}</b> · TVR: <b>{ccd.tvrHex || '-'}</b>
                  </div>
                  <div className="mono dim">
                    CVM: {ccd.cvm || '-'} · PIN Tries: {ccd.pinTries} · APDUs: {Math.floor(ccd.apdu.length / 2)}
                  </div>
                </div>
              </>
            )}

            <div className="row" style={{ marginTop: 6 }}>
              <b>EMV 4.4 Book 3 Session History &amp; DE 55</b>
              {st.emvHistory.length > 0 && (
                <select value={emvIdx} onChange={(e) => setEmvIdx(Number(e.target.value))} style={{ maxWidth: 210 }}>
                  <option value={-1}>Latest Session ({st.emv ? 'Active Card' : 'Most Recent'})</option>
                  {st.emvHistory.map((h, i) => (
                    <option key={`${h.ts}-${i}`} value={i}>
                      #{i + 1} · {maskPan(h.pan)} · ATC {h.atcHex} · {h.finalAcType || 'READ'}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {!activeEmv ? (
              <div className="cc wide">
                <div className="dim">
                  Use the floating <b>EMV CHIP</b> dock (bottom-right) for the full 9-stage CCD pipeline, TVR/TSI bitmask decoders, and DE 55 search.
                </div>
              </div>
            ) : (
              <>
                <div className="cc wide" style={{ gap: 6 }}>
                  <div className="row">
                    <b>
                      {activeEmv.appLabel} ({activeEmv.aid})
                    </b>
                    <span className={`pill ${activeEmv.hostArqcVerified === false ? 'EMPTY' : 'OK'}`}>
                      {activeEmv.hostArqcVerified === true
                        ? 'HOST ARQC VERIFIED'
                        : activeEmv.hostArqcVerified === false
                          ? 'ARQC MISMATCH'
                          : activeEmv.finalAcType || 'CHIP READ'}
                    </span>
                  </div>
                  <div className="mono">
                    PAN: <b style={{ color: '#7dd3fc' }}>{maskPan(activeEmv.pan)}</b> · ATC: <b style={{ color: '#ffd27a' }}>{activeEmv.atcHex}</b> ({activeEmv.atcInt}) · PTC: <b>{activeEmv.ptc}</b>
                  </div>
                  <div className="mono">
                    ARQC (9F26): <b style={{ color: '#7dd3fc' }}>{activeEmv.arqcHex || '-'}</b> · 2nd AC:{' '}
                    <b style={{ color: activeEmv.finalAcType === 'TC' ? '#7bf0b4' : '#ffd27a' }}>{activeEmv.finalAcType || '-'}</b>
                  </div>
                </div>

                <h4>ISO 8583 DE 55 (BER-TLV Payload)</h4>
                <div className="cc wide" style={{ background: '#0a0f15' }}>
                  <div className="mono" style={{ color: '#ffd27a', fontSize: 10 }}>
                    {activeEmv.de55Hex || 'Awaiting 1st GENERATE AC...'}
                  </div>
                </div>

                <h4>EMV APDU Trace ({activeEmv.apdus.length} commands)</h4>
                <Scroll follow={activeEmv.apdus.length}>
                  {activeEmv.apdus.map((a, idx) => (
                    <div key={`${a.step}-${idx}`} className="pk up">
                      <div className="row">
                        <b>
                          {idx + 1}. {a.step}
                        </b>
                        <span className={`pill ${a.sw === '9000' ? 'OK' : 'EMPTY'}`}>SW {a.sw}</span>
                      </div>
                      <div className="dim">{a.note}</div>
                      <div className="mono raw">C-APDU: {a.cmd}</div>
                      {a.resp && <div className="mono dim">R-APDU: {a.resp}</div>}
                    </div>
                  ))}
                </Scroll>
              </>
            )}
          </div>
        );
      })()}

      {/* =================================================================== */}
      {/* TAB 9: OPERATOR USERS & ACCESS CONTROL (RBAC)                       */}
      {/* =================================================================== */}
      {tab === 'USERS' && session.perms.includes('USERS') && (
        <div className="pane">
          <h4>Create New ATM Operator &amp; Assign Permissions</h4>
          <div className="cc wide" style={{ gap: 8 }}>
            <div className="form">
              <label>
                Username *
                <input
                  value={newUser.username}
                  onChange={(e) => setNewUser({ ...newUser, username: e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, '') })}
                  placeholder="e.g. custodian1"
                />
              </label>
              <label>
                Display Name
                <input
                  value={newUser.displayName}
                  onChange={(e) => setNewUser({ ...newUser, displayName: e.target.value })}
                  placeholder="e.g. Rahim (Key Officer)"
                />
              </label>
              <label>
                Initial Password (min 6 chars) *
                <input
                  type="password"
                  value={newUser.password}
                  onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                  placeholder="Strong password"
                />
              </label>
              <label>
                Role Template
                <select
                  value={newUser.role}
                  onChange={(e) => {
                    const r = e.target.value as RoleId;
                    setNewUser({ ...newUser, role: r, perms: [...ROLE_PRESETS[r].perms] });
                  }}
                >
                  {(Object.keys(ROLE_PRESETS) as RoleId[]).map((r) => (
                    <option key={r} value={r}>
                      {ROLE_PRESETS[r].label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="note" style={{ margin: 0 }}>
              {ROLE_PRESETS[newUser.role].desc}
            </div>
            <div className="perm-grid">
              {ALL_PERMS.map((p) => {
                const checked = newUser.perms.includes(p.key);
                return (
                  <label key={p.key} className={`perm-chip ${checked ? 'on' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        const next = checked ? newUser.perms.filter((x) => x !== p.key) : [...newUser.perms, p.key];
                        setNewUser({ ...newUser, perms: next });
                      }}
                    />
                    <span>{p.label}</span>
                  </label>
                );
              })}
            </div>
            <div className="btns">
              <button
                className="btn"
                onClick={() => {
                  const res = authStore.createUser(newUser);
                  showFeedback(res.ok, res.message);
                  if (res.ok) {
                    setNewUser({
                      username: '',
                      displayName: '',
                      password: '',
                      role: 'HOST_ENGINEER',
                      perms: [...ROLE_PRESETS.HOST_ENGINEER.perms]
                    });
                  }
                }}
              >
                + Create Operator Account
              </button>
            </div>
          </div>

          <h4>Registered Operators ({auth.users.length})</h4>
          {auth.users.map((u) => {
            const rm = ROLE_PRESETS[u.role];
            const isLocked = u.lockedUntil > Date.now();
            const isEditing = editUserId === u.id;
            const isResetting = resetPwUserId === u.id;
            return (
              <div key={u.id} className="cc wide" style={{ gap: 6 }}>
                <div className="row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <b>{u.username}</b>
                    <span className="dim">({u.displayName})</span>
                    <span className="pill" style={{ background: rm.color + '24', color: rm.color }}>
                      {rm.label}
                    </span>
                  </div>
                  <span className={`pill ${!u.enabled ? 'EMPTY' : isLocked ? 'LOW' : 'OK'}`}>
                    {!u.enabled ? 'DISABLED' : isLocked ? 'LOCKED' : 'ACTIVE'}
                  </span>
                </div>
                <div className="mono dim">
                  Perms ({u.perms.length}): {u.perms.join(', ')} · Last Login: {u.lastLoginAt || 'Never'}
                </div>

                {isEditing && (
                  <div style={{ background: '#09111c', border: '1px solid #263c57', borderRadius: 8, padding: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="form">
                      <label>
                        Display Name
                        <input value={editUserName} onChange={(e) => setEditUserName(e.target.value)} />
                      </label>
                      <label>
                        Role Preset
                        <select
                          value={editUserRole}
                          onChange={(e) => {
                            const r = e.target.value as RoleId;
                            setEditUserRole(r);
                            setEditUserPerms([...ROLE_PRESETS[r].perms]);
                          }}
                        >
                          {(Object.keys(ROLE_PRESETS) as RoleId[]).map((r) => (
                            <option key={r} value={r}>
                              {ROLE_PRESETS[r].label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div className="perm-grid">
                      {ALL_PERMS.map((p) => {
                        const on = editUserPerms.includes(p.key);
                        return (
                          <label key={p.key} className={`perm-chip ${on ? 'on' : ''}`}>
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={() => setEditUserPerms(on ? editUserPerms.filter((x) => x !== p.key) : [...editUserPerms, p.key])}
                            />
                            <span>{p.label}</span>
                          </label>
                        );
                      })}
                    </div>
                    <div className="btns">
                      <button
                        className="btn sm"
                        onClick={() => {
                          const res = authStore.updateUserAccess(u.id, editUserRole, editUserPerms, editUserName);
                          showFeedback(res.ok, res.message);
                          if (res.ok) setEditUserId(null);
                        }}
                      >
                        Save Access
                      </button>
                      <button className="btn sm ghost" onClick={() => setEditUserId(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {isResetting && (
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      type="password"
                      style={{ flex: 1 }}
                      value={resetPwVal}
                      onChange={(e) => setResetPwVal(e.target.value)}
                      placeholder="Enter new password (min 6 chars)"
                    />
                    <button
                      className="btn sm"
                      onClick={() => {
                        const res = authStore.resetUserPassword(u.id, resetPwVal);
                        showFeedback(res.ok, res.message);
                        if (res.ok) {
                          setResetPwUserId(null);
                          setResetPwVal('');
                        }
                      }}
                    >
                      Set Password
                    </button>
                    <button className="btn sm ghost" onClick={() => setResetPwUserId(null)}>
                      Cancel
                    </button>
                  </div>
                )}

                <div className="btns">
                  <button
                    className="btn sm ghost"
                    onClick={() => {
                      setEditUserId(u.id);
                      setEditUserRole(u.role);
                      setEditUserPerms([...u.perms]);
                      setEditUserName(u.displayName);
                    }}
                  >
                    Edit Access
                  </button>
                  <button
                    className="btn sm ghost"
                    onClick={() => {
                      setResetPwUserId(u.id);
                      setResetPwVal('');
                    }}
                  >
                    Reset Password
                  </button>
                  {isLocked && (
                    <button className="btn sm" onClick={() => showFeedback(true, authStore.unlockUser(u.id).message)}>
                      Unlock
                    </button>
                  )}
                  {u.id !== session.userId && (
                    <>
                      <button
                        className="btn sm ghost"
                        onClick={() => {
                          const res = authStore.toggleUserEnabled(u.id);
                          showFeedback(res.ok, res.message);
                        }}
                      >
                        {u.enabled ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        className="btn sm warn"
                        onClick={() => {
                          const res = authStore.deleteUser(u.id);
                          showFeedback(res.ok, res.message);
                        }}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}

          <h4>Security Policy &amp; Change Your Password ({session.username})</h4>
          <div className="cc wide" style={{ gap: 8 }}>
            <div className="form">
              <label>
                Idle Auto-Lock Timeout
                <select value={auth.autoLockMinutes} onChange={(e) => authStore.setAutoLockMinutes(Number(e.target.value))}>
                  <option value={5}>5 minutes</option>
                  <option value={15}>15 minutes</option>
                  <option value={30}>30 minutes</option>
                  <option value={0}>Never auto-lock</option>
                </select>
              </label>
              <div />
              <label>
                Current Password
                <input type="password" value={ownCurPw} onChange={(e) => setOwnCurPw(e.target.value)} placeholder="Current password" />
              </label>
              <label>
                New Password (min 6 chars)
                <input type="password" value={ownNewPw} onChange={(e) => setOwnNewPw(e.target.value)} placeholder="New password" />
              </label>
            </div>
            <div className="btns">
              <button
                className="btn sm"
                onClick={() => {
                  const res = authStore.changeOwnPassword(ownCurPw, ownNewPw);
                  showFeedback(res.ok, res.message);
                  if (res.ok) {
                    setOwnCurPw('');
                    setOwnNewPw('');
                  }
                }}
              >
                Update My Password
              </button>
            </div>
          </div>

          <h4>Operator Authentication Audit Log ({auth.audit.length})</h4>
          <div className="scroll" style={{ minHeight: 130, maxHeight: 200 }}>
            {auth.audit.length === 0 && <div className="dim">No operator security events yet.</div>}
            {auth.audit.map((ev) => (
              <div key={ev.id} className={`jl ${ev.ok ? 'INFO' : 'WARN'}`}>
                {ev.ts.slice(11)} [{ev.action}] {ev.actor} — {ev.detail}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
