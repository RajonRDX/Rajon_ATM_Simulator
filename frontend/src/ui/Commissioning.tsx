// Commissioning.tsx - [atm_commissioning_v4] Supervisor "2. Commissioning" wizard and "3. Manual" viewer.
//   TEST        : connect -> load Host-tagged keys (no ceremony) -> Host acceptance -> in service
//   PRODUCTION  : connect -> zeroize -> custodian components + KCV -> TMK -> Host KCV proof
//                 -> TPK/TAK under TMK -> Host acceptance -> in service
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { AtmEngine } from '../atm/engine';
import { useAtm } from '../scene/hooks';
import { isHex, kcv } from '../atm/crypto';
import {
  buildManual,
  cleanHex,
  loadCommMode,
  manualToHtml,
  manualToMarkdown,
  saveCommMode,
  type ChecklistItem,
  type CommMode,
  type HostProfile,
  type Manual,
  type VerifyRow
} from '../atm/commissioning';

type StepState = 'todo' | 'done' | 'fail' | 'locked' | 'busy';
interface StepOut {
  ok: boolean;
  message: string;
  rows?: VerifyRow[];
}
interface Cust {
  name: string;
  hex: string;
  kcvTyped: string;
  accepted: boolean;
  kcv: string;
}

const blankCust = (n: number): Cust[] => Array.from({ length: n }, () => ({ name: '', hex: '', kcvTyped: '', accepted: false, kcv: '' }));

function Step({ n, title, desc, state, children }: { n: string; title: string; desc?: string; state: StepState; children?: ReactNode }) {
  const icon = state === 'done' ? '✔' : state === 'fail' ? '✖' : state === 'locked' ? '🔒' : state === 'busy' ? '…' : n;
  return (
    <div className={`sv4-step ${state}`}>
      <div className="sv4-step-no">{icon}</div>
      <div className="sv4-step-body">
        <div className="sv4-step-title">{title}</div>
        {desc && <div className="sv4-step-desc">{desc}</div>}
        {children}
      </div>
    </div>
  );
}

function Result({ r }: { r?: StepOut }) {
  if (!r) return null;
  return (
    <div className={`sv4-result ${r.ok ? 'ok' : 'bad'}`}>
      <div>{r.message}</div>
      {r.rows && r.rows.length > 0 && (
        <table className="sv4-rows">
          <thead>
            <tr>
              <th>Key</th>
              <th>Host tag</th>
              <th>Host KCV</th>
              <th>ATM KCV</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {r.rows.map((x) => (
              <tr key={x.role}>
                <td>{x.role}</td>
                <td>{x.key_identifier || '-'}</td>
                <td>{x.host_kcv || '-'}</td>
                <td>{x.atm_kcv || '-'}</td>
                <td className={x.match ? 'okc' : x.atm_kcv ? 'badc' : ''}>{x.match ? 'MATCH' : x.atm_kcv ? 'DIFFERENT' : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function ChecklistView({ items }: { items: ChecklistItem[] }) {
  return (
    <div className="sv4-check">
      {items.map((c) => (
        <div key={c.id} className={`sv4-check-row ${c.status}`}>
          <span className={`sv4-badge ${c.status}`}>{c.status}</span>
          <div>
            <div>{c.title}</div>
            {c.detail && <div className="sv4-dim">{c.detail}</div>}
            {c.fix && c.status !== 'PASS' && <div className="sv4-fix">Fix on Host: {c.fix}</div>}
          </div>
        </div>
      ))}
    </div>
  );
}

export function Commissioning({
  engine,
  url,
  atmId,
  canRevealKeys,
  canToggleMode,
  showFeedback,
  onGoLive
}: {
  engine: AtmEngine;
  url: string;
  atmId: string;
  canRevealKeys: boolean;
  canToggleMode: boolean;
  showFeedback: (ok: boolean, text: string) => void;
  onGoLive?: () => void;
}) {
  const st = useAtm(engine);
  const [mode, setModeState] = useState<CommMode>(loadCommMode());
  const [profile, setProfile] = useState<HostProfile | null>(null);
  const [busy, setBusy] = useState('');
  const [out, setOut] = useState<Record<string, StepOut>>({});
  const [force, setForce] = useState(false);
  const [numComps, setNumComps] = useState<2 | 3>(3);
  const [cust, setCust] = useState<Cust[]>(blankCust(3));
  const [finalKcv, setFinalKcv] = useState('');
  const [showHex, setShowHex] = useState(false);
  const [tpkManual, setTpkManual] = useState('00112233445566778899AABBCCDDEEFF');

  const setMode = (m: CommMode) => {
    setModeState(m);
    saveCommMode(m);
    setOut({});
  };

  const put = (key: string, r: StepOut) => setOut((o) => ({ ...o, [key]: r }));

  const run = async (key: string, fn: () => Promise<StepOut>): Promise<StepOut> => {
    setBusy(key);
    try {
      const r = await fn();
      put(key, r);
      showFeedback(r.ok, r.message);
      return r;
    } finally {
      setBusy('');
    }
  };

  const bound = st.hostMode === 'HTTP' && st.hostOnline && profile !== null && profile.atm_id === st.atmId;
  const blocked = profile !== null && profile.fail_count > 0 && !force;
  const keysOk = st.keys.TPK.valid && st.keys.TAK.valid;
  const tmkFromCeremony = st.keys.TMK.valid && st.keys.TMK.method.startsWith('SUPERVISOR');
  const allAccepted = cust.slice(0, numComps).every((c) => c.accepted);
  const hostState = profile?.commissioning?.state ?? '';

  // ----- shared actions ---------------------------------------------------------------------
  const connect = () =>
    run('connect', async () => {
      const r = await engine.commBind(atmId, url);
      setProfile(r.profile ?? null);
      return { ok: r.ok, message: r.message };
    });

  const refreshProfile = async () => {
    const r = await engine.commProfile(atmId, url);
    if (r.profile) setProfile(r.profile);
  };

  // ----- TEST -------------------------------------------------------------------------------
  const loadTest = () =>
    run('t2', async () => {
      const r = await engine.commLoadTestKeys();
      void refreshProfile();
      return r;
    });

  const syncWallet = () =>
    run('t3', async () => {
      const r = await engine.syncFromHost(atmId, url);
      return { ok: r.ok, message: r.message };
    });

  const oneClickTest = () =>
    run('tall', async () => {
      const b = await engine.commBind(atmId, url);
      setProfile(b.profile ?? null);
      put('connect', { ok: b.ok, message: b.message });
      if (!b.ok) return { ok: false, message: `Stopped at step 1: ${b.message}` };
      const k = await engine.commLoadTestKeys();
      put('t2', k);
      if (!k.ok) return { ok: false, message: `Stopped at step 2: ${k.message}` };
      const s = await engine.syncFromHost(atmId, url);
      put('t3', { ok: s.ok, message: s.message });
      if (!s.ok) return { ok: false, message: `Keys are loaded, but wallet / cassette sync failed: ${s.message}` };
      const g = engine.setMode('IN_SERVICE');
      void refreshProfile();
      return { ok: g, message: g ? 'ATM is IN SERVICE using the Host-tagged keys (TEST mode).' : 'Keys loaded but the ATM could not go in service.' };
    });

  // ----- PRODUCTION -------------------------------------------------------------------------
  const zeroize = () =>
    run('p2', async () => {
      const r = await engine.commZeroize();
      setCust(blankCust(numComps));
      setFinalKcv('');
      setOut((o) => {
        const n = { ...o };
        delete n.p5;
        delete n.p6;
        delete n.p7;
        return n;
      });
      void refreshProfile();
      return r;
    });

  const setCustField = (i: number, patch: Partial<Cust>) =>
    setCust((arr) => arr.map((c, k) => (k === i ? { ...c, ...patch, accepted: patch.accepted ?? false } : c)));

  const acceptComponent = (i: number) => {
    const c = cust[i];
    const clean = cleanHex(c.hex);
    const typed = cleanHex(c.kcvTyped).slice(0, 6);
    if (!c.name.trim()) {
      showFeedback(false, `Custodian ${i + 1}: enter the custodian's name (dual-control record).`);
      return;
    }
    if (!isHex(clean, 32)) {
      showFeedback(false, `Custodian ${i + 1}: the component must be exactly 32 hex characters (${clean.length} entered).`);
      return;
    }
    if (typed.length !== 6) {
      showFeedback(false, `Custodian ${i + 1}: type the 6-hex KCV printed on your mailer.`);
      return;
    }
    const calc = kcv(clean);
    if (calc !== typed) {
      engine.log('ERR', `CUSTODIAN ${i + 1} (${c.name.trim()}) COMPONENT REJECTED: COMPUTED KCV ${calc} != MAILER KCV ${typed}`);
      showFeedback(false, `Custodian ${i + 1}: computed KCV ${calc} does not match the mailer KCV ${typed}. Re-check the component.`);
      return;
    }
    engine.log('INFO', `CUSTODIAN ${i + 1} (${c.name.trim().toUpperCase()}) COMPONENT ACCEPTED - KCV ${calc}`);
    setCust((arr) => arr.map((x, k) => (k === i ? { ...x, accepted: true, kcv: calc } : x)));
    showFeedback(true, `Custodian ${i + 1} (${c.name.trim()}): component accepted, KCV ${calc}.`);
  };

  const combine = () =>
    run('p4', async () => {
      const exp = cleanHex(finalKcv).slice(0, 6);
      if (exp.length !== 6) return { ok: false, message: 'Type the FINAL TMK KCV printed on the mailer (6 hex).' };
      const r = engine.loadTmkComponents(cust[0].hex, cust[1].hex, numComps === 3 ? cust[2].hex : undefined, exp);
      if (r.ok) {
        setCust(blankCust(numComps)); // wipe components from the UI
        return { ok: true, message: `TMK loaded into the EPP from ${numComps} components - final KCV ${r.kcv} matches the mailer. Components wiped from the screen.` };
      }
      return { ok: false, message: r.message };
    });

  const verifyTmk = () =>
    run('p5', async () => {
      const r = await engine.commVerifyTmk();
      void refreshProfile();
      return r;
    });

  const downloadKeys = () =>
    run('p6', async () => {
      const r = await engine.commDownloadKeys();
      void refreshProfile();
      return r;
    });

  const acceptHost = () =>
    run('p7', async () => {
      const r = await engine.commVerifyAll('PRODUCTION');
      void refreshProfile();
      return r;
    });

  const goLive = () => {
    const ok = engine.setMode('IN_SERVICE');
    showFeedback(ok, ok ? 'ATM is now IN SERVICE.' : 'Cannot go in service: TPK and TAK must be loaded and valid.');
    if (ok) onGoLive?.();
  };

  const stOf = (key: string, done: boolean, locked: boolean): StepState => {
    if (busy === key) return 'busy';
    if (done) return 'done';
    if (out[key] && !out[key].ok) return 'fail';
    return locked ? 'locked' : 'todo';
  };
  const dis = busy !== '';

  return (
    <div className="pane sv4">
      {/* ===== mode switch ===== */}
      <div className="sv4-modes">
        <button className={`sv4-mode ${mode === 'TEST' ? 'on test' : ''}`} onClick={() => setMode('TEST')}>
          <b>🧪 TEST</b>
          <span>Skip the ceremony - load the keys tagged on the Host (lab only)</span>
        </button>
        <button className={`sv4-mode ${mode === 'PRODUCTION' ? 'on prod' : ''}`} onClick={() => setMode('PRODUCTION')}>
          <b>🏦 PRODUCTION</b>
          <span>Full ceremony - components + KCV, TMK proof, working keys under TMK</span>
        </button>
      </div>

      {/* ===== host link ===== */}
      <div className="sv4-card">
        <div className="row">
          <b>Host link</b>
          <span className={`pill ${bound ? 'OK' : 'LOW'}`}>{bound ? `BOUND · ${profile?.atm_id}` : 'NOT CONNECTED'}</span>
        </div>
        <div className="mono dim">
          {url || '(no URL)'} · ATM {atmId || '-'} · Host state: {hostState || 'unknown'}
          {profile ? ` · HSM ${profile.hsm_mode}` : ''}
        </div>
        <div className="btns">
          <button className="btn sm" disabled={dis} onClick={() => void connect()}>
            {busy === 'connect' ? 'Connecting…' : '1 · Connect & read Host profile'}
          </button>
          {mode === 'TEST' && (
            <button className="btn sm sv4-go" disabled={dis} onClick={() => void oneClickTest()}>
              {busy === 'tall' ? 'Working…' : '⚡ One-click TEST setup'}
            </button>
          )}
        </div>
        <Result r={out.connect} />
        {mode === 'TEST' && <Result r={out.tall} />}
      </div>

      {profile && (
        <details className="sv4-card" open={profile.fail_count > 0}>
          <summary>
            <b>Host-side checklist (what must be tagged on the Host)</b>{' '}
            <span className={`pill ${profile.fail_count === 0 ? 'OK' : 'EMPTY'}`}>{profile.fail_count === 0 ? 'READY' : `${profile.fail_count} FAIL`}</span>
          </summary>
          <div className="sv4-tags">
            {(['TMK', 'TPK', 'TAK', 'TEK'] as const).map((r) => {
              const k = profile.keys[r];
              return (
                <div key={r} className="sv4-tag">
                  <b>{r}</b>
                  <span className="mono">{k?.key_identifier || '— not tagged —'}</span>
                  <span className="mono dim">{k?.kcv ? `KCV ${k.kcv}` : ''}</span>
                </div>
              );
            })}
          </div>
          <ChecklistView items={profile.checklist} />
        </details>
      )}

      {/* ======================== TEST FLOW ======================== */}
      {mode === 'TEST' && (
        <div className="sv4-steps">
          <Step n="2" title="Load the keys tagged on the Host" desc="The Host releases the clear TMK / TPK / TAK of this ATM's tags. The ATM recomputes every KCV and the Host confirms - nothing is marked valid on trust." state={stOf('t2', keysOk && st.keys.TPK.method.startsWith('TEST'), !bound)}>
            <div className="btns">
              <button className="btn sm" disabled={dis || !bound} onClick={() => void loadTest()}>
                {busy === 't2' ? 'Loading…' : 'Load Host-tagged keys'}
              </button>
            </div>
            <Result r={out.t2} />
          </Step>
          <Step n="3" title="Sync cassettes & wallet cards" desc="Pulls cassette counts and the active Host cards into the 3D ATM wallet." state={stOf('t3', Boolean(out.t3?.ok), !keysOk)}>
            <div className="btns">
              <button className="btn sm ghost" disabled={dis || !keysOk} onClick={() => void syncWallet()}>
                {busy === 't3' ? 'Syncing…' : 'Sync from Host'}
              </button>
            </div>
            <Result r={out.t3} />
          </Step>
          <Step n="4" title="Go In-Service" state={stOf('t4', st.mode === 'IN_SERVICE', !keysOk)}>
            {canToggleMode && (
              <div className="btns">
                <button className="btn sm sv4-go" disabled={dis || !keysOk} onClick={goLive}>
                  Put ATM In-Service
                </button>
              </div>
            )}
          </Step>
        </div>
      )}

      {/* ======================== PRODUCTION FLOW ======================== */}
      {mode === 'PRODUCTION' && (
        <div className="sv4-steps">
          {blocked && (
            <div className="sv4-result bad">
              The Host checklist has {profile?.fail_count} FAIL item(s) - the Host is not ready to commission this ATM. Fix them on the Host (see "Fix on Host" above).
              <label className="sv4-inline">
                <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Engineering override: continue anyway (not recommended)
              </label>
            </div>
          )}
          <Step n="2" title="Zeroize EPP keys" desc="Erases TMK/TPK/TAK/TEK on the terminal and marks the Host terminal NOT_COMMISSIONED. Use on new, relocated or suspect terminals." state={stOf('p2', st.keys.TMK.method === 'ZEROIZED', !bound || blocked)}>
            <div className="btns">
              <button className="btn sm warn" disabled={dis || !bound || blocked} onClick={() => void zeroize()}>
                {busy === 'p2' ? 'Erasing…' : 'Zeroize EPP'}
              </button>
            </div>
            <Result r={out.p2} />
          </Step>

          <Step n="3" title="Custodians enter their key components" desc="Each custodian, one at a time and alone: name, 32-hex component (masked), and the 6-hex KCV from their own mailer. A component is accepted only if the KCV matches." state={stOf('p3', allAccepted || tmkFromCeremony, !bound || blocked)}>
            <div className="btns">
              <button className={`btn sm ${numComps === 3 ? '' : 'ghost'}`} disabled={dis || tmkFromCeremony} onClick={() => { setNumComps(3); setCust(blankCust(3)); }}>
                3 custodians
              </button>
              <button className={`btn sm ${numComps === 2 ? '' : 'ghost'}`} disabled={dis || tmkFromCeremony} onClick={() => { setNumComps(2); setCust(blankCust(2)); }}>
                2 custodians
              </button>
              {canRevealKeys && (
                <label className="sv4-inline">
                  <input type="checkbox" checked={showHex} onChange={(e) => setShowHex(e.target.checked)} /> show hex while typing
                </label>
              )}
            </div>
            {cust.slice(0, numComps).map((c, i) => (
              <div key={i} className={`sv4-cust ${c.accepted ? 'ok' : ''}`}>
                <div className="row">
                  <b>Custodian {i + 1}</b>
                  <span className={`pill ${c.accepted ? 'OK' : 'EMPTY'}`}>{c.accepted ? `ACCEPTED · KCV ${c.kcv}` : 'WAITING'}</span>
                </div>
                <div className="sv4-cust-grid">
                  <input placeholder="Custodian name" value={c.name} disabled={c.accepted || tmkFromCeremony} onChange={(e) => setCustField(i, { name: e.target.value })} />
                  <input
                    type={showHex ? 'text' : 'password'}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Component (32 hex)"
                    value={c.hex}
                    disabled={c.accepted || tmkFromCeremony}
                    onChange={(e) => setCustField(i, { hex: e.target.value })}
                  />
                  <input placeholder="Mailer KCV (6 hex)" value={c.kcvTyped} disabled={c.accepted || tmkFromCeremony} onChange={(e) => setCustField(i, { kcvTyped: e.target.value.toUpperCase() })} />
                  <button className="btn sm" disabled={dis || c.accepted || tmkFromCeremony || !bound || blocked} onClick={() => acceptComponent(i)}>
                    Accept
                  </button>
                </div>
              </div>
            ))}
          </Step>

          <Step n="4" title="Combine components & load the TMK" desc="Type the FINAL TMK KCV from the mailer. The components are XORed (odd parity), the KCV must match, then the components are wiped from the screen." state={stOf('p4', tmkFromCeremony, !allAccepted && !tmkFromCeremony)}>
            <div className="sv4-cust-grid one">
              <input placeholder="Final TMK KCV from mailer (6 hex)" value={finalKcv} disabled={tmkFromCeremony} onChange={(e) => setFinalKcv(e.target.value.toUpperCase())} />
              <button className="btn sm" disabled={dis || !allAccepted || tmkFromCeremony} onClick={() => void combine()}>
                {busy === 'p4' ? 'Loading…' : 'Combine & load TMK'}
              </button>
            </div>
            <Result r={out.p4} />
          </Step>

          <Step n="5" title="Host confirms the TMK (KCV only)" desc="The ATM sends only the TMK's KCV. The Host answers match / mismatch. The TMK itself never leaves the ATM." state={stOf('p5', Boolean(out.p5?.ok), !tmkFromCeremony)}>
            <div className="btns">
              <button className="btn sm" disabled={dis || !tmkFromCeremony} onClick={() => void verifyTmk()}>
                {busy === 'p5' ? 'Checking…' : 'Verify TMK with Host'}
              </button>
            </div>
            <Result r={out.p5} />
          </Step>

          <Step n="6" title="Download working keys (TPK + TAK under TMK)" desc="The Host sends the keys encrypted under the TMK, only after the proof in step 5. The EPP decrypts them and checks every KCV." state={stOf('p6', Boolean(out.p6?.ok) && keysOk, !out.p5?.ok)}>
            <div className="btns">
              <button className="btn sm" disabled={dis || !out.p5?.ok} onClick={() => void downloadKeys()}>
                {busy === 'p6' ? 'Downloading…' : 'Host: send working keys'}
              </button>
            </div>
            <Result r={out.p6} />
          </Step>

          <Step n="7" title="Host acceptance" desc="The ATM reports the KCVs of TMK / TPK / TAK; the Host compares each with its tagged key and records COMMISSIONED." state={stOf('p7', Boolean(out.p7?.ok), !(out.p6?.ok && keysOk))}>
            <div className="btns">
              <button className="btn sm" disabled={dis || !(out.p6?.ok && keysOk)} onClick={() => void acceptHost()}>
                {busy === 'p7' ? 'Checking…' : 'Run Host acceptance'}
              </button>
            </div>
            <Result r={out.p7} />
          </Step>

          <Step n="8" title="Go In-Service" desc="Then run the acceptance transactions listed in the Manual tab." state={stOf('p8', st.mode === 'IN_SERVICE', !out.p7?.ok)}>
            {canToggleMode && (
              <div className="btns">
                <button className="btn sm sv4-go" disabled={dis || !out.p7?.ok} onClick={goLive}>
                  Put ATM In-Service
                </button>
              </div>
            )}
          </Step>
        </div>
      )}

      {/* ===== key store ===== */}
      <div className="sv4-card">
        <div className="row">
          <b>EPP key store</b>
          <span className={`pill ${st.tek ? 'OK' : 'LOW'}`}>{st.tek ? `TEK ${st.tek.kcv}` : 'TEK not used'}</span>
        </div>
        {(['TMK', 'TPK', 'TAK'] as const).map((k) => {
          const e = st.keys[k];
          return (
            <div key={k} className="sv4-key">
              <div className="row">
                <b>{k}</b>
                <span className={`pill ${e.valid ? 'OK' : 'EMPTY'}`}>{e.valid ? `VALID · KCV ${e.kcv}` : 'NOT LOADED'}</span>
              </div>
              <div className="mono dim">
                {e.method} · {e.updated.slice(11)}
              </div>
              <div className="mono dim">{canRevealKeys ? e.clear : '•••••••••••••••••••••••••••••••• (KEY_REVEAL required)'}</div>
            </div>
          );
        })}
      </div>

      {/* ===== advanced ===== */}
      <details className="sv4-card">
        <summary>
          <b>Advanced / chaos tools</b>
        </summary>
        <label>
          Force a mismatched TPK on the terminal only (next PIN check fails with RC 55)
          <input value={tpkManual} onChange={(e) => setTpkManual(e.target.value)} />
        </label>
        <div className="btns">
          <button
            className="btn sm warn"
            onClick={() => {
              const err = engine.loadTpkClearOnTerminal(tpkManual);
              showFeedback(!err, err ?? 'Mismatched TPK loaded on the terminal only - the next PIN check will fail with RC 55.');
            }}
          >
            Load mismatched TPK
          </button>
          <button
            className="btn sm ghost"
            onClick={() => {
              engine.resetKeysToDefault();
              showFeedback(true, 'Keys reset to factory defaults (lab constants).');
            }}
          >
            Reset keys to factory defaults
          </button>
          {mode === 'TEST' && (
            <button
              className="btn sm ghost"
              title="Lab only reverse ceremony: sends the ATM's clear TMK to the Host"
              onClick={async () => {
                const r = await engine.syncHostTmk();
                showFeedback(r.ok, r.message);
              }}
            >
              Lab: push ATM TMK → Host
            </button>
          )}
        </div>
      </details>
    </div>
  );
}

// =============================================================================================
// MANUAL TAB
// =============================================================================================
export function CommissioningManual({ engine, url, atmId }: { engine: AtmEngine; url: string; atmId: string }) {
  const st = useAtm(engine);
  const [mode, setMode] = useState<CommMode>(loadCommMode());
  const [manual, setManual] = useState<Manual | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const generate = async (m: CommMode) => {
    setBusy(true);
    setMode(m);
    const pr = await engine.commProfile(atmId || st.atmId, url || st.hostUrl);
    setManual(
      buildManual(m, {
        atmId: pr.profile?.atm_id || atmId || st.atmId,
        luno: pr.profile?.luno || st.luno,
        bankName: pr.profile?.institution_name || st.bankName,
        hostUrl: url || st.hostUrl,
        profile: pr.profile ?? null
      })
    );
    setNote(pr.ok ? 'Generated with live Host data for this terminal.' : `Host not reachable (${pr.message}) - generated with placeholders.`);
    setBusy(false);
  };

  const copy = () => {
    if (!manual) return;
    void navigator.clipboard?.writeText(manualToMarkdown(manual));
    setNote('Manual copied to the clipboard (Markdown).');
  };

  const download = () => {
    if (!manual) return;
    const blob = new Blob([manualToMarkdown(manual)], { type: 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${manual.mode.toLowerCase()}-commissioning-${(atmId || st.atmId).toLowerCase()}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const print = () => {
    if (!manual) return;
    const w = window.open('', '_blank');
    if (!w) {
      setNote('Pop-up blocked - allow pop-ups to print, or use Download.');
      return;
    }
    w.document.write(manualToHtml(manual));
    w.document.close();
    w.focus();
    w.print();
  };

  return (
    <div className="pane sv4">
      <div className="sv4-card">
        <b>Commissioning manuals</b>
        <div className="sv4-dim">
          Click a button to generate the step-by-step procedure for this ATM - what to tag on the Host, how to load the keys, how to verify, how to go live.
          With the Host reachable it is filled with the real key ids and KCVs.
        </div>
        <div className="btns">
          <button className={`btn sm ${mode === 'TEST' && manual ? '' : 'ghost'}`} disabled={busy} onClick={() => void generate('TEST')}>
            🧪 Generate TEST manual
          </button>
          <button className={`btn sm ${mode === 'PRODUCTION' && manual ? '' : 'ghost'}`} disabled={busy} onClick={() => void generate('PRODUCTION')}>
            🏦 Generate PRODUCTION manual
          </button>
        </div>
        {note && <div className="sv4-dim">{note}</div>}
        {manual && (
          <div className="btns">
            <button className="btn sm ghost" onClick={copy}>Copy (Markdown)</button>
            <button className="btn sm ghost" onClick={download}>Download .md</button>
            <button className="btn sm ghost" onClick={print}>Print / Save as PDF</button>
          </div>
        )}
      </div>
      {manual && (
        <div className="sv4-manual">
          <h3>{manual.title}</h3>
          <div className="sv4-dim">{manual.subtitle}</div>
          {manual.sections.map((s) => {
            let counter = 0;
            return (
              <div key={s.title} className="sv4-man-sec">
                <h4>{s.title}</h4>
                {s.steps.map((t, i) => {
                  const sub = t.startsWith('   ');
                  if (!sub) counter += 1;
                  return sub ? (
                    <div key={i} className="sv4-man-sub mono">{t.trim()}</div>
                  ) : (
                    <div key={i} className="sv4-man-step"><span>{counter}</span><div>{t}</div></div>
                  );
                })}
                {s.note && <div className="sv4-man-note">{s.note}</div>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

