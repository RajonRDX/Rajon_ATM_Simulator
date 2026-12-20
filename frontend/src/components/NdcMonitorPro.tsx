// NdcMonitorPro.tsx [atm_ndc_enterprise_v4]
// Enterprise NCR APTRA Advance NDC 05.02.00 Protocol Analyzer & Audit Exporter
//  * Wide / Fullscreen toggleable workspace
//  * 6 Tabs: Live Wire Stream, Transactions, Solicited/Unsolicited, Key Exchange (C3/C23), Sequence Ladder, EJ Journal & Stats
//  * Inspector sub-views: Parsed Table (with byte offsets & manual refs), Raw <FS> Wire, Wireshark Hex+ASCII, EMV DE 55 TLV
//  * One-click Parse Details & Download (.TXT / .JSON / .HTML / .CSV) per frame, per transaction, or full session
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import type { TraceRow } from '../atm/types';
import { useAtm } from '../scene/hooks';
import {
  CLASS_NAME,
  buildConversations,
  buildFullSessionParsedReport,
  buildHexAsciiDump,
  buildHtmlAuditReport,
  buildTransactionParsedReport,
  computeStats,
  conversationsToCsv,
  decodeNdcFields,
  extractIccHex,
  formatCassetteMix,
  formatParsedFrameReport,
  parseCassetteMixDetails,
  parseEmvTlvHex,
  rowsToCsv,
  rowsToText,
  validateFrame,
  type Conversation,
  type Flag
} from '../atm/ndcAnalysis';

type Tab = 'STREAM' | 'TX' | 'SOL_UNSOL' | 'KEYS' | 'LADDER' | 'EJ_STATS';
type InspectMode = 'PARSED' | 'RAW' | 'HEX' | 'EMV';
const FLAG_COLOR: Record<Flag['level'], string> = { ok: '#4ade80', info: '#38bdf8', warn: '#fbbf24', bad: '#f87171' };

function download(name: string, text: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
const stampName = () => new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');

export function NdcMonitorPanel({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<Tab>('STREAM');
  const [inspectMode, setInspectMode] = useState<InspectMode>('PARSED');
  const [paused, setPaused] = useState(false);
  const [frozen, setFrozen] = useState<TraceRow[]>([]);
  const [dirFilter, setDirFilter] = useState<'ALL' | 'ATM→HOST' | 'HOST→ATM'>('ALL');
  const [clsFilter, setClsFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [ejSearch, setEjSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [clearedBefore, setClearedBefore] = useState(0);
  const [pinned, setPinned] = useState<Set<number>>(new Set());
  const [notice, setNotice] = useState('');
  const [pulse, setPulse] = useState<'UP' | 'DOWN' | null>(null);
  const [exportMenu, setExportMenu] = useState(false);
  const [parsedModal, setParsedModal] = useState<{ title: string; text: string; json?: string; html?: string; fileBase: string } | null>(null);

  const seenAt = useRef(new Map<number, number>());
  const prevLen = useRef(st.trace.length);
  useEffect(() => {
    const now = Date.now();
    for (const r of st.trace) if (!seenAt.current.has(r.id)) seenAt.current.set(r.id, now);
    if (st.trace.length > prevLen.current) {
      const latest = st.trace[st.trace.length - 1];
      setPulse(latest?.dir === 'ATM→HOST' ? 'UP' : 'DOWN');
      const tm = window.setTimeout(() => setPulse(null), 650);
      prevLen.current = st.trace.length;
      return () => window.clearTimeout(tm);
    }
    prevLen.current = st.trace.length;
  }, [st.trace]);

  const denoms = useMemo(() => st.cassettes.map((c) => c.denom), [st.cassettes]);
  const base = paused ? frozen : st.trace;
  const visible = useMemo(() => base.filter((r) => r.id > clearedBefore), [base, clearedBefore]);
  const convs = useMemo(() => buildConversations(visible, { luno: st.luno, seenAt: seenAt.current }), [visible, st.luno]);
  const stats = useMemo(() => computeStats(visible, convs), [visible, convs]);

  const flagsByRow = useMemo(() => {
    const m = new Map<number, Flag[]>();
    visible.forEach((r) => m.set(r.id, validateFrame(r, { luno: st.luno })));
    return m;
  }, [visible, st.luno]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...visible]
      .reverse()
      .filter((r) => (dirFilter === 'ALL' ? true : r.dir === dirFilter))
      .filter((r) => (clsFilter === 'ALL' ? true : r.cls === clsFilter))
      .filter((r) => (!onlyIssues ? true : (flagsByRow.get(r.id) ?? []).some((f) => f.level === 'warn' || f.level === 'bad')))
      .filter((r) => (!q ? true : r.summary.toLowerCase().includes(q) || r.raw.toLowerCase().includes(q) || r.cls.toLowerCase().includes(q)));
  }, [visible, dirFilter, clsFilter, search, onlyIssues, flagsByRow]);

  const solUnsolRows = useMemo(() => [...visible].reverse().filter((r) => ['12', '22', '1'].includes(r.cls)), [visible]);
  const keyRows = useMemo(() => [...visible].reverse().filter((r) => ['3', '23'].includes(r.cls)), [visible]);

  const selected = useMemo(() => {
    if (selectedId !== null) {
      const hit = visible.find((x) => x.id === selectedId);
      if (hit) return hit;
    }
    return filtered[0] ?? null;
  }, [filtered, selectedId, visible]);

  const decoded = useMemo(() => (selected ? decodeNdcFields(selected, denoms) : []), [selected, denoms]);
  const selFlags = selected ? flagsByRow.get(selected.id) ?? [] : [];
  const selIccHex = useMemo(() => (selected ? extractIccHex(selected) : ''), [selected]);
  const selEmvTlv = useMemo(() => (selIccHex ? parseEmvTlvHex(selIccHex) : []), [selIccHex]);
  const selHexDump = useMemo(() => (selected ? buildHexAsciiDump(selected.hex) : []), [selected]);

  const flash = (m: string) => {
    setNotice(m);
    window.setTimeout(() => setNotice(''), 2600);
  };
  const copyText = async (label: string, txt: string) => {
    try {
      await navigator.clipboard.writeText(txt);
      flash(`Copied ${label}`);
    } catch {
      flash('Clipboard unavailable');
    }
  };

  const doExport = (kind: 'parsed_txt' | 'parsed_html' | 'json' | 'csv' | 'txt' | 'conv' | 'ej') => {
    const src = filtered.length ? [...filtered].reverse() : visible;
    if (kind === 'parsed_txt') {
      const rep = buildFullSessionParsedReport(src, convs, st);
      download(`ndc_parsed_session_${st.atmId}_${stampName()}.txt`, rep.text, 'text/plain');
    } else if (kind === 'parsed_html') {
      const rep = buildFullSessionParsedReport(src, convs, st);
      download(`ndc_audit_report_${st.atmId}_${stampName()}.html`, rep.html, 'text/html');
    } else if (kind === 'json') {
      const payload = src.map((r) => ({ ...r, classMeaning: CLASS_NAME[r.cls] ?? '', fields: decodeNdcFields(r, denoms), emvTlv: parseEmvTlvHex(extractIccHex(r)) }));
      download(`ndc_parsed_${st.atmId}_${stampName()}.json`, JSON.stringify(payload, null, 2), 'application/json');
    } else if (kind === 'csv') {
      download(`ndc_trace_${st.atmId}_${stampName()}.csv`, rowsToCsv(src), 'text/csv');
    } else if (kind === 'txt') {
      download(`ndc_raw_${st.atmId}_${stampName()}.txt`, rowsToText(src), 'text/plain');
    } else if (kind === 'conv') {
      download(`ndc_transactions_${st.atmId}_${stampName()}.csv`, conversationsToCsv(convs), 'text/csv');
    } else if (kind === 'ej') {
      const ejText = st.journal.map((j) => `${j.ts} [${j.level}] ${j.text}`).join('\n');
      download(`ejdata_${st.atmId}_${stampName()}.log`, ejText, 'text/plain');
    }
    setExportMenu(false);
    flash('Audit log downloaded');
  };

  const openParseFrame = (row: TraceRow) => {
    const text = formatParsedFrameReport(row, st);
    const json = JSON.stringify(
      {
        spec: 'NCR APTRA Advance NDC 05.02.00 (Dec 2022)',
        frame: row,
        classMeaning: CLASS_NAME[row.cls] ?? 'Custom',
        flags: validateFrame(row, { luno: st.luno }),
        fields: decodeNdcFields(row, denoms),
        emvTlv: parseEmvTlvHex(extractIccHex(row))
      },
      null,
      2
    );
    const html = buildHtmlAuditReport(`Parsed NDC Frame #${row.id} (Class ${row.cls})`, `${st.atmId} (LUNO ${st.luno}) · ${row.dir} · ${row.ts}`, [row], st);
    setParsedModal({ title: `Parsed NDC Frame #${row.id} (C${row.cls} · ${row.dir})`, text, json, html, fileBase: `ndc_frame_${row.id}_C${row.cls}_${stampName()}` });
  };

  const openParseConv = (c: Conversation) => {
    const rep = buildTransactionParsedReport(c, st);
    setParsedModal({
      title: `Transaction #${c.id} Complete NDC + EMV + EJ + Cash Log (${c.op || c.kind})`,
      text: rep.text,
      json: rep.json,
      html: rep.html,
      fileBase: `ndc_txn_${st.atmId}_${c.id}_${stampName()}`
    });
  };

  const txCount = st.trace.filter((t) => t.dir === 'ATM→HOST').length;
  const rxCount = st.trace.filter((t) => t.dir === 'HOST→ATM').length;
  const classes = Array.from(new Set(st.trace.map((t) => t.cls))).sort();

  const togglePin = (id: number) =>
    setPinned((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const convRow = (c: Conversation) => {
    const bad = c.flags.filter((f) => f.level === 'bad').length;
    const warn = c.flags.filter((f) => f.level === 'warn').length;
    const col = c.approved === true ? '#4ade80' : c.approved === false ? '#f87171' : '#94a3b8';
    const mix = c.dispense && c.dispense !== '00000000' ? parseCassetteMixDetails(c.dispense, denoms).filter((x) => x.count > 0) : [];
    return (
      <div key={c.id} className="mq-conv">
        <div className="mq-conv-h">
          <span className="mq-kind">{c.kind.replace('_', ' ')}</span>
          <span className="mono dim">{c.startedAt}</span>
          {c.op && <span className="mq-opcode">OP {c.op}{c.tranCode ? ` → TCI ${c.tranCode}` : ''}</span>}
          {c.route && (
            <span
              className="mq-tagchip"
              style={{
                background: c.route.includes('WAY4') ? 'rgba(6,182,212,0.18)' : 'rgba(16,185,129,0.18)',
                color: c.route.includes('WAY4') ? '#67e8f9' : '#6ee7b7'
              }}
            >
              {c.route}
            </span>
          )}
          {c.amountMinor !== null && (
            <b className="mono" style={{ color: '#fbbf24' }}>
              ৳{(c.amountMinor / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}
            </b>
          )}
          <span style={{ marginLeft: 'auto', color: col, fontWeight: 700 }}>
            {c.rc ? `RC ${c.rc} (${c.rcText})` : c.reply ? 'REPLY' : c.request ? 'NO REPLY' : ''}
          </span>
        </div>
        <div className="mq-conv-b">
          {c.latencyMs !== null && <span className="mq-lat">RTT {c.latencyMs} ms</span>}
          {c.stan && <span className="mq-tagchip">STAN {c.stan}</span>}
          {c.rrn && <span className="mq-tagchip">RRN {c.rrn}</span>}
          {c.txId && <span className="mq-tagchip">TX {c.txId}</span>}
          {c.de32 && <span className="mq-tagchip">DE32 {c.de32}</span>}
          {c.entryMode && <span className="mq-tagchip">EM {c.entryMode}</span>}
          {c.arqc && <span className="mq-tagchip" style={{ color: '#fde68a' }}>ARQC {c.arqc.slice(0, 8)}…</span>}
          {c.arpc && <span className="mq-tagchip" style={{ color: '#6ee7b7' }}>ARPC 91</span>}
          {c.secondAc && <span className="mq-tagchip" style={{ color: c.secondAc === 'TC' ? '#4ade80' : '#f87171' }}>2ndAC {c.secondAc}</span>}
          {mix.map((m) => (
            <span key={m.id} className="mq-tagchip" style={{ background: 'rgba(16,185,129,0.18)', color: '#6ee7b7' }}>
              C{m.id}: {m.count}×৳{m.denom}
            </span>
          ))}
          {c.followUps.length > 0 && <span className="mq-tagchip">+{c.followUps.length} Solicited C22</span>}
          {c.hasIcc && <span className="mq-tagchip">EMV DE55</span>}
          {bad > 0 && <span className="mq-badge bad">{bad} issue</span>}
          {warn > 0 && <span className="mq-badge warn">{warn} warn</span>}
        </div>
        <div className="mq-rowbtns" style={{ marginTop: 4 }}>
          <button
            className="btn sm ghost"
            onClick={() => {
              const r = c.request ?? c.reply;
              if (r) {
                setSelectedId(r.id);
                setTab('STREAM');
              }
            }}
          >
            Inspect Wire
          </button>
          <button className="btn sm" onClick={() => openParseConv(c)}>
            Parse Full Txn
          </button>
          <button
            className="btn sm ghost"
            onClick={() => {
              const rep = buildTransactionParsedReport(c, st);
              download(`ndc_txn_${st.atmId}_${c.id}_${stampName()}.txt`, rep.text, 'text/plain');
              flash(`Downloaded Txn #${c.id} .TXT`);
            }}
          >
            ↓ .TXT
          </button>
          <button
            className="btn sm ghost"
            onClick={() => {
              const rep = buildTransactionParsedReport(c, st);
              download(`ndc_txn_${st.atmId}_${c.id}_${stampName()}.html`, rep.html, 'text/html');
              flash(`Downloaded Txn #${c.id} .HTML`);
            }}
          >
            ↓ .HTML
          </button>
          <button
            className="btn sm ghost"
            onClick={() => {
              const rep = buildTransactionParsedReport(c, st);
              download(`ndc_txn_${st.atmId}_${c.id}_${stampName()}.json`, rep.json, 'application/json');
              flash(`Downloaded Txn #${c.id} .JSON`);
            }}
          >
            ↓ .JSON
          </button>
        </div>
      </div>
    );
  };

  const ladder = convs.slice(-14);
  const filteredEj = useMemo(() => {
    const q = ejSearch.trim().toLowerCase();
    return [...st.journal].reverse().filter((j) => (!q ? true : j.text.toLowerCase().includes(q) || j.level.toLowerCase().includes(q)));
  }, [st.journal, ejSearch]);

  return (
    <div className={expanded ? 'mq-dock-nmon expanded' : 'mq-dock-nmon'}>
      {open && (
        <div className={`mq-nmon ${expanded ? 'mq-nmon-wide' : 'mq-nmon-pro'}`}>
          {/* Top Analyzer Header */}
          <div className="mq-nmon-h">
            <div className="mq-logo">NDC</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <b>NCR APTRA Advance NDC 05.02.00 Protocol Analyzer</b>
                <span className="mq-tagchip">B006-6180-U000</span>
              </div>
              <div className="dim">
                {st.atmId} · LUNO {st.luno} · {st.hostMode} ({st.hostOnline ? 'ONLINE' : 'OFFLINE'}) · {visible.length} frames · {st.journal.length} EJ lines
              </div>
            </div>
            <button className="btn sm ghost" title="Trigger Host Command C1: Send Supply Counters (C22 F2)" onClick={() => { engine.hostCommand('4'); flash('Sent Host Cmd C1-4 (Supply Counters)'); }}>
              C1: Supplies
            </button>
            <button className="btn sm ghost" title="Trigger Host Command C1: Send Config Info (C22 F1)" onClick={() => { engine.hostCommand('3'); flash('Sent Host Cmd C1-3 (Config ID)'); }}>
              C1: Config
            </button>
            <button
              className={`btn sm ${paused ? 'warn' : 'ghost'}`}
              onClick={() => {
                if (!paused) setFrozen([...st.trace]);
                setPaused(!paused);
              }}
            >
              {paused ? '▶ Resume' : '⏸ Freeze'}
            </button>
            <span style={{ position: 'relative' }}>
              <button className="btn sm" onClick={() => setExportMenu(!exportMenu)}>
                ↓ Export ▾
              </button>
              {exportMenu && (
                <div className="mq-menu" style={{ right: 0, left: 'auto', minWidth: 230 }} onMouseLeave={() => setExportMenu(false)}>
                  <button className="btn sm" onClick={() => doExport('parsed_html')}>
                    Executive Audit Report (.html)
                  </button>
                  <button className="btn sm ghost" onClick={() => doExport('parsed_txt')}>
                    Full Parsed NDC + EJ (.txt)
                  </button>
                  <button className="btn sm ghost" onClick={() => doExport('json')}>
                    Full Parsed NDC (.json)
                  </button>
                  <button className="btn sm ghost" onClick={() => doExport('conv')}>
                    Transactions Summary (.csv)
                  </button>
                  <button className="btn sm ghost" onClick={() => doExport('csv')}>
                    All Frames (.csv)
                  </button>
                  <button className="btn sm ghost" onClick={() => doExport('txt')}>
                    Raw Wire + Hex (.txt)
                  </button>
                  <button className="btn sm ghost" onClick={() => doExport('ej')}>
                    Electronic Journal (ejdata.log)
                  </button>
                </div>
              )}
            </span>
            <button className="btn sm ghost" onClick={() => setExpanded(!expanded)} title="Toggle Wide / Fullscreen Mode">
              {expanded ? '⤡ Compact' : '⤢ Wide'}
            </button>
            <button className="btn sm ghost" onClick={() => setClearedBefore(st.trace.length ? st.trace[st.trace.length - 1].id : 0)}>
              Clear
            </button>
            <button className="btn sm ghost" onClick={() => { setOpen(false); setExpanded(false); }}>
              ✕
            </button>
          </div>

          {/* Navigation Tabs */}
          <div className="mq-subtabs">
            {(
              [
                ['STREAM', `Live Wire (${filtered.length})`],
                ['TX', `Transactions (${stats.transactions})`],
                ['SOL_UNSOL', `Solicited / Unsol (${solUnsolRows.length})`],
                ['KEYS', `Key Exchange C3/C23 (${keyRows.length})`],
                ['LADDER', 'Sequence Ladder'],
                ['EJ_STATS', `EJ Journal & Stats (${st.journal.length})`]
              ] as const
            ).map(([t, label]) => (
              <button key={t} className={tab === t ? 'on' : ''} onClick={() => { setTab(t); setParsedModal(null); }}>
                {label}
              </button>
            ))}
          </div>

          {notice && <div className="mq-ok">{notice}</div>}

          {/* Full Parsed Modal Viewer */}
          {parsedModal && (
            <div className="mq-card" style={{ borderColor: '#22d3ee', flex: 1, minHeight: 0, overflow: 'hidden' }}>
              <div className="mq-head">
                <b style={{ color: '#22d3ee' }}>{parsedModal.title}</b>
                <div className="mq-rowbtns">
                  <button className="btn sm ghost" onClick={() => copyText('parsed report', parsedModal.text)}>
                    Copy
                  </button>
                  <button className="btn sm" onClick={() => download(`${parsedModal.fileBase}.txt`, parsedModal.text, 'text/plain')}>
                    ↓ .TXT
                  </button>
                  {parsedModal.html && (
                    <button className="btn sm ghost" onClick={() => download(`${parsedModal.fileBase}.html`, parsedModal.html!, 'text/html')}>
                      ↓ .HTML
                    </button>
                  )}
                  {parsedModal.json && (
                    <button className="btn sm ghost" onClick={() => download(`${parsedModal.fileBase}.json`, parsedModal.json!, 'application/json')}>
                      ↓ .JSON
                    </button>
                  )}
                  <button className="btn sm ghost" onClick={() => setParsedModal(null)}>
                    ← Back
                  </button>
                </div>
              </div>
              <pre className="mono" style={{ overflowY: 'auto', flex: 1, fontSize: 10.5, whiteSpace: 'pre-wrap', margin: 0, color: '#d6e6f7', background: '#070c14', padding: 10, borderRadius: 8 }}>
                {parsedModal.text}
              </pre>
            </div>
          )}

          {/* TAB 1: LIVE WIRE STREAM + MULTI-VIEW INSPECTOR */}
          {!parsedModal && tab === 'STREAM' && (
            <>
              <div className="mq-filters">
                <input placeholder="Search summary, raw wire, PAN, RC, cassette, KCV..." value={search} onChange={(e) => setSearch(e.target.value)} />
                <select value={dirFilter} onChange={(e) => setDirFilter(e.target.value as typeof dirFilter)}>
                  <option value="ALL">All dirs</option>
                  <option value="ATM→HOST">ATM → HOST</option>
                  <option value="HOST→ATM">HOST → ATM</option>
                </select>
                <select value={clsFilter} onChange={(e) => setClsFilter(e.target.value)}>
                  <option value="ALL">All classes</option>
                  {classes.map((c) => (
                    <option key={c} value={c}>C{c}</option>
                  ))}
                </select>
                <label className="mq-inline">
                  <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> issues
                </label>
              </div>

              <div className="mq-split" style={{ minHeight: 0, flex: 1 }}>
                <div className="mq-list" style={{ maxHeight: expanded ? '68vh' : '48vh' }}>
                  {filtered.length === 0 && <div className="mq-empty">No NDC frames match.</div>}
                  {filtered.map((r) => {
                    const fl = flagsByRow.get(r.id) ?? [];
                    const worst = fl.some((f) => f.level === 'bad') ? 'bad' : fl.some((f) => f.level === 'warn') ? 'warn' : '';
                    return (
                      <div
                        key={r.id}
                        className={`mq-frame ${r.dir === 'ATM→HOST' ? 'up' : 'down'} ${selected?.id === r.id ? 'sel' : ''}`}
                        onClick={() => setSelectedId(r.id)}
                      >
                        <span className="mq-arrow">{r.dir === 'ATM→HOST' ? '↑' : '↓'}</span>
                        <span className="mono dim">{r.ts.slice(11)}</span>
                        <span className="mq-cls">C{r.cls}</span>
                        <span className="mq-sum">{r.summary}</span>
                        {worst && <i className={`mq-dot ${worst}`} />}
                        <button
                          className={`mq-star ${pinned.has(r.id) ? 'on' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            togglePin(r.id);
                          }}
                        >
                          ★
                        </button>
                      </div>
                    );
                  })}
                </div>

                <div className="mq-detail" style={{ maxHeight: expanded ? '68vh' : '48vh' }}>
                  {!selected ? (
                    <div className="mq-empty">Select any frame on the left to inspect its parsed APTRA 05.02.00 fields, raw wire, or Wireshark hex dump.</div>
                  ) : (
                    <>
                      <div className="mq-detail-h">
                        <b style={{ color: selected.dir === 'ATM→HOST' ? '#38bdf8' : '#fbbf24' }}>
                          {selected.dir} · Class {selected.cls}
                        </b>
                        <span className="dim">{CLASS_NAME[selected.cls] ?? ''}</span>
                        <span style={{ marginLeft: 'auto' }} className="mono dim">
                          #{selected.id} · {selected.ts}
                        </span>
                      </div>

                      <div className="mq-flags">
                        {selFlags.map((f, i) => (
                          <span key={i} className="mq-flag" style={{ borderColor: FLAG_COLOR[f.level], color: FLAG_COLOR[f.level] }}>
                            {f.text}
                          </span>
                        ))}
                        {decoded.find((d) => d.name.includes('Host Updates'))?.meaning.includes('Route ') && (
                          <span className="mq-flag" style={{ borderColor: '#22d3ee', color: '#67e8f9' }}>
                            Host Correlation · APTRA 05.02.00
                          </span>
                        )}
                      </div>

                      {/* Inspector Sub-View Switcher + Parse / Download Actions */}
                      <div className="mq-rowbtns" style={{ justifyContent: 'space-between' }}>
                        <div className="mq-rowbtns">
                          {(
                            [
                              ['PARSED', `Parsed (${decoded.length})`],
                              ['RAW', 'Raw <FS>'],
                              ['HEX', 'Hex+ASCII'],
                              ...(selEmvTlv.length ? [['EMV', `EMV TLV (${selEmvTlv.length})`] as const] : [])
                            ] as [InspectMode, string][]
                          ).map(([m, lbl]) => (
                            <button key={m} className={`btn sm ${inspectMode === m ? '' : 'ghost'}`} onClick={() => setInspectMode(m)}>
                              {lbl}
                            </button>
                          ))}
                        </div>
                        <div className="mq-rowbtns">
                          <button className="btn sm" onClick={() => openParseFrame(selected)}>
                            Full Parse
                          </button>
                          <button
                            className="btn sm ghost"
                            onClick={() => {
                              download(`ndc_frame_${selected.id}_C${selected.cls}_${stampName()}.txt`, formatParsedFrameReport(selected, st), 'text/plain');
                              flash(`Downloaded parsed Frame #${selected.id}`);
                            }}
                          >
                            ↓ .TXT
                          </button>
                        </div>
                      </div>

                      {inspectMode === 'PARSED' && (
                        <table className="mq-fields">
                          <thead>
                            <tr>
                              <th>Off</th>
                              <th>ID</th>
                              <th>Field &amp; APTRA 05.02.00 Meaning</th>
                              <th>Value</th>
                            </tr>
                          </thead>
                          <tbody>
                            {decoded.map((f, i) => (
                              <tr key={i}>
                                <td className="dim mono">@{f.offset}</td>
                                <td className="dim mono">{f.fieldId}</td>
                                <td>
                                  <div><b>{f.name}</b> <span className="dim" style={{ fontSize: 9.5 }}>({f.specRef})</span></div>
                                  <div className="dim" style={{ fontSize: 10 }}>{f.meaning}</div>
                                </td>
                                <td className="mono" style={{ color: f.highlight ?? '#e2e8f0' }}>
                                  {f.value}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}

                      {inspectMode === 'RAW' && (
                        <div className="mq-card">
                          <div className="mq-head">
                            <h4>Raw NDC Wire Frame (&lt;FS&gt; = 0x1C)</h4>
                            <button className="btn sm ghost" onClick={() => copyText('raw frame', selected.raw)}>Copy</button>
                          </div>
                          <div className="mono raw" style={{ wordBreak: 'break-all', fontSize: 11, color: '#e2e8f0' }}>
                            {selected.raw.split('<FS>').join(' ⟨FS⟩ ')}
                          </div>
                        </div>
                      )}

                      {inspectMode === 'HEX' && (
                        <div className="mq-card">
                          <div className="mq-head">
                            <h4>2-Byte Length-Prefixed TCP Frame (Wireshark Hex + ASCII)</h4>
                            <button className="btn sm ghost" onClick={() => copyText('hex', selected.hex)}>Copy Hex</button>
                          </div>
                          <pre className="mono" style={{ margin: 0, fontSize: 10, color: '#93c5fd', overflowX: 'auto' }}>
                            {selHexDump.map((h) => `${h.offset}  ${h.hex}  |${h.ascii}|`).join('\n')}
                          </pre>
                        </div>
                      )}

                      {inspectMode === 'EMV' && (
                        <div className="mq-card">
                          <div className="mq-head">
                            <h4>Embedded EMV DE 55 BER-TLV ({selEmvTlv.length} tags)</h4>
                            <button className="btn sm ghost" onClick={() => copyText('DE55 hex', selIccHex)}>Copy DE55</button>
                          </div>
                          <table className="mq-fields">
                            <thead><tr><th>Tag</th><th>Len</th><th>Name</th><th>Value &amp; Decoded</th></tr></thead>
                            <tbody>
                              {selEmvTlv.map((t, i) => (
                                <tr key={i}>
                                  <td className="mono" style={{ color: '#34d399' }}><b>{t.tag}</b></td>
                                  <td className="mono dim">{t.len}</td>
                                  <td>{t.name}</td>
                                  <td className="mono">
                                    <div style={{ color: '#fde68a' }}>{t.value}</div>
                                    {t.meaning && <div className="dim" style={{ fontSize: 10 }}>{t.meaning}</div>}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </>
          )}

          {/* TAB 2: PAIRED TRANSACTIONS */}
          {!parsedModal && tab === 'TX' && (
            <div className="mq-list tall" style={{ maxHeight: expanded ? '70vh' : '56vh' }}>
              {convs.length === 0 && <div className="mq-empty">No transactions recorded yet. Insert a card and run a transaction.</div>}
              {[...convs].reverse().map(convRow)}
            </div>
          )}

          {/* TAB 3: SOLICITED (22), UNSOLICITED (12) & HOST COMMANDS (1) */}
          {!parsedModal && tab === 'SOL_UNSOL' && (
            <div className="mq-list tall" style={{ maxHeight: expanded ? '70vh' : '56vh' }}>
              {solUnsolRows.length === 0 && <div className="mq-empty">No Solicited (C22), Unsolicited (C12), or Host Command (C1) frames yet.</div>}
              {solUnsolRows.map((r) => (
                <div key={r.id} className="mq-conv">
                  <div className="mq-conv-h">
                    <span className="mq-cls">C{r.cls}</span>
                    <span className="mono dim">{r.ts}</span>
                    <b style={{ color: r.dir === 'ATM→HOST' ? '#38bdf8' : '#fbbf24' }}>{r.dir}</b>
                    <span className="dim" style={{ marginLeft: 'auto' }}>{CLASS_NAME[r.cls] ?? ''}</span>
                  </div>
                  <div className="mq-conv-b"><span>{r.summary}</span></div>
                  <div className="mono dim" style={{ fontSize: 10, wordBreak: 'break-all' }}>{r.raw}</div>
                  <div className="mq-rowbtns" style={{ marginTop: 4 }}>
                    <button className="btn sm" onClick={() => openParseFrame(r)}>Parse</button>
                    <button className="btn sm ghost" onClick={() => download(`ndc_frame_${r.id}_C${r.cls}_${stampName()}.txt`, formatParsedFrameReport(r, st), 'text/plain')}>↓ .TXT</button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* TAB 4: KEY EXCHANGE (CLASS 3 & CLASS 23) */}
          {!parsedModal && tab === 'KEYS' && (
            <div className="mq-list tall" style={{ maxHeight: expanded ? '70vh' : '56vh' }}>
              {keyRows.length === 0 && <div className="mq-empty">No Key Exchange (Class 3) or Encryptor Initialisation Data (Class 23) messages yet. Load or rotate keys in Supervisor → Commissioning.</div>}
              {keyRows.map((r) => (
                <div key={r.id} className="mq-conv" style={{ borderColor: 'rgba(192,132,252,0.35)' }}>
                  <div className="mq-conv-h">
                    <span className="mq-cls" style={{ background: '#3b0764', color: '#e9d5ff' }}>C{r.cls}</span>
                    <span className="mono dim">{r.ts}</span>
                    <b style={{ color: r.dir === 'ATM→HOST' ? '#38bdf8' : '#c084fc' }}>{r.dir}</b>
                    <span className="dim" style={{ marginLeft: 'auto' }}>{CLASS_NAME[r.cls] ?? ''}</span>
                  </div>
                  <div className="mq-conv-b"><span>{r.summary}</span></div>
                  <div className="mono dim" style={{ fontSize: 10, wordBreak: 'break-all' }}>{r.raw}</div>
                  <div className="mq-rowbtns" style={{ marginTop: 4 }}>
                    <button className="btn sm" onClick={() => openParseFrame(r)}>Parse Key Frame</button>
                    <button className="btn sm ghost" onClick={() => download(`ndc_key_${r.id}_C${r.cls}_${stampName()}.txt`, formatParsedFrameReport(r, st), 'text/plain')}>↓ .TXT</button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* TAB 5: SEQUENCE LADDER */}
          {!parsedModal && tab === 'LADDER' && (
            <div className="mq-ladder" style={{ maxHeight: expanded ? '70vh' : '56vh' }}>
              {ladder.length === 0 && <div className="mq-empty">No traffic yet.</div>}
              <div className="mq-ladder-h"><span>ATM ({st.atmId} · LUNO {st.luno})</span><span>HOST ({st.hostMode})</span></div>
              {ladder.flatMap((c) =>
                [c.request, c.reply, ...c.followUps]
                  .filter((r): r is TraceRow => !!r)
                  .map((r) => (
                    <div key={r.id} className={`mq-lrow ${r.dir === 'ATM→HOST' ? 'up' : 'down'}`} onClick={() => openParseFrame(r)} style={{ cursor: 'pointer' }} title="Click to parse frame">
                      <div className="mq-lline"><i /><span className="mono">C{r.cls}</span></div>
                      <div className="mq-lcap">
                        {r.ts.slice(11)} {r.summary}
                        {r === c.reply && c.latencyMs !== null ? ` · ${c.latencyMs} ms` : ''}
                        {r === c.reply && c.rc ? ` · RC ${c.rc}` : ''}
                      </div>
                    </div>
                  ))
              )}
            </div>
          )}

          {/* TAB 6: ELECTRONIC JOURNAL (ejdata.log) & STATS */}
          {!parsedModal && tab === 'EJ_STATS' && (
            <div className="mq-stats" style={{ maxHeight: expanded ? '70vh' : '56vh' }}>
              <div className="mq-kpis">
                <div className="mq-kpi"><span>NDC Frames</span><b>{stats.frames}</b><small>↑{stats.up} ↓{stats.down}</small></div>
                <div className="mq-kpi"><span>Transactions</span><b>{stats.transactions}</b><small>{stats.noReply} no reply</small></div>
                <div className={`mq-kpi ${stats.approvalRate !== null && stats.approvalRate >= 80 ? 'good' : stats.approvalRate !== null ? 'bad' : ''}`}><span>Approval</span><b>{stats.approvalRate === null ? '-' : stats.approvalRate + '%'}</b><small>{stats.approved} ok / {stats.declined} dec</small></div>
                <div className="mq-kpi"><span>Host RTT</span><b>{stats.latency ? stats.latency.avg + ' ms' : '-'}</b><small>{stats.latency ? `p95 ${stats.latency.p95}ms · max ${stats.latency.max}ms` : '-'}</small></div>
                <div className="mq-kpi good"><span>Approved Cash</span><b className="mono">৳{(stats.amountApprovedMinor / 100).toLocaleString('en-US')}</b><small>{st.cassettes.map((c) => `C${c.id}:${c.count}`).join(' ')}</small></div>
              </div>

              <div className="mq-card">
                <div className="mq-head">
                  <h4>Electronic Journal (ejdata.log · {filteredEj.length} lines)</h4>
                  <div className="mq-rowbtns">
                    <input placeholder="Filter journal..." value={ejSearch} onChange={(e) => setEjSearch(e.target.value)} style={{ width: 170, padding: '4px 8px', fontSize: 11 }} />
                    <button className="btn sm ghost" onClick={() => doExport('ej')}>↓ Download EJ</button>
                  </div>
                </div>
                <div className="mono" style={{ maxHeight: 210, overflowY: 'auto', fontSize: 10.5, background: '#070c14', padding: 8, borderRadius: 8 }}>
                  {filteredEj.slice(0, 120).map((j) => (
                    <div key={j.id} style={{ color: j.level === 'ERR' ? '#f87171' : j.level === 'WARN' ? '#fbbf24' : j.level === 'TX' ? '#38bdf8' : '#cbd5e1', padding: '1px 0' }}>
                      <span className="dim">{j.ts.slice(11)}</span> [{j.level}] {j.text}
                    </div>
                  ))}
                  {filteredEj.length === 0 && <div className="dim">No journal lines match.</div>}
                </div>
              </div>

              <div className="mq-cols">
                <div className="mq-card">
                  <h4>APTRA Message Classes</h4>
                  {Object.entries(stats.byClass).map(([c, n]) => (
                    <div key={c} className="mq-hrow"><span>C{c} — {CLASS_NAME[c] ?? 'Custom'}</span><b>{n}</b></div>
                  ))}
                </div>
                <div className="mq-card">
                  <h4>Response Codes</h4>
                  {stats.rcCounts.length === 0 && <div className="dim">none yet</div>}
                  {stats.rcCounts.map((r) => (
                    <div key={r.rc} className="mq-hrow"><span>RC {r.rc} — {r.text}</span><b style={{ color: r.rc === '00' ? '#4ade80' : '#f87171' }}>{r.count}</b></div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <button className={`mq-nmon-btn ${pulse ?? ''}`} onClick={() => setOpen(!open)} title="Open NCR APTRA Advance NDC 05.02.00 Monitor">
        <span className="mq-pulse" />
        📡 NDC <span className="mono">↑{txCount} ↓{rxCount}</span>
        {stats.warnings > 0 && <span className="mq-badge warn">{stats.warnings}</span>}
      </button>
    </div>
  );
}
