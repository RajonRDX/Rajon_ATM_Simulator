import { useEffect, useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import { useAtm } from '../scene/hooks';
import { noteDataUrl } from '../atm/notes';
import { bdt } from '../atm/util';

/** Shows the notes being dispensed (or returned) with a live count. */
export function CashPanel({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  const d = st.dispenser;
  const [, tick] = useState(0);
  useEffect(() => {
    if (d.status !== 'COUNTING') return;
    const t = setInterval(() => tick((x) => x + 1), 80);
    return () => clearInterval(t);
  }, [d.status, d.id]);

  if (st.phase !== 'TAKE_CASH' || d.notes.length === 0) return null;
  const ret = d.kind === 'RETURN';
  const p = d.status === 'COUNTING' ? Math.max(0, Math.min(1, (Date.now() - d.startedAt) / Math.max(1, d.durationMs))) : 1;
  const total = d.notes.reduce((a, n) => a + n.count * n.denom, 0);
  const cnt = d.notes.reduce((a, n) => a + n.count, 0);
  const shown = d.notes.reduce((a, n) => a + Math.floor(n.count * p), 0);

  return (
    <div className="panel cash">
      <div className="ptitle">
        <b>{ret ? 'Notes returned' : 'Cash dispensed'}</b>
        <span className={`pill ${d.status === 'PRESENTED' ? 'OK' : 'LOW'}`}>{d.status}</span>
      </div>
      <div className="cstack">
        {d.notes.map((n) => {
          const k = Math.floor(n.count * p);
          return (
            <div key={n.denom} className="crowx">
              <div className="stackimg">
                {Array.from({ length: Math.min(6, Math.max(1, Math.ceil((k / Math.max(n.count, 1)) * Math.min(6, n.count)))) }).map((_, i) => (
                  <img key={i} src={noteDataUrl(n.denom)} style={{ transform: `translate(${i * 4}px, ${-i * 4}px)` }} alt="" />
                ))}
              </div>
              <div className="cinfo">
                <b>
                  {k} / {n.count} × {n.denom}
                </b>
                <span>{bdt(k * n.denom)}</span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="dtotal">
        <div>
          <small>NOTES</small>
          <b>
            {shown} / {cnt}
          </b>
        </div>
        <div className="big">
          <small>TOTAL</small>
          <b>{bdt(total)}</b>
        </div>
      </div>
      {!ret && d.picked.some((x) => x > 0) && (
        <div className="picks">
          {d.picked.map((x, i) => (
            <span key={i} className={x ? 'on' : ''}>
              C{i + 1}: {x}
            </span>
          ))}
        </div>
      )}
      <div className="bar">
        <i style={{ width: `${p * 100}%` }} />
      </div>
      <button className="btn" disabled={d.status !== 'PRESENTED'} onClick={() => engine.takeCash()}>
        {d.status === 'PRESENTED' ? (ret ? 'Take notes' : 'Take cash') : 'Counting…'}
      </button>
    </div>
  );
}
