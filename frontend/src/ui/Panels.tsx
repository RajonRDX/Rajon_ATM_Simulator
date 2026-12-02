import { useEffect, useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import { DEPOSIT_DENOMS, MAX_DEP_PER_DENOM, depositTotals } from '../atm/engine';
import type { NoteLine, ReceiptCopy } from '../atm/types';
import { noteColor, noteUrl } from '../atm/banknote';
import { parseReceiptLine, receiptToText } from '../atm/receipt';
import { useAtm } from '../scene/hooks';
import { taka } from '../atm/util';

function mergeByDenom(lines: NoteLine[]): { denom: number; count: number }[] {
  const m = new Map<number, number>();
  lines.forEach((n) => m.set(n.denom, (m.get(n.denom) || 0) + n.count));
  return Array.from(m.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([denom, count]) => ({ denom, count }));
}

/** A fanned stack of one denomination: every note is drawn (up to 14), with the count badge. */
function NoteFan({ denom, count }: { denom: number; count: number }) {
  const shown = Math.min(count, 14);
  return (
    <div className="fan" style={{ height: 58 + shown * 3 }}>
      {Array.from({ length: shown }).map((_, i) => (
        <img key={i} src={noteUrl(denom)} alt="" style={{ left: i * 5, top: i * 3, zIndex: i }} />
      ))}
      <span className="fanbadge" style={{ background: noteColor(denom) }}>
        × {count}
      </span>
    </div>
  );
}

// ----------------------------------------------------------------------------- deposit: cash tray
export function CashTray({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  if (st.phase !== 'DEPOSIT') return null;
  const d = st.deposit;
  const { count, amount } = depositTotals(d.notes);
  return (
    <div className="panel">
      <div className="ptitle">
        <b>Cash to deposit</b>
        <span>click a note to add it to the bundle</span>
      </div>
      {DEPOSIT_DENOMS.map((denom, i) => {
        const n = d.notes[String(denom)] || 0;
        return (
          <div key={denom} className={`trow ${d.sel === i ? 'on' : ''}`} onClick={() => engine.depositSelect(i)}>
            <img
              className="tnote"
              src={noteUrl(denom)}
              alt={`BDT ${denom}`}
              title={`Add one ৳${denom} note`}
              onClick={(e) => {
                e.stopPropagation();
                engine.depositAdd(denom, 1);
              }}
            />
            <div className="tctl">
              <div className="tbtns">
                <button onClick={(e) => (e.stopPropagation(), engine.depositAdd(denom, -1))}>−</button>
                <input
                  value={n}
                  inputMode="numeric"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => engine.depositSet(denom, parseInt(e.target.value.replace(/\D/g, '') || '0', 10))}
                />
                <button onClick={(e) => (e.stopPropagation(), engine.depositAdd(denom, 1))}>+</button>
                <button onClick={(e) => (e.stopPropagation(), engine.depositAdd(denom, 5))}>+5</button>
                <button onClick={(e) => (e.stopPropagation(), engine.depositAdd(denom, 10))}>+10</button>
              </div>
              <small>{n ? `${n} × ৳${denom.toLocaleString('en-US')} = ${taka(n * denom)}` : `৳${denom.toLocaleString('en-US')} notes · max ${MAX_DEP_PER_DENOM}`}</small>
            </div>
          </div>
        );
      })}
      <div className="ptotal">
        <span>
          {count} note{count === 1 ? '' : 's'}
        </span>
        <b>{taka(amount)}</b>
      </div>
      <button className="btn wide" disabled={!count} onClick={() => engine.insertDepositNotes()}>
        Insert notes into the ATM
      </button>
    </div>
  );
}

// ----------------------------------------------------------------------------- dispense: live count + cash in hand
export function CashPanel({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  const d = st.dispenser;

  if (d.status === 'COUNTING' || d.status === 'PRESENTED') {
    let left = d.counted;
    const amount = d.notes.reduce((a, n) => a + n.denom * n.count, 0);
    return (
      <div className="panel">
        <div className="ptitle">
          <b>Cash dispenser</b>
          <span>{d.status === 'COUNTING' ? 'counting notes…' : 'notes are waiting at the shutter'}</span>
        </div>
        {d.notes.map((n, i) => {
          const done = Math.min(n.count, left);
          left -= done;
          return (
            <div key={i} className="crow">
              <img className="cnote" src={noteUrl(n.denom)} alt="" />
              <div className="cmid">
                <div className="row">
                  <span>
                    Cassette {n.cassette ?? '-'} · ৳{n.denom.toLocaleString('en-US')}
                  </span>
                  <b>
                    {done} / {n.count}
                  </b>
                </div>
                <div className="bar">
                  <i style={{ width: `${(done / Math.max(1, n.count)) * 100}%`, background: noteColor(n.denom) }} />
                </div>
              </div>
            </div>
          );
        })}
        <div className="ptotal">
          <span>
            {d.counted} of {d.total} notes counted
          </span>
          <b>{taka(amount)}</b>
        </div>
        {d.status === 'PRESENTED' && (
          <button className="btn wide" onClick={() => engine.takeCash()}>
            Take the cash
          </button>
        )}
      </div>
    );
  }

  const cash = st.lastCash;
  if (!cash) return null;
  const list = mergeByDenom(cash.notes);
  const total = list.reduce((a, n) => a + n.count, 0);
  return (
    <div className="panel">
      <div className="ptitle">
        <b>{cash.kind === 'WITHDRAWAL' ? 'Cash in your hand' : 'Notes returned to you'}</b>
        <span>
          {cash.ts.slice(11)}
          {cash.ref ? ` · ref ${cash.ref}` : ''}
        </span>
      </div>
      <div className="fans">
        {list.map((n) => (
          <div key={n.denom} className="fanbox">
            <NoteFan denom={n.denom} count={n.count} />
            <small>
              {n.count} × ৳{n.denom.toLocaleString('en-US')} = <b>{taka(n.count * n.denom)}</b>
            </small>
          </div>
        ))}
      </div>
      <div className="ptotal">
        <span>
          {total} note{total === 1 ? '' : 's'} counted
        </span>
        <b>{taka(cash.amount)}</b>
      </div>
      <button className="btn wide ghost" onClick={() => engine.dismissCash()}>
        Put the cash away
      </button>
    </div>
  );
}

// ----------------------------------------------------------------------------- receipt paper
export function ReceiptPaper({ lines, feed }: { lines: string[]; feed?: boolean }) {
  return (
    <div className={`paper ${feed ? 'feed' : ''}`}>
      <div className="paperin">
        {lines.map((raw, i) => {
          const l = parseReceiptLine(raw);
          if (l.rule) return <div key={i} className={`rl rule ${l.rule}`} />;
          return (
            <div key={i} className={`rl ${l.align} ${l.bold ? 'bold' : ''} ${l.wide ? 'wide' : ''}`}>
              {l.text || ' '}
            </div>
          );
        })}
      </div>
      <div className="tear" />
    </div>
  );
}

/** Live view of the receipt printer, plus a viewer for receipts already printed. */
export function ReceiptPanel({ engine, view, onClose }: { engine: AtmEngine; view: ReceiptCopy | null; onClose: () => void }) {
  const st = useAtm(engine);
  const r = st.receipt;
  const live = r.status === 'PRINTING' || r.status === 'PRESENTED';
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [view?.id, r.id]);

  if (!live && !view) return null;
  const lines = live ? r.lines : view!.lines;
  return (
    <div className="panel">
      <div className="ptitle">
        <b>{live ? 'Receipt printer' : 'Receipt copy'}</b>
        <span>{live ? (r.status === 'PRINTING' ? 'printing…' : 'ready - take your receipt') : view!.ts}</span>
      </div>
      <div className="printer">
        <div className="pslot" />
        <ReceiptPaper key={live ? `live-${r.id}` : `view-${view!.id}`} lines={lines} feed={live} />
      </div>
      <div className="btns">
        {live && r.status === 'PRESENTED' && (
          <button className="btn" onClick={() => engine.takeReceipt()}>
            Take the receipt
          </button>
        )}
        <button
          className="btn ghost"
          onClick={() => {
            navigator.clipboard?.writeText(receiptToText(lines)).then(
              () => setCopied(true),
              () => setCopied(false)
            );
          }}
        >
          {copied ? 'Copied' : 'Copy text'}
        </button>
        {!live && (
          <button className="btn ghost" onClick={onClose}>
            Close
          </button>
        )}
      </div>
    </div>
  );
}

/** List of the receipts printed in this browser (newest first). */
export function ReceiptHistory({ engine, onPick, onClose }: { engine: AtmEngine; onPick: (r: ReceiptCopy) => void; onClose: () => void }) {
  const st = useAtm(engine);
  const list = [...st.receipts].reverse();
  const title = (r: ReceiptCopy) => {
    const body = r.lines.map(parseReceiptLine).filter((l) => !l.rule && l.text.trim());
    return (body.find((l) => /WITHDRAWAL|DEPOSIT|BALANCE|STATEMENT|PIN|NOT COMPLETED|NOT TAKEN/i.test(l.text)) ?? body[0])?.text.trim() ?? 'RECEIPT';
  };
  return (
    <div className="popover">
      <div className="ptitle">
        <b>Printed receipts</b>
        <button className="wclear" onClick={onClose}>
          ✕
        </button>
      </div>
      {list.length === 0 && <div className="wnote">No receipt has been printed yet.</div>}
      {list.map((r) => (
        <button key={r.id} className="hrow" onClick={() => onPick(r)}>
          <span>{title(r).slice(0, 30)}</span>
          <small>
            {r.ts.slice(5, 16)} {r.taken ? '' : '· not taken'}
          </small>
        </button>
      ))}
    </div>
  );
}
