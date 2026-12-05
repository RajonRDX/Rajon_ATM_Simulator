import { useMemo, useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import { useAtm } from '../scene/hooks';
import { useAuth } from '../atm/auth';
import { TAG_NAMES, decodeCvm, decodeIadSafe, parseTlvSafe } from '../atm/emvview';
import { maskPan } from '../atm/util';

type Tab = 'pipeline' | 'apdu' | 'data' | 'crypto' | 'tools';

const ST: Record<string, { c: string; t: string }> = {
  IDLE: { c: '#64748b', t: 'NO CARD' },
  READING: { c: '#f59e0b', t: 'READING CHIP' },
  OK: { c: '#10b981', t: 'CHIP OK' },
  FALLBACK: { c: '#f97316', t: 'FALLBACK' },
  ERROR: { c: '#ef4444', t: 'CHIP ERROR' }
};

function explainSw(sw?: string): string {
  if (!sw) return '';
  if (sw === '9000') return 'Normal Processing (OK)';
  if (sw.startsWith('63C')) return `Wrong PIN — ${parseInt(sw.slice(3), 16)} tries left`;
  if (sw === '6983') return 'Authentication Method Blocked';
  if (sw === '6985') return 'Conditions of Use Not Satisfied';
  if (sw === '6A81') return 'Card Blocked / Function Not Supported';
  if (sw === '6A82') return 'File / Application Not Found';
  if (sw === '6A83') return 'Record Not Found';
  if (sw === '6A88') return 'Referenced Data Not Found';
  if (sw === '6283') return 'Selected Application Blocked';
  return `Status Word ${sw}`;
}

function Row({ k, v, mono = true, ok }: { k: string; v: React.ReactNode; mono?: boolean; ok?: boolean }) {
  return (
    <div className="pro-kv-row">
      <span style={{ color: '#7f93ab' }}>{k}</span>
      <span
        style={{
          fontFamily: mono ? 'Consolas, monospace' : undefined,
          color: ok === undefined ? '#d6e6f7' : ok ? '#4cd98a' : '#ff7b72',
          wordBreak: 'break-all'
        }}
      >
        {v}
      </span>
    </div>
  );
}

export function ChipPanel({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('pipeline');
  const [reveal, setReveal] = useState(false);
  const [tagFilter, setTagFilter] = useState('');
  const [pan, setPan] = useState('');
  const [pin, setPin] = useState('');
  const [out, setOut] = useState('');

  const c = st.chip;
  const s = ST[c.reader] ?? ST.IDLE;
  const chipCards = st.wallet.filter((w) => w.chip);
  const sel = pan || chipCards[0]?.pan || '';
  const canRevealKeys = Boolean(auth.session?.perms.includes('KEY_REVEAL'));

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setOut(`Copied ${label} (${text.length} chars)`);
    } catch {
      setOut(`Copy failed for ${label}`);
    }
  };

  const exportEmvJson = () => {
    const blob = new Blob([JSON.stringify({ atmId: st.atmId, chip: c, legacyEmv: st.emv }, null, 2)], {
      type: 'application/json'
    });
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    a.download = `emv-trace-${st.atmId}-atc${c.atc}.json`;
    a.click();
    URL.revokeObjectURL(u);
    setOut(`Exported EMV session JSON (ATC ${c.atc})`);
  };

  // Visual EMV 9-stage pipeline derived from recorded steps & state
  const stages = useMemo(() => {
    const hasStep = (kw: string) => c.steps.find((x) => x.title.toLowerCase().includes(kw));
    const sAtr = c.apdu.some((a) => a.label.toLowerCase().includes('atr'));
    const sSel = hasStep('select application');
    const sGpo = hasStep('processing options');
    const sRec = hasStep('read application');
    const sCvm = hasStep('cardholder verification');
    const sTaa = hasStep('action analysis');
    const sAc1 = hasStep('first generate ac');
    const sArpc = hasStep('issuer authentication');
    const sAc2 = hasStep('second generate ac');
    const stOf = (step?: { ok: boolean } | null, doneBool?: boolean): 'OK' | 'BAD' | 'WAIT' =>
      step ? (step.ok ? 'OK' : 'BAD') : doneBool ? 'OK' : 'WAIT';
    return [
      { id: 'ATR', label: 'ATR', state: stOf(null, sAtr) },
      { id: 'AID', label: 'SELECT', state: stOf(sSel) },
      { id: 'GPO', label: 'GPO', state: stOf(sGpo) },
      { id: 'REC', label: 'RECORDS', state: stOf(sRec) },
      { id: 'CVM', label: 'CVM', state: stOf(sCvm) },
      { id: 'TAA', label: 'TAA', state: stOf(sTaa) },
      { id: 'AC1', label: 'ARQC', state: stOf(sAc1) },
      { id: 'ARPC', label: 'ARPC', state: stOf(sArpc) },
      { id: 'AC2', label: c.secondAc || '2nd AC', state: stOf(sAc2) }
    ];
  }, [c.apdu, c.steps, c.secondAc]);

  // Paired C-APDU / R-APDU entries
  const pairedApdus = useMemo(() => {
    const outList: { n: number; label: string; cmd: string; resp: string; sw: string }[] = [];
    for (let i = 0; i < c.apdu.length; i++) {
      const a = c.apdu[i];
      if (a.dir === 'R' && a.label.includes('ATR')) {
        outList.push({ n: a.n, label: a.label, cmd: 'RESET (ICC POWER-ON)', resp: a.hex, sw: '9000' });
      } else if (a.dir === 'C') {
        const r = c.apdu[i + 1]?.dir === 'R' ? c.apdu[i + 1] : null;
        outList.push({ n: a.n, label: a.label, cmd: a.hex, resp: r ? r.hex : '', sw: r?.sw || '9000' });
      }
    }
    return outList;
  }, [c.apdu]);

  const filteredTags = useMemo(() => {
    const q = tagFilter.trim().toLowerCase();
    return Object.entries(c.tags).filter(([k, v]) => {
      if (!q) return true;
      return k.toLowerCase().includes(q) || (TAG_NAMES[k] || '').toLowerCase().includes(q) || v.toLowerCase().includes(q);
    });
  }, [c.tags, tagFilter]);

  const tabs: [Tab, string][] = [
    ['pipeline', 'Pipeline'],
    ['apdu', `APDU (${pairedApdus.length})`],
    ['data', `DE 55 (${Object.keys(c.tags).length})`],
    ['crypto', 'Bitmasks & Crypto'],
    ['tools', 'Tools']
  ];

  return (
    <div className="mq-dock-emv"> {/* [atm_modern_touch_v2] repositioned above Netlify badge */}
      {open && (
        <div className="pro-float-panel" style={{ width: 540 }}>
          {/* Header */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
            <div className="pro-badge-box emv">
              <div className="cchip" style={{ width: 32, height: 22 }} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>EMV 4.4 CCD Inspector</span>
                <span className="pill" style={{ background: s.c + '28', color: s.c, border: `1px solid ${s.c}66` }}>
                  {s.t}
                </span>
              </div>
              <div style={{ color: '#8ea3bb', fontSize: 11 }}>
                {c.card
                  ? `${c.card.label} · ${maskPan(c.card.pan)} · ATC ${c.atc} · Entry ${c.entryMode || '-'}`
                  : 'Insert a chip card to trace contact EMV 4.4 CCD CV5'}
              </div>
            </div>
            <button className="btn sm ghost" onClick={exportEmvJson} title="Export EMV session JSON">
              ⬇ JSON
            </button>
            <button className="btn sm ghost" onClick={() => setOpen(false)}>
              ✕
            </button>
          </div>

          {/* 9-Stage Visual EMV Pipeline */}
          <div className="emv-stepper">
            {stages.map((stItem) => (
              <div key={stItem.id} className={`emv-step ${stItem.state}`}>
                <span className="emv-step-dot" />
                <span>{stItem.label}</span>
              </div>
            ))}
          </div>

          {/* Sub-tabs */}
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
            {tabs.map(([k, l]) => (
              <button
                key={k}
                className={`btn sm ${tab === k ? '' : 'ghost'}`}
                style={{ padding: '4px 8px', fontSize: 10.5 }}
                onClick={() => setTab(k)}
              >
                {l}
              </button>
            ))}
          </div>

          {out && (
            <div style={{ marginBottom: 6, padding: '5px 8px', borderRadius: 6, background: '#0f3a28', color: '#7bf0b4', fontSize: 11 }}>
              {out}
            </div>
          )}

          {/* TAB: PIPELINE / FLOW */}
          {tab === 'pipeline' && (
            <div className="pro-detail-box" style={{ maxHeight: 360 }}>
              {c.steps.length === 0 ? (
                <div style={{ color: '#64748b', padding: 14, textAlign: 'center' }}>
                  Waiting for card insertion. Every APDU, TVR/TSI flag, ARQC, ARPC, and 2nd GENERATE AC decision will appear here live.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {c.steps.map((x) => (
                    <div
                      key={x.n}
                      style={{
                        display: 'flex',
                        gap: 8,
                        padding: '6px 8px',
                        borderRadius: 8,
                        background: x.ok ? 'rgba(16,185,129,0.06)' : 'rgba(239,68,68,0.08)',
                        border: `1px solid ${x.ok ? '#134e4a' : '#7f1d1d'}`
                      }}
                    >
                      <span
                        style={{
                          minWidth: 22,
                          height: 22,
                          borderRadius: '50%',
                          background: x.ok ? '#10b981' : '#ef4444',
                          color: '#041410',
                          fontWeight: 800,
                          fontSize: 10,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center'
                        }}
                      >
                        {x.n}
                      </span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 700, color: x.ok ? '#e2e8f0' : '#fca5a5', fontSize: 11.5 }}>{x.title}</div>
                        <div style={{ color: '#94a3b8', fontSize: 10.5, wordBreak: 'break-word' }}>{x.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB: PAIRED APDU TRACE */}
          {tab === 'apdu' && (
            <div className="pro-detail-box" style={{ maxHeight: 360 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ color: '#93c5fd', fontSize: 11, fontWeight: 700 }}>ISO 7816-4 Command / Response Pairs</span>
                <button
                  className="btn sm ghost"
                  style={{ padding: '3px 7px', fontSize: 10 }}
                  onClick={() =>
                    copyText(
                      'APDU trace',
                      pairedApdus.map((a) => `#${a.n} ${a.label}\n  C: ${a.cmd}\n  R: ${a.resp} (SW ${a.sw})`).join('\n')
                    )
                  }
                >
                  Copy APDU Log
                </button>
              </div>
              {pairedApdus.length === 0 && <div style={{ color: '#64748b', padding: 12 }}>No APDUs exchanged yet.</div>}
              {pairedApdus.map((a, idx) => (
                <div
                  key={`${a.n}-${idx}`}
                  style={{
                    background: '#050b14',
                    border: '1px solid #1b2d45',
                    borderRadius: 7,
                    padding: '6px 8px',
                    marginBottom: 6
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <b style={{ color: '#e2e8f0', fontSize: 11 }}>
                      #{a.n} {a.label}
                    </b>
                    <span
                      className={`pill ${a.sw === '9000' ? 'OK' : 'EMPTY'}`}
                      title={explainSw(a.sw)}
                      style={{ fontSize: 9.5 }}
                    >
                      SW {a.sw} · {explainSw(a.sw)}
                    </span>
                  </div>
                  <div className="mono" style={{ color: '#7dd3fc', fontSize: 10, marginTop: 4 }}>
                    C-APDU: {a.cmd}
                  </div>
                  {a.resp && (
                    <div className="mono" style={{ color: '#7bf0b4', fontSize: 10, marginTop: 2 }}>
                      R-APDU: {a.resp}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* TAB: SEARCHABLE DE 55 & CARD DATA */}
          {tab === 'data' && (
            <div className="pro-detail-box" style={{ maxHeight: 360 }}>
              <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                <input
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                  placeholder="Filter tag (e.g. 9F26, 9F10, 57, CVM)…"
                  style={{ flex: 1, padding: '5px 8px', fontSize: 11 }}
                />
                <button
                  className="btn sm ghost"
                  style={{ padding: '4px 8px', fontSize: 10 }}
                  onClick={() =>
                    copyText(
                      'EMV tags',
                      Object.entries(c.tags)
                        .map(([k, v]) => `${k} (${TAG_NAMES[k] ?? ''}): ${v}`)
                        .join('\n')
                    )
                  }
                >
                  Copy Tags
                </button>
              </div>
              {filteredTags.length === 0 ? (
                <div style={{ color: '#64748b', padding: 12 }}>No EMV tags match your filter.</div>
              ) : (
                filteredTags.map(([k, v]) => (
                  <div key={k} style={{ padding: '5px 0', borderBottom: '1px solid #162436' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span>
                        <b style={{ color: '#34d399', fontFamily: 'Consolas, monospace' }}>{k}</b>{' '}
                        <span style={{ color: '#94a3b8', fontSize: 11 }}>{TAG_NAMES[k] ?? 'Proprietary Tag'}</span>
                      </span>
                      <span style={{ color: '#64748b', fontSize: 10, fontFamily: 'Consolas, monospace' }}>{v.length / 2}B</span>
                    </div>
                    <div className="mono" style={{ color: '#fde68a', fontSize: 10.5, marginTop: 2 }}>
                      {v}
                    </div>
                    {k === '8E' && <div style={{ color: '#7dd3fc', fontSize: 10, marginTop: 2 }}>{decodeCvm(v)}</div>}
                    {k === '9F10' && <div style={{ color: '#7dd3fc', fontSize: 10, marginTop: 2 }}>{decodeIadSafe(v)}</div>}
                  </div>
                ))
              )}
            </div>
          )}

          {/* TAB: BITMASKS & CRYPTO */}
          {tab === 'crypto' && (
            <div className="pro-detail-box" style={{ maxHeight: 360 }}>
              <Row k="ATC (9F36)" v={`${c.atc} (0x${c.atc.toString(16).padStart(4, '0').toUpperCase()})`} />
              <Row k="PIN Try Counter" v={c.pinTries} />
              <Row k="CVM Applied" v={c.cvm || '-'} mono={false} />
              <Row k="ARQC (9F26)" v={c.arqc || '-'} />
              <Row
                k="Host ARPC (91)"
                v={c.arpc ? `${c.arpc} (${c.arpcValid ? 'VALID' : 'INVALID'})` : 'Pending / None'}
                ok={c.arpcValid ?? undefined}
              />
              <Row k="2nd Gen AC" v={c.secondAc || '-'} ok={c.secondAc ? c.secondAc === 'TC' : undefined} />
              {c.csu && (
                <Row
                  k="CSU (91)"
                  v={`approve=${c.csu.issuerApproves} · ptc=${c.csu.pinTryCounter} · blockApp=${c.csu.applicationBlock} · blockCard=${c.csu.cardBlock}`}
                />
              )}

              {/* Bitmask Chips */}
              <div style={{ marginTop: 8 }}>
                <div style={{ fontSize: 10, color: '#93c5fd', fontWeight: 700, marginBottom: 4 }}>
                  TVR (95): <span className="mono">{c.tvrHex || '0000000000'}</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
                  {(c.tvr.length ? c.tvr : ['No TVR flags set']).map((bit, i) => (
                    <span key={i} className="pill" style={{ background: '#1e293b', color: '#fde68a', fontSize: 9.5 }}>
                      {bit}
                    </span>
                  ))}
                </div>

                <div style={{ fontSize: 10, color: '#93c5fd', fontWeight: 700, marginBottom: 4 }}>
                  TSI (9B): <span className="mono">{c.tsiHex || '0000'}</span> · AIP (82): <span className="mono">{c.tags['82'] || '-'}</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
                  {[...c.tsi, ...c.aip].map((bit, i) => (
                    <span key={i} className="pill" style={{ background: '#0c233a', color: '#7dd3fc', fontSize: 9.5 }}>
                      {bit}
                    </span>
                  ))}
                </div>
              </div>

              {/* RBAC-Gated Lab Keys */}
              <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid #1e3148' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontSize: 10.5, color: '#fbbf24', fontWeight: 700 }}>
                    Lab Cryptographic Keys (ICC MK / Session Key)
                  </span>
                  {canRevealKeys ? (
                    <button className="btn sm ghost" style={{ padding: '3px 7px', fontSize: 10 }} onClick={() => setReveal(!reveal)}>
                      {reveal ? 'Hide Keys' : 'Reveal Keys'}
                    </button>
                  ) : (
                    <span className="pill EMPTY" style={{ fontSize: 9.5 }}>
                      🔒 Login with KEY_REVEAL perm
                    </span>
                  )}
                </div>
                {canRevealKeys && reveal && (
                  <>
                    <Row k="ICC Master Key" v={c.lab.mk || '-'} />
                    <Row k="Session Key (SK)" v={c.lab.sessionKey || '-'} />
                    <Row k="AC Input Data" v={c.lab.input || '-'} />
                  </>
                )}
              </div>
            </div>
          )}

          {/* TAB: LAB TOOLS */}
          {tab === 'tools' && (
            <div className="pro-detail-box" style={{ maxHeight: 360 }}>
              <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10, cursor: 'pointer' }}>
                <input type="checkbox" checked={st.chipFail} onChange={(e) => engine.setChipFail(e.target.checked)} />
                <span>Simulate damaged chip (next card read triggers Entry Mode 80 magstripe fallback)</span>
              </label>

              <div style={{ marginBottom: 10 }}>
                <div style={{ fontSize: 11, color: '#93c5fd', fontWeight: 700, marginBottom: 4 }}>
                  Wallet Chip Card Maintenance
                </div>
                <select value={sel} onChange={(e) => setPan(e.target.value)} style={{ width: '100%', marginBottom: 6 }}>
                  {chipCards.length === 0 && <option value="">No EMV chip cards in wallet</option>}
                  {chipCards.map((w) => (
                    <option key={w.pan} value={w.pan}>
                      {maskPan(w.pan)} · {w.name} · ATC {w.chip?.state.atc}
                    </option>
                  ))}
                </select>
                <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                  <input
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Offline PIN (4 digits)"
                    style={{ flex: 1 }}
                  />
                  <button
                    className="btn sm"
                    disabled={!sel || pin.length < 4}
                    onClick={() => setOut(engine.testChipPin(sel, pin))}
                  >
                    VERIFY PIN
                  </button>
                </div>
                <div className="btns">
                  <button
                    className="btn sm ghost"
                    disabled={!sel}
                    onClick={async () => setOut(await engine.refreshWalletChip(sel))}
                  >
                    Refresh Selected Chip
                  </button>
                  <button
                    className="btn sm ghost"
                    disabled={st.wallet.length === 0}
                    onClick={async () => setOut(await engine.refreshAllWalletChips())}
                  >
                    Refresh All Wallet Chips
                  </button>
                  <button
                    className="btn sm ghost"
                    onClick={() => {
                      engine.clearChipSession();
                      setOut('Cleared live EMV session inspector.');
                    }}
                  >
                    Clear Inspector
                  </button>
                </div>
              </div>

              {c.tags['9F10'] && (
                <div style={{ fontSize: 10, color: '#94a3b8' }}>
                  Decoded TLV Preview ({parseTlvSafe(c.tags['9F10']).length ? 'Constructed' : 'CCD IAD 32B'}): {decodeIadSafe(c.tags['9F10'])}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Floating Dock Pill */}
      <button
        className="btn pro-dock-btn"
        onClick={() => setOpen(!open)}
        style={{
          background: open ? 'linear-gradient(135deg, #059669, #0284c7)' : 'linear-gradient(135deg, #0f172a, #1e293b)',
          border: `1px solid ${s.c}88`
        }}
      >
        <span className="pro-dot" style={{ background: s.c, boxShadow: `0 0 8px ${s.c}` }} />
        EMV CHIP
        <span className="pro-count" style={{ background: '#10b981', color: '#032018' }}>
          ATC {c.atc}
        </span>
      </button>
    </div>
  );
}
