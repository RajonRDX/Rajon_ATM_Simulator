import { useEffect, useMemo, useRef, useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import type { TraceRow } from '../atm/types';
import { useAtm } from '../scene/hooks';
import { TAG_NAMES, parseTlvSafe } from '../atm/emvview';

type DirFilter = 'ALL' | 'ATM→HOST' | 'HOST→ATM';
type ClsFilter = 'ALL' | '11' | '4' | '22' | '12' | '1' | '3';
type InspectView = 'DECODED' | 'RAW' | 'HEXDUMP';

interface DecodedField {
  idx: number;
  name: string;
  value: string;
  highlight?: string;
}

const ISO_RC: Record<string, string> = {
  '00': 'Approved / Completed',
  '05': 'Do Not Honor',
  '12': 'Invalid Transaction',
  '13': 'Invalid Amount / Cash Mix Unavailable',
  '14': 'Invalid Card Number',
  '30': 'Format Error',
  '51': 'Insufficient Funds',
  '54': 'Expired Card',
  '55': 'Incorrect PIN',
  '61': 'Exceeds Withdrawal Limit',
  '62': 'Restricted Card',
  '75': 'PIN Tries Exceeded',
  '91': 'Issuer / Switch Inoperative',
  '94': 'Duplicate / Replay (EMV ATC)',
  '96': 'System / MAC Security Error'
};

function parseTimestampMs(ts: string): number {
  const m = /(\d{2}):(\d{2}):(\d{2})/.exec(ts);
  if (!m) return 0;
  return (parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10)) * 1000;
}

function buildHexAsciiDump(hexStr: string): { offset: string; hex: string; ascii: string }[] {
  const clean = hexStr.replace(/\s+/g, '').toUpperCase();
  const bytes: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    bytes.push(parseInt(clean.slice(i, i + 2), 16));
  }
  const rows: { offset: string; hex: string; ascii: string }[] = [];
  for (let off = 0; off < bytes.length; off += 16) {
    const slice = bytes.slice(off, off + 16);
    const hexPart = slice
      .map((b, i) => (i === 8 ? ' ' : '') + b.toString(16).padStart(2, '0').toUpperCase())
      .join(' ')
      .padEnd(48, ' ');
    const asciiPart = slice.map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('');
    rows.push({
      offset: off.toString(16).padStart(4, '0').toUpperCase(),
      hex: hexPart,
      ascii: asciiPart
    });
  }
  return rows;
}

function extractCstRows(raw: string): { id: string; denom: string; count: string; status: string }[] {
  const m = /CST=([0-9:,]+)/.exec(raw);
  if (!m) return [];
  const statusMap: Record<string, string> = { '1': 'OK', '3': 'LOW', '4': 'EMPTY', '5': 'DISABLED', '6': 'FULL' };
  return m[1]
    .split(',')
    .map((p) => p.split(':'))
    .filter((p) => p.length >= 4)
    .map((p) => ({
      id: `C${p[0]}`,
      denom: `৳${Number(p[1]).toLocaleString('en-US')}`,
      count: p[2],
      status: statusMap[p[3]] || p[3]
    }));
}

function extractInlineIccHex(row: TraceRow): string {
  const parts = row.raw.split('<FS>');
  for (const part of parts) {
    const m = /ICC=([0-9A-Fa-f]+)/.exec(part);
    if (m && m[1].length >= 6) return m[1].toUpperCase();
    const m2 = /EMV=([0-9A-Fa-f]+)/.exec(part);
    if (m2 && m2[1].length >= 6) return m2[1].toUpperCase();
  }
  return '';
}

function decodeNdcFields(row: TraceRow): DecodedField[] {
  const parts = row.raw.split('<FS>');
  const cls = parts[0] || row.cls;
  const out: DecodedField[] = [];
  const push = (idx: number, name: string, value: string | undefined, highlight?: string) => {
    if (value === undefined) return;
    out.push({ idx, name, value: value || '(empty)', highlight });
  };

  if (cls === '11') {
    const opMap: Record<string, string> = {
      PV: 'PIN Verification (Code 90)',
      AA: 'Cash Withdrawal (Code 10)',
      BA: 'Fast Cash Withdrawal (Code 10)',
      DP: 'CRM Cash Deposit (Code 20)',
      CA: 'Balance Inquiry (Code 31)',
      DA: 'PIN Change (Code 91)',
      EA: 'Mini Statement (Code 71)'
    };
    const op = (parts[6] || '').trim();
    push(0, 'Message Class', '11 — Solicited Transaction Request', '#38bdf8');
    push(1, 'LUNO', parts[1]);
    push(3, 'Top-of-Form / Coord', parts[3]);
    push(
      4,
      'Track 2 Data',
      parts[4]?.startsWith('TEK1:') ? `🔒 ENCRYPTED (${parts[4].slice(0, 32)}…)` : parts[4],
      parts[4]?.startsWith('TEK1:') ? '#c084fc' : undefined
    );
    push(6, 'Operation Code', opMap[op] ? `${op} — ${opMap[op]}` : op, '#7dd3fc');
    const amtNum = parseInt(parts[7] || '0', 10);
    push(7, 'Amount (Minor)', parts[7] ? `${parts[7]}  (${(amtNum / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })} BDT)` : '', '#fbbf24');
    push(8, 'PIN Block (Buffer A)', parts[8], '#a78bfa');
    if (parts[9]) push(9, 'Buffer B (New PIN / Aux)', parts[9]);
    push(10, 'Buffer C (Supplies / Deposit / EMV)', parts[10]);
    push(11, 'Last Tx Status', parts[11]);
    if (parts.length >= 14 && (parts[12] || '').startsWith('ICC=')) {
      push(12, 'EMV CCD ICC Data', parts[12], '#34d399');
      push(13, 'ANSI X9.19 MAC', parts[13], '#f472b6');
    } else if (parts[12] !== undefined) {
      push(12, 'ANSI X9.19 MAC', parts[12], '#f472b6');
    }
  } else if (cls === '4') {
    push(0, 'Message Class', '4 — Host Transaction Reply', '#fbbf24');
    push(1, 'LUNO', parts[1]);
    push(3, 'Next State', parts[3]);
    const n = (parts[4] || '00000000').padEnd(8, '0');
    push(4, 'Dispense Map (C1-C4)', `${parts[4] || ''}  [C1:${n.slice(0, 2)} C2:${n.slice(2, 4)} C3:${n.slice(4, 6)} C4:${n.slice(6, 8)}]`, '#34d399');
    push(5, 'Serial / Func / Screen', parts[5]);
    const upd = parts[6] || '';
    const rcMatch = /RC=([^;]+)/.exec(upd);
    const rcCode = rcMatch?.[1] ?? '';
    const rcOk = rcCode === '00';
    const rcLabel = ISO_RC[rcCode] ? ` (${ISO_RC[rcCode]})` : '';
    push(6, 'Host Updates', `${upd}${rcLabel}`, rcMatch ? (rcOk ? '#4ade80' : '#f87171') : '#fde047');
    push(7, 'Coord / Retain Flag', parts[7], parts[7]?.endsWith('1') ? '#f87171' : undefined);
    push(8, 'Printer / Receipt', (parts[8] || '').slice(0, 120) + ((parts[8] || '').length > 120 ? '…' : ''));
    push(9, 'ANSI X9.19 MAC', parts[9], '#f472b6');
  } else if (cls === '22') {
    push(0, 'Message Class', '22 — Solicited Status', '#38bdf8');
    push(1, 'LUNO', parts[1]);
    push(3, 'Status Descriptor', parts[3]);
    push(4, 'Status Info', parts[4]);
    push(5, 'ANSI X9.19 MAC', parts[5], '#f472b6');
  } else if (cls === '12') {
    push(0, 'Message Class', '12 — Unsolicited Device Status', '#fb923c');
    push(1, 'LUNO', parts[1]);
    push(3, 'Device ID', parts[3]);
    push(4, 'Severity', parts[4]);
    push(5, 'Diagnostic', parts[5]);
    push(6, 'Supplies Status', parts[6]);
    push(7, 'ANSI X9.19 MAC', parts[7], '#f472b6');
  } else if (cls === '1') {
    push(0, 'Message Class', '1 — Host Terminal Command', '#c084fc');
    push(1, 'LUNO', parts[1]);
    push(3, 'Command Code', parts[3]);
    push(4, 'ANSI X9.19 MAC', parts[4], '#f472b6');
  } else if (cls === '3') {
    push(0, 'Message Class', '3 — Host Customisation / Key Change', '#c084fc');
    parts.slice(1).forEach((v, i) => push(i + 1, `Field ${i + 1}`, v));
  } else {
    parts.forEach((v, i) => push(i, `Field ${i}`, v));
  }
  return out;
}

export function NdcMonitorPanel({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  const [open, setOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [frozen, setFrozen] = useState<TraceRow[]>([]);
  const [dirFilter, setDirFilter] = useState<DirFilter>('ALL');
  const [clsFilter, setClsFilter] = useState<ClsFilter>('ALL');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<InspectView>('DECODED');
  const [showInlineEmv, setShowInlineEmv] = useState(true);
  const [notice, setNotice] = useState('');
  const [pulse, setPulse] = useState<'UP' | 'DOWN' | null>(null);
  const prevLen = useRef(st.trace.length);
  const arrivalMs = useRef<Map<number, number>>(new Map());

  useEffect(() => {
    const now = performance.now();
    st.trace.forEach((r) => {
      if (!arrivalMs.current.has(r.id)) arrivalMs.current.set(r.id, now);
    });
    if (st.trace.length > prevLen.current) {
      const latest = st.trace[st.trace.length - 1];
      setPulse(latest?.dir === 'ATM→HOST' ? 'UP' : 'DOWN');
      const tm = window.setTimeout(() => setPulse(null), 650);
      prevLen.current = st.trace.length;
      return () => window.clearTimeout(tm);
    }
    prevLen.current = st.trace.length;
  }, [st.trace]);

  const source = paused ? frozen : st.trace;

  // Pair Class 4 replies with the preceding Class 11 request to show RTT latency
  const rttMap = useMemo(() => {
    const map = new Map<number, number>();
    let lastReqMs: number | null = null;
    let lastReqTs = 0;
    for (const r of source) {
      if (r.dir === 'ATM→HOST' && r.cls === '11') {
        lastReqMs = arrivalMs.current.get(r.id) ?? null;
        lastReqTs = parseTimestampMs(r.ts);
      } else if (r.dir === 'HOST→ATM' && r.cls === '4' && lastReqMs !== null) {
        const curMs = arrivalMs.current.get(r.id);
        const diff = curMs !== undefined ? Math.max(1, Math.round(curMs - lastReqMs)) : Math.max(1, parseTimestampMs(r.ts) - lastReqTs);
        if (diff < 60000) map.set(r.id, diff);
        lastReqMs = null;
      }
    }
    return map;
  }, [source]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...source]
      .reverse()
      .filter((r) => (dirFilter === 'ALL' ? true : r.dir === dirFilter))
      .filter((r) => (clsFilter === 'ALL' ? true : r.cls === clsFilter))
      .filter((r) => (!q ? true : r.summary.toLowerCase().includes(q) || r.raw.toLowerCase().includes(q) || r.cls.toLowerCase().includes(q)));
  }, [source, dirFilter, clsFilter, search]);

  const selected = useMemo(() => {
    if (selectedId !== null) {
      const hit = filtered.find((x) => x.id === selectedId);
      if (hit) return hit;
    }
    return filtered[0] ?? null;
  }, [filtered, selectedId]);

  const decoded = useMemo(() => (selected ? decodeNdcFields(selected) : []), [selected]);
  const cstRows = useMemo(() => (selected ? extractCstRows(selected.raw) : []), [selected]);
  const inlineIccHex = useMemo(() => (selected ? extractInlineIccHex(selected) : ''), [selected]);
  const inlineTlvs = useMemo(() => (inlineIccHex ? parseTlvSafe(inlineIccHex) : []), [inlineIccHex]);
  const hexDump = useMemo(() => (selected && viewMode === 'HEXDUMP' ? buildHexAsciiDump(selected.hex) : []), [selected, viewMode]);

  const txCount = st.trace.filter((t) => t.dir === 'ATM→HOST').length;
  const rxCount = st.trace.filter((t) => t.dir === 'HOST→ATM').length;
  const lastRtt = useMemo(() => {
    for (let i = source.length - 1; i >= 0; i--) {
      const v = rttMap.get(source[i].id);
      if (v !== undefined) return v;
    }
    return null;
  }, [source, rttMap]);

  const flashMsg = (m: string) => {
    setNotice(m);
    window.setTimeout(() => setNotice(''), 2500);
  };

  const copyText = async (label: string, txt: string) => {
    try {
      await navigator.clipboard.writeText(txt);
      flashMsg(`Copied ${label}`);
    } catch {
      flashMsg('Clipboard unavailable');
    }
  };

  const downloadJson = () => {
    const blob = new Blob([JSON.stringify(filtered, null, 2)], { type: 'application/json' });
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    a.download = `ndc-trace-${st.atmId}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(u);
    flashMsg(`Exported ${filtered.length} NDC frames as JSON`);
  };

  return (
    <div style={{ position: 'fixed', right: 170, bottom: 14, zIndex: 60, fontSize: 12 }}>
      {open && (
        <div className="pro-float-panel" style={{ width: 600 }}>
          {/* Header */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
            <div className="pro-badge-box ndc">NDC</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>Live NDC Wire Dissector</span>
                <span className={`pill ${paused ? 'LOW' : 'OK'}`}>{paused ? 'PAUSED' : 'LIVE'}</span>
                {lastRtt !== null && (
                  <span className="pill" style={{ background: '#0c233a', color: '#7dd3fc' }}>
                    RTT {lastRtt}ms
                  </span>
                )}
              </div>
              <div style={{ color: '#8ea3bb', fontSize: 11 }}>
                TX <b style={{ color: '#38bdf8' }}>{txCount}</b> · RX <b style={{ color: '#fbbf24' }}>{rxCount}</b> · {st.hostMode} ({st.hostOnline ? 'ONLINE' : 'OFFLINE'}) · TAK KCV{' '}
                <span className="mono" style={{ color: '#7bf0b4' }}>{st.keys.TAK.kcv}</span>
              </div>
            </div>
            <button
              className="btn sm ghost"
              onClick={() => {
                if (!paused) setFrozen([...st.trace]);
                setPaused(!paused);
              }}
            >
              {paused ? '▶ Resume' : '⏸ Pause'}
            </button>
            <button className="btn sm ghost" onClick={() => setOpen(false)}>
              ✕
            </button>
          </div>

          {/* Filters */}
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8, alignItems: 'center' }}>
            {(['ALL', 'ATM→HOST', 'HOST→ATM'] as DirFilter[]).map((d) => (
              <button
                key={d}
                className={`btn sm ${dirFilter === d ? '' : 'ghost'}`}
                style={{ padding: '4px 8px', fontSize: 10 }}
                onClick={() => setDirFilter(d)}
              >
                {d === 'ALL' ? 'All Dir' : d}
              </button>
            ))}
            <span style={{ color: '#334155' }}>|</span>
            {(['ALL', '11', '4', '22', '12', '1', '3'] as ClsFilter[]).map((c) => (
              <button
                key={c}
                className={`btn sm ${clsFilter === c ? '' : 'ghost'}`}
                style={{ padding: '4px 7px', fontSize: 10 }}
                onClick={() => setClsFilter(c)}
              >
                {c === 'ALL' ? 'All' : `C${c}`}
              </button>
            ))}
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search RC, opcode, PAN, ICC…"
              style={{ flex: 1, minWidth: 120, padding: '4px 8px', fontSize: 11 }}
            />
          </div>

          {notice && (
            <div style={{ marginBottom: 6, padding: '5px 8px', borderRadius: 6, background: '#0f3a28', color: '#7bf0b4', fontSize: 11 }}>
              {notice}
            </div>
          )}

          {/* Packet Stream List */}
          <div className="pro-stream-box">
            {filtered.length === 0 && (
              <div style={{ color: '#64748b', padding: 14, textAlign: 'center' }}>
                No NDC frames captured yet. Insert a card or sync with Host to inspect live traffic.
              </div>
            )}
            {filtered.map((p) => {
              const isUp = p.dir === 'ATM→HOST';
              const isSel = selected?.id === p.id;
              const rtt = rttMap.get(p.id);
              const hasIcc = /ICC=[0-9A-Fa-f]{6,}|EMV=[0-9A-Fa-f]{6,}/.test(p.raw);
              return (
                <div
                  key={p.id}
                  onClick={() => setSelectedId(p.id)}
                  className={`pro-pkt ${isUp ? 'up' : 'down'} ${isSel ? 'sel' : ''}`}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 11 }}>
                    <span style={{ fontFamily: 'Consolas, monospace', color: isUp ? '#7dd3fc' : '#fde047', fontWeight: 700 }}>
                      {p.ts.slice(11)} {isUp ? 'ATM → HOST' : 'HOST → ATM'}
                    </span>
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      {hasIcc && (
                        <span className="pill" style={{ background: '#064e3b', color: '#6ee7b7', fontSize: 9 }}>
                          EMV TLV
                        </span>
                      )}
                      {rtt !== undefined && (
                        <span className="pill" style={{ background: '#0c233a', color: '#7dd3fc', fontSize: 9 }}>
                          {rtt}ms
                        </span>
                      )}
                      <span className="pill OK" style={{ fontSize: 9 }}>
                        C{p.cls}
                      </span>
                    </div>
                  </div>
                  <div style={{ color: '#e2e8f0', fontSize: 11, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {p.summary}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Selected Frame Inspector */}
          {selected && (
            <div className="pro-detail-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
                <b style={{ color: '#93c5fd', fontSize: 11 }}>
                  Frame #{selected.id} · {selected.dir} · Class {selected.cls} ({Math.floor(selected.hex.length / 2)} bytes)
                </b>
                <div style={{ display: 'flex', gap: 4 }}>
                  {(['DECODED', 'RAW', 'HEXDUMP'] as InspectView[]).map((vm) => (
                    <button
                      key={vm}
                      className={`btn sm ${viewMode === vm ? '' : 'ghost'}`}
                      style={{ padding: '3px 7px', fontSize: 10 }}
                      onClick={() => setViewMode(vm)}
                    >
                      {vm === 'DECODED' ? 'Decoded' : vm === 'RAW' ? 'Raw <FS>' : 'Hex + ASCII'}
                    </button>
                  ))}
                  <button
                    className="btn sm ghost"
                    style={{ padding: '3px 7px', fontSize: 10 }}
                    onClick={() => copyText('NDC frame', `${selected.ts} ${selected.dir} [Class ${selected.cls}]\n${selected.raw}`)}
                  >
                    Copy
                  </button>
                </div>
              </div>

              {viewMode === 'DECODED' && (
                <>
                  <div style={{ display: 'grid', gap: 3, marginBottom: 8 }}>
                    {decoded.map((f) => (
                      <div key={`${f.idx}-${f.name}`} className="pro-kv-row">
                        <span style={{ color: '#7f93ab' }}>
                          F{f.idx} · {f.name}
                        </span>
                        <span style={{ fontFamily: 'Consolas, monospace', color: f.highlight || '#d8e7f7', wordBreak: 'break-all' }}>
                          {f.value}
                        </span>
                      </div>
                    ))}
                  </div>

                  {cstRows.length > 0 && (
                    <div style={{ marginBottom: 8 }}>
                      <div style={{ fontSize: 10, color: '#93c5fd', fontWeight: 700, marginBottom: 4 }}>
                        Embedded Cassette Supplies (CST)
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5 }}>
                        {cstRows.map((c) => (
                          <div
                            key={c.id}
                            style={{
                              background: '#050b14',
                              border: '1px solid #1d324d',
                              borderRadius: 6,
                              padding: '4px 6px',
                              fontSize: 10,
                              fontFamily: 'Consolas, monospace'
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                              <b style={{ color: '#7dd3fc' }}>{c.id}</b>
                              <span style={{ color: c.status === 'OK' ? '#4ade80' : '#fbbf24' }}>{c.status}</span>
                            </div>
                            <div style={{ color: '#e2e8f0' }}>
                              {c.denom} × {c.count}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {inlineTlvs.length > 0 && (
                    <div style={{ marginTop: 6 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <span style={{ fontSize: 10, color: '#34d399', fontWeight: 700 }}>
                          Inline EMV BER-TLV Payload ({inlineTlvs.length} tags)
                        </span>
                        <button
                          className="btn sm ghost"
                          style={{ padding: '2px 6px', fontSize: 9 }}
                          onClick={() => setShowInlineEmv(!showInlineEmv)}
                        >
                          {showInlineEmv ? 'Hide TLV' : 'Show TLV'}
                        </button>
                      </div>
                      {showInlineEmv && (
                        <div style={{ background: '#050b14', border: '1px solid #163a31', borderRadius: 6, padding: 6 }}>
                          {inlineTlvs.map((t, idx) => (
                            <div
                              key={`${t.tag}-${idx}`}
                              style={{
                                display: 'grid',
                                gridTemplateColumns: '48px 160px 1fr',
                                gap: 6,
                                fontSize: 10,
                                padding: '2px 0',
                                borderBottom: '1px solid #0f2420'
                              }}
                            >
                              <b style={{ color: '#34d399', fontFamily: 'Consolas, monospace' }}>{t.tag}</b>
                              <span style={{ color: '#94a3b8' }}>{TAG_NAMES[t.tag] || 'EMV Tag'}</span>
                              <span style={{ color: '#fde68a', fontFamily: 'Consolas, monospace', wordBreak: 'break-all' }}>{t.value}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {viewMode === 'RAW' && (
                <div>
                  <div style={{ fontSize: 10, color: '#7f93ab', marginBottom: 4 }}>Raw Wire Frame (&lt;FS&gt; separated):</div>
                  <div
                    style={{
                      fontFamily: 'Consolas, monospace',
                      fontSize: 10.5,
                      color: selected.dir === 'ATM→HOST' ? '#7bf0b4' : '#ffd27a',
                      background: '#050a12',
                      padding: 8,
                      borderRadius: 6,
                      wordBreak: 'break-all',
                      lineHeight: 1.5
                    }}
                  >
                    {selected.raw}
                  </div>
                </div>
              )}

              {viewMode === 'HEXDUMP' && (
                <div>
                  <div style={{ fontSize: 10, color: '#7f93ab', marginBottom: 4 }}>
                    2-Byte Length-Prefixed TCP Frame (Wireshark Hex + ASCII):
                  </div>
                  <div className="pro-hexdump">
                    {hexDump.map((r) => (
                      <div key={r.offset} className="pro-hex-line">
                        <span className="off">{r.offset}</span>
                        <span className="hx">{r.hex}</span>
                        <span className="asc">{r.ascii}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Footer actions */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, gap: 6, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className="btn sm ghost"
                onClick={() =>
                  copyText(
                    `${filtered.length} NDC frames`,
                    filtered.map((p) => `${p.ts} ${p.dir} [C${p.cls}] ${p.summary}\n${p.raw}`).join('\n\n')
                  )
                }
              >
                Copy All ({filtered.length})
              </button>
              <button className="btn sm ghost" disabled={filtered.length === 0} onClick={downloadJson}>
                ⬇ Export JSON
              </button>
            </div>
            <button className="btn sm warn" onClick={() => engine.clearJournal()}>
              Clear Trace
            </button>
          </div>
        </div>
      )}

      {/* Floating Dock Pill */}
      <button
        className="btn pro-dock-btn"
        onClick={() => setOpen(!open)}
        style={{
          background: open ? 'linear-gradient(135deg, #0284c7, #4f46e5)' : 'linear-gradient(135deg, #0f172a, #1e293b)',
          border: `1px solid ${pulse === 'UP' ? '#38bdf8' : pulse === 'DOWN' ? '#fbbf24' : '#334155'}`,
          boxShadow: pulse
            ? `0 0 18px ${pulse === 'UP' ? 'rgba(56,189,248,0.65)' : 'rgba(251,191,36,0.65)'}`
            : '0 6px 20px rgba(0,0,0,0.55)'
        }}
      >
        <span
          className="pro-dot"
          style={{
            background: pulse === 'UP' ? '#38bdf8' : pulse === 'DOWN' ? '#fbbf24' : '#22c55e',
            boxShadow: `0 0 8px ${pulse === 'UP' ? '#38bdf8' : pulse === 'DOWN' ? '#fbbf24' : '#22c55e'}`
          }}
        />
        NDC LIVE
        <span className="pro-count" style={{ background: '#0ea5e9' }}>
          {st.trace.length}
        </span>
      </button>
    </div>
  );
}
