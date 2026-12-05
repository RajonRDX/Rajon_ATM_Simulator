import { useEffect, useRef, useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import type { CardHit } from '../atm/host';
import { useAtm } from '../scene/hooks';
import { cardScheme, luhnOk, maskPan, niceName } from '../atm/util';

/**
 * Favourite-card wallet. Nothing is listed until the user searches a card by PAN
 * (full number or any 4+ digits of it) and adds it. Card faces never show a PIN.
 */
export function Wallet({ engine, onInsert }: { engine: AtmEngine; onInsert: () => void }) {
  const st = useAtm(engine);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<CardHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [manual, setManual] = useState({ name: '', expiry: '' });
  const seq = useRef(0);

  const digits = q.replace(/\D/g, '');
  const canInsert = st.mode === 'IN_SERVICE' && st.phase === 'IDLE' && st.cardSlot === 'EMPTY';

  useEffect(() => {
    setMsg('');
    if (digits.length < 4) {
      setHits(null);
      setBusy(false);
      return;
    }
    const mine = ++seq.current;
    setBusy(true);
    const timer = window.setTimeout(async () => {
      const res = await engine.searchCards(digits);
      if (mine !== seq.current) return;
      setHits(res);
      setBusy(false);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [digits, engine, st.hostMode, st.hostUrl]);

  const add = (c: { pan: string; name: string; expiry: string; source: 'HOST' | 'LOCAL' | 'MANUAL' }) => {
    const res = engine.walletAdd(c);
    setMsg(res.message);
    if (res.ok) {
      setQ('');
      setHits(null);
      setManual({ name: '', expiry: '' });
    }
  };

  const fullPan = /^\d{12,19}$/.test(digits);
  const expiryDigits = manual.expiry.replace(/\D/g, '');
  // typed as MM/YY on the card face, stored as YYMM like track 2
  const expiryYYMM = expiryDigits.length === 4 ? `${expiryDigits.slice(2)}${expiryDigits.slice(0, 2)}` : '';
  const inWallet = (pan: string) => st.wallet.some((w) => w.pan === pan);

  return (
    <div className="wallet">
      <div className="wtitle">
        <b>My wallet</b>
        <span>{st.wallet.length ? `${st.wallet.length} saved · click a card to insert` : 'search a card by PAN to add it'}</span>
      </div>

      <div className="wsearch">
        <span className="wicon">⌕</span>
        <input
          value={q}
          inputMode="numeric"
          placeholder="Search card by PAN (4+ digits)…"
          onChange={(e) => setQ(e.target.value.replace(/[^\d ]/g, '').slice(0, 23))}
        />
        {q && (
          <button className="wclear" title="Clear" onClick={() => setQ('')}>
            ✕
          </button>
        )}
      </div>

      {digits.length >= 4 && (
        <div className="wresults">
          {busy && <div className="wnote">Searching…</div>}
          {!busy && hits && hits.length === 0 && <div className="wnote">No card found on the host for “{digits}”.</div>}
          {!busy &&
            hits &&
            hits.map((h) => (
              <div key={h.pan} className="whit">
                <div>
                  <div className="mono">{maskPan(h.pan)}</div>
                  <small>
                    {niceName(h.name)} · {cardScheme(h.pan)} · {h.status}
                  </small>
                </div>
                <button className="btn sm" disabled={inWallet(h.pan)} onClick={() => add({ pan: h.pan, name: h.name, expiry: h.expiry, source: h.source })}>
                  {inWallet(h.pan) ? 'Saved' : '+ Add'}
                </button>
              </div>
            ))}
          {!busy && hits && fullPan && !hits.some((h) => h.pan === digits) && !inWallet(digits) && (
            <div className="wmanual">
              <div className="wnote">
                Add {maskPan(digits)} by hand{luhnOk(digits) ? '' : ' (check digit looks wrong)'}:
              </div>
              <div className="row">
                <input placeholder="NAME ON CARD" value={manual.name} onChange={(e) => setManual({ ...manual, name: e.target.value.toUpperCase() })} />
                <input
                  placeholder="MM/YY"
                  style={{ width: 70 }}
                  value={manual.expiry}
                  onChange={(e) => {
                    const v = e.target.value.replace(/\D/g, '').slice(0, 4);
                    setManual({ ...manual, expiry: v.length > 2 ? `${v.slice(0, 2)}/${v.slice(2)}` : v });
                  }}
                />
                <button className="btn sm" disabled={!expiryYYMM} onClick={() => add({ pan: digits, name: manual.name, expiry: expiryYYMM, source: 'MANUAL' })}>
                  + Add
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {msg && <div className="wnote ok">{msg}</div>}

      <div className="wcards">
        {st.wallet.map((a) => {
          const inAtm = st.card?.pan === a.pan;
          const retained = st.retained.includes(a.pan);
          const scheme = cardScheme(a.pan);
          return (
            <div key={a.pan} className="wslot">
              <button
                disabled={!canInsert || inAtm || retained}
                className={`wcard ${scheme}`}
                title={canInsert ? 'Insert this card' : 'The ATM is busy'}
                onClick={() => {
                  engine.insertCard(a.pan);
                  onInsert();
                }}
              >
                <div className="wrow">
                  <small>{st.bankName.slice(0, 13)}</small>
                  <b>{scheme}</b>
                </div>
                <i className="wchip" />
                <span>{maskPan(a.pan).replace(/(.{4})(?=.)/g, '$1 ')}</span>
                <div className="wrow">
                  <em>{retained ? 'RETAINED BY ATM' : inAtm ? 'IN THE ATM' : niceName(a.name).slice(0, 18)}</em>
                  <em>
                    {a.expiry.slice(2)}/{a.expiry.slice(0, 2)}
                  </em>
                </div>
              </button>
              {!inAtm && (
                <button className="wdel" title="Remove from wallet" onClick={() => engine.walletRemove(a.pan)}>
                  ✕
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
