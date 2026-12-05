import { useEffect, useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import { useAtm } from '../scene/hooks';
import { DEPOSIT_DENOMS, MAX_DEPOSIT_NOTES, countOfNotes, totalOfNotes } from '../atm/cash';
import { noteDataUrl } from '../atm/notes';
import { bdt } from '../atm/util';

export function DepositPanel({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  const [bulk, setBulk] = useState(10);
  const [lastDenom, setLastDenom] = useState<number | null>(null);
  const [feedSeq, setFeedSeq] = useState(0);
  const [feedCount, setFeedCount] = useState(0);
  const d = st.deposit;

  useEffect(() => {
    if (st.phase !== 'DEPOSIT') {
      setLastDenom(null);
      setFeedCount(0);
    }
  }, [st.phase]);

  if (st.phase !== 'DEPOSIT') return null;
  const isReview = d.status === 'REVIEW';
  const live = d.status === 'ACCEPTING' || d.status === 'COUNTING';
  const canAct = live || isReview;
  const busy = d.status === 'COUNTING' || d.status === 'STACKING';
  const total = totalOfNotes(d.notes);
  const n = countOfNotes(d.notes);
  const rows = Object.entries(d.notes)
    .filter(([, cnt]) => cnt > 0)
    .map(([den, cnt]) => ({ denom: +den, count: cnt }))
    .sort((a, b) => b.denom - a.denom);

  const insert = (den: number, cnt: number) => {
    setLastDenom(den);
    setFeedCount(cnt);
    setFeedSeq((x) => x + 1);
    engine.depositInsert(den, cnt);
  };

  return (
    <div className="panel deposit deposit-v2">
      <div className="ptitle">
        <b>{isReview ? 'Review & confirm deposit' : 'Cash deposit · CRM note counter'}</b>
        <span className={`pill ${isReview || d.status === 'STACKING' ? 'OK' : live ? 'OK' : 'LOW'}`}>
          {isReview ? 'READY TO CONFIRM' : d.status}
        </span>
      </div>

      {/* Live Animated Escrow Feeder Visual */}
      <div className={`dep-stage ${busy ? 'busy' : d.status === 'RETURNING' ? 'ret' : ''}`}>
        <div className="dep-slot-bar">
          <span className="dep-led" />
          <span className="dep-slot-lbl">
            {d.status === 'STACKING'
              ? 'VAULTING NOTES INTO CASSETTES…'
              : d.status === 'COUNTING'
                ? `FEEDING & VALIDATING ${feedCount} × ৳${lastDenom ?? ''}…`
                : isReview
                  ? `COUNTED ${n} NOTE${n === 1 ? '' : 'S'} · CHECK SCREEN & CONFIRM`
                  : d.status === 'RETURNING'
                    ? 'RETURNING ESCROW NOTES TO SHUTTER…'
                    : 'ESCROW SHUTTER OPEN — INSERT NOTES'}
          </span>
        </div>
        {!isReview && (
          <div className="dep-feed-track">
            {lastDenom && (
              <div key={feedSeq} className={`dep-fly-wrap ${d.status === 'RETURNING' ? 'out' : 'in'}`}>
                <img src={noteDataUrl(lastDenom)} alt={`${lastDenom} BDT`} className="dep-fly-note" />
                <span className="dep-fly-badge">+{feedCount} × ৳{lastDenom}</span>
              </div>
            )}
            {!lastDenom && <span className="dep-idle-txt">Click any banknote below to feed into the 3D cash-in slot</span>}
          </div>
        )}
        {busy && (
          <div className="dep-progress">
            <i />
          </div>
        )}
      </div>

      {/* REVIEW MODE: Breakdown table of counted notes + Add More + Confirm */}
      {isReview ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11, color: '#9db3c8' }}>
            Verify the notes you inserted below (also shown on the ATM screen), add more notes if needed, or confirm to credit your account.
          </div>
          <div style={{ background: '#070e1a', border: '1px solid #1e3552', borderRadius: 8, padding: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
            {rows.map((r) => (
              <div key={r.denom} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderBottom: '1px solid #132238', paddingBottom: 4 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <img src={noteDataUrl(r.denom)} alt={`৳${r.denom}`} style={{ height: 24, borderRadius: 3 }} />
                  <span className="mono" style={{ color: '#e2e8f0' }}>
                    ৳{r.denom.toLocaleString('en-US')} × <b>{r.count}</b>
                  </span>
                </div>
                <b className="mono" style={{ color: '#ffcf4a' }}>{bdt(r.denom * r.count)}</b>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="dgrid">
            {DEPOSIT_DENOMS.map((den) => {
              const cnt = d.notes[den] ?? 0;
              return (
                <div key={den} className={`dnote ${cnt ? 'has' : ''}`}>
                  <img
                    src={noteDataUrl(den)}
                    alt={`${den} taka`}
                    style={{ cursor: live ? 'pointer' : 'default' }}
                    title={live ? `Click to feed 1 × ৳${den}` : ''}
                    onClick={() => live && insert(den, 1)}
                  />
                  <span className="badge">{cnt}</span>
                  <div className="dbtn">
                    <button disabled={!live} onClick={() => insert(den, 1)}>
                      +1
                    </button>
                    <button disabled={!live} onClick={() => insert(den, 5)}>
                      +5
                    </button>
                    <button disabled={!live} onClick={() => insert(den, bulk)}>
                      +{bulk}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="row">
            <label className="inl">
              Bulk size
              <input
                type="number"
                min={1}
                max={MAX_DEPOSIT_NOTES}
                value={bulk}
                onChange={(e) => setBulk(Math.max(1, Math.min(MAX_DEPOSIT_NOTES, +e.target.value || 1)))}
              />
            </label>
            <button className="btn sm ghost" disabled={!live} onClick={() => engine.depositInsertDamaged()}>
              Insert damaged note
            </button>
          </div>
        </>
      )}

      <div className="dtotal">
        <div>
          <small>NOTES COUNTED</small>
          <b>{n}</b>
        </div>
        <div>
          <small>REJECTED</small>
          <b>{d.rejected}</b>
        </div>
        <div className="big">
          <small>TOTAL SUM</small>
          <b>{bdt(total)}</b>
        </div>
      </div>

      <div className="btns">
        {isReview && (
          <button
            className="btn"
            style={{ background: '#0284c7' }}
            onClick={() => engine.depositAddMore()}
          >
            + Add more notes
          </button>
        )}
        <button className="btn warn" disabled={!canAct} onClick={() => engine.depositCancel()}>
          Cancel · return
        </button>
        <button
          className="btn"
          style={{ background: 'linear-gradient(135deg, #10b981, #059669)', flex: 1 }}
          disabled={!canAct || total === 0}
          onClick={() => engine.depositConfirm()}
        >
          Confirm deposit ({bdt(total)})
        </button>
      </div>
    </div>
  );
}
