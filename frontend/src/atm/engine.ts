import type {
  AtmState,
  CardInfo,
  Cassette,
  CashLogRow,
  DepositState,
  EmvFaultConfig,
  EntryModePref,
  FaultId,
  FdkId,
  HostState,
  JournalRow,
  KeyEntry,
  Mode,
  Phase,
  ReceiptRecord,
  TraceRow,
  WalletCard
} from './types';
import { bdt, maskPan, nowStamp, readable, toFramedHex } from './util';
import { encryptPin, enforceDesOddParity, isHex, kcv, tdesEcb, xorHex } from './crypto';
import {
  buildRequest11,
  buildStatus22,
  buildTermCmd1,
  buildUnsol12,
  macOk,
  parseReply4,
  summarise,
  type Reply4
} from './ndc';
import { DEFAULT_TAK, DEFAULT_TMK, DEFAULT_TPK, HttpHost, LocalHost, defaultHostState, type HostAdapter } from './host';
import { sound } from './sound';
import {
  DEFAULT_CAPACITY,
  DEPOSIT_DENOMS,
  MAX_DEPOSIT_NOTES,
  buildSupplyInfo,
  cassetteStatusCode,
  countOfNotes,
  encodeDepositNotes,
  parseStacking,
  planDeposit,
  statusLabel,
  totalOfNotes,
  type SupplyCassette
} from './cash';
import { buildReceipt } from './receipt';
import { EmvKernel, emptySession } from './emvCcdKernel'; // [atm_chip]
const EMV_TXN_TYPE: Record<string, string> = { PV: '31', WD: '01', DEP: '21', BAL: '31', MINI: '31', PIN: '90', XFER: '40' }; // EMV tag 9C
import { tdesCbcEncryptText } from './crypto';
import type { HostProfile, LoadedKey, StepResult, TestKeysResult, VerifyRow } from './commissioning'; // [atm_commissioning_v4]

// [atm_env_defaults] Read production Host URL / ATM ID / Mode from Vite .env
const _ENV_HOST_URL = ((import.meta.env?.VITE_HOST_URL ?? '').trim().replace(/\/+$/, '')) || 'http://127.0.0.1:8000';
const _ENV_ATM_ID = (import.meta.env?.VITE_ATM_ID ?? '').trim() || 'BASIA001';
const _ENV_HOST_MODE: 'LOCAL' | 'HTTP' =
  (import.meta.env?.VITE_HOST_MODE ?? '').trim().toUpperCase() === 'HTTP' || Boolean((import.meta.env?.VITE_HOST_URL ?? '').trim())
    ? 'HTTP'
    : 'LOCAL';

const STORE_KEY = 'qcash-atm3d.v2';
const IDLE_MS = 45000;
const CARD_TAKE_MS = 25000;
const CASH_TAKE_MS = 25000;
const RECEIPT_TAKE_MS = 20000;
export const FAST_CASH = [500, 1000, 2000, 5000];

type TxKind = 'PV' | 'WD' | 'DEP' | 'BAL' | 'PIN' | 'MINI' | 'XFER';

interface Persisted {
  atmId?: string;
  bankName?: string;
  terminalName?: string;
  location?: string;
  city?: string;
  luno?: string;
  cassettes: Cassette[];
  rejectBin: number;
  cashLog: CashLogRow[];
  journal: JournalRow[];
  keys: AtmState['keys'];
  host: HostState;
  retained: string[];
  txCount: number;
  hostMode: 'LOCAL' | 'HTTP';
  hostUrl: string;
  wallet?: WalletCard[];
  tek?: { clear: string; kcv: string } | null;
  depositBin?: Record<number, number>;
  receipts?: ReceiptRecord[];
  entryModePref?: EntryModePref;
  requireAcctSelect?: boolean;
}

function defaultCassettes(): Cassette[] {
  const mk = (id: number, label: string, denom: number, count: number, low: number): Cassette => ({
    id,
    label,
    denom,
    count,
    initial: count,
    dispensed: 0,
    low,
    capacity: DEFAULT_CAPACITY,
    deposited: 0,
    disabled: false
  });
  return [
    mk(1, 'CASSETTE 1', 1000, 2000, 100),
    mk(2, 'CASSETTE 2', 500, 2000, 100),
    mk(3, 'CASSETTE 3', 500, 1500, 100),
    mk(4, 'CASSETTE 4', 100, 2500, 150)
  ];
}

function defaultKeys(): AtmState['keys'] {
  const t = nowStamp();
  const mk = (name: KeyEntry['name'], clear: string, method: string): KeyEntry => ({
    name,
    clear,
    kcv: kcv(clear),
    valid: true,
    method,
    updated: t
  });
  return {
    TMK: mk('TMK', DEFAULT_TMK, 'FACTORY DEFAULT'),
    TPK: mk('TPK', DEFAULT_TPK, 'FACTORY DEFAULT'),
    TAK: mk('TAK', DEFAULT_TAK, 'FACTORY DEFAULT')
  };
}

export class AtmEngine {
  private state: AtmState;
  private listeners = new Set<() => void>();
  private timers = new Map<string, number>();
  private nextId = 1;

  host: LocalHost;
  private remote: HttpHost;

  private ctx = {
    session: 0,
    pinBuf: '',
    pinBlockA: '',
    newPin1: '',
    newPin2: '',
    coord: 0,
    serial: '',
    pending: null as Reply4 | null,
    pendingWd: null as { amount: number; fast?: boolean } | null,
    receiptLines: [] as string[],
    printReceipt: false,
    afterCard: 'END' as 'CASH' | 'RECEIPT' | 'END',
    lastKind: 'PV' as TxKind,
    amount: 0,
    supplyFlags: {} as Record<number, string>,
    depNotes: {} as Record<number, number>,
    afterReturn: null as (() => void) | null,
    dispensed: [] as { denom: number; count: number }[],
    deposited: [] as { denom: number; count: number }[],
    lastTitle: 'RECEIPT',
    emv: null as EmvKernel | null, // [atm_chip]
    emvActive: false,
    entryMode: '02' as '05' | '07' | '80' | '02'
  };

  constructor() {
    const saved = this.load();
    this.host = new LocalHost(saved?.host ?? defaultHostState());
    this.host.onChange = () => this.persist();
    const initialHostUrl = saved?.hostUrl ?? _ENV_HOST_URL;
    this.remote = new HttpHost(initialHostUrl);
    this.state = {
      atmId: saved?.atmId ?? _ENV_ATM_ID, // [ext_hsm_keys_v4]
      bankName: saved?.bankName ?? 'BANK ASIA PLC',
      terminalName: saved?.terminalName ?? 'Bank Asia Corporate Branch ATM-01',
      location: saved?.location ?? 'Bank Asia Tower, Karwan Bazar',
      city: saved?.city ?? 'Dhaka',
      luno: saved?.luno ?? '001',
      mode: 'IN_SERVICE',
      phase: 'IDLE',
      banner: '',
      card: null,
      cardSlot: 'EMPTY',
      pinLen: 0,
      amount: '',
      newPinLen: 0,
      result: null,
      info: null,
      dispenser: { status: 'IDLE', notes: [], id: 0, kind: 'DISPENSE', picked: [0, 0, 0, 0], startedAt: 0, durationMs: 0 },
      deposit: { status: 'IDLE', notes: {}, rejected: 0, id: 0, startedAt: 0 },
      depositBin: saved?.depositBin ?? {},
      wallet: saved?.wallet ?? [],
      chip: emptySession(), // [atm_chip]
      chipFail: false,
      entryModePref: saved?.entryModePref ?? '05',
      emvFaults: { chipFail: false, badArqc: false, staleAtc: false, tvrPreset: 'CLEAN' },
      requireAcctSelect: saved?.requireAcctSelect ?? false,
      selectedAcctType: '00',
      transferTarget: '',
      tek: saved?.tek ?? null,
      receipt: { status: 'NONE', lines: [], rows: [], cols: 32, id: 0 },
      receipts: saved?.receipts ?? [],
      cassettes: (saved?.cassettes ?? defaultCassettes()).map((c) => ({
        ...c,
        capacity: c.capacity ?? DEFAULT_CAPACITY,
        deposited: c.deposited ?? 0,
        disabled: c.disabled ?? false
      })),
      rejectBin: saved?.rejectBin ?? 0,
      cashLog: saved?.cashLog ?? [],
      journal: saved?.journal ?? [],
      trace: [],
      keys: saved?.keys ?? defaultKeys(),
      faults: { CASH_JAM: false, PRINTER_PAPER: false, CARD_READER: false, HOST_DOWN: false, DEPOSIT_JAM: false },
      retained: saved?.retained ?? [],
      hostMode: saved?.hostMode ?? 'HTTP',
      hostUrl: initialHostUrl,
      hostOnline: true,
      txCount: saved?.txCount ?? 0,
      emv: null,
      emvHistory: []
    };
    const maxId = Math.max(0, ...this.state.journal.map((j) => j.id), ...this.state.cashLog.map((c) => c.id));
    this.nextId = maxId + 1;
    this.log('INFO', `TERMINAL POWER-UP - APTRA ADVANCE NDC [${this.state.atmId} / LUNO ${this.state.luno}]`);
    this.sendUnsolicited('A', '0', '00', '1', 'Power-up / cold start');
    this.reportSupplies('POWER-UP');
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };
  getState = () => this.state;

  private patch(p: Partial<AtmState>) {
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l());
  }

  private load(): Persisted | null {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      return raw ? (JSON.parse(raw) as Persisted) : null;
    } catch {
      return null;
    }
  }

  private persist() {
    try {
      const s = this.state;
      const data: Persisted = {
        atmId: s.atmId,
        bankName: s.bankName,
        terminalName: s.terminalName,
        location: s.location,
        city: s.city,
        luno: s.luno,
        cassettes: s.cassettes,
        rejectBin: s.rejectBin,
        cashLog: s.cashLog.slice(-300),
        journal: s.journal.slice(-400),
        keys: s.keys,
        host: this.host.state,
        retained: s.retained,
        txCount: s.txCount,
        hostMode: s.hostMode,
        hostUrl: s.hostUrl,
        wallet: s.wallet,
        tek: s.tek,
        depositBin: s.depositBin,
        receipts: s.receipts.slice(0, 20),
        entryModePref: s.entryModePref,
        requireAcctSelect: s.requireAcctSelect
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
    } catch {
      /* storage unavailable */
    }
  }

  private setTimer(name: string, ms: number, fn: () => void) {
    this.clearTimer(name);
    this.timers.set(name, window.setTimeout(fn, ms));
  }
  private clearTimer(name: string) {
    const t = this.timers.get(name);
    if (t !== undefined) window.clearTimeout(t);
    this.timers.delete(name);
  }
  private clearAllTimers() {
    this.timers.forEach((t) => window.clearTimeout(t));
    this.timers.clear();
  }

  log(level: JournalRow['level'], text: string) {
    const row: JournalRow = { id: this.nextId++, ts: nowStamp(), level, text };
    this.patch({ journal: [...this.state.journal, row].slice(-1000) });
    this.persist();
  }

  private addTrace(dir: TraceRow['dir'], raw: string) {
    const { cls, summary } = summarise(raw);
    const row: TraceRow = { id: this.nextId++, ts: nowStamp(), dir, cls, summary, raw: readable(raw), hex: toFramedHex(raw) };
    this.patch({ trace: [...this.state.trace, row].slice(-1000) });
  }

  private addCash(row: Omit<CashLogRow, 'id' | 'ts'>) {
    this.patch({ cashLog: [...this.state.cashLog, { ...row, id: this.nextId++, ts: nowStamp() }].slice(-300) });
    this.persist();
  }

  private tak() {
    return this.state.keys.TAK.clear;
  }

  private adapter(): HostAdapter {
    this.host.offline = this.state.faults.HOST_DOWN;
    this.remote.url = this.state.hostUrl;
    return this.state.hostMode === 'HTTP' ? this.remote : this.host;
  }

  private sendUnsolicited(dev: string, sev: string, diag: string, sup: string, label: string) {
    const raw = buildUnsol12(this.state.luno, dev, sev, diag, sup, this.tak());
    this.addTrace('ATM→HOST', raw);
    this.log(sev === '0' ? 'INFO' : 'WARN', `UNSOLICITED 12 [${dev}] ${label}`);
    void this.adapter().send(raw, { atmId: this.state.atmId, luno: this.state.luno });
  }

  private sendStatus22(desc: string, info: string) {
    const raw = buildStatus22(this.state.luno, desc, info, this.tak());
    this.addTrace('ATM→HOST', raw);
    void this.adapter().send(raw, { atmId: this.state.atmId, luno: this.state.luno });
  }

  private setPhase(p: Phase) {
    this.patch({ phase: p });
    const interactive: Phase[] = ['PIN', 'ACCT_SELECT', 'MENU', 'AMOUNT', 'RECEIPT_OPT', 'TRANSFER_ACCT', 'TRANSFER_AMT', 'DEPOSIT', 'OLDPIN', 'NEWPIN', 'NEWPIN2', 'INFO', 'RESULT'];
    if (interactive.includes(p) && this.state.cardSlot === 'INSIDE') this.armIdle();
    else this.clearTimer('idle');
  }

  private armIdle() {
    this.setTimer('idle', IDLE_MS, () => {
      if (this.state.cardSlot !== 'INSIDE') return;
      this.log('WARN', 'CUSTOMER TIMEOUT');
      this.patch({ banner: 'TIMEOUT' });
      this.ctx.printReceipt = false;
      this.exit();
    });
  }

  private resetSession() {
    this.ctx.session += 1;
    this.ctx.pinBuf = '';
    this.ctx.pinBlockA = '';
    this.ctx.newPin1 = '';
    this.ctx.newPin2 = '';
    this.ctx.pending = null;
    this.ctx.pendingWd = null;
    this.ctx.receiptLines = [];
    this.ctx.printReceipt = false;
    this.ctx.afterCard = 'END';
    this.ctx.amount = 0;
    this.ctx.depNotes = {};
    this.ctx.dispensed = [];
    this.ctx.deposited = [];
    this.ctx.afterReturn = null;
    this.ctx.emv = null; // [atm_chip]
    this.ctx.emvActive = false;
    this.ctx.entryMode = this.state.entryModePref || '02';
    this.patch({ pinLen: 0, amount: '', newPinLen: 0, selectedAcctType: '00', transferTarget: '', result: null, info: null, banner: '', emv: null, chip: emptySession() });
  }

  private toIdle() {
    this.clearAllTimers();
    this.resetSession();
    this.patch({
      phase: 'IDLE',
      card: null,
      cardSlot: 'EMPTY',
      dispenser: { ...this.state.dispenser, status: 'IDLE', notes: [], picked: [0, 0, 0, 0] },
      deposit: { status: 'IDLE', notes: {}, rejected: 0, id: this.state.deposit.id, startedAt: 0 },
      receipt: { ...this.state.receipt, status: 'NONE', lines: [], rows: [] }
    });
  }

  private finish() {
    this.clearTimer('idle');
    this.setPhase('THANKS');
    this.setTimer('thanks', 2600, () => this.toIdle());
  }

  insertCard(pan: string) {
    const s = this.state;
    if (s.mode !== 'IN_SERVICE' || s.phase !== 'IDLE' || s.cardSlot !== 'EMPTY') {
      sound.error();
      return;
    }
    if (s.retained.includes(pan)) return;
    const acct = this.host.state.accounts.find((a) => a.pan === pan);
    const fav = s.wallet.find((w) => w.pan === pan);
    const who = fav ?? acct;
    if (!who) return;
    this.resetSession();
    const card: CardInfo = {
      pan,
      name: who.name,
      expiry: who.expiry,
      // with a host-issued CVV the track carries it (CVV1 under the CVK); otherwise the old filler
      track2: `;${pan}=${who.expiry}201${(fav?.track2dd && fav.track2dd.length >= 8 ? fav.track2dd : `${pan.slice(-4)}00000`)}?`
    };
    // [atm_chip] a card with a host CCD chip is read like a production ATM (PSE/AID, GPO, READ RECORD) in afterCardRead()
    const pref = s.entryModePref || '05';
    const isChipPref = pref === '05' || pref === '07';
    if (fav?.chip && fav.chip.profile && isChipPref) {
      this.ctx.emv = new EmvKernel(fav.chip);
      this.ctx.entryMode = pref;
    } else if (isChipPref && (fav?.hasEmvChip || fav?.isOffUs)) {
      this.ctx.entryMode = pref;
    } else if (pref === '02') {
      this.ctx.entryMode = '02';
    }
    this.patch({
      card,
      cardSlot: 'INSERTING',
      phase: 'CARD_READ',
      chip: isChipPref ? { ...emptySession(), reader: 'READING', entryMode: pref, issuerCustody: fav?.isOffUs ? 'OFF-US WAY4 HSM :8002' : 'ON-US HSM :8001' } : emptySession()
    });
    this.log('INFO', `CARD INSERTED ${maskPan(pan)} ON ATM ${s.atmId}`);
    sound.cardMove();
    this.setTimer('cardread', 1700, () => this.afterCardRead());
  }

  private async afterCardRead() {
    if (this.state.faults.CARD_READER) {
      this.log('ERR', 'CARD READER ERROR - UNABLE TO READ TRACK 2');
      this.sendUnsolicited('D', '2', '03', '1', 'Card reader read error');
      this.capture('CARD READER ERROR');
      return;
    }
    this.patch({ cardSlot: 'INSIDE' });
    const pref = this.state.entryModePref || '05';
    const failSim = this.state.chipFail || this.state.emvFaults.chipFail || pref === '80';
    if (pref === '02') {
      this.ctx.emv = null;
      this.ctx.emvActive = false;
      this.ctx.entryMode = '02';
      this.patch({ chip: { ...emptySession(), reader: 'IDLE', entryMode: '02' } });
      this.log('INFO', 'MAGSTRIPE SWIPE (EM=02) - TRACK 2 DATA CAPTURED');
      this.setPhase('PIN');
      return;
    }
    if (failSim) {
      this.ctx.emv = null;
      this.ctx.emvActive = false;
      this.ctx.entryMode = '80';
      this.patch({
        chip: {
          ...emptySession(),
          reader: 'FALLBACK',
          entryMode: '80',
          error: 'Chip read failure simulated - Magstripe fallback (EM=80)',
          steps: [{ n: 1, title: 'Fallback', ok: false, detail: 'Chip fail simulated; Track 2 read from magstripe (EM=80)' }]
        }
      });
      this.log('WARN', 'CHIP READ FAILED (FALLBACK EM=80) - USING MAGSTRIPE');
      this.setPhase('PIN');
      return;
    }

    // Read authoritative card chip state from Host (On-Us or Off-Us WAY4 peer)
    if (this.state.card && this.state.hostMode === 'HTTP') {
      const pan = this.state.card.pan;
      const base = this.state.hostUrl.replace(/\/$/, '');
      const ctl = new AbortController();
      const tm = window.setTimeout(() => ctl.abort(), 3500);
      try {
        const res = await fetch(`${base}/api/atm-terminals/card-lookup/${encodeURIComponent(pan)}`, { signal: ctl.signal });
        if (res.ok) {
          const d = await res.json();
          const custody = d?.is_offus ? `OFF-US ${d?.issuer_host || 'WAY4'} HSM :8002` : 'ON-US RAJON-HOST HSM :8001';
          if (d?.chip?.profile) {
            this.ctx.emv = new EmvKernel(d.chip);
            this.ctx.entryMode = pref;
            this.patch({
              wallet: this.state.wallet.map((w) =>
                w.pan === pan ? { ...w, chip: d.chip, isOffUs: Boolean(d.is_offus), hostOrigin: d.host_origin, ...(d.track2_dd ? { track2dd: d.track2_dd } : {}) } : w
              ),
              chip: { ...emptySession(), reader: 'OK', entryMode: pref, issuerCustody: custody, atc: d.chip.state?.atc ?? 0 }
            });
            this.persist();
          } else if (d?.has_emv_chip || d?.is_offus || d?.chip?.emv_capable) {
            // Off-Us or External-HSM card: chip cryptography runs live on Issuer HSM via /chip-tap in transact()
            this.ctx.emv = null;
            this.ctx.emvActive = true;
            this.ctx.entryMode = pref;
            const t2iso = d?.chip?.track2_iso ? `;${String(d.chip.track2_iso).replace(/^;/, '').replace(/\?$/, '')}?` : this.state.card.track2;
            this.patch({
              card: { ...this.state.card, track2: t2iso },
              wallet: this.state.wallet.map((w) =>
                w.pan === pan ? { ...w, isOffUs: Boolean(d.is_offus), hostOrigin: d.host_origin, hasEmvChip: true, ...(d.track2_dd ? { track2dd: d.track2_dd } : {}) } : w
              ),
              chip: {
                ...emptySession(),
                reader: 'OK',
                entryMode: pref,
                issuerCustody: custody,
                atc: Number(d?.chip?.atc ?? 1),
                card: {
                  label: d?.is_offus ? `OFF-US ${d?.issuer_host || 'WAY4'} EMV` : 'RAJON-HOST EMV',
                  aid: d?.chip?.aid || 'A0000000031010',
                  pan,
                  psn: d?.chip?.psn || '01',
                  expiry: d?.expiry || this.state.card.expiry,
                  scheme: d?.scheme || 'VISA',
                  name: d?.name || this.state.card.name
                },
                steps: [{ n: 1, title: 'Select Application (Issuer Chip Directory)', ok: true, detail: `Custody: ${custody} · AID ${d?.chip?.aid || 'A0000000031010'}` }]
              }
            });
            this.persist();
            this.log('INFO', `CHIP READY (${custody}) - LIVE HSM ARQC ACTIVE ON ${pref === '07' ? 'CONTACTLESS' : 'CONTACT'} EMV`);
            this.setPhase('PIN');
            return;
          }
        }
      } catch {
        /* offline fallback: keep cached wallet chip */
      } finally {
        window.clearTimeout(tm);
      }
    }
    if (this.ctx.emv) {
      const k = this.ctx.emv;
      const rd = k.readCard();
      if (rd && this.state.card) {
        this.ctx.emvActive = true;
        this.patch({ card: { ...this.state.card, track2: rd.track2 }, chip: { ...k.snap, entryMode: pref, issuerCustody: this.state.hostMode === 'HTTP' ? 'ON-US RAJON-HOST HSM :8001' : 'LOCAL SANDBOX' } });
        this.log('INFO', `CHIP READ OK - ${k.snap.card?.label} AID ${k.snap.card?.aid}, ATC ${k.chip.state.atc}`);
        this.setPhase('PIN');
        return;
      }
      const why = k.snap.error || 'chip could not be read';
      this.ctx.emv = null;
      this.ctx.emvActive = false;
      this.ctx.entryMode = '80';
      this.patch({ chip: { ...emptySession(), reader: 'FALLBACK', entryMode: '80', error: `Chip unusable (${why}) - magstripe fallback`, apdu: k.snap.apdu, steps: [...k.snap.steps, { n: k.snap.steps.length + 1, title: 'Fallback', ok: false, detail: `${why}; Track 2 read from the magstripe, entry mode 80` }] } });
      this.log('WARN', `CHIP READ FAILED (${why.toUpperCase()}) - FALLBACK TO MAGSTRIPE`);
      this.setPhase('PIN');
      return;
    }
    this.log('INFO', 'CARD READ OK - TRACK 2 DATA CAPTURED');
    this.setPhase('PIN');
  }

  private capture(reason: string) {
    const pan = this.state.card?.pan;
    this.clearAllTimers();
    this.log('ERR', `CARD RETAINED - ${reason}`);
    this.addCash({
      event: 'CONFIG',
      card: pan ? maskPan(pan) : '-',
      amount: 0,
      notes: [0, 0, 0, 0],
      status: 'RETAINED',
      detail: reason
    });
    sound.error();
    this.patch({
      cardSlot: 'EMPTY',
      card: null,
      banner: reason,
      retained: pan && !this.state.retained.includes(pan) ? [...this.state.retained, pan] : this.state.retained
    });
    this.setPhase('CAPTURED');
    this.setTimer('capture', 5000, () => this.toIdle());
  }

  private ejectCard(after: 'CASH' | 'RECEIPT' | 'END') {
    this.ctx.afterCard = after;
    if (this.state.cardSlot !== 'INSIDE') {
      this.afterCardTaken();
      return;
    }
    this.clearTimer('idle');
    this.patch({ cardSlot: 'EJECTED' });
    this.setPhase('TAKE_CARD');
    this.log('INFO', 'CARD EJECTED - WAITING FOR CUSTOMER');
    sound.cardMove();
    this.setTimer('cardtake', 700, () => sound.attention());
    this.setTimer('cardwait', CARD_TAKE_MS, () => this.capture('CARD NOT TAKEN'));
  }

  takeCard() {
    if (this.state.cardSlot !== 'EJECTED') return;
    this.clearTimer('cardwait');
    sound.tear();
    this.log('INFO', 'CARD TAKEN');
    this.patch({ cardSlot: 'EMPTY', card: null });
    this.afterCardTaken();
  }

  private afterCardTaken() {
    if (this.ctx.afterCard === 'CASH') this.startDispense();
    else if (this.ctx.afterCard === 'RECEIPT') this.startReceipt();
    else this.finish();
  }

  private exit() {
    const ds = this.state.deposit.status;
    if (this.state.phase === 'DEPOSIT' && (ds === 'ACCEPTING' || ds === 'COUNTING' || ds === 'REVIEW') && countOfNotes(this.state.deposit.notes) > 0) {
      this.returnEscrow(() => this.exit());
      return;
    }
    this.ejectCard(this.ctx.printReceipt ? 'RECEIPT' : 'END');
  }

  key(k: string) {
    const s = this.state;
    const ph = s.phase;
    if (ph === 'IDLE' || ph === 'CARD_READ' || ph === 'PROCESSING' || s.mode !== 'IN_SERVICE') {
      if (s.mode === 'IN_SERVICE' && ph === 'IDLE') sound.key();
      return;
    }
    sound.key();
    const digit = /^\d$/.test(k);

    if (ph === 'PIN') {
      if (digit && this.ctx.pinBuf.length < 12) this.ctx.pinBuf += k;
      else if (k === 'CLEAR') this.ctx.pinBuf = '';
      else if (k === 'CANCEL') {
        this.log('INFO', 'PIN ENTRY CANCELLED');
        this.ctx.printReceipt = false;
        this.ctx.pinBuf = '';
        this.patch({ pinLen: 0 });
        this.exit();
        return;
      } else if (k === 'ENTER') {
        if (this.ctx.pinBuf.length < 4) {
          sound.error();
          return;
        }
        this.submitPin();
        return;
      }
      this.patch({ pinLen: this.ctx.pinBuf.length, banner: '' });
      this.armIdle();
      return;
    }

    if (ph === 'DEPOSIT') {
      if (k === 'CANCEL') this.depositCancel();
      else if (k === 'ENTER') this.depositConfirm();
      this.armIdle();
      return;
    }

    if (ph === 'AMOUNT') {
      if (digit && s.amount.length < 6) this.patch({ amount: (s.amount + k).replace(/^0+/, '') });
      else if (k === 'CLEAR') this.patch({ amount: '' });
      else if (k === 'CANCEL') {
        this.patch({ amount: '' });
        this.setPhase('MENU');
        return;
      } else if (k === 'ENTER') {
        this.confirmAmount();
        return;
      }
      this.armIdle();
      return;
    }

    if (ph === 'TRANSFER_ACCT') {
      if (digit && s.transferTarget.length < 19) this.patch({ transferTarget: s.transferTarget + k, banner: '' });
      else if (k === 'CLEAR') this.patch({ transferTarget: '', banner: '' });
      else if (k === 'CANCEL') {
        this.patch({ transferTarget: '', banner: '' });
        this.setPhase('MENU');
        return;
      } else if (k === 'ENTER') {
        if (s.transferTarget.length < 6) {
          sound.error();
          this.patch({ banner: 'ENTER 6 TO 19 DIGIT ACCOUNT OR PAN' });
          return;
        }
        this.patch({ amount: '', banner: '' });
        this.setPhase('TRANSFER_AMT');
        return;
      }
      this.armIdle();
      return;
    }

    if (ph === 'TRANSFER_AMT') {
      if (digit && s.amount.length < 6) this.patch({ amount: (s.amount + k).replace(/^0+/, ''), banner: '' });
      else if (k === 'CLEAR') this.patch({ amount: '', banner: '' });
      else if (k === 'CANCEL') {
        this.patch({ amount: '', banner: '' });
        this.setPhase('MENU');
        return;
      } else if (k === 'ENTER') {
        this.confirmTransfer();
        return;
      }
      this.armIdle();
      return;
    }

    if (ph === 'OLDPIN') {
      if (digit && this.ctx.pinBuf.length < 12) this.ctx.pinBuf += k;
      else if (k === 'CLEAR') this.ctx.pinBuf = '';
      else if (k === 'CANCEL') {
        this.ctx.pinBuf = '';
        this.patch({ newPinLen: 0, banner: '' });
        this.setPhase('MENU');
        return;
      } else if (k === 'ENTER') {
        if (this.ctx.pinBuf.length < 4) {
          sound.error();
          return;
        }
        this.ctx.pinBlockA = encryptPin(this.ctx.pinBuf, s.card!.pan, s.keys.TPK.clear);
        this.ctx.pinBuf = '';
        this.patch({ newPinLen: 0, banner: '' });
        this.setPhase('NEWPIN');
        return;
      }
      this.patch({ newPinLen: this.ctx.pinBuf.length, banner: '' });
      this.armIdle();
      return;
    }

    if (ph === 'NEWPIN' || ph === 'NEWPIN2') {
      const key = ph === 'NEWPIN' ? 'newPin1' : 'newPin2';
      const cur = this.ctx[key];
      if (digit && cur.length < 4) this.ctx[key] = cur + k;
      else if (k === 'CLEAR') this.ctx[key] = '';
      else if (k === 'CANCEL') {
        this.ctx.newPin1 = '';
        this.ctx.newPin2 = '';
        this.patch({ newPinLen: 0, banner: '' });
        this.setPhase('MENU');
        return;
      } else if (k === 'ENTER') {
        if (this.ctx[key].length !== 4) {
          sound.error();
          return;
        }
        if (ph === 'NEWPIN') {
          this.patch({ newPinLen: 0, banner: '' });
          this.setPhase('NEWPIN2');
        } else if (this.ctx.newPin1 !== this.ctx.newPin2) {
          this.ctx.newPin1 = '';
          this.ctx.newPin2 = '';
          sound.error();
          this.patch({ newPinLen: 0, banner: 'PINS DO NOT MATCH - START AGAIN' });
          this.setPhase('NEWPIN');
        } else {
          void this.transact('PIN', { bufB: encryptPin(this.ctx.newPin1, this.state.card!.pan, this.state.keys.TPK.clear) });
        }
        return;
      }
      this.patch({ newPinLen: this.ctx[key].length, banner: '' });
      this.armIdle();
      return;
    }

    if (k === 'CANCEL' && (ph === 'MENU' || ph === 'INFO' || ph === 'RESULT')) {
      this.ctx.printReceipt = false;
      this.exit();
    }
  }

  private submitPin() {
    const s = this.state;
    if (!s.card) return;
    if (!s.keys.TPK.valid) {
      this.showResult(false, 'ENCRYPTOR NOT READY', ['PIN KEY NOT LOADED', 'PLEASE SEE SUPERVISOR'], false);
      return;
    }
    this.ctx.pinBlockA = encryptPin(this.ctx.pinBuf, s.card.pan, s.keys.TPK.clear);
    this.log('INFO', `PIN ENTERED (${this.ctx.pinBuf.length} DIGITS) - PIN BLOCK BUILT UNDER TPK (KCV ${s.keys.TPK.kcv})`);
    this.ctx.pinBuf = '';
    this.patch({ pinLen: 0 });
    void this.transact('PV');
  }

  private confirmAmount() {
    const amt = parseInt(this.state.amount || '0', 10);
    if (!amt) {
      sound.error();
      return;
    }
    const usable = this.state.cassettes.filter((c) => c.count > 0 && !c.disabled).map((c) => c.denom);
    const minDenom = usable.length ? Math.min(...usable) : 100;
    if (amt % minDenom !== 0) {
      sound.error();
      this.patch({ banner: `AMOUNT MUST BE A MULTIPLE OF ${minDenom}`, amount: '' });
      return;
    }
    this.ctx.pendingWd = { amount: amt };
    this.setPhase('RECEIPT_OPT');
  }

  private confirmTransfer() {
    const amt = parseInt(this.state.amount || '0', 10);
    const target = this.state.transferTarget.trim();
    if (!amt || amt <= 0) {
      sound.error();
      this.patch({ banner: 'ENTER VALID TRANSFER AMOUNT' });
      return;
    }
    if (!target || target.length < 6) {
      sound.error();
      this.setPhase('TRANSFER_ACCT');
      return;
    }
    void this.transact('XFER', { amount: amt, bufB: target });
  }

  fdk(k: FdkId) {
    const s = this.state;
    if (s.mode !== 'IN_SERVICE') return;
    const ph = s.phase;
    const enabled = Boolean(fdkLabels(s)[k]);
    if (!enabled) {
      sound.error();
      return;
    }
    sound.fdk();
    this.armIdle();

    if (ph === 'PIN' && k === 'D') {
      this.ctx.printReceipt = false;
      this.ctx.pinBuf = '';
      this.patch({ pinLen: 0 });
      this.exit();
    } else if (ph === 'ACCT_SELECT') {
      const map: Partial<Record<FdkId, '00' | '10' | '20' | '30'>> = { F: '10', G: '20', H: '30', A: '00' };
      if (map[k]) {
        this.patch({ selectedAcctType: map[k]! });
        this.setPhase('MENU');
      } else if (k === 'I') {
        this.ctx.printReceipt = false;
        this.exit();
      }
    } else if (ph === 'MENU') {
      const fast: Partial<Record<FdkId, number>> = { G: 1000, H: 5000 };
      if (k === 'F') {
        this.startDeposit();
        return;
      }
      if (k === 'I') {
        this.patch({ transferTarget: '', amount: '', banner: '' });
        this.setPhase('TRANSFER_ACCT');
        return;
      }
      if (fast[k]) {
        this.ctx.printReceipt = true;
        void this.transact('WD', { amount: fast[k], fast: true });
      } else if (k === 'A') {
        this.patch({ amount: '', banner: '' });
        this.setPhase('AMOUNT');
      } else if (k === 'B') void this.transact('BAL');
      else if (k === 'C') {
        this.ctx.newPin1 = '';
        this.ctx.newPin2 = '';
        this.patch({ newPinLen: 0, banner: '' });
        this.setPhase('NEWPIN');
      } else if (k === 'D') void this.transact('MINI');
    } else if (ph === 'AMOUNT') {
      if (k === 'I') {
        this.patch({ amount: '', banner: '' });
        this.setPhase('MENU');
      } else if (k === 'D') this.confirmAmount();
    } else if (ph === 'RECEIPT_OPT') {
      if (k === 'I') {
        this.ctx.pendingWd = null;
        this.setPhase('AMOUNT');
      } else if (k === 'A' || k === 'B') {
        const wd = this.ctx.pendingWd;
        this.ctx.pendingWd = null;
        this.ctx.printReceipt = k === 'A';
        if (wd) void this.transact('WD', { amount: wd.amount, fast: wd.fast });
      }
    } else if (ph === 'TRANSFER_ACCT') {
      if (k === 'I') {
        this.patch({ transferTarget: '', banner: '' });
        this.setPhase('MENU');
      } else if (k === 'D') {
        if (s.transferTarget.length < 6) {
          sound.error();
          this.patch({ banner: 'ENTER 6 TO 19 DIGIT ACCOUNT OR PAN' });
          return;
        }
        this.patch({ amount: '', banner: '' });
        this.setPhase('TRANSFER_AMT');
      }
    } else if (ph === 'TRANSFER_AMT') {
      if (k === 'I') this.setPhase('TRANSFER_ACCT');
      else if (k === 'D') this.confirmTransfer();
    } else if (ph === 'DEPOSIT') {
      if (k === 'I') this.depositCancel();
      else if (k === 'B') this.depositAddMore();
      else if (k === 'D') this.depositConfirm();
    }

    if (ph === 'NEWPIN' || ph === 'NEWPIN2') {
      if (k === 'D') {
        this.ctx.newPin1 = '';
        this.ctx.newPin2 = '';
        this.patch({ newPinLen: 0, banner: '' });
        this.setPhase('MENU');
      }
    } else if (ph === 'INFO') {
      if (k === 'A') {
        this.ctx.printReceipt = true;
        this.exit();
      } else if (k === 'B') {
        this.patch({ info: null });
        this.setPhase('MENU');
      } else if (k === 'D') {
        this.ctx.printReceipt = false;
        this.exit();
      }
    } else if (ph === 'RESULT') {
      if (k === 'B') {
        this.patch({ result: null });
        this.setPhase('MENU');
      } else if (k === 'D') {
        this.ctx.printReceipt = false;
        this.exit();
      }
    }
  }

  private showResult(ok: boolean, title: string, lines: string[], canContinue: boolean) {
    this.patch({ result: { ok, title, lines, canContinue } });
    this.setPhase('RESULT');
  }

  private supplyInfo(): string {
    return buildSupplyInfo(this.state.cassettes, this.state.rejectBin, this.state.depositBin);
  }

  private async transact(kind: TxKind, o: { amount?: number; bufB?: string; fast?: boolean; depNotes?: Record<number, number> } = {}) {
    const s = this.state;
    if (!s.card) return;
    const sess = this.ctx.session;
    this.ctx.lastKind = kind;
    this.ctx.lastTitle = { PV: 'PIN CHECK', WD: 'CASH WITHDRAWAL', DEP: 'CASH DEPOSIT', BAL: 'BALANCE INQUIRY', PIN: 'PIN CHANGE', MINI: 'MINI STATEMENT', XFER: 'FUND TRANSFER' }[kind];
    this.ctx.amount = o.amount ?? 0;
    this.patch({ amount: '' });
    this.setPhase('PROCESSING');
    const op = { PV: 'PV', WD: o.fast ? 'BA' : 'AA', DEP: 'DP', BAL: 'CA', PIN: 'DA', MINI: 'EA', XFER: 'FT' }[kind];
    const xferTarget = (o.bufB ?? '').trim();
    const tranCodeLabel =
      kind === 'XFER'
        ? (/^\d{13,19}$/.test(xferTarget) ? '133' : '137')
        : { PV: '90', WD: '10', DEP: '20', BAL: '31', PIN: '91', MINI: '71' }[kind];
    this.ctx.coord = (this.ctx.coord + 1) % 26;
    // Unified Real-World EMV Chip Tap (HTTP -> Issuer HSM /chip-tap; LOCAL -> EmvKernel)
    let emvApduLog: unknown[] = [];
    let icc: string | undefined;
    let emvDe55Hex = '';
    let track2ForTx = s.card.track2;
    let serverChipTapUsed = false;
    const pref = s.entryModePref || '05';
    const failSim = s.chipFail || s.emvFaults.chipFail || pref === '80';

    if (kind !== 'PV' && pref !== '02') {
      if (failSim) {
        icc = 'ICC=;EM=80';
      } else if (s.hostMode === 'HTTP') {
        const base = s.hostUrl.replace(/\/$/, '');
        const tvrMap: Record<EmvFaultConfig['tvrPreset'], string> = {
          CLEAN: '0000000000',
          CVM_FAIL: '0000040000',
          PIN_LIMIT: '0000020000',
          EXPIRED: '0100000000'
        };
        const tvrHex = tvrMap[s.emvFaults.tvrPreset] || '0000000000';
        const cvmHex = s.emvFaults.tvrPreset === 'CVM_FAIL' ? '020001' : '020002';
        try {
          const tapRes = await fetch(`${base}/api/atm-terminals/chip-tap`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              pan: s.card.pan,
              amount_minor12: String(Math.round((o.amount ?? 0) * 100)).padStart(12, '0'),
              currency3: '050',
              tx_type2: EMV_TXN_TYPE[kind] || '01',
              terminal_country3: '050',
              entry_mode: pref,
              tvr_hex: tvrHex,
              cvm_results_hex: cvmHex,
              force_bad_arqc: s.emvFaults.badArqc,
              force_stale_atc: s.emvFaults.staleAtc
            })
          });
          if (tapRes.ok) {
            const tap = await tapRes.json();
            serverChipTapUsed = true;
            emvDe55Hex = String(tap.de55_hex || '').toUpperCase();
            icc = `ICC=${emvDe55Hex};EM=${pref}`;
            if (tap.track2_iso) track2ForTx = `;${String(tap.track2_iso).replace(/^;/, '').replace(/\?$/, '')}?`;
            const rawTags: Record<string, string> = {};
            if (tap.decoded_tags && typeof tap.decoded_tags === 'object') {
              for (const [tk, tv] of Object.entries(tap.decoded_tags as Record<string, { raw?: string }>)) {
                if (tv?.raw) rawTags[tk] = String(tv.raw);
              }
            }
            const apdus = Array.isArray(tap.apdu_trace)
              ? tap.apdu_trace.map((a: { step?: string; cmd?: string; resp?: string; sw?: string }, idx: number) => ({
                  n: idx + 1,
                  dir: 'C' as const,
                  hex: String(a.cmd || a.resp || ''),
                  label: String(a.step || 'APDU'),
                  sw: String(a.sw || '9000')
                }))
              : [];
            emvApduLog = Array.isArray(tap.apdu_trace) ? tap.apdu_trace : [];
            const custodyLabel = tap.custody_hsm ? `${tap.issuer_host || 'HOST'} (${tap.custody_hsm})` : (tap.is_offus ? 'OFF-US WAY4 HSM :8002' : 'ON-US HSM :8001');
            this.patch({
              card: { ...s.card, track2: track2ForTx },
              chip: {
                ...s.chip,
                reader: 'OK',
                entryMode: pref,
                atc: Number(tap.atc_int ?? s.chip.atc ?? 1),
                arqc: String(tap.arqc_hex || ''),
                tvrHex: String(tap.tvr_hex || tvrHex),
                tvr: tap.tvr_hex && tap.tvr_hex !== '0000000000' ? [`TVR ${tap.tvr_hex}`] : ['All EMV checks OK'],
                cvm: cvmHex === '020001' ? 'Online PIN Failed (020001)' : 'Online PIN Verified (020002)',
                cvmResultsHex: String(tap.cvm_results_hex || cvmHex),
                aipHex: String(tap.aip_hex || ''),
                iadHex: String(tap.iad_hex || ''),
                cid: '80 (ARQC)',
                tags: rawTags,
                apdu: apdus,
                issuerCustody: custodyLabel,
                mdkKeyId: String(tap.mdk_key_id || ''),
                arpcValid: null,
                arpc: '',
                secondAc: '',
                steps: [
                  ...(s.chip.steps || []).slice(0, 2),
                  { n: (s.chip.steps?.length || 0) + 1, title: '1st GENERATE AC (Issuer HSM)', ok: true, detail: `ARQC=${tap.arqc_hex} ATC=${tap.atc_hex} Custody=${custodyLabel}` }
                ]
              }
            });
            this.log('INFO', `CHIP TAP (${custodyLabel}): 1ST GEN AC ARQC=${tap.arqc_hex} (ATC ${tap.atc_hex}) -> DE55 SENT`);
          }
        } catch {
          /* fallback below to local EmvKernel if host /chip-tap unavailable */
        }
      }
      if (!serverChipTapUsed) {
        if (this.ctx.emvActive && this.ctx.emv) {
          const g = this.ctx.emv.firstGenerateAc(Math.round((o.amount ?? 0) * 100), EMV_TXN_TYPE[kind]);
          this.updateWalletChipState();
          this.patch({ chip: { ...this.ctx.emv.snap, entryMode: pref } });
          if (!g) {
            this.log('ERR', 'CHIP DID NOT AGREE TO GO ONLINE - TRANSACTION CANCELLED');
            this.failTx(kind, 'CARD DECLINED TRANSACTION', ['THE CHIP REFUSED THE TRANSACTION', 'PLEASE CONTACT YOUR BANK'], true);
            return;
          }
          icc = g.iccField;
          emvDe55Hex = g.iccField.replace(/^ICC=/, '').split(';')[0] || '';
          this.log('INFO', `CHIP: FIRST GENERATE AC -> ARQC ${this.ctx.emv.snap.arqc} (ATC ${this.ctx.emv.chip.state.atc}), DE55 DATA SENT TO HOST`);
          const ccdApdus = this.ctx.emv.snap.apdu || [];
          const paired: { step: string; cmd: string; resp: string; sw: string; note: string }[] = [];
          for (let ai = 0; ai < ccdApdus.length; ai++) {
            const a = ccdApdus[ai];
            if (a.dir === 'C') {
              const r = ccdApdus[ai + 1]?.dir === 'R' ? ccdApdus[ai + 1] : null;
              paired.push({ step: a.label, cmd: a.hex, resp: r ? r.hex : '', sw: r?.sw || '9000', note: r?.label || '' });
            }
          }
          if (paired.length) emvApduLog = paired;
        } else {
          icc = 'ICC=;EM=80';
        }
      }
    }
    const req = buildRequest11({
      luno: s.luno,
      coord: String.fromCharCode(65 + this.ctx.coord),
      // Track 2 goes encrypted under the TEK when the host issued one
      track2: s.tek ? `TEK1:${tdesCbcEncryptText(s.tek.clear, track2ForTx)}` : track2ForTx,
      opcode: op,
      amountMinor: (o.amount ?? 0) * 100,
      pinBuf: this.ctx.pinBlockA,
      bufB: o.bufB ?? '',
      // buffer C carries account type, deposit notes, and live cassette status
      bufC: `${kind !== 'PV' ? `ACCT=${s.selectedAcctType || '00'};` : ''}${kind === 'DEP' && o.depNotes ? `DEP=${encodeDepositNotes(o.depNotes)};` : ''}${emvDe55Hex ? `EMV=${emvDe55Hex};` : ''}${this.supplyInfo()}`,
      tak: this.tak(),
      icc
    });
    this.addTrace('ATM→HOST', req);
    this.log('TX', `TX REQUEST [${op} -> ISO TranCode ${tranCodeLabel}]${o.amount ? ' ' + bdt(o.amount) : ''}`);
    // [atm_ndc_enterprise_v4] Detailed NDC Class 11 EJ entry
    this.log('TX', `NDC C11 [ATM→HOST] LUNO=${s.luno} OP=${op} T2=${this.state.tek ? 'TEK1_ENC' : 'CLEAR'}${emvDe55Hex ? ` EMV_DE55=${emvDe55Hex.length / 2}B` : ''}`);
    this.patch({ txCount: this.state.txCount + 1 });

    const rawReply = await this.adapter().send(req, { atmId: s.atmId, luno: s.luno, emvDe55: emvDe55Hex, emvApduLog });
    if (sess !== this.ctx.session) return;

    if (!rawReply) {
      this.patch({ hostOnline: false });
      this.log('ERR', `HOST TIMEOUT (${s.hostMode === 'HTTP' ? s.hostUrl : 'LOCAL'}) - NO REPLY`);
      this.failTx(kind, 'SERVICE UNAVAILABLE', ['HOST NOT RESPONDING', 'CHECK BAOBAB HOST PORT 8000'], false);
      return;
    }
    this.patch({ hostOnline: true });
    this.addTrace('HOST→ATM', rawReply);
    if (!macOk(rawReply, this.tak())) {
      this.log('ERR', 'HOST REPLY MAC ERROR - TAK KEYS OUT OF SYNC');
      this.failTx(kind, 'SECURITY ERROR', ['MAC VERIFICATION FAILED', 'CLICK SYNC ATM PROFILE IN SUPERVISOR'], false);
      return;
    }
    const r = parseReply4(rawReply);
    if (!r) {
      this.log('ERR', 'HOST REPLY COULD NOT BE PARSED');
      this.failTx(kind, 'SYSTEM ERROR', ['INVALID HOST REPLY'], false);
      return;
    }
    this.ctx.serial = r.serial;
    const rc = r.update.RC ?? '99';
    const msg = r.update.MSG ?? 'DECLINED';
    this.log('TX', `HOST REPLY [TranCode ${tranCodeLabel}] RC=${rc} ${msg}`);
    // [atm_ndc_enterprise_v4] Detailed NDC Class 4 EJ entry with cassette dispense breakdown
    const _dispStr = r.notes.some((n) => n > 0) ? r.notes.map((n, i) => `C${i + 1}:${n}x${s.cassettes[i]?.denom ?? 0}`).join(' ') : 'NONE';
    this.log('TX', `NDC C4 [HOST→ATM] SER=${r.serial} NEXT=${r.nextState} FUNC=${r.func} DISPENSE=[${_dispStr}] CARD_FLAG=${r.cardFlag}${r.update.ROUTE ? ` ROUTE=${r.update.ROUTE}` : ''}${r.update.TXID ? ` TXID=${r.update.TXID}` : ''}`);

    if (r.cardFlag === '1') {
      this.capture(msg);
      return;
    }

    // Post-issuance 2nd GENERATE AC (Server HSM proxy in HTTP mode, or EmvKernel locally)
    let chipRes: { result: 'TC' | 'AAC'; issuerAuth: string } | null = null;
    const hostEmv = this.adapter().lastEmvReply as { tag_91_value?: string; de55_resp?: string } | null | undefined;
    const tag91Source = r.update.ICC || hostEmv?.tag_91_value || '';
    if (kind !== 'PV' && serverChipTapUsed && s.hostMode === 'HTTP' && s.card) {
      try {
        const base = s.hostUrl.replace(/\/$/, '');
        const atcHex = Number(this.state.chip.atc || 1).toString(16).toUpperCase().padStart(4, '0');
        const sacRes = await fetch(`${base}/api/atm-terminals/chip-second-ac`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pan: s.card.pan,
            atc_hex: atcHex,
            arqc_hex: this.state.chip.arqc || '',
            tag_91_hex: tag91Source,
            response_code: rc
          })
        });
        if (sacRes.ok) {
          const sac = await sacRes.json();
          const secType: 'TC' | 'AAC' = (sac.second_ac === 'TC' || sac.second_ac_type === 'TC') ? 'TC' : 'AAC';
          chipRes = { result: secType, issuerAuth: sac.arpc_verified ? 'OK (9000)' : 'FAILED' };
          this.patch({
            chip: {
              ...this.state.chip,
              arpcValid: Boolean(sac.arpc_verified),
              arpc: hostEmv?.tag_91_value || tag91Source,
              secondAc: secType,
              cid: secType === 'TC' ? '40 (TC)' : '00 (AAC)',
              tsiHex: String(sac.tsi_hex || 'E800'),
              tsi: sac.arpc_verified ? ['Issuer Auth Performed', 'Script Processing'] : ['Issuer Auth Failed'],
              respDe55: r.update.ICC || hostEmv?.de55_resp || '',
              scriptResults9f5b: Array.isArray(sac.script_results_9f5b) ? sac.script_results_9f5b.join(',') : '',
              steps: [
                ...this.state.chip.steps,
                { n: this.state.chip.steps.length + 1, title: 'Issuer Authentication (Tag 91)', ok: Boolean(sac.arpc_verified), detail: `ARPC ${sac.arpc_verified ? 'Verified' : 'Skipped/Failed'}` },
                { n: this.state.chip.steps.length + 2, title: '2nd GENERATE AC', ok: secType === 'TC', detail: `Cryptogram=${secType} TSI=${sac.tsi_hex || 'E800'}` }
              ]
            }
          });
          this.log('INFO', `CHIP: ISSUER AUTH ${chipRes.issuerAuth}; 2ND GENERATE AC -> ${chipRes.result} (TSI=${sac.tsi_hex || 'E800'})`);
        }
      } catch { /* fall through */ }
    } else if (kind !== 'PV' && this.ctx.emvActive && this.ctx.emv) {
      chipRes = this.ctx.emv.secondGenerateAc(rc === '00', r.update.ICC);
      this.updateWalletChipState();
      this.patch({ chip: { ...this.ctx.emv.snap, respDe55: r.update.ICC || '' } });
      this.log('INFO', `CHIP: ISSUER AUTHENTICATION ${chipRes.issuerAuth}; SECOND GENERATE AC -> ${chipRes.result}`);
    }

    if (kind === 'PV') {
      if (rc === '00') this.setPhase(this.state.requireAcctSelect ? 'ACCT_SELECT' : 'MENU');
      else if (rc === '55') {
        sound.error();
        this.patch({ banner: msg });
        this.setPhase('PIN');
      } else this.showResult(false, 'TRANSACTION DECLINED', [msg], false);
      return;
    }

    if (rc !== '00') {
      this.failTx(kind, 'TRANSACTION DECLINED', [msg], true);
      return;
    }
    if (chipRes && chipRes.result !== 'TC') {   // [atm_chip] host approved but the chip said AAC: cancel and reverse
      this.log('ERR', `CHIP RETURNED AAC AFTER HOST APPROVAL (ISSUER AUTHENTICATION ${chipRes.issuerAuth}) - NOTHING DISPENSED, REVERSAL SENT`);
      const tvrRev = (this.state.chip.tvrHex || '0000000000').padStart(10, '0').slice(0, 10);
      const atcRev = Number(this.state.chip.atc || 1).toString(16).toUpperCase().padStart(4, '0');
      const revEmvTlv = `9505${tvrRev}9F3602${atcRev}`;
      this.sendStatus22('9', `E03;REV=${this.ctx.serial};EMV=${revEmvTlv}`);
      this.addCash({ event: 'REVERSAL', card: this.state.card ? maskPan(this.state.card.pan) : '-', amount: this.ctx.amount, notes: [0, 0, 0, 0], status: 'FAILED', detail: `CHIP AAC; HOST REVERSAL REF ${this.ctx.serial}` });
      this.failTx(kind, 'TRANSACTION CANCELLED', ['THE CARD CHIP DECLINED THE TRANSACTION', 'YOUR ACCOUNT WILL NOT BE DEBITED'], true);
      return;
    }

    this.ctx.receiptLines = r.receipt;
    if (kind === 'WD') {
      this.ctx.pending = r;
      if (o.fast) this.ctx.printReceipt = true;
      this.log('TX', `WITHDRAWAL (CODE 10) APPROVED ${bdt(this.ctx.amount)}`);
      this.ejectCard('CASH');
    } else if (kind === 'DEP') {
      this.ctx.printReceipt = true;
      this.completeDeposit(r);
    } else if (kind === 'BAL') {
      this.patch({ info: { title: 'BALANCE INQUIRY (CODE 31)', lines: ['AVAILABLE BALANCE', bdt(parseInt(r.update.BAL ?? '0', 10))] } });
      this.setPhase('INFO');
    } else if (kind === 'MINI') {
      this.patch({ info: { title: 'MINI STATEMENT (CODE 71)', lines: r.receipt.slice(1) } });
      this.setPhase('INFO');
    } else if (kind === 'XFER') {
      this.showResult(true, `TRANSFER APPROVED (${tranCodeLabel})`, [
        `TO: ${xferTarget}`,
        `AMOUNT: ${bdt(this.ctx.amount)}`,
        r.update.BAL ? `AVAIL BAL: ${bdt(parseInt(r.update.BAL, 10))}` : `REF: ${r.serial}`
      ], true);
    } else if (kind === 'PIN') {
      this.ctx.pinBlockA = encryptPin(this.ctx.newPin1, this.state.card!.pan, this.state.keys.TPK.clear);
      this.ctx.newPin1 = '';
      this.ctx.newPin2 = '';
      this.patch({ newPinLen: 0 });
      this.showResult(true, 'PIN CHANGED (CODE 91)', ['YOUR NEW PIN IS ACTIVE'], true);
    }
  }

  private startDispense() {
    const r = this.ctx.pending;
    if (!r) {
      this.finish();
      return;
    }
    const s = this.state;
    const want = r.notes;
    const cs = s.cassettes.map((c) => ({ ...c }));
    let fail = '';
    if (s.faults.CASH_JAM) fail = 'CASH HANDLER JAM - PICK FAILURE';
    else
      want.forEach((n, i) => {
        if (n > 0 && !cs[i]) fail = `HOST ASKED FOR CASSETTE ${i + 1} WHICH DOES NOT EXIST`;
        else if (n > 0 && cs[i].disabled) fail = `CASSETTE ${i + 1} IS OUT OF SERVICE`;
        else if (n > 0 && n > cs[i].count) fail = `CASSETTE ${i + 1} HAS INSUFFICIENT NOTES (${cs[i].count}/${n})`;
      });
    if (fail) {
      this.dispenseFailure(fail, want);
      return;
    }
    // merge notes of the same denomination for the customer view / receipt
    const merged: Record<number, number> = {};
    want.forEach((n, i) => {
      if (n > 0) merged[cs[i].denom] = (merged[cs[i].denom] ?? 0) + n;
    });
    const notes = Object.entries(merged)
      .map(([d, c]) => ({ denom: +d, count: c }))
      .sort((a, b) => b.denom - a.denom);
    want.forEach((n, i) => {
      if (!cs[i]) return;
      cs[i].count -= n;
      cs[i].dispensed += n;
    });
    const total = want.reduce((a, b) => a + b, 0);
    this.ctx.dispensed = notes;
    this.patch({
      cassettes: cs,
      dispenser: {
        status: 'COUNTING',
        notes,
        id: s.dispenser.id + 1,
        kind: 'DISPENSE',
        picked: [...want],
        startedAt: Date.now(),
        durationMs: 1800 + total * 40
      }
    });
    this.setPhase('TAKE_CASH');
    this.log('INFO', `DISPENSING ${notes.map((n) => `${n.count}x${n.denom}`).join(' + ')} = ${bdt(this.ctx.amount)}`);
    this.addCash({
      event: 'DISPENSE',
      card: this.lastMasked() || '-',
      amount: this.ctx.amount,
      notes: want,
      status: 'OK',
      detail: `${total} NOTES PICKED, REF ${this.ctx.serial}`
    });
    this.checkSupplies();
    this.reportSupplies('DISPENSE');
    sound.motor(total);
    this.setTimer('present', 1800 + total * 40, () => {
      this.patch({ dispenser: { ...this.state.dispenser, status: 'PRESENTED' } });
      sound.shutter();
      this.setTimer('attn', 600, () => sound.attention());
      this.log('INFO', 'NOTES PRESENTED - SHUTTER OPEN');
      this.setTimer('cashwait', CASH_TAKE_MS, () => this.retractCash());
    });
  }

  private dispenseFailure(reason: string, want: [number, number, number, number]) {
    this.log('ERR', `DISPENSE FAILED - ${reason}`);
    this.sendUnsolicited('E', '2', '05', '2', reason);
    this.sendStatus22('9', `E01;REV=${this.ctx.serial}`);
    this.reportSupplies('DISPENSE FAILED');
    this.addCash({
      event: 'REVERSAL',
      card: this.state.card ? maskPan(this.state.card.pan) : '-',
      amount: this.ctx.amount,
      notes: [0, 0, 0, 0],
      status: 'FAILED',
      detail: `${reason}; HOST REVERSAL REF ${this.ctx.serial}`
    });
    void want;
    this.ctx.dispensed = [];
    this.ctx.receiptLines = ['TRANSACTION NOT COMPLETED', `AMOUNT ${bdt(this.ctx.amount)}`, 'NO FUNDS WERE DEBITED', `REF ${this.ctx.serial}`];
    this.ctx.printReceipt = true;
    this.showResult(false, 'CASH NOT DISPENSED', ['TRANSACTION REVERSED', 'YOU HAVE NOT BEEN CHARGED'], false);
    this.setTimer('failend', 5000, () => this.startReceipt());
  }

  takeCash() {
    const d = this.state.dispenser;
    if (d.status !== 'PRESENTED') return;
    this.clearTimer('cashwait');
    sound.tear();
    this.patch({ dispenser: { ...d, status: 'TAKEN' } });
    if (d.kind === 'RETURN') {
      this.log('INFO', 'RETURNED NOTES TAKEN BY CUSTOMER');
      this.setTimer('cashdone', 900, () => {
        this.patch({ dispenser: { ...this.state.dispenser, status: 'IDLE', notes: [] } });
        const cb = this.ctx.afterReturn;
        this.ctx.afterReturn = null;
        if (cb) cb();
      });
      return;
    }
    this.log('INFO', 'NOTES TAKEN BY CUSTOMER');
    this.sendStatus22('B', `SER=${this.ctx.serial}`);
    this.setTimer('cashdone', 900, () => {
      this.patch({ dispenser: { ...this.state.dispenser, status: 'IDLE' } });
      this.startReceipt();
    });
  }

  private retractCash() {
    const d = this.state.dispenser;
    if (d.status !== 'PRESENTED') return;
    const total = d.notes.reduce((a, n) => a + n.count, 0);
    this.patch({ dispenser: { ...d, status: 'RETRACTING' }, rejectBin: this.state.rejectBin + total });
    sound.shutter();
    if (d.kind === 'RETURN') {
      this.log('WARN', `RETURNED NOTES NOT TAKEN - ${total} NOTES TO REJECT BIN`);
      this.addCash({ event: 'RETRACT', card: '-', amount: 0, notes: [0, 0, 0, 0], status: 'RETRACTED', detail: `${total} RETURNED DEPOSIT NOTES NOT TAKEN -> REJECT BIN` });
      this.reportSupplies('RETURN RETRACT');
      this.setTimer('retractdone', 1300, () => {
        this.patch({ dispenser: { ...this.state.dispenser, status: 'IDLE', notes: [] } });
        const cb = this.ctx.afterReturn;
        this.ctx.afterReturn = null;
        if (cb) cb();
      });
      return;
    }
    this.log('WARN', `NOTES NOT TAKEN - RETRACTED ${total} NOTES TO REJECT BIN`);
    this.sendUnsolicited('E', '1', '04', '1', 'Notes retracted after timeout');
    this.sendStatus22('9', `E02;REV=${this.ctx.serial}`);
    this.addCash({
      event: 'RETRACT',
      card: '-',
      amount: this.ctx.amount,
      notes: [0, 0, 0, 0],
      status: 'RETRACTED',
      detail: `${total} NOTES TO REJECT BIN; HOST REVERSAL REF ${this.ctx.serial}`
    });
    this.ctx.receiptLines = ['CASH NOT TAKEN', `AMOUNT ${bdt(this.ctx.amount)}`, 'NOTES RETRACTED - REVERSED', `REF ${this.ctx.serial}`];
    this.ctx.dispensed = [];
    this.reportSupplies('RETRACT');
    this.setTimer('retractdone', 1300, () => {
      this.patch({ dispenser: { ...this.state.dispenser, status: 'IDLE' } });
      this.startReceipt();
    });
  }

  private checkSupplies() {
    this.state.cassettes.forEach((c) => {
      const status = cassetteStatusCode(c);
      if (status !== (this.ctx.supplyFlags[c.id] ?? '1')) {
        this.ctx.supplyFlags[c.id] = status;
        if (status !== '1') {
          this.sendUnsolicited('E', status === '4' || status === '5' ? '2' : '1', '00', status, `Cassette ${c.id} ${statusLabel(status)} (${c.count} notes)`);
        }
      }
    });
  }

  private startReceipt() {
    const s = this.state;
    if (!this.ctx.printReceipt || this.ctx.receiptLines.length === 0) {
      this.finish();
      return;
    }
    if (s.faults.PRINTER_PAPER) {
      this.log('WARN', 'RECEIPT NOT PRINTED - PRINTER OUT OF PAPER');
      this.sendUnsolicited('G', '1', '02', '4', 'Receipt printer paper out');
      this.finish();
      return;
    }
    // the HOST owns the layout; the ATM only fills the placeholders it knows and prints
    const built = buildReceipt(
      this.ctx.receiptLines,
      {
        bankName: s.bankName,
        atmId: s.atmId,
        luno: s.luno,
        pan: s.card ? maskPan(s.card.pan) : this.lastMasked(),
        location: s.location,
        city: s.city,
        serial: this.ctx.serial,
        dispensed: this.ctx.dispensed,
        deposited: this.ctx.deposited
      },
      32
    );
    const rid = s.receipt.id + 1;
    const rec: ReceiptRecord = {
      id: rid,
      ts: nowStamp(),
      title: this.ctx.lastTitle,
      plain: built.plain,
      rows: built.rows,
      cols: built.cols,
      hostFormatted: built.hostFormatted
    };
    this.patch({
      receipt: { status: 'PRINTING', lines: built.plain, rows: built.rows, cols: built.cols, id: rid },
      receipts: [rec, ...s.receipts].slice(0, 20)
    });
    this.setPhase('TAKE_RECEIPT');
    this.log('INFO', `RECEIPT PRINTING (${built.hostFormatted ? 'HOST FORMAT' : 'ATM DEFAULT FORMAT'}, ${built.plain.length} LINES)`);
    this.persist();
    sound.printer(2000);
    this.setTimer('rprint', 2200, () => {
      this.patch({ receipt: { ...this.state.receipt, status: 'PRESENTED' } });
      sound.attention();
      this.setTimer('rwait', RECEIPT_TAKE_MS, () => {
        this.patch({ receipt: { ...this.state.receipt, status: 'CUT' } });
        this.log('WARN', 'RECEIPT NOT TAKEN - RETAINED');
        this.setTimer('rcut', 900, () => {
          this.patch({ receipt: { ...this.state.receipt, status: 'NONE' } });
          this.finish();
        });
      });
    });
  }

  private lastMasked(): string {
    const last = [...this.state.journal].reverse().find((j) => j.text.startsWith('CARD INSERTED '));
    return last ? last.text.replace('CARD INSERTED ', '').split(' ')[0] : '';
  }

  takeReceipt() {
    if (this.state.receipt.status !== 'PRESENTED') return;
    this.clearTimer('rwait');
    sound.tear();
    this.patch({ receipt: { ...this.state.receipt, status: 'TAKEN' } });
    this.log('INFO', 'RECEIPT TAKEN');
    this.setTimer('rtaken', 800, () => {
      this.patch({ receipt: { ...this.state.receipt, status: 'NONE' } });
      this.finish();
    });
  }

  setMode(mode: Mode) {
    const s = this.state;
    if (s.phase !== 'IDLE' && s.cardSlot !== 'EMPTY') {
      this.toIdle();
    }
    if (mode === 'IN_SERVICE' && !(s.keys.TPK.valid && s.keys.TAK.valid)) {
      this.log('ERR', 'CANNOT GO IN SERVICE - WORKING KEYS (TPK/TAK) NOT LOADED');
      sound.error();
      return false;
    }
    this.patch({ mode });
    this.log('INFO', `MODE CHANGE -> ${mode}`);
    this.sendUnsolicited('P', mode === 'IN_SERVICE' ? '0' : '1', '01', '1', `Terminal mode ${mode}`);
    this.persist();
    return true;
  }

  hostCommand(code: '1' | '2' | '3' | '4') {
    const raw = buildTermCmd1(this.state.luno, code, this.tak());
    this.addTrace('HOST→ATM', raw);
    if (code === '1') this.setMode('IN_SERVICE');
    else if (code === '2') this.setMode('OUT_OF_SERVICE');
    else if (code === '4') {
      this.reportSupplies('HOST REQUEST');
    } else {
      this.sendStatus22('F', `1CFG=APTRA-NDC-SIM;ATM=${this.state.atmId};LUNO=${this.state.luno}`);
      this.log('INFO', 'CONFIGURATION INFO SENT TO HOST');
    }
  }

  toggleFault(id: FaultId) {
    const on = !this.state.faults[id];
    this.patch({ faults: { ...this.state.faults, [id]: on } });
    this.host.offline = this.state.faults.HOST_DOWN;
    this.log(on ? 'WARN' : 'INFO', `FAULT ${id} ${on ? 'INJECTED' : 'CLEARED'}`);
    if (!on) return;
    if (id === 'CASH_JAM') this.sendUnsolicited('E', '2', '05', '2', 'Cash handler fault');
    if (id === 'PRINTER_PAPER') this.sendUnsolicited('G', '1', '02', '4', 'Printer paper out');
    if (id === 'CARD_READER') this.sendUnsolicited('D', '2', '03', '1', 'Card reader fault');
    if (id === 'DEPOSIT_JAM') this.sendUnsolicited('H', '2', '07', '2', 'Deposit module fault');
  }

  replenish(id: number, denom: number, count: number, low: number, capacity?: number) {
    const cs = this.state.cassettes.map((c) =>
      c.id === id
        ? { ...c, denom, count, initial: count, dispensed: 0, deposited: 0, low, capacity: capacity ?? c.capacity ?? DEFAULT_CAPACITY, disabled: false }
        : c
    );
    this.patch({ cassettes: cs });
    this.ctx.supplyFlags[id] = '1';
    this.log('INFO', `CASSETTE ${id} REPLENISHED: ${count} x ${denom}`);
    this.addCash({ event: 'REPLENISH', card: 'SUPERVISOR', amount: denom * count, notes: [0, 0, 0, 0], status: 'OK', detail: `CASSETTE ${id}: ${count} x ${denom}, LOW=${low}` });
    this.checkSupplies();
    this.reportSupplies('REPLENISH');
  }

  /** Takes a cassette out of / back into service. The host then plans withdrawals and deposits around it. */
  setCassetteDisabled(id: number, disabled: boolean) {
    const cs = this.state.cassettes.map((c) => (c.id === id ? { ...c, disabled } : c));
    this.patch({ cassettes: cs });
    this.log(disabled ? 'WARN' : 'INFO', `CASSETTE ${id} ${disabled ? 'TAKEN OUT OF SERVICE' : 'PUT BACK IN SERVICE'}`);
    this.addCash({ event: 'CONFIG', card: 'SUPERVISOR', amount: 0, notes: [0, 0, 0, 0], status: disabled ? 'DISABLED' : 'OK', detail: `CASSETTE ${id} ${disabled ? 'DISABLED' : 'ENABLED'}` });
    this.checkSupplies();
    this.reportSupplies(`CASSETTE ${id} ${disabled ? 'DISABLED' : 'ENABLED'}`);
  }

  clearDepositBin() {
    const n = countOfNotes(this.state.depositBin);
    this.patch({ depositBin: {} });
    this.log('INFO', `DEPOSIT BIN EMPTIED (${n} NOTES)`);
    this.addCash({ event: 'CLEAR', card: 'SUPERVISOR', amount: totalOfNotes(this.state.depositBin), notes: [0, 0, 0, 0], status: 'OK', detail: `${n} NOTES REMOVED FROM DEPOSIT BIN` });
    this.reportSupplies('DEPOSIT BIN EMPTIED');
  }

  /** Cassette status message (solicited status 22, descriptor F) - the host keeps its cassette table in line with this. */
  reportSupplies(reason: string) {
    const counters = this.state.cassettes.map((c) => `${c.id}:${String(c.count).padStart(4, '0')}`).join(',');
    this.sendStatus22('F', `2${counters};${this.supplyInfo()}`);
    this.log('INFO', `SUPPLY COUNTERS SENT TO HOST (${reason})`);
  }

  // =========================================================================
  // CASH DEPOSIT (CRM): customer inserts notes, ATM counts them, host credits, notes are stacked
  // =========================================================================
  private notesList(n: Record<number, number>) {
    return Object.entries(n)
      .filter(([, c]) => c > 0)
      .map(([d, c]) => ({ denom: +d, count: c }))
      .sort((a, b) => b.denom - a.denom);
  }

  private resetDeposit() {
    this.ctx.depNotes = {};
    this.ctx.deposited = [];
    this.patch({ deposit: { status: 'IDLE', notes: {}, rejected: 0, id: this.state.deposit.id, startedAt: 0 } });
  }

  startDeposit() {
    const s = this.state;
    if (s.phase !== 'MENU') return;
    if (this.state.cassettes.every((c) => c.disabled)) {
      this.showResult(false, 'DEPOSIT NOT AVAILABLE', ['DEPOSIT UNIT IS OUT OF SERVICE'], true);
      return;
    }
    this.ctx.depNotes = {};
    this.patch({ banner: '', amount: '', deposit: { status: 'ACCEPTING', notes: {}, rejected: 0, id: s.deposit.id + 1, startedAt: Date.now() } });
    this.log('INFO', 'CASH DEPOSIT STARTED - DEPOSIT SHUTTER OPEN');
    sound.shutter();
    this.setPhase('DEPOSIT');
  }

  /** Customer puts `count` notes of one denomination into the deposit slot; the ATM counts them. */
  depositInsert(denom: number, count = 1) {
    const s = this.state;
    if (s.phase !== 'DEPOSIT' || (s.deposit.status !== 'ACCEPTING' && s.deposit.status !== 'COUNTING')) return;
    if (!DEPOSIT_DENOMS.includes(denom) || count < 1) return;
    if (countOfNotes(s.deposit.notes) + count > MAX_DEPOSIT_NOTES) {
      sound.error();
      this.patch({ banner: `MAX ${MAX_DEPOSIT_NOTES} NOTES PER DEPOSIT` });
      return;
    }
    const notes = { ...s.deposit.notes, [denom]: (s.deposit.notes[denom] ?? 0) + count };
    if (s.faults.DEPOSIT_JAM) {
      this.log('ERR', 'DEPOSIT MODULE NOTE JAM - NOTES RETURNED');
      this.sendUnsolicited('H', '2', '07', '2', 'Deposit module jam');
      sound.error();
      this.returnNotes(this.notesList(notes), () => {
        this.resetDeposit();
        this.patch({ banner: 'NOTE JAM - NOTES RETURNED' });
        this.setPhase('MENU');
      });
      return;
    }
    this.patch({ banner: '', deposit: { ...s.deposit, notes, status: 'COUNTING' } });
    sound.count(count);
    this.log('INFO', `DEPOSIT: ${count} x ${denom} COUNTED (ESCROW ${countOfNotes(notes)} NOTES = ${bdt(totalOfNotes(notes))})`);
    this.setTimer('depcount', Math.min(1400, 250 + count * 55), () => {
      if (this.state.deposit.status === 'COUNTING') {
        this.patch({ deposit: { ...this.state.deposit, status: 'REVIEW' } });
        sound.attention();
      }
    });
    this.armIdle();
  }

  /** A damaged / unrecognised note is refused and handed straight back (not counted). */
  depositInsertDamaged() {
    const s = this.state;
    if (s.phase !== 'DEPOSIT' || (s.deposit.status !== 'ACCEPTING' && s.deposit.status !== 'COUNTING')) return;
    sound.error();
    this.patch({ banner: 'NOTE REJECTED - DAMAGED OR NOT RECOGNISED', deposit: { ...s.deposit, rejected: s.deposit.rejected + 1 } });
    this.log('WARN', 'DEPOSIT: 1 NOTE REJECTED (UNRECOGNISED / DAMAGED) - RETURNED TO CUSTOMER');
    this.armIdle();
  }

  /** [atm_deposit_flow_fix] Return from REVIEW back to the cash-in slot to add more notes. */
  depositAddMore() {
    const s = this.state;
    if (s.phase !== 'DEPOSIT' || s.deposit.status !== 'REVIEW') return;
    this.patch({ banner: '', deposit: { ...s.deposit, status: 'ACCEPTING' } });
    this.log('INFO', 'CASH DEPOSIT: ADD MORE NOTES - SHUTTER OPEN');
    sound.shutter();
    this.armIdle();
  }

  depositCancel() {
    const s = this.state;
    if (s.phase !== 'DEPOSIT' || (s.deposit.status !== 'ACCEPTING' && s.deposit.status !== 'COUNTING' && s.deposit.status !== 'REVIEW')) return;
    this.log('INFO', 'CASH DEPOSIT CANCELLED BY CUSTOMER');
    this.returnEscrow(() => {
      this.resetDeposit();
      this.patch({ banner: '' });
      this.setPhase('MENU');
    });
  }

  depositConfirm() {
    const s = this.state;
    if (s.phase !== 'DEPOSIT' || (s.deposit.status !== 'ACCEPTING' && s.deposit.status !== 'COUNTING' && s.deposit.status !== 'REVIEW')) return;
    const total = totalOfNotes(s.deposit.notes);
    if (!total) {
      sound.error();
      this.patch({ banner: 'INSERT NOTES FIRST' });
      return;
    }
    this.clearTimer('depcount');
    const notes = { ...s.deposit.notes };
    this.ctx.depNotes = notes;
    this.ctx.deposited = this.notesList(notes);
    this.log('TX', `DEPOSIT COUNTED: ${this.ctx.deposited.map((n) => `${n.count}x${n.denom}`).join(' + ')} = ${bdt(total)}`);
    this.patch({ deposit: { ...s.deposit, status: 'ACCEPTING' } });
    void this.transact('DEP', { amount: total, depNotes: notes });
  }

  private returnEscrow(after: () => void) {
    this.returnNotes(this.notesList(this.state.deposit.notes), after);
  }

  /** Presents notes back to the customer in the cash tray (declined / cancelled / jammed deposit). */
  private returnNotes(list: { denom: number; count: number }[], after: () => void) {
    const total = list.reduce((a, n) => a + n.count, 0);
    if (!total) {
      after();
      return;
    }
    this.clearTimer('depcount');
    this.ctx.afterReturn = after;
    const dur = 1200 + total * 30;
    this.patch({
      deposit: { ...this.state.deposit, status: 'RETURNING' },
      dispenser: { status: 'COUNTING', notes: list, id: this.state.dispenser.id + 1, kind: 'RETURN', picked: [0, 0, 0, 0], startedAt: Date.now(), durationMs: dur }
    });
    this.setPhase('TAKE_CASH');
    this.log('INFO', `RETURNING ${total} NOTES TO CUSTOMER (${list.map((n) => `${n.count}x${n.denom}`).join(' + ')})`);
    sound.motor(total);
    this.setTimer('present', dur, () => {
      this.patch({ dispenser: { ...this.state.dispenser, status: 'PRESENTED' } });
      sound.shutter();
      this.setTimer('attn', 600, () => sound.attention());
      this.setTimer('cashwait', CASH_TAKE_MS, () => this.retractCash());
    });
  }

  /** Host approved the deposit: stack the counted notes into the cassettes the host named (or plan locally). */
  private completeDeposit(r: Reply4) {
    const s = this.state;
    const counted = this.ctx.depNotes;
    const total = totalOfNotes(counted);
    const totalNotes = countOfNotes(counted);
    const cs = s.cassettes.map((c) => ({ ...c }));
    const supply = cs.map((c) => ({ id: c.id, denom: c.denom, count: c.count, status: cassetteStatusCode(c), capacity: c.capacity }));

    let stack = parseStacking(r.update.STK, cs.length);
    let source = 'HOST';
    if (stack) {
      const byDenom: Record<number, number> = {};
      stack.forEach((n, i) => {
        if (n > 0) byDenom[cs[i].denom] = (byDenom[cs[i].denom] ?? 0) + n;
      });
      const bad =
        Object.entries(byDenom).some(([d, n]) => n > (counted[+d] ?? 0)) ||
        stack.some((n, i) => n > 0 && (cs[i].disabled || cs[i].count + n > (cs[i].capacity ?? DEFAULT_CAPACITY)));
      if (bad) {
        this.log('WARN', 'HOST STACKING INSTRUCTION DOES NOT FIT THE CASSETTES - ATM ALLOCATES THE NOTES ITSELF');
        stack = null;
      }
    }
    let bin: Record<number, number> = {};
    if (!stack) {
      const plan = planDeposit(counted, supply);
      stack = plan.stack;
      bin = plan.bin;
      source = 'ATM';
    } else {
      const st = stack;
      Object.entries(counted).forEach(([d, n]) => {
        const used = st.reduce((a, x, i) => a + (cs[i].denom === +d ? x : 0), 0);
        if (n - used > 0) bin[+d] = n - used;
      });
    }
    stack.forEach((n, i) => {
      cs[i].count += n;
      cs[i].deposited = (cs[i].deposited ?? 0) + n;
    });
    const depositBin = { ...s.depositBin };
    Object.entries(bin).forEach(([d, n]) => (depositBin[+d] = (depositBin[+d] ?? 0) + n));
    const binTxt = Object.entries(bin).map(([d, n]) => `${n}x${d}`).join('+');
    const stackTxt = stack.map((n, i) => (n > 0 ? `C${cs[i].id}:+${n}` : '')).filter(Boolean).join(' ');

    this.patch({ cassettes: cs, depositBin, deposit: { ...s.deposit, status: 'STACKING' } });
    this.setPhase('DEPOSIT');
    sound.motor(totalNotes);
    this.log('TX', `DEPOSIT STACKED (${source} INSTRUCTION): ${stackTxt || 'NONE'}${binTxt ? ` | DEPOSIT BIN ${binTxt}` : ''}`);
    this.addCash({
      event: 'DEPOSIT',
      card: s.card ? maskPan(s.card.pan) : '-',
      amount: total,
      notes: [stack[0] ?? 0, stack[1] ?? 0, stack[2] ?? 0, stack[3] ?? 0],
      status: 'OK',
      detail: `CRM DEPOSIT ${totalNotes} NOTES (${source} STACKING${binTxt ? `, BIN ${binTxt}` : ''}), REF ${this.ctx.serial}`,
      denoms: { ...counted }
    });
    this.checkSupplies();
    this.reportSupplies('DEPOSIT');
    const bal = parseInt(r.update.BAL ?? '0', 10);
    this.setTimer('depstack', 1000 + totalNotes * 25, () => { // [atm_deposit_receipt_auto]
      this.patch({ deposit: { status: 'IDLE', notes: {}, rejected: 0, id: this.state.deposit.id, startedAt: 0 } });
      if (this.ctx.receiptLines.length === 0) {
        this.ctx.receiptLines = [
          'CASH DEPOSIT',
          `AMOUNT   ${bdt(total)}`,
          `NEW BAL  ${bdt(bal)}`,
          `REF ${this.ctx.serial}`
        ];
      }
      this.ctx.printReceipt = true;
      this.log('TX', `CASH DEPOSIT (CODE 20) ACCEPTED ${bdt(total)} - EJECTING CARD FOR RECEIPT`);
      this.ejectCard('RECEIPT');
    });
  }

  private failTx(kind: TxKind, title: string, lines: string[], canContinue: boolean) {
    const ds = this.state.deposit.status;
    if (kind === 'DEP' && countOfNotes(this.state.deposit.notes) > 0 && (ds === 'ACCEPTING' || ds === 'COUNTING' || ds === 'REVIEW')) {
      this.returnEscrow(() => {
        this.resetDeposit();
        this.showResult(false, title, [...lines, 'YOUR NOTES WERE RETURNED'], canContinue);
      });
      return;
    }
    this.showResult(false, title, lines, canContinue);
  }

  // =========================================================================
  // WALLET (favourite cards) - search a card on the host by PAN, then save it. The PIN is never stored.
  // =========================================================================
  async lookupCard(panIn: string): Promise<{ ok: boolean; message: string; card?: WalletCard }> {
    const pan = panIn.replace(/\D/g, '');
    if (pan.length < 13 || pan.length > 19) return { ok: false, message: 'Enter the full card number (13 to 19 digits).' };
    const mk = (name: string, expiry: string, dd?: string): WalletCard => ({ pan, name: name || 'CARDHOLDER', expiry: (expiry || '2912').slice(0, 4), addedAt: nowStamp(), ...(dd ? { track2dd: dd } : {}) });
    const local = this.host.state.accounts.find((a) => a.pan === pan);
    if (this.state.hostMode === 'LOCAL') {
      return local ? { ok: true, message: 'Card found on the embedded host.', card: mk(local.name, local.expiry) } : { ok: false, message: 'Card not found on the embedded host.' };
    }
    const base = this.state.hostUrl.replace(/\/$/, '');
    try {
      const r = await fetch(`${base}/api/atm-terminals/card-lookup/${pan}`);
      if (r.ok) {
        const d = await r.json();
        const warn = d.status && d.status !== 'ACTIVE' ? ` (card status: ${d.status})` : '';
        this.log('INFO', `WALLET SEARCH ${maskPan(pan)} FOUND ON HOST${warn}`);
        const found = mk(d.name, d.expiry, d.track2_dd);
        if (d.chip) found.chip = d.chip; // [atm_chip] chip personalisation from the host
        found.isOffUs = Boolean(d.is_offus ?? d.off_us);
        found.hostOrigin = d.host_origin || (found.isOffUs ? 'WAY4_PEER' : 'RAJON_HOST');
        found.hasEmvChip = Boolean(d.has_emv_chip ?? d.chip);
        return { ok: true, message: `Card found on ${found.isOffUs ? 'WAY4 Peer' : 'RAJON-HOST'}${warn}${found.hasEmvChip ? ' - EMV chip card' : ''}.`, card: found };
      }
      const sr = await fetch(`${base}/api/atm-terminals/by-atm-id/${encodeURIComponent(this.state.atmId)}/sync`);
      if (sr.ok) {
        const sd = await sr.json();
        const hit = (sd.wallet_cards || []).find((w: { pan: string }) => w.pan === pan);
        if (hit) {
          this.log('INFO', `WALLET SEARCH ${maskPan(pan)} FOUND ON HOST (PROFILE SYNC)`);
          return { ok: true, message: 'Card found on Baobab Host.', card: mk(hit.name, hit.expiry) };
        }
      }
      if (local) return { ok: true, message: 'Card found on the embedded host only.', card: mk(local.name, local.expiry) };
      return { ok: false, message: `No card ${maskPan(pan)} on the host.` };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (local) return { ok: true, message: 'Host not reachable - card found on the embedded host.', card: mk(local.name, local.expiry) };
      return { ok: false, message: `Cannot reach the host at ${base}: ${msg}` };
    }
  }

  // =========================================================================
  // [atm_chip] EMV 4.4 CCD chip helpers
  // =========================================================================
  setChipFail(v: boolean) {
    this.patch({ chipFail: v, emvFaults: { ...this.state.emvFaults, chipFail: v } });
    this.log('INFO', v ? 'CHIP FAILURE SIMULATION ON - NEXT CARD READ FALLS BACK TO MAGSTRIPE' : 'CHIP FAILURE SIMULATION OFF');
  }

  setEntryModePref(m: EntryModePref) {
    this.patch({ entryModePref: m });
    this.persist();
    const label = { '05': 'Chip Insert (05)', '07': 'Contactless Tap (07)', '02': 'Magstripe (02)', '80': 'Fallback (80)' }[m];
    this.log('INFO', `CARD INTERFACE MODE -> ${label}`);
  }

  setEmvFaults(patch: Partial<EmvFaultConfig>) {
    const next = { ...this.state.emvFaults, ...patch };
    this.patch({ emvFaults: next, chipFail: next.chipFail });
    this.log('INFO', `EMV LAB FAULTS UPDATED: chipFail=${next.chipFail} badArqc=${next.badArqc} staleAtc=${next.staleAtc} tvr=${next.tvrPreset}`);
  }

  setRequireAcctSelect(on: boolean) {
    this.patch({ requireAcctSelect: on });
    this.persist();
  }

  async fetchCardDirectory(): Promise<{ local: WalletCard[]; peer: WalletCard[]; peerReachable: boolean; error?: string }> {
    const base = this.state.hostUrl.replace(/\/$/, '');
    if (this.state.hostMode === 'LOCAL') {
      return {
        local: this.host.state.accounts.map((a) => ({ pan: a.pan, name: a.name, expiry: a.expiry, addedAt: nowStamp(), hostOrigin: 'LOCAL', isOffUs: false, hasEmvChip: false })),
        peer: [],
        peerReachable: false
      };
    }
    try {
      const res = await fetch(`${base}/api/atm-terminals/card-directory`);
      if (!res.ok) return { local: [], peer: [], peerReachable: false, error: `HTTP ${res.status}` };
      const d = await res.json();
      const mapRow = (r: any, isOff: boolean): WalletCard => ({
        pan: String(r.pan || ''),
        name: String(r.cardholder_name || r.name || 'CARDHOLDER'),
        expiry: String(r.expiry_yymm || r.expiry || '3012').slice(0, 4),
        addedAt: nowStamp(),
        hostOrigin: isOff ? 'WAY4_PEER' : 'RAJON_HOST',
        isOffUs: isOff,
        bankCode: String(r.bank_code || (isOff ? 'WAY4' : 'RAJON')),
        accountNumber: String(r.account_number || ''),
        hasEmvChip: Boolean(r.has_emv_chip)
      });
      return {
        local: (d.local_cards || []).map((r: any) => mapRow(r, false)),
        peer: (d.peer_cards || []).map((r: any) => mapRow(r, true)),
        peerReachable: Boolean(d.peer_reachable),
        error: d.peer_error || undefined
      };
    } catch (e) {
      return { local: [], peer: [], peerReachable: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  clearChipSession() {
    this.patch({ chip: emptySession() });
  }

  /** write the chip counters (ATC, PIN tries ...) back into the wallet card so they survive between sessions */
  private updateWalletChipState() {
    const k = this.ctx.emv;
    const pan = this.state.card?.pan;
    if (!k || !pan) return;
    this.patch({ wallet: this.state.wallet.map((w) => (w.pan === pan && w.chip ? { ...w, chip: { ...w.chip, state: { ...k.chip.state } } } : w)) });
    this.persist();
  }

  /** inspector tool: VERIFY an offline PIN on a wallet card's chip */
  testChipPin(pan: string, pin: string): string {
    const w = this.state.wallet.find((x) => x.pan === pan);
    if (!w?.chip) return 'This wallet card has no chip.';
    const k = new EmvKernel(w.chip);
    if (!k.readCard()) return 'Chip could not be read.';
    const r = k.verifyOfflinePin(pin);
    this.patch({
      wallet: this.state.wallet.map((x) => (x.pan === pan && x.chip ? { ...x, chip: { ...x.chip, state: { ...k.chip.state } } } : x)),
      chip: { ...k.snap }
    });
    this.persist();
    this.log('INFO', `CHIP VERIFY (OFFLINE PIN) ${maskPan(pan)}: SW ${r.sw} ${r.message}`);
    return `SW ${r.sw} - ${r.message}`;
  }

  /** inspector tool: fetch the card's chip again from the host (after the host re-personalised it) */
  async refreshWalletChip(pan: string): Promise<string> {
    const r = await this.lookupCard(pan);
    if (!r.ok || !r.card?.chip) return r.ok ? 'The host sent no chip data for this card.' : r.message;
    this.patch({ wallet: this.state.wallet.map((w) => (w.pan === pan ? { ...w, chip: r.card!.chip } : w)) });
    this.persist();
    this.log('INFO', `CHIP DATA OF ${maskPan(pan)} REFRESHED FROM HOST (ATC ${r.card.chip.state.atc})`);
    return `Chip refreshed from the host: ATC ${r.card.chip.state.atc}, PIN tries ${r.card.chip.state.pin_try_counter}.`;
  }

  /** inspector tool: refresh chip profiles for all cards currently saved in the wallet */
  async refreshAllWalletChips(): Promise<string> {
    if (!this.state.wallet.length) return 'No cards in wallet to refresh.';
    let updated = 0;
    const nextWallet = [...this.state.wallet];
    for (let i = 0; i < nextWallet.length; i++) {
      const r = await this.lookupCard(nextWallet[i].pan);
      if (r.ok && r.card?.chip) {
        nextWallet[i] = { ...nextWallet[i], chip: r.card.chip, ...(r.card.track2dd ? { track2dd: r.card.track2dd } : {}) };
        updated++;
      }
    }
    this.patch({ wallet: nextWallet });
    this.persist();
    this.log('INFO', `WALLET CHIPS REFRESHED: ${updated}/${nextWallet.length} UPDATED FROM HOST`);
    return `Refreshed ${updated} of ${nextWallet.length} wallet card(s) from host.`;
  }

  addToWallet(card: WalletCard) {
    const rest = this.state.wallet.filter((w) => w.pan !== card.pan);
    this.patch({ wallet: [...rest, card] });
    this.log('INFO', `CARD ${maskPan(card.pan)} ADDED TO WALLET`);
    this.persist();
  }

  removeFromWallet(pan: string) {
    this.patch({ wallet: this.state.wallet.filter((w) => w.pan !== pan) });
    this.log('INFO', `CARD ${maskPan(pan)} REMOVED FROM WALLET`);
    this.persist();
  }


  clearRejectBin() {
    const n = this.state.rejectBin;
    this.patch({ rejectBin: 0 });
    this.log('INFO', `REJECT BIN EMPTIED (${n} NOTES)`);
    this.addCash({ event: 'CLEAR', card: 'SUPERVISOR', amount: 0, notes: [0, 0, 0, 0], status: 'OK', detail: `${n} NOTES REMOVED FROM REJECT BIN` });
  }

  clearJournal() {
    this.patch({ journal: [], trace: [] });
    this.log('INFO', 'ELECTRONIC JOURNAL CLEARED');
  }

  returnRetainedCards() {
    this.host.state.accounts.forEach((a) => {
      a.status = 'ACTIVE';
      a.badTries = 0;
    });
    this.patch({ retained: [] });
    this.log('INFO', 'RETAINED CARDS RETURNED TO CUSTOMERS, HOST CARD STATUS RESET');
    this.persist();
  }

  // =========================================================================
  // PRODUCTION 2-COMPONENT OR 3-COMPONENT TMK KEY CEREMONY WITH KCV CHECK
  // =========================================================================
  loadTmkComponents(c1: string, c2: string, c3?: string, expectedKcv?: string): { ok: boolean; message: string; tmk?: string; kcv?: string } {
    const clean = (s: string) => s.replace(/[\s\-:]/g, '').toUpperCase();
    const a = clean(c1);
    const b = clean(c2);
    const d = c3 ? clean(c3) : '';
    const isThree = Boolean(d);

    if (!isHex(a, 32) || !isHex(b, 32) || (isThree && !isHex(d, 32))) {
      return { ok: false, message: 'Each key component must be exactly 32 hexadecimal characters (128-bit double-length 3DES key).' };
    }

    let rawXor = xorHex(a, b);
    if (isThree) {
      rawXor = xorHex(rawXor, d);
    }
    const tmk = enforceDesOddParity(rawXor);
    const finalKcv = kcv(tmk);

    const rawXorKcv = kcv(rawXor);
    if (expectedKcv && expectedKcv.trim()) {
      const exp = clean(expectedKcv).slice(0, 6);
      if (exp !== finalKcv && exp !== rawXorKcv) {
        this.log('ERR', `TMK CEREMONY ABORTED: EXPECTED KCV ${exp} != CALCULATED KCV ${finalKcv}`);
        sound.error();
        return {
          ok: false,
          message: `KCV Mismatch! Calculated KCV is ${finalKcv} (Raw XOR KCV: ${rawXorKcv}), which does not match ${exp}.`
        };
      }
    }

    const methodLabel = isThree ? 'SUPERVISOR 3-COMPONENT XOR' : 'SUPERVISOR 2-COMPONENT XOR';
    const keys = {
      ...this.state.keys,
      TMK: { name: 'TMK' as const, clear: tmk, kcv: finalKcv, valid: true, method: methodLabel, updated: nowStamp() },
      TPK: { ...this.state.keys.TPK, valid: false },
      TAK: { ...this.state.keys.TAK, valid: false }
    };
    this.patch({ keys });
    const kcvLog = isThree
      ? `C1(${kcv(a)}) ^ C2(${kcv(b)}) ^ C3(${kcv(d)}) -> TMK KCV ${finalKcv}`
      : `C1(${kcv(a)}) ^ C2(${kcv(b)}) -> TMK KCV ${finalKcv}`;
    this.log('INFO', `EPP KEY CEREMONY: ${kcvLog}`);
    this.log('WARN', 'WORKING KEYS (TPK/TAK) INVALIDATED - DOWNLOAD WORKING KEYS FROM HOST');
    if (this.state.mode === 'IN_SERVICE' && this.state.phase === 'IDLE') {
      this.patch({ mode: 'SUPERVISOR' });
    }
    this.persist();
    return {
      ok: true,
      tmk,
      kcv: finalKcv,
      message: `TMK loaded into EPP (${isThree ? '3-Component' : '2-Component'} XOR) · Final KCV: ${finalKcv}. Now click "Download Working Keys from Host" or "SyncHostTMK".`
    };
  }

  /** Registers the newly assembled TMK directly in Baobab Host Key Management & syncs embedded host. */
  async syncHostTmk(): Promise<{ ok: boolean; message: string }> {
    const tmkClear = this.state.keys.TMK.clear;
    const tmkKcv = this.state.keys.TMK.kcv;
    this.host.state.tmk = tmkClear;
    this.persist();

    if (this.state.hostMode === 'HTTP') {
      const targetUrl = this.state.hostUrl.replace(/\/$/, '');
      try {
        const res = await fetch(`${targetUrl}/api/atm-terminals/ceremony-sync-tmk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            atm_id: this.state.atmId,
            tmk_clear_hex: tmkClear,
            tmk_kcv: tmkKcv,
          }),
        });
        if (res.ok) {
          const d = await res.json();
          const t = nowStamp();
          this.host.state.tpk = d.tpk_clear_hex;
          this.host.state.tak = d.tak_clear_hex;
          this.patch({
            keys: {
              TMK: { name: 'TMK', clear: d.tmk_clear_hex, kcv: d.tmk_kcv, valid: true, method: `CEREMONY IN_USE (${d.tmk_key_id})`, updated: t },
              TPK: { name: 'TPK', clear: d.tpk_clear_hex, kcv: d.tpk_kcv, valid: true, method: `HOST KEYCHG (${d.tpk_key_id})`, updated: t },
              TAK: { name: 'TAK', clear: d.tak_clear_hex, kcv: d.tak_kcv, valid: true, method: `HOST KEYCHG (${d.tak_key_id})`, updated: t },
            },
          });
          this.persist();
          this.log('INFO', `BAOBAB HOST MARKED TMK (${d.tmk_key_id} KCV ${d.tmk_kcv}) AS IN_USE & DOWNLOADED TPK (${d.tpk_kcv}) + TAK (${d.tak_kcv})`);
          return {
            ok: true,
            message: `TMK (${d.tmk_key_id} · KCV ${d.tmk_kcv}) marked IN_USE in Baobab Host DB, and working keys TPK (${d.tpk_kcv}) & TAK (${d.tak_kcv}) loaded!`
          };
        }
      } catch {
        /* fallback to local */
      }
    }
    this.log('INFO', `HOST TMK SET TO TERMINAL TMK (KCV ${tmkKcv})`);
    return { ok: true, message: `Host TMK set to match Terminal TMK (KCV ${tmkKcv}).` };
  }

    /** [atm_commissioning_v2] Connect ATM to Host for non-secret metadata only (enters SUPERVISOR & requires real TMK Ceremony + Key Change). */
  async connectTerminalMetadata(atmIdInput: string, hostUrlInput?: string): Promise<{ ok: boolean; message: string; expectedTmkKcv?: string; tmkKeyId?: string; tpkKeyId?: string; takKeyId?: string }> {
    const cleanId = (atmIdInput || this.state.atmId || 'BASIA001').trim().toUpperCase();
    const targetUrl = (hostUrlInput || this.state.hostUrl || _ENV_HOST_URL).trim().replace(/\/$/, '');
    this.remote.url = targetUrl;
    try {
      const res = await fetch(`${targetUrl}/api/atm-terminals/by-atm-id/${encodeURIComponent(cleanId)}/sync`);
      if (!res.ok) {
        return { ok: false, message: `Host returned HTTP ${res.status} for ATM '${cleanId}'.` };
      }
      const d = await res.json();
      const term = d.terminal || d;
      const expKcv = String(d.keys?.tmk_kcv || d.tmk_kcv || '').trim().toUpperCase().slice(0, 6);
      this.patch({
        hostMode: 'HTTP',
        hostUrl: targetUrl,
        hostOnline: true,
        atmId: term.atm_id || cleanId,
        luno: String(term.luno || this.state.luno).padStart(3, '0'),
        bankName: term.institution_name || term.bank_name || this.state.bankName,
        terminalName: term.terminal_name || this.state.terminalName,
        location: term.location || this.state.location,
        city: term.city || this.state.city,
        mode: 'SUPERVISOR',
        keys: {
          TMK: { ...this.state.keys.TMK, valid: false, method: 'AWAITING KEY CEREMONY' },
          TPK: { ...this.state.keys.TPK, valid: false, method: 'AWAITING HOST KEY CHANGE' },
          TAK: { ...this.state.keys.TAK, valid: false, method: 'AWAITING HOST KEY CHANGE' },
        },
      });
      this.persist();
      this.log('INFO', `COMMISSIONING STEP 1: TERMINAL ${cleanId} (LUNO ${this.state.luno}) BOUND TO ${targetUrl} · AWAITING TMK CEREMONY (EXPECTED KCV ${expKcv || 'FROM MAILER'})`);
      return {
        ok: true,
        expectedTmkKcv: expKcv,
        tmkKeyId: term.tmk_key_id || d.keys?.tmk_key_id,
        tpkKeyId: term.tpk_key_id || d.keys?.tpk_key_id,
        takKeyId: term.tak_key_id || d.keys?.tak_key_id,
        message: `Connected ${cleanId} (${this.state.bankName}) in SUPERVISOR mode. Step 2: Enter TMK components from your printed mailer (Expected KCV: ${expKcv || 'verify on mailer'}).`,
      };
    } catch (e) {
      return { ok: false, message: `Cannot reach Baobab Host at ${targetUrl}: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  /** [atm_commissioning_v2] Host sends TPK/TAK encrypted under TMK (NDC Class 3); EPP decrypts with its loaded TMK and verifies both KCVs. */
  async hostSendsNewKeys(): Promise<{ ok: boolean; message: string }> {
    if (!this.state.keys.TMK.valid) {
      return { ok: false, message: 'Load and verify your TMK components in Step 2 before downloading working keys.' };
    }
    let rawKcMsg = '';
    let keyMeta = '';
    if (this.state.hostMode === 'HTTP') {
      const targetUrl = (this.state.hostUrl || _ENV_HOST_URL).trim().replace(/\/$/, '');
      try {
        const res = await fetch(`${targetUrl}/api/atm-terminals/by-atm-id/${encodeURIComponent(this.state.atmId)}/key-change`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        });
        if (!res.ok) {
          let errDetail = `HTTP ${res.status}`;
          try {
            const j = await res.json();
            if (j?.detail) errDetail = String(j.detail);
          } catch {
            /* ignore */
          }
          return { ok: false, message: `Host Key Change failed: ${errDetail}` };
        }
        const d = await res.json();
        rawKcMsg = d.ndc_message || '';
        keyMeta = d.engine ? ` via ${d.engine}` : '';
      } catch (e) {
        return { ok: false, message: `Cannot reach Baobab Host for Key Change: ${e instanceof Error ? e.message : String(e)}` };
      }
    } else {
      const kcLocal = this.host.generateKeyChange(this.state.luno);
      rawKcMsg = kcLocal.message;
    }

    if (!rawKcMsg) {
      return { ok: false, message: 'Host returned an empty NDC Key Change frame.' };
    }
    this.addTrace('HOST→ATM', rawKcMsg);
    const f = rawKcMsg.split('\x1c');
    if (f.length < 8 || !isHex(f[4], 32) || !isHex(f[6], 32)) {
      return { ok: false, message: 'Malformed NDC Class 3 Key Change frame received from Host.' };
    }
    const dec = (enc: string) =>
      tdesEcb(this.state.keys.TMK.clear, enc.slice(0, 16), true) +
      tdesEcb(this.state.keys.TMK.clear, enc.slice(16, 32), true);
    const tpk = dec(f[4]);
    const tak = dec(f[6]);
    const calcTpkKcv = kcv(tpk);
    const calcTakKcv = kcv(tak);
    const okTpk = calcTpkKcv === f[5].toUpperCase();
    const okTak = calcTakKcv === f[7].toUpperCase();
    let tek: { clear: string; kcv: string } | null = null;
    let okTek = true;
    if (f.length >= 10 && isHex(f[8], 32)) {
      const tekClear = dec(f[8]);
      tek = { clear: tekClear, kcv: kcv(tekClear) };
      okTek = tek.kcv === String(f[9] || '').toUpperCase();
    }
    if (!okTpk || !okTak || !okTek) {
      this.log('ERR', `KEY CHANGE REJECTED - KCV MISMATCH (TPK ${calcTpkKcv}/${f[5]}, TAK ${calcTakKcv}/${f[7]}${tek ? `, TEK ${tek.kcv}/${f[9]}` : ''}). TMK IN EPP DOES NOT MATCH HOST TMK`);
      this.sendStatus22('9', 'K01;KEYCHG KCV MISMATCH');
      return {
        ok: false,
        message: `KCV mismatch (TPK ${okTpk ? 'OK' : `${calcTpkKcv}!=${f[5]}`}, TAK ${okTak ? 'OK' : `${calcTakKcv}!=${f[7]}`}${!okTek && tek ? `, TEK ${tek.kcv}!=${f[9]}` : ''}). The TMK loaded in the EPP does not match the TMK tagged to ${this.state.atmId} on Baobab Host.`,
      };
    }
    const t = nowStamp();
    this.host.state.tpk = tpk;
    this.host.state.tak = tak;
    this.patch({
      keys: {
        ...this.state.keys,
        TPK: { name: 'TPK', clear: tpk, kcv: calcTpkKcv, valid: true, method: `HOST EXTENDED KEY CHANGE (3)${keyMeta}`, updated: t },
        TAK: { name: 'TAK', clear: tak, kcv: calcTakKcv, valid: true, method: `HOST EXTENDED KEY CHANGE (3)${keyMeta}`, updated: t },
      },
      tek: tek ?? this.state.tek,
    });
    this.log('INFO', `COMMISSIONING STEP 3: TPK (KCV ${calcTpkKcv}) & TAK (KCV ${calcTakKcv})${tek ? ` & TEK (KCV ${tek.kcv})` : ''} DECRYPTED UNDER TMK & ACTIVATED${keyMeta}`);
    this.sendStatus22('B', 'KEYCHG OK');
    this.persist();
    return {
      ok: true,
      message: `Working keys downloaded${keyMeta}: TPK (KCV ${calcTpkKcv}) & TAK (KCV ${calcTakKcv})${tek ? ` & TEK (KCV ${tek.kcv})` : ''} decrypted under TMK and verified! Click "4. Put ATM In-Service" to go live.`,
    };
  }

  loadTpkClearOnTerminal(hex: string): string | null {
    const h = hex.replace(/\s/g, '').toUpperCase();
    if (!isHex(h, 32)) return 'TPK must be 32 hex characters.';
    this.patch({
      keys: { ...this.state.keys, TPK: { name: 'TPK', clear: h, kcv: kcv(h), valid: true, method: 'MANUAL CLEAR LOAD (TERMINAL ONLY)', updated: nowStamp() } }
    });
    this.log('WARN', `TPK MANUALLY LOADED, KCV ${kcv(h)} - HOST NOT UPDATED`);
    this.persist();
    return null;
  }

  resetKeysToDefault() {
    this.host.state.tmk = DEFAULT_TMK;
    this.host.state.tpk = DEFAULT_TPK;
    this.host.state.tak = DEFAULT_TAK;
    this.patch({ keys: defaultKeys() });
    this.log('INFO', 'KEYS RESET TO FACTORY DEFAULTS ON TERMINAL AND HOST');
    this.persist();
  }

  setHost(mode: 'LOCAL' | 'HTTP', url: string, atmId?: string) {
    const cleanUrl = (url || _ENV_HOST_URL).trim().replace(/\/$/, '');
    this.remote.url = cleanUrl;
    const nextAtmId = (atmId || this.state.atmId || 'BASIA001').trim().toUpperCase();
    this.patch({ hostMode: mode, hostUrl: cleanUrl, atmId: nextAtmId, hostOnline: true });
    this.log('INFO', `HOST LINK -> ${mode} (${cleanUrl}) ATM_ID=${nextAtmId}`);
    this.persist();
  }

  async syncFromHost(atmIdInput: string, hostUrlInput?: string): Promise<{ ok: boolean; message: string }> {
    const cleanId = (atmIdInput || this.state.atmId || 'BASIA001').trim().toUpperCase();
    const targetUrl = (hostUrlInput || this.state.hostUrl || _ENV_HOST_URL).trim().replace(/\/$/, '');
    try {
      const res = await fetch(`${targetUrl}/api/atm-terminals/by-atm-id/${encodeURIComponent(cleanId)}/sync`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        return { ok: false, message: err.detail || `ATM ID '${cleanId}' not found on Baobab Host (HTTP ${res.status})` };
      }
      const data = await res.json();
      const term = data.terminal;
      const t = nowStamp();

      const mappedCassettes: Cassette[] = (term.cassettes || []).slice(0, 4).map((c: any, i: number) => ({
        id: Number(c.id || i + 1),
        label: c.label || `CASSETTE ${i + 1}`,
        denom: Number(c.denom || 500),
        count: Number(c.count ?? 1000),
        initial: Number(c.initial ?? c.count ?? 1000),
        dispensed: Number(c.dispensed ?? 0),
        low: Number(c.low ?? 100),
        capacity: Number(c.capacity ?? DEFAULT_CAPACITY),
        deposited: Number(c.deposited ?? 0),
        disabled: c.disabled === true || String(c.status ?? '').toUpperCase() === 'DISABLED',
      }));

      // [atm_commissioning_v4] /sync is metadata only for HSM-held keys. Never fall back to old/default
      // keys and call them 'HOST TAG': ask the TEST-mode endpoint and re-verify every KCV.
      const tk = await this.fetchTestKeys(targetUrl, cleanId);
      const keysLoaded = tk.ok;
      if (tk.ok) {
        this.host.state.tmk = tk.keys.TMK.clear;
        this.host.state.tpk = tk.keys.TPK.clear;
        this.host.state.tak = tk.keys.TAK.clear;
      }

      if (Array.isArray(data.wallet_cards) && data.wallet_cards.length > 0) {
        this.host.state.accounts = data.wallet_cards.map((wc: any) => ({
          pan: wc.pan,
          name: wc.name,
          expiry: wc.expiry || '2912',
          pin: wc.pin || '1234',
          balance: Number(wc.balance ?? 50000),
          status: wc.status === 'ACTIVE' ? 'ACTIVE' : 'BLOCKED',
          badTries: 0,
          history: [],
        }));
      }

      this.remote.url = targetUrl;
      this.patch({
        atmId: term.atm_id,
        luno: String(term.luno || '001').padStart(3, '0'),
        bankName: term.institution_name || 'BANK ASIA PLC',
        terminalName: term.terminal_name || term.atm_id,
        location: term.location || '',
        city: term.city || '',
        mode: !keysLoaded ? 'SUPERVISOR' : (term.terminal_status === 'OUT_OF_SERVICE' || term.terminal_status === 'SUPERVISOR') ? term.terminal_status : 'IN_SERVICE',
        cassettes: mappedCassettes.length === 4 ? mappedCassettes : this.state.cassettes,
        keys: tk.ok
          ? {
              TMK: { name: 'TMK', clear: tk.keys.TMK.clear, kcv: tk.keys.TMK.kcv, valid: true, method: `TEST MODE · HOST-TAGGED (${tk.keys.TMK.id || term.tmk_key_id})`, updated: t },
              TPK: { name: 'TPK', clear: tk.keys.TPK.clear, kcv: tk.keys.TPK.kcv, valid: true, method: `TEST MODE · HOST-TAGGED (${tk.keys.TPK.id || term.tpk_key_id})`, updated: t },
              TAK: { name: 'TAK', clear: tk.keys.TAK.clear, kcv: tk.keys.TAK.kcv, valid: true, method: `TEST MODE · HOST-TAGGED (${tk.keys.TAK.id || term.tak_key_id})`, updated: t },
            }
          : this.state.keys,
        tek: tk.ok ? (tk.tek ? { clear: tk.tek.clear, kcv: tk.tek.kcv } : null) : this.state.tek,
        hostMode: 'HTTP',
        hostUrl: targetUrl,
        hostOnline: true,
      });

      this.addTrace('HOST→ATM', `3\x1c${term.luno}\x1c\x1cCONFIG_SYNC\x1cATM=${term.atm_id};BANK=${term.institution_name};TMK_KCV=${term.keys?.TMK?.kvc};TPK_KCV=${term.keys?.TPK?.kvc}`);
      this.log('INFO', `SYNCED ATM '${term.atm_id}' (LUNO ${term.luno}) UNDER ${term.institution_name} (${term.location}, ${term.city})`);
      this.persist();
      sound.attention();
      if (!tk.ok) {
        this.log('ERR', `QUICK SYNC: KEYS NOT LOADED - ${tk.error}`);
        sound.error();
        return {
          ok: false,
          message: `Metadata, cassettes and cards synced for '${term.atm_id}', but the KEYS were NOT loaded (ATM stays in SUPERVISOR): ${tk.error}`
        };
      }
      return {
        ok: true,
        message: `LIVE! Synced ATM '${term.atm_id}' (LUNO ${term.luno}) under ${term.institution_name} (${term.location}, ${term.city}) · Cassettes: ${mappedCassettes.map((c) => `${c.denom}x${c.count}`).join(', ')} · Keys: TMK ${tk.keys.TMK.kcv} / TPK ${tk.keys.TPK.kcv} / TAK ${tk.keys.TAK.kcv} (verified)`
      };
    } catch (e: any) {
      sound.error();
      return { ok: false, message: `Cannot reach Baobab Host at ${targetUrl}: ${e?.message || e}` };
    }
  }

  // =========================================================================
  // [atm_commissioning_v4] TEST / PRODUCTION commissioning
  //   TEST       : Host releases the tagged keys (lab only) - no ceremony, KCV re-verified here
  //   PRODUCTION : zeroize -> custodian components+KCV -> TMK -> Host KCV proof -> TPK/TAK under TMK -> Host acceptance
  // =========================================================================
  private async commCall(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    o: { base?: string; atmId?: string } = {}
  ): Promise<{ ok: boolean; status: number; data: any; error: string }> {
    const base = (o.base || this.state.hostUrl || _ENV_HOST_URL).trim().replace(/\/+$/, '');
    const atm = (o.atmId || this.state.atmId || _ENV_ATM_ID).trim().toUpperCase();
    const ctl = new AbortController();
    const timer = window.setTimeout(() => ctl.abort(), 25000);
    try {
      const res = await fetch(`${base}/api/atm-terminals/by-atm-id/${encodeURIComponent(atm)}/commissioning/${path}`, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctl.signal
      });
      let data: any = null;
      try {
        data = await res.json();
      } catch {
        /* non-JSON body */
      }
      let detail = '';
      if (data && data.detail !== undefined) {
        detail = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
      }
      return { ok: res.ok, status: res.status, data, error: res.ok ? '' : detail || `HTTP ${res.status}` };
    } catch (e: any) {
      const msg = e?.name === 'AbortError' ? `Host did not answer within 25 s (${base})` : `Cannot reach Baobab Host at ${base}: ${e?.message || e}`;
      return { ok: false, status: 0, data: null, error: msg };
    } finally {
      window.clearTimeout(timer);
    }
  }

  /** Read the non-secret Host profile (tags, KCVs, Host checklist). Changes nothing on the ATM. */
  async commProfile(atmIdInput?: string, urlInput?: string): Promise<{ ok: boolean; message: string; profile?: HostProfile }> {
    const r = await this.commCall('GET', 'profile', undefined, { base: urlInput, atmId: atmIdInput });
    if (!r.ok || !r.data?.atm_id) {
      return { ok: false, message: `Host profile failed: ${r.error || 'empty answer'}` };
    }
    return { ok: true, message: 'Host profile read.', profile: r.data as HostProfile };
  }

  /** Step 1 (both modes): bind this terminal to the Host definition. Keys are NOT touched. */
  async commBind(atmIdInput: string, urlInput: string): Promise<{ ok: boolean; message: string; profile?: HostProfile }> {
    const cleanId = (atmIdInput || this.state.atmId || _ENV_ATM_ID).trim().toUpperCase();
    const base = (urlInput || this.state.hostUrl || _ENV_HOST_URL).trim().replace(/\/+$/, '');
    const pr = await this.commProfile(cleanId, base);
    if (!pr.ok || !pr.profile) {
      this.patch({ hostOnline: false });
      this.log('ERR', `COMMISSIONING: HOST PROFILE FAILED FOR ${cleanId} - ${pr.message}`);
      return { ok: false, message: pr.message };
    }
    const p = pr.profile;
    this.remote.url = base;
    this.patch({
      hostMode: 'HTTP',
      hostUrl: base,
      hostOnline: true,
      atmId: p.atm_id || cleanId,
      luno: String(p.luno || this.state.luno).padStart(3, '0'),
      bankName: p.institution_name || this.state.bankName,
      terminalName: p.terminal_name || this.state.terminalName,
      location: p.location || this.state.location,
      city: p.city || this.state.city,
      mode: 'SUPERVISOR'
    });
    this.persist();
    this.log('INFO', `COMMISSIONING 1: BOUND ${p.atm_id} (LUNO ${this.state.luno}) TO ${base} - HOST CHECKLIST ${p.fail_count} FAIL`);
    return {
      ok: true,
      profile: p,
      message: `Connected ${p.atm_id} (${p.institution_name || 'no institution'}) - Host checklist: ${p.fail_count === 0 ? 'all required items pass' : `${p.fail_count} item(s) FAIL`}.`
    };
  }

  /** Ask the Host for the clear tagged keys (TEST mode only) and re-verify every KCV locally. */
  private async fetchTestKeys(base: string, atmId: string): Promise<TestKeysResult> {
    const r = await this.commCall('GET', 'test-keys', undefined, { base, atmId });
    if (!r.ok || !r.data?.keys) {
      return { ok: false, error: r.error || 'Host returned no keys', status: r.status };
    }
    const keys: Partial<Record<'TMK' | 'TPK' | 'TAK', LoadedKey>> = {};
    for (const role of ['TMK', 'TPK', 'TAK'] as const) {
      const k = r.data.keys[role];
      const clear = String(k?.clear_hex || '').replace(/\s/g, '').toUpperCase();
      if (!isHex(clear, 32)) {
        return { ok: false, error: `Host returned an invalid ${role} (32 hex characters expected)`, status: 200 };
      }
      const calc = kcv(clear);
      const claimed = String(k?.kcv || '').toUpperCase().slice(0, 6);
      if (claimed && claimed !== calc) {
        return { ok: false, error: `${role} KCV mismatch: Host says ${claimed} but the key value gives ${calc}`, status: 200 };
      }
      keys[role] = { clear, kcv: calc, id: String(k?.key_identifier || '') };
    }
    let tek: LoadedKey | null = null;
    const t = r.data.keys.TEK;
    const tekClear = String(t?.clear_hex || '').replace(/\s/g, '').toUpperCase();
    if (isHex(tekClear, 32)) {
      tek = { clear: tekClear, kcv: kcv(tekClear), id: String(t?.key_identifier || '') };
    }
    return {
      ok: true,
      keys: keys as Record<'TMK' | 'TPK' | 'TAK', LoadedKey>,
      tek,
      hsmMode: String(r.data.hsm_mode || ''),
      warning: String(r.data.warning || '')
    };
  }

  private applyTestKeys(tk: Extract<TestKeysResult, { ok: true }>, label: string) {
    const t = nowStamp();
    this.host.state.tmk = tk.keys.TMK.clear;
    this.host.state.tpk = tk.keys.TPK.clear;
    this.host.state.tak = tk.keys.TAK.clear;
    const ent = (name: 'TMK' | 'TPK' | 'TAK'): KeyEntry => ({
      name,
      clear: tk.keys[name].clear,
      kcv: tk.keys[name].kcv,
      valid: true,
      method: `${label} (${tk.keys[name].id})`,
      updated: t
    });
    this.patch({
      keys: { TMK: ent('TMK'), TPK: ent('TPK'), TAK: ent('TAK') },
      tek: tk.tek ? { clear: tk.tek.clear, kcv: tk.tek.kcv } : null
    });
    this.persist();
  }

  /** TEST mode step 2: load the Host-tagged keys, then have the Host accept the KCVs. */
  async commLoadTestKeys(): Promise<StepResult> {
    const tk = await this.fetchTestKeys(this.state.hostUrl, this.state.atmId);
    if (!tk.ok) {
      this.log('ERR', `TEST KEY LOAD REFUSED: ${tk.error}`);
      sound.error();
      return { ok: false, message: tk.error };
    }
    this.applyTestKeys(tk, 'TEST MODE · HOST-TAGGED');
    this.log('WARN', `TEST MODE: LOADED HOST-TAGGED KEYS (TMK ${tk.keys.TMK.kcv} / TPK ${tk.keys.TPK.kcv} / TAK ${tk.keys.TAK.kcv}${tk.tek ? ` / TEK ${tk.tek.kcv}` : ''}) - NO CEREMONY, LAB ONLY`);
    // [atm_ndc_pro_v3] Log NDC Class 3 + Class 23 for lab key load visibility
    this.addTrace('HOST→ATM', `3\x1c${this.state.luno}\x1c\x1cKEYCHG\x1cLAB_TEST_KEY_LOAD\x1c${tk.keys.TPK.kcv}\x1cLAB_TEST_TAK\x1c${tk.keys.TAK.kcv}${tk.tek ? `\x1cLAB_TEST_TEK\x1c${tk.tek.kcv}` : ''}`);
    this.addTrace('ATM→HOST', `23\x1c${this.state.luno}\x1c\x1c3\x1cTPK=${tk.keys.TPK.kcv};TAK=${tk.keys.TAK.kcv}${tk.tek ? `;TEK=${tk.tek.kcv}` : ''};TMK=${tk.keys.TMK.kcv}`);
    const v = await this.commVerifyAll('TEST');
    return {
      ok: v.ok,
      rows: v.rows,
      message: v.ok
        ? `Keys loaded from the Host tags and verified: TMK ${tk.keys.TMK.kcv} · TPK ${tk.keys.TPK.kcv} · TAK ${tk.keys.TAK.kcv}.`
        : `Keys were loaded but the Host did not accept them: ${v.message}`
    };
  }

  /** Host acceptance: send the KCVs of what the EPP holds; the Host compares with its tags. */
  async commVerifyAll(mode: 'TEST' | 'PRODUCTION'): Promise<StepResult> {
    const k = this.state.keys;
    const r = await this.commCall('POST', 'verify', {
      mode,
      tmk_kcv: k.TMK.valid ? k.TMK.kcv : '',
      tpk_kcv: k.TPK.valid ? k.TPK.kcv : '',
      tak_kcv: k.TAK.valid ? k.TAK.kcv : '',
      tek_kcv: this.state.tek?.kcv ?? ''
    });
    if (!r.data || !Array.isArray(r.data.rows)) {
      this.log('ERR', `HOST ACCEPTANCE FAILED: ${r.error}`);
      return { ok: false, message: r.error || 'Host verification failed' };
    }
    const rows = r.data.rows as VerifyRow[];
    const bad = rows.filter((x) => !x.match && (x.role !== 'TEK' || x.atm_kcv));
    const ok = Boolean(r.data.ok);
    this.log(ok ? 'INFO' : 'ERR', ok ? `HOST ACCEPTED KEYS (${mode}): ${rows.filter((x) => x.atm_kcv).map((x) => `${x.role} ${x.atm_kcv}`).join(' · ')}` : `HOST REJECTED KEYS (${mode}): ${bad.map((x) => `${x.role} ATM ${x.atm_kcv || '-'} / HOST ${x.host_kcv || '-'}`).join(' · ')}`);
    return {
      ok,
      rows,
      message: ok ? 'Host confirms every KCV matches its tagged keys. Terminal is COMMISSIONED.' : `Mismatch on ${bad.map((x) => x.role).join(', ')}.`
    };
  }

  /** PRODUCTION step 2: erase TMK/TPK/TAK/TEK from the EPP (and mark the Host terminal NOT_COMMISSIONED). */
  async commZeroize(): Promise<StepResult> {
    const zero = '0'.repeat(32);
    const t = nowStamp();
    const z = (name: 'TMK' | 'TPK' | 'TAK'): KeyEntry => ({ name, clear: zero, kcv: kcv(zero), valid: false, method: 'ZEROIZED', updated: t });
    this.patch({ keys: { TMK: z('TMK'), TPK: z('TPK'), TAK: z('TAK') }, tek: null, mode: 'SUPERVISOR' });
    this.persist();
    this.log('WARN', 'EPP KEYS ZEROIZED (TMK/TPK/TAK/TEK ERASED) - RECOMMISSIONING REQUIRED');
    // [atm_ndc_enterprise_v4] Log NDC Class 23 (e='C' Key Deleted) + Unsolicited C12 [L Encryptor]
    this.addTrace('ATM→HOST', `23\x1c${this.state.luno}\x1c\x1cC\x1cEPP_ZEROIZED=ALL_KEYS_ERASED`);
    this.sendUnsolicited('L', '1', '01', '1', 'Encryptor EPP keys zeroized');
    const r = await this.commCall('POST', 'reset', {});
    return {
      ok: true,
      message: r.ok ? 'EPP zeroized. Host terminal marked NOT_COMMISSIONED.' : `EPP zeroized on the terminal. (Host not updated: ${r.error})`
    };
  }

  /** PRODUCTION step 5: prove to the Host - by KCV only - that the EPP holds the right TMK. */
  async commVerifyTmk(): Promise<StepResult> {
    if (!this.state.keys.TMK.valid) {
      return { ok: false, message: 'Load the TMK from the custodian components first (steps 3-4).' };
    }
    const r = await this.commCall('POST', 'tmk-verify', { tmk_kcv: this.state.keys.TMK.kcv });
    if (!r.ok) {
      this.log('ERR', `HOST REJECTED TMK KCV ${this.state.keys.TMK.kcv}: ${r.error}`);
      sound.error();
      return { ok: false, message: r.error };
    }
    this.log('INFO', `HOST CONFIRMED TMK KCV ${this.state.keys.TMK.kcv} (${r.data?.tmk_key_id ?? ''})`);
    // [atm_ndc_enterprise_v4] Log NDC Class 23 (e='4' Keys Status) for TMK KCV proof
    this.addTrace('ATM→HOST', `23\x1c${this.state.luno}\x1c\x1c4\x1cTMK_KCV=${this.state.keys.TMK.kcv};ID=${r.data?.tmk_key_id ?? ''}`);
    return { ok: true, message: `Host confirms TMK KCV ${this.state.keys.TMK.kcv} matches tagged TMK ${r.data?.tmk_key_id ?? ''}.` };
  }

  /** PRODUCTION step 6: TPK/TAK(/TEK) encrypted under the TMK, released by the Host only after the TMK KCV proof. */
  async commDownloadKeys(): Promise<StepResult> {
    if (!this.state.keys.TMK.valid) {
      return { ok: false, message: 'TMK is not loaded. Complete the TMK ceremony first.' };
    }
    const r = await this.commCall('POST', 'key-download', { tmk_kcv: this.state.keys.TMK.kcv });
    if (!r.ok || !r.data?.ndc_message) {
      this.log('ERR', `KEY DOWNLOAD REFUSED: ${r.error}`);
      sound.error();
      return { ok: false, message: r.error || 'Host returned no key-change message' };
    }
    const raw = String(r.data.ndc_message);
    this.addTrace('HOST→ATM', raw);
    const f = raw.split('\x1c');
    if (f.length < 8 || !isHex(f[4], 32) || !isHex(f[6], 32)) {
      return { ok: false, message: 'Malformed NDC class 3 key-change message from the Host.' };
    }
    const tmk = this.state.keys.TMK.clear;
    const dec = (enc: string) => tdesEcb(tmk, enc.slice(0, 16), true) + tdesEcb(tmk, enc.slice(16, 32), true);
    const tpk = dec(f[4]);
    const tak = dec(f[6]);
    const calcTpk = kcv(tpk);
    const calcTak = kcv(tak);
    const okTpk = calcTpk === f[5].toUpperCase();
    const okTak = calcTak === f[7].toUpperCase();
    let tek: { clear: string; kcv: string } | null = null;
    let okTek = true;
    if (f.length >= 10 && isHex(f[8], 32)) {
      const tekClear = dec(f[8]);
      tek = { clear: tekClear, kcv: kcv(tekClear) };
      okTek = tek.kcv === String(f[9] || '').toUpperCase();
    }
    if (!okTpk || !okTak || !okTek) {
      this.log('ERR', `KEY CHANGE REJECTED - KCV MISMATCH (TPK ${calcTpk}/${f[5]}, TAK ${calcTak}/${f[7]}${tek ? `, TEK ${tek.kcv}/${f[9]}` : ''}). EPP TMK != HOST TMK`);
      this.sendStatus22('9', 'K01;KEYCHG KCV MISMATCH');
      sound.error();
      return { ok: false, message: 'Key change rejected: a KCV did not match after decrypting under the TMK in the EPP. The TMK on the EPP is not the Host TMK - repeat the ceremony.' };
    }
    const t = nowStamp();
    this.host.state.tpk = tpk;
    this.host.state.tak = tak;
    const meta = `${r.data.export_engine ? ` via ${r.data.export_engine}` : ''}`;
    this.patch({
      keys: {
        ...this.state.keys,
        TPK: { name: 'TPK', clear: tpk, kcv: calcTpk, valid: true, method: `HOST KEY CHANGE (3)${meta} (${r.data.tpk_key_id ?? ''})`, updated: t },
        TAK: { name: 'TAK', clear: tak, kcv: calcTak, valid: true, method: `HOST KEY CHANGE (3)${meta} (${r.data.tak_key_id ?? ''})`, updated: t }
      },
      tek: tek ?? this.state.tek
    });
    this.log('INFO', `COMMISSIONING 6: TPK ${calcTpk} + TAK ${calcTak}${tek ? ` + TEK ${tek.kcv}` : ''} DECRYPTED UNDER TMK ${this.state.keys.TMK.kcv} AND VERIFIED`);
    // [atm_ndc_pro_v3] Log NDC Class 23 Encryptor Initialisation Data (Table D-6: KVV confirmation)
    this.addTrace('ATM→HOST', `23\x1c${this.state.luno}\x1c\x1c3\x1cTPK=${calcTpk};TAK=${calcTak}${tek ? `;TEK=${tek.kcv}` : ''};TMK=${this.state.keys.TMK.kcv}`);
    this.sendStatus22('B', 'KEYCHG OK');
    this.persist();
    return { ok: true, message: `Working keys loaded: TPK ${calcTpk} · TAK ${calcTak}${tek ? ` · TEK ${tek.kcv}` : ''} - decrypted under the TMK and every KCV verified.` };
  }

  factoryReset() {
    try {
      localStorage.removeItem(STORE_KEY);
    } catch {
      /* ignore */
    }
    window.location.reload();
  }
}

export function fdkLabels(s: AtmState): Partial<Record<FdkId, string>> {
  if (s.mode !== 'IN_SERVICE') return {};
  switch (s.phase) {
    case 'PIN':
      return { D: 'CANCEL' };
    case 'ACCT_SELECT':
      return {
        F: 'SAVINGS (10)',
        G: 'CURRENT (20)',
        H: 'CREDIT (30)',
        I: 'EXIT',
        A: 'DEFAULT (00)'
      };
    case 'MENU':
      return {
        F: 'CASH DEPOSIT',
        G: 'FAST CASH 1,000',
        H: 'FAST CASH 5,000',
        I: 'FUND TRANSFER',
        A: 'CASH WITHDRAWAL',
        B: 'BALANCE INQUIRY',
        C: 'CHANGE PIN',
        D: 'MINI STATEMENT'
      };
    case 'AMOUNT':
      return { I: 'BACK', D: 'CONFIRM' };
    case 'RECEIPT_OPT':
      return { A: 'YES - PRINT RECEIPT', B: 'NO - PAPERLESS', I: 'BACK' };
    case 'TRANSFER_ACCT':
      return { I: 'BACK', D: 'CONTINUE' };
    case 'TRANSFER_AMT':
      return { I: 'BACK', D: 'CONFIRM TRANSFER' };
    case 'DEPOSIT':
      if (s.deposit.status === 'REVIEW') return { I: 'CANCEL DEPOSIT', B: 'ADD MORE NOTES', D: 'CONFIRM DEPOSIT' };
      return s.deposit.status === 'ACCEPTING' || s.deposit.status === 'COUNTING' ? { I: 'CANCEL DEPOSIT', D: 'CONFIRM DEPOSIT' } : {};
    case 'OLDPIN':
    case 'NEWPIN':
    case 'NEWPIN2':
      return { D: 'CANCEL' };
    case 'INFO':
      return { A: 'PRINT RECEIPT & EXIT', B: 'ANOTHER TRANSACTION', D: 'EXIT' };
    case 'RESULT':
      return s.result?.canContinue ? { B: 'CONTINUE', D: 'EXIT' } : s.cardSlot === 'INSIDE' ? { D: 'EXIT' } : {};
    default:
      return {};
  }
}

export const engine = new AtmEngine();
