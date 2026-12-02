import { useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import type { WalletCard } from '../atm/types';
import { useAtm } from '../scene/hooks';
import { maskPan } from '../atm/util';

function scheme(pan: string): { cls: string; label: string } {
  if (pan[0] === '4') return { cls: 'visa', label: 'VISA' };
  if (pan[0] === '5' || pan[0] === '2') return { cls: 'mc', label: 'MASTERCARD' };
  return { cls: 'oth', label: 'DEBIT' };
}

function fmtPan(pan: string) {
  return pan.replace(/(\d{4})(?=\d)/g, '$1 ');
}

export function CardFace({ card, state }: { card: WalletCard; state?: string }) {
  const sc = scheme(card.pan);
  return (
    <div className={`cface ${sc.cls} cface-modern`}>
      <div className="cface-sheen" />
      <div className="crow" style={{ position: 'relative', zIndex: 1 }}>
        <span className="cbrand">{sc.label}</span>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          {card.chip && (
            <span className="cstate" title={`EMV ${card.chip.profile} · AID ${card.chip.aid} · KCV ${card.chip.icc_mk_kcv}`}>
              EMV · ATC {card.chip.state.atc}
            </span>
          )}
          {state && (
            <span className="cstate" style={{ background: '#f59e0b', color: '#1c1100', fontWeight: 800 }}>
              {state}
            </span>
          )}
        </div>
      </div>
      <div className="crow" style={{ position: 'relative', zIndex: 1 }}>
        <div className="cchip" />
        <span style={{ opacity: 0.75, fontSize: 13 }} title="Contactless & EMV Chip">
          )))
        </span>
      </div>
      <div className="cpan" style={{ position: 'relative', zIndex: 1 }}>
        {fmtPan(card.pan)}
      </div>
      <div className="crow" style={{ position: 'relative', zIndex: 1 }}>
        <span className="cname">{card.name}</span>
        <span className="cexp">
          {card.expiry.slice(2)}/{card.expiry.slice(0, 2)}
        </span>
      </div>
    </div>
  );
}

export function WalletPanel({ engine, onInserted }: { engine: AtmEngine; onInserted: () => void }) {
  const st = useAtm(engine);
  const [pan, setPan] = useState('');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<WalletCard | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState(true);

  const canInsert = st.mode === 'IN_SERVICE' && st.phase === 'IDLE' && st.cardSlot === 'EMPTY';

  const search = async () => {
    setBusy(true);
    setFound(null);
    const r = await engine.lookupCard(pan);
    setBusy(false);
    setMsg({ ok: r.ok, text: r.message });
    if (r.ok && r.card) setFound(r.card);
  };

  const inWallet = (p: string) => st.wallet.some((w) => w.pan === p);

  return (
    <div className={`wallet2 wallet-modern ${open ? '' : 'min'}`}>
      <div className="wtitle2" onClick={() => setOpen(!open)}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>💳 Card Wallet</span>
          <span className="pill" style={{ background: '#132a42', color: '#7dd3fc', fontSize: 10 }}>
            {st.wallet.length}
          </span>
        </span>
        <span style={{ color: '#64748b' }}>{open ? '▾' : '▸'}</span>
      </div>
      {open && (
        <>
          <div className="wsearch">
            <input
              inputMode="numeric"
              placeholder="Lookup card by PAN (13–19 digits)"
              value={pan}
              onChange={(e) => setPan(e.target.value.replace(/[^\d ]/g, ''))}
              onKeyDown={(e) => e.key === 'Enter' && pan.trim() && search()}
            />
            <button className="btn sm" disabled={busy || !pan.trim()} onClick={search}>
              {busy ? '…' : 'Find'}
            </button>
          </div>
          {msg && <div className={`wmsg ${msg.ok ? 'ok' : 'bad'}`}>{msg.text}</div>}
          {found && (
            <div className="wfound">
              <CardFace card={found} />
              <div className="btns">
                {inWallet(found.pan) ? (
                  <span className="dim">Already saved in wallet</span>
                ) : (
                  <button
                    className="btn sm"
                    onClick={() => {
                      engine.addToWallet(found);
                      setFound(null);
                      setPan('');
                      setMsg({ ok: true, text: 'Card saved to your wallet.' });
                    }}
                  >
                    ★ Save to Wallet
                  </button>
                )}
                <button className="btn sm ghost" onClick={() => setFound(null)}>
                  Close
                </button>
              </div>
            </div>
          )}
          <div className="wlist">
            {st.wallet.length === 0 && (
              <div className="dim" style={{ padding: '4px 2px' }}>
                No cards saved yet. Search a Host PAN above to add an EMV chip card.
              </div>
            )}
            {st.wallet.map((w) => {
              const gone = st.retained.includes(w.pan) || st.card?.pan === w.pan;
              return (
                <div key={w.pan} className="witem">
                  <button
                    className="wins"
                    disabled={!canInsert || gone}
                    title={canInsert ? `Click to insert ${maskPan(w.pan)}` : 'ATM is busy or out of service'}
                    onClick={() => {
                      engine.insertCard(w.pan);
                      onInserted();
                    }}
                  >
                    <CardFace card={w} state={gone ? (st.retained.includes(w.pan) ? 'RETAINED' : 'IN ATM') : undefined} />
                  </button>
                  <button className="wdel" title="Remove from wallet" onClick={() => engine.removeFromWallet(w.pan)}>
                    ✕
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
