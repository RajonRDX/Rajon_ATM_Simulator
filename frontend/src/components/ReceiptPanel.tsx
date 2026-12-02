import { useEffect, useRef, useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import { useAtm } from '../scene/hooks';
import { renderReceipt } from '../atm/receipt';

/** Receipt printer viewer: current printing receipt or browse the last printed receipts. */
export function ReceiptPanel({ engine, open, onClose }: { engine: AtmEngine; open: boolean; onClose: () => void }) {
  const st = useAtm(engine);
  const host = useRef<HTMLDivElement>(null);
  const [idx, setIdx] = useState(0);
  const printing = st.receipt.status === 'PRINTING' || st.receipt.status === 'PRESENTED';
  const visible = open || printing;
  const rec = st.receipts[Math.min(idx, Math.max(0, st.receipts.length - 1))];

  useEffect(() => {
    if (printing) setIdx(0);
  }, [st.receipt.id, printing]);

  useEffect(() => {
    if (!host.current) return;
    host.current.innerHTML = '';
    if (!rec) return;
    const r = renderReceipt(rec.rows, rec.cols, 1.4);
    r.canvas.style.width = `${Math.round(r.width)}px`;
    r.canvas.style.maxWidth = '100%';
    host.current.appendChild(r.canvas);
  }, [rec?.id, visible]); // eslint-disable-line

  if (!visible) return null;
  return (
    <div className="panel receipt">
      <div className="ptitle">
        <b>Receipt printer</b>
        <span className={`pill ${st.receipt.status === 'PRESENTED' ? 'OK' : 'LOW'}`}>{st.receipt.status}</span>
        {!printing && (
          <button className="wdel" onClick={onClose}>
            ✕
          </button>
        )}
      </div>
      {rec ? (
        <>
          <div className="dim">
            #{rec.id} · {rec.title} · {rec.ts} · {rec.hostFormatted ? 'HOST format' : 'ATM default format'}
          </div>
          <div className="rpaper" ref={host} />
          <div className="btns">
            <button className="btn sm ghost" disabled={idx >= st.receipts.length - 1} onClick={() => setIdx(idx + 1)}>
              ◀ Older
            </button>
            <button className="btn sm ghost" disabled={idx <= 0} onClick={() => setIdx(idx - 1)}>
              Newer ▶
            </button>
            {st.receipt.status === 'PRESENTED' && (
              <button className="btn sm" onClick={() => engine.takeReceipt()}>
                Take receipt
              </button>
            )}
          </div>
        </>
      ) : (
        <div className="dim">No receipt printed yet.</div>
      )}
    </div>
  );
}
