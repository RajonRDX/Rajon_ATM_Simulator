import { useEffect, useState } from 'react';
import type { AtmEngine } from '../atm/engine';
import type { EntryModePref, WalletCard } from '../atm/types';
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
  const isOff = Boolean(card.isOffUs || card.hostOrigin === 'WAY4_PEER');
  const hasChip = Boolean(card.chip || card.hasEmvChip);
  return (
    <div className={`cface ${sc.cls} cface-modern`}>
      <div className="cface-sheen" />
      <div className="crow" style={{ position: 'relative', zIndex: 1 }}>
        <span className="cbrand">{sc.label}</span>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <span
            className="cstate"
            style={{
              background: isOff ? 'rgba(6,182,212,0.22)' : 'rgba(16,185,129,0.22)',
              color: isOff ? '#67e8f9' : '#6ee7b7',
              border: `1px solid ${isOff ? 'rgba(34,211,238,0.45)' : 'rgba(52,211,153,0.45)'}`
            }}
          >
            {isOff ? 'OFF-US · WAY4' : 'ON-US'}
          </span>
          {hasChip && (
            <span
              className="cstate"
              title={card.chip ? `EMV ${card.chip.profile} · AID ${card.chip.aid}` : 'EMV 4.4 Chip Ready'}
            >
              {card.chip ? `EMV · ATC ${card.chip.state.atc}` : 'EMV CHIP'}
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

type WalletTab = 'SAVED' | 'ONUS' | 'OFFUS';

const ENTRY_MODES: { id: EntryModePref; label: string; title: string }[] = [
  { id: '05', label: 'Chip 05', title: 'Contact EMV Chip Insert (DE22=051)' },
  { id: '07', label: 'Tap 07', title: 'Contactless EMV Tap (DE22=071)' },
  { id: '02', label: 'Mag 02', title: 'Magstripe Swipe Only (DE22=021)' },
  { id: '80', label: 'Fallback 80', title: 'Simulate Chip Read Fail Fallback (DE22=801)' }
];

export function WalletPanel({ engine, onInserted }: { engine: AtmEngine; onInserted: () => void }) {
  const st = useAtm(engine);
  const [pan, setPan] = useState('');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<WalletCard | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState(true);
  const [wTab, setWTab] = useState<WalletTab>('SAVED');
  const [dirBusy, setDirBusy] = useState(false);
  const [localCards, setLocalCards] = useState<WalletCard[]>([]);
  const [peerCards, setPeerCards] = useState<WalletCard[]>([]);
  const [peerReachable, setPeerReachable] = useState(false);

  const canInsert = st.mode === 'IN_SERVICE' && st.phase === 'IDLE' && st.cardSlot === 'EMPTY';

  const loadDirectory = async () => {
    setDirBusy(true);
    const dir = await engine.fetchCardDirectory();
    setLocalCards(dir.local);
    setPeerCards(dir.peer);
    setPeerReachable(dir.peerReachable);
    setDirBusy(false);
  };

  useEffect(() => {
    if (open && (wTab === 'ONUS' || wTab === 'OFFUS' || (localCards.length === 0 && peerCards.length === 0))) {
      void loadDirectory();
    }
  }, [open, wTab, st.hostUrl, st.hostMode]); // eslint-disable-line

  const search = async () => {
    setBusy(true);
    setFound(null);
    const r = await engine.lookupCard(pan);
    setBusy(false);
    setMsg({ ok: r.ok, text: r.message });
    if (r.ok && r.card) setFound(r.card);
  };

  const inWallet = (p: string) => st.wallet.some((w) => w.pan === p);

  const saveAndInsert = (card: WalletCard) => {
    if (!inWallet(card.pan)) engine.addToWallet(card);
    engine.insertCard(card.pan);
    onInserted();
  };

  const renderDirectoryList = (cards: WalletCard[], emptyHint: string) => (
    <div className="wlist">
      {cards.length === 0 && (
        <div className="dim" style={{ padding: '6px 2px', fontSize: 11 }}>
          {dirBusy ? 'Loading Host card directory…' : emptyHint}
        </div>
      )}
      {cards.map((c) => {
        const gone = st.retained.includes(c.pan) || st.card?.pan === c.pan;
        const saved = inWallet(c.pan);
        return (
          <div key={c.pan} className="witem" style={{ flexDirection: 'column', gap: 4 }}>
            <button
              className="wins"
              disabled={!canInsert || gone}
              title={canInsert ? `Save & Insert ${maskPan(c.pan)}` : 'ATM is busy or out of service'}
              onClick={() => saveAndInsert(c)}
            >
              <CardFace card={c} state={gone ? (st.retained.includes(c.pan) ? 'RETAINED' : 'IN ATM') : undefined} />
            </button>
            <div style={{ display: 'flex', gap: 4, width: '100%' }}>
              <button
                className="btn sm"
                style={{ flex: 1, padding: '3px 6px', fontSize: 10 }}
                disabled={!canInsert || gone}
                onClick={() => saveAndInsert(c)}
              >
                Insert Now
              </button>
              {!saved && (
                <button
                  className="btn sm ghost"
                  style={{ padding: '3px 8px', fontSize: 10 }}
                  onClick={() => {
                    engine.addToWallet(c);
                    setMsg({ ok: true, text: `Saved ${maskPan(c.pan)} to Wallet.` });
                  }}
                >
                  ★ Save
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );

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
          {/* Compact Card Interface Selector */}
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 6 }}>
            {ENTRY_MODES.map((m) => (
              <button
                key={m.id}
                className={`btn sm ${st.entryModePref === m.id ? '' : 'ghost'}`}
                style={{ padding: '3px 7px', fontSize: 10, flex: '1 1 auto' }}
                title={m.title}
                onClick={() => engine.setEntryModePref(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* 3-Tab Switcher: Saved | On-Us | Off-Us */}
          <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
            <button
              className={`btn sm ${wTab === 'SAVED' ? '' : 'ghost'}`}
              style={{ padding: '3px 7px', fontSize: 10 }}
              onClick={() => setWTab('SAVED')}
            >
              Saved ({st.wallet.length})
            </button>
            <button
              className={`btn sm ${wTab === 'ONUS' ? '' : 'ghost'}`}
              style={{ padding: '3px 7px', fontSize: 10 }}
              onClick={() => setWTab('ONUS')}
            >
              On-Us ({localCards.length})
            </button>
            <button
              className={`btn sm ${wTab === 'OFFUS' ? '' : 'ghost'}`}
              style={{ padding: '3px 7px', fontSize: 10, color: peerReachable ? '#67e8f9' : undefined }}
              onClick={() => setWTab('OFFUS')}
            >
              Off-Us ({peerCards.length})
            </button>
            <button
              className="btn sm ghost"
              style={{ padding: '3px 6px', fontSize: 10, marginLeft: 'auto' }}
              disabled={dirBusy}
              title="Refresh Host Card Directory"
              onClick={() => void loadDirectory()}
            >
              {dirBusy ? '…' : '↻'}
            </button>
          </div>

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
                <button
                  className="btn sm"
                  disabled={!canInsert}
                  onClick={() => {
                    saveAndInsert(found);
                    setFound(null);
                    setPan('');
                  }}
                >
                  Insert
                </button>
                <button className="btn sm ghost" onClick={() => setFound(null)}>
                  Close
                </button>
              </div>
            </div>
          )}

          {wTab === 'SAVED' && (
            <div className="wlist">
              {st.wallet.length === 0 && (
                <div className="dim" style={{ padding: '4px 2px' }}>
                  No cards saved yet. Pick from On-Us / Off-Us tabs or search a PAN above.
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
          )}

          {wTab === 'ONUS' && renderDirectoryList(localCards, 'No On-Us cards found on RAJON-HOST.')}
          {wTab === 'OFFUS' &&
            renderDirectoryList(
              peerCards,
              peerReachable ? 'No active Off-Us cards reported by WAY4 Peer.' : 'WAY4 Peer (:8010) unreachable — check H2H link.'
            )}
        </>
      )}
    </div>
  );
}
