import { useEffect, useState } from 'react';
import { engine } from './atm/engine';
import { sound } from './atm/sound';
import { authStore, ROLE_PRESETS, useAuth } from './atm/auth';
import { keepAlive, useKeepAlive } from './atm/keepalive';
import { AtmScene } from './scene/AtmScene';
import { useAtm } from './scene/hooks';
import type { ViewId } from './scene/layout';
import { Supervisor, type SupTab } from './ui/Supervisor';
import { WalletPanel } from './components/WalletPanel';
import { DepositPanel } from './components/DepositPanel';
import { CashPanel } from './components/CashPanel';
import { ReceiptPanel } from './components/ReceiptPanel';
import { NdcMonitorPanel } from './components/NdcMonitorPro'; // [atm_modern_touch_v2]
import { ChipPanel } from './components/ChipPanel';
import { HudBar, Toasts } from './components/ModernHud'; // [atm_modern_touch_v2]
import { AuthGateModal } from './components/AuthGateModal';

const VIEW_BUTTONS: { id: ViewId; label: string }[] = [
  { id: 'main', label: 'Front' },
  { id: 'overview', label: 'Overview' },
  { id: 'screen', label: 'Screen' },
  { id: 'keypad', label: 'Keypad' },
  { id: 'card', label: 'Card / receipt' },
  { id: 'cash', label: 'Cash' },
  { id: 'receipt', label: 'Receipt printer' }
];

type PendingAction =
  | { kind: 'OPEN_SUP'; tab?: SupTab }
  | { kind: 'TOGGLE_MODE' }
  | null;

export function App() {
  const st = useAtm(engine);
  const auth = useAuth();
  const ka = useKeepAlive();
  const [view, setView] = useState<ViewId>('main');
  const [nonce, setNonce] = useState(0);
  const [auto, setAuto] = useState(true);
  const [panel, setPanel] = useState(false);
  const [supTab, setSupTab] = useState<SupTab | undefined>(undefined);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [authReason, setAuthReason] = useState('');
  const [muted, setMuted] = useState(false);
  const [rcpt, setRcpt] = useState(false);

  const go = (v: ViewId) => {
    setView(v);
    setNonce((n) => n + 1);
  };

  // Connect RBAC audit events to ATM Electronic Journal & start Render keep-alive ping
  useEffect(() => {
    authStore.attachEjLogger((lvl, txt) => engine.log(lvl, txt));
    keepAlive.start();
    return () => keepAlive.stop();
  }, []);

  // Close Supervisor drawer automatically if session gets locked / idle-timed-out
  useEffect(() => {
    if (!auth.session && panel) {
      setPanel(false);
    }
  }, [auth.session, panel]);

  useEffect(() => {
    if (!auto) return;
    if (st.phase === 'TAKE_CASH' && st.dispenser.status === 'PRESENTED') go('cash');
    else if (st.phase === 'DEPOSIT') {
      if (st.deposit.status === 'REVIEW') go('main');
      else go('cash');
    } else if (st.phase === 'TAKE_RECEIPT') go('receipt');
    else if (st.phase === 'TAKE_CARD') go('card');
    else if (
      st.phase === 'IDLE' ||
      st.phase === 'PIN' ||
      st.phase === 'MENU' ||
      st.phase === 'RESULT' ||
      st.phase === 'INFO' ||
      st.phase === 'PROCESSING'
    ) {
      go('main');
    }
  }, [st.phase, st.dispenser.status, st.deposit.status, auto]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return;
      if (pendingAction || panel) return;
      if (/^\d$/.test(e.key)) engine.key(e.key);
      else if (e.key === 'Enter') engine.key('ENTER');
      else if (e.key === 'Backspace') engine.key('CLEAR');
      else if (e.key === 'Escape') engine.key('CANCEL');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingAction, panel]);

  const requestSupervisor = (targetTab?: SupTab, reason?: string) => {
    if (auth.session) {
      authStore.touch();
      if (targetTab) setSupTab(targetTab);
      setPanel(true);
      return;
    }
    setAuthReason(reason || 'Sign in to access Supervisor & Host Sync Console');
    setPendingAction({ kind: 'OPEN_SUP', tab: targetTab });
  };

  const requestModeToggle = () => {
    if (auth.session) {
      if (!authStore.hasPerm('MODE_TOGGLE')) {
        sound.error();
        setSupTab(undefined);
        setPanel(true);
        return;
      }
      engine.setMode(st.mode === 'IN_SERVICE' ? 'SUPERVISOR' : 'IN_SERVICE');
      return;
    }
    setAuthReason('Authenticate to switch ATM Service Mode (IN_SERVICE / SUPERVISOR)');
    setPendingAction({ kind: 'TOGGLE_MODE' });
  };

  const onAuthSuccess = () => {
    const act = pendingAction;
    setPendingAction(null);
    if (!act) return;
    if (act.kind === 'OPEN_SUP') {
      if (act.tab) setSupTab(act.tab);
      setPanel(true);
    } else if (act.kind === 'TOGGLE_MODE') {
      if (authStore.hasPerm('MODE_TOGGLE')) {
        engine.setMode(st.mode === 'IN_SERVICE' ? 'SUPERVISOR' : 'IN_SERVICE');
      } else {
        sound.error();
      }
    }
  };

  const safeCash = st.cassettes.reduce((sum, c) => sum + c.count * c.denom, 0);
  const kaChipCls = ka.status === 'ONLINE' ? 'OK' : ka.status === 'WAKING' || ka.status === 'PINGING' ? 'SUPERVISOR' : 'BAD';
  const showCcdChip = st.chip && st.chip.reader !== 'IDLE';
  const showLegacyEmvChip = !showCcdChip && Boolean(st.emv);

  return (
    <div className="app">
      <div className="scene">
        <AtmScene engine={engine} view={view} nonce={nonce} />
      </div>

      {/* Modern Glassmorphic Telemetry Topbar */}
      <div className="topbar topbar-modern">
        <div className="tb-brand">
          <div className="tb-logo">{(st.bankName || 'Q').slice(0, 1)}</div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <b>{st.bankName}</b>
              <span className="pill" style={{ background: '#0f2942', color: '#7dd3fc' }}>
                {st.atmId} · LUNO {st.luno}
              </span>
            </div>
            <div className="dim" style={{ fontSize: 11 }}>
              {st.location}
              {st.city ? `, ${st.city}` : ''} · Safe ৳{safeCash.toLocaleString('en-US')}
            </div>
          </div>
        </div>

        <div className="chips" style={{ pointerEvents: 'auto', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <span
            className={`chip ${st.mode}`}
            style={{ cursor: 'pointer' }}
            title="Click to toggle IN_SERVICE / SUPERVISOR (requires login)"
            onClick={requestModeToggle}
          >
            ● {st.mode.replace('_', ' ')}
          </span>
          <span
            className={`chip ${st.hostOnline ? 'OK' : 'BAD'}`}
            style={{ cursor: 'pointer' }}
            title="Click to open Host Sync (requires login)"
            onClick={() => requestSupervisor('HOST', 'Sign in to configure Host Sync & Terminal Profile')}
          >
            HOST {st.hostMode} {st.hostOnline ? 'UP' : 'DOWN'}
          </span>
          <span
            className={`chip ${kaChipCls}`}
            style={{ cursor: 'pointer' }}
            title={`Render Backend Keep-Alive (${ka.backendUrl}/health every ${ka.intervalSec}s) · Click to ping now`}
            onClick={() => void keepAlive.pingNow()}
          >
            {ka.status === 'ONLINE'
              ? `⚡ RENDER ${ka.latencyMs ?? 0}ms`
              : ka.status === 'WAKING'
                ? '⏳ WAKING RENDER…'
                : ka.status === 'PINGING'
                  ? '⟳ PINGING…'
                  : '● BACKEND OFF'}
          </span>
          <span className="chip">TX {st.txCount}</span>

          {showCcdChip && (
            <span
              className={`chip ${st.chip.reader === 'OK' ? 'OK' : st.chip.reader === 'FALLBACK' ? 'SUPERVISOR' : 'BAD'}`}
              style={{ cursor: 'pointer' }}
              onClick={() => requestSupervisor('EMV', 'Sign in to view EMV 4.4 CCD Inspector')}
            >
              EMV CCD {st.chip.reader} · ATC {st.chip.atc}
              {st.chip.secondAc ? ` · ${st.chip.secondAc}` : ''}
            </span>
          )}
          {showLegacyEmvChip && st.emv && (
            <span
              className={`chip ${st.emv.hostArqcVerified === false ? 'BAD' : 'OK'}`}
              style={{ cursor: 'pointer' }}
              onClick={() => requestSupervisor('EMV', 'Sign in to view EMV Chip / DE 55')}
            >
              EMV {st.emv.appLabel} · ATC {st.emv.atcHex}
            </span>
          )}

          {auth.session && (
            <span
              className="chip"
              style={{
                cursor: 'pointer',
                background: ROLE_PRESETS[auth.session.role].color + '22',
                borderColor: ROLE_PRESETS[auth.session.role].color + '88',
                color: ROLE_PRESETS[auth.session.role].color
              }}
              title="Signed-in operator — click to lock console"
              onClick={() => {
                authStore.logout();
                setPanel(false);
              }}
            >
              🔓 {auth.session.username} · Lock
            </span>
          )}
        </div>
      </div>

      <HudBar engine={engine} />
      <Toasts engine={engine} />
      <WalletPanel engine={engine} onInserted={() => go('card')} />

      <div className="rightstack">
        <DepositPanel engine={engine} />
        <CashPanel engine={engine} />
        <ReceiptPanel engine={engine} open={rcpt} onClose={() => setRcpt(false)} />
        <NdcMonitorPanel engine={engine} />
        <ChipPanel engine={engine} />
      </div>

      {/* Bottom Camera & Controls Bar */}
      <div className="bottombar bottombar-modern">
        {VIEW_BUTTONS.map((v) => (
          <button key={v.id} className={`btn sm ${view === v.id ? '' : 'ghost'}`} onClick={() => go(v.id)}>
            {v.label}
          </button>
        ))}
        <button className={`btn sm ${rcpt ? '' : 'ghost'}`} onClick={() => setRcpt(!rcpt)}>
          🧾 Receipts
        </button>
        <button className={`btn sm ${auto ? '' : 'ghost'}`} onClick={() => setAuto(!auto)}>
          Auto cam {auto ? 'on' : 'off'}
        </button>
        <button
          className="btn sm ghost"
          onClick={() => {
            sound.muted = !muted;
            setMuted(!muted);
          }}
        >
          {muted ? '🔇 Muted' : '🔊 Sound'}
        </button>
        <button
          className="btn sm"
          style={{ background: panel ? '#059669' : 'linear-gradient(135deg, #2563eb, #4f46e5)' }}
          onClick={() => {
            if (panel) setPanel(false);
            else requestSupervisor(undefined, 'Enter operator credentials to open Supervisor / Host Sync');
          }}
        >
          {panel ? '✕ Close Supervisor' : auth.session ? '⚙ Supervisor / Host Sync' : '🔒 Supervisor / Host Sync'}
        </button>
      </div>

      <div className="hint">
        Touch the 3D ATM screen or click FDK buttons, keypad, card, cash and receipt · keyboard: digits, Enter, Backspace = Clear, Esc = Cancel · drag to orbit
      </div>

      <div className={`drawer drawer-modern ${panel && auth.session ? 'open' : ''}`}>
        <Supervisor engine={engine} initialTab={supTab} onClose={() => setPanel(false)} onLock={() => setPanel(false)} />
      </div>

      <AuthGateModal
        open={pendingAction !== null}
        reason={authReason}
        onCancel={() => setPendingAction(null)}
        onSuccess={onAuthSuccess}
      />
    </div>
  );
}
