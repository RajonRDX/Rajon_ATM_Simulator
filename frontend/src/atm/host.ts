import type { Account, HostState } from './types';
import { FS, fromReadable, nowStamp, readable, sleep, bdt } from './util';
import { decryptPin, kcv, randomHex, tdesEcb } from './crypto';
import { buildKeyChange3, buildReply4, macOk, parseRequest11 } from './ndc';
import {
  parseDepositNotes,
  parseSupplyInfo,
  planDeposit,
  planWithdrawal,
  totalOfNotes,
  type SupplyCassette,
  type SupplySnapshot
} from './cash';

export const HOST_DENOMS: Record<number, number> = { 1: 1000, 2: 500, 3: 500, 4: 100 };
export const MAX_WITHDRAWAL = 40000;
export const MAX_NOTES = 50;

export const DEFAULT_TMK = '0123456789ABCDEFFEDCBA9876543210';
export const DEFAULT_TPK = 'FEDCBA98765432100123456789ABCDEF';
export const DEFAULT_TAK = '89ABCDEF012345670123456789ABCDEF';

export interface HostAdapter {
  name: string;
  send(raw: string, meta?: { atmId?: string; luno?: string; emvDe55?: string; emvApduLog?: unknown[] }): Promise<string | null>;
  lastEmvReply?: Record<string, unknown> | null;
}

export function defaultHostState(): HostState {
  const mk = (pan: string, name: string, expiry: string, pin: string, balance: number): Account => ({
    pan,
    name,
    expiry,
    pin,
    balance,
    status: 'ACTIVE',
    badTries: 0,
    history: []
  });
  return {
    accounts: [
      mk('4532010000001234', 'RAJON/MEHEDI HASAN MR', '2912', '1234', 185000),
      mk('5412750000005678', 'RAHMAN/TANVIR MR', '2811', '5678', 72500),
      mk('4111110000009999', 'TEST/CAPTURE CARD', '2706', '9999', 12000)
    ],
    tmk: DEFAULT_TMK,
    tpk: DEFAULT_TPK,
    tak: DEFAULT_TAK,
    pending: {},
    counter: 0
  };
}

const DEFAULT_SUPPLY: SupplyCassette[] = [1, 2, 3, 4].map((i) => ({ id: i, denom: HOST_DENOMS[i], count: 1000, status: '1' as const }));

/** Kept for compatibility: plans a withdrawal against the default cassette layout. */
export function planNotes(amount: number, supply: SupplyCassette[] = DEFAULT_SUPPLY): [number, number, number, number] | null {
  const r = planWithdrawal(amount, supply, MAX_NOTES);
  if (!r.ok) return null;
  return [r.notes[0] ?? 0, r.notes[1] ?? 0, r.notes[2] ?? 0, r.notes[3] ?? 0];
}

export class LocalHost implements HostAdapter {
  name = 'Embedded local host';
  state: HostState;
  offline = false;
  onChange: () => void = () => {};
  /** last cassette status the ATM reported (request buffer C or solicited status F) */
  supply: SupplySnapshot | null = null;

  constructor(state?: HostState) {
    this.state = state ?? defaultHostState();
  }

  async send(raw: string): Promise<string | null> {
    await sleep(450 + Math.random() * 350);
    if (this.offline) return null;
    return this.handle(raw);
  }

  private account(pan: string): Account | undefined {
    return this.state.accounts.find((a) => a.pan === pan);
  }

  private reply(
    req: { luno: string; coord: string },
    p: {
      rc: string;
      msg: string;
      notes?: [number, number, number, number];
      func?: string;
      bal?: number;
      cardFlag?: string;
      receipt?: string[];
      serial?: string;
      extra?: Record<string, string>;
    }
  ): string {
    const ok = p.rc === '00';
    const update: Record<string, string> = { RC: p.rc, MSG: p.msg, ...(p.extra ?? {}) };
    if (p.bal !== undefined) update.BAL = String(p.bal);
    return buildReply4({
      luno: req.luno,
      nextState: ok ? '009' : '050',
      notes: p.notes ?? [0, 0, 0, 0],
      serial: p.serial ?? String(this.state.counter % 10000).padStart(4, '0'),
      func: p.func ?? '3',
      screen: ok ? '050' : '051',
      update,
      coord: req.coord || 'A',
      cardFlag: p.cardFlag ?? '0',
      printerFlag: p.receipt && p.receipt.length ? '1' : '0',
      receipt: p.receipt ?? [],
      tak: this.state.tak
    });
  }

  handle(raw: string): string | null {
    const type = raw.split(FS)[0];
    if (type === '22') return this.handleStatus(raw);
    if (type === '12') return null;
    const req = parseRequest11(raw);
    if (!req) return null;
    const base = { luno: req.luno, coord: req.coord };

    if (!macOk(raw, this.state.tak)) {
      return this.reply(base, { rc: '96', msg: 'MAC ERROR - KEYS OUT OF SYNC' });
    }
    const reported = parseSupplyInfo(req.bufC || '');
    if (reported) this.supply = reported;
    const m = /^;?(\d{12,19})=/.exec(req.track2);
    const acct = m ? this.account(m[1]) : undefined;
    if (!acct) return this.reply(base, { rc: '14', msg: 'INVALID CARD NUMBER' });
    if (acct.status === 'BLOCKED') {
      return this.reply(base, { rc: '62', msg: 'CARD RESTRICTED', cardFlag: '1' });
    }

    const pin = decryptPin(req.pinBuf, acct.pan, this.state.tpk);
    if (pin !== acct.pin) {
      acct.badTries += 1;
      if (acct.badTries >= 3) {
        acct.status = 'BLOCKED';
        this.onChange();
        return this.reply(base, { rc: '75', msg: 'PIN TRIES EXCEEDED', cardFlag: '1' });
      }
      this.onChange();
      return this.reply(base, { rc: '55', msg: `INCORRECT PIN (${3 - acct.badTries} TRIES LEFT)` });
    }
    acct.badTries = 0;

    const op = req.opcode.trim().slice(0, 2);
    const stamp = nowStamp();
    this.state.counter += 1;
    const serial = String(this.state.counter % 10000).padStart(4, '0');
    const amount = Math.floor(req.amountMinor / 100);

    switch (op) {
      case 'PV':
        this.onChange();
        return this.reply(base, { rc: '00', msg: 'PIN VERIFIED', serial });

      case 'AA':
      case 'BA': {
        if (amount > MAX_WITHDRAWAL) {
          return this.reply(base, { rc: '61', msg: `EXCEEDS LIMIT ${bdt(MAX_WITHDRAWAL)}`, serial });
        }
        // the host plans the note mix from the cassette status the ATM reported: empty / disabled cassettes are skipped
        const plan = planWithdrawal(amount, this.supply?.cassettes ?? DEFAULT_SUPPLY, MAX_NOTES);
        if (!plan.ok) return this.reply(base, { rc: '13', msg: plan.error, serial });
        const notes: [number, number, number, number] = [plan.notes[0] ?? 0, plan.notes[1] ?? 0, plan.notes[2] ?? 0, plan.notes[3] ?? 0];
        if (acct.balance < amount) return this.reply(base, { rc: '51', msg: 'INSUFFICIENT FUNDS', serial });
        acct.balance -= amount;
        acct.history.unshift({ t: stamp, desc: 'ATM WITHDRAWAL', amount: -amount, bal: acct.balance });
        this.state.pending[serial] = { pan: acct.pan, amount };
        this.onChange();
        return this.reply(base, {
          rc: '00',
          msg: 'APPROVED',
          notes,
          func: '2',
          bal: acct.balance,
          serial,
          receipt: [
            '[FMT]',
            '[LOGO]',
            '[CB]{BANK}',
            '[C]{LOC}, {CITY}',
            '[C]ATM {ATM}  LUNO {LUNO}',
            '[C]{DATE}  {TIME}',
            '[RULE]',
            '[CBD]CASH WITHDRAWAL',
            '[RULE]',
            '{NOTES}',
            '[RULE]',
            `[KVB]AMOUNT|${bdt(amount)}`,
            `[KV]AVAIL BAL|${bdt(acct.balance)}`,
            `[KV]CARD|{PAN}`,
            `[KV]REF|${serial}`,
            '[FEED]',
            `[BAR]${serial}${String(amount).slice(-6)}`,
            '[C]THANK YOU'
          ]
        });
      }

      case 'DP': {
        const counted = parseDepositNotes(req.bufC || '');
        const hasCount = Object.keys(counted).length > 0;
        if (hasCount && totalOfNotes(counted) !== amount) {
          return this.reply(base, { rc: '30', msg: 'DEPOSIT COUNT MISMATCH', serial });
        }
        acct.balance += amount;
        acct.history.unshift({ t: stamp, desc: 'ATM CASH DEPOSIT', amount: amount, bal: acct.balance });
        this.onChange();
        // tell the ATM which cassette each counted note is stacked into (from the reported cassette status)
        let stk = '';
        let bin = '';
        if (hasCount && this.supply) {
          const sp = planDeposit(counted, this.supply.cassettes.map((c) => ({ ...c, capacity: 3000 })));
          stk = sp.stack.map((n, i) => `${this.supply!.cassettes[i].id}:${n}`).join(',');
          bin = Object.entries(sp.bin).map(([d, n]) => `${d}:${n}`).join(',');
        }
        return this.reply(base, {
          rc: '00',
          msg: 'DEPOSIT ACCEPTED',
          bal: acct.balance,
          serial,
          func: '1',
          extra: { ...(stk ? { STK: stk } : {}), ...(bin ? { BIN: bin } : {}) },
          receipt: [
            '[FMT]',
            '[LOGO]',
            '[CB]{BANK}',
            '[C]{LOC}, {CITY}',
            '[C]ATM {ATM}  LUNO {LUNO}',
            '[C]{DATE}  {TIME}',
            '[RULE]',
            '[CBD]CASH DEPOSIT',
            '[RULE]',
            '{DEPNOTES}',
            '[RULE]',
            `[KVB]TOTAL|${bdt(amount)}`,
            `[KV]NEW BAL|${bdt(acct.balance)}`,
            `[KV]CARD|{PAN}`,
            `[KV]REF|${serial}`,
            '[FEED]',
            `[BAR]${serial}${String(amount).slice(-6)}`,
            '[C]THANK YOU'
          ]
        });
      }

      case 'CA':
        this.onChange();
        return this.reply(base, {
          rc: '00',
          msg: 'BALANCE',
          bal: acct.balance,
          serial,
          receipt: ['BALANCE INQUIRY', `AVAIL BAL ${bdt(acct.balance)}`, `REF ${serial}`]
        });

      case 'DA': {
        const newPin = decryptPin(req.bufB, acct.pan, this.state.tpk);
        if (!newPin || newPin.length !== 4) return this.reply(base, { rc: '30', msg: 'INVALID NEW PIN', serial });
        if (newPin === acct.pin) return this.reply(base, { rc: '30', msg: 'NEW PIN MUST DIFFER FROM OLD PIN', serial });
        acct.pin = newPin;
        acct.history.unshift({ t: stamp, desc: 'PIN CHANGE', amount: 0, bal: acct.balance });
        this.onChange();
        return this.reply(base, { rc: '00', msg: 'PIN CHANGED', serial, receipt: ['PIN CHANGE', 'PIN CHANGED SUCCESSFULLY', `REF ${serial}`] });
      }

      case 'EA': {
        const rows = acct.history.slice(0, 5);
        const lines = ['MINI STATEMENT', ...(rows.length ? rows.map((h) => `${h.t.slice(5, 16)} ${h.desc.slice(0, 13).padEnd(13)} ${h.amount === 0 ? '' : h.amount.toLocaleString('en-US')}`) : ['NO RECENT TRANSACTIONS']), `BAL ${bdt(acct.balance)}`];
        this.onChange();
        return this.reply(base, { rc: '00', msg: 'MINI STATEMENT', bal: acct.balance, serial, receipt: lines });
      }

      case 'FT':
      case 'FA': {
        const target = (req.bufB || '').trim();
        if (!target) return this.reply(base, { rc: '76', msg: 'INVALID BENEFICIARY', serial });
        if (amount <= 0) return this.reply(base, { rc: '13', msg: 'INVALID TRANSFER AMOUNT', serial });
        if (acct.balance < amount) return this.reply(base, { rc: '51', msg: 'INSUFFICIENT FUNDS', serial });
        acct.balance -= amount;
        acct.history.unshift({ t: stamp, desc: `XFER ${target.slice(-6)}`, amount: -amount, bal: acct.balance });
        const dest = this.account(target);
        if (dest) {
          dest.balance += amount;
          dest.history.unshift({ t: stamp, desc: `XFER FROM ${acct.pan.slice(-4)}`, amount, bal: dest.balance });
        }
        this.onChange();
        return this.reply(base, {
          rc: '00',
          msg: 'TRANSFER APPROVED',
          bal: acct.balance,
          serial,
          receipt: ['FUND TRANSFER', `TO: ${target}`, `AMOUNT ${bdt(amount)}`, `AVAIL BAL ${bdt(acct.balance)}`, `REF ${serial}`]
        });
      }

      default:
        return this.reply(base, { rc: '12', msg: 'INVALID TRANSACTION', serial });
    }
  }

  private handleStatus(raw: string): string | null {
    if (!macOk(raw, this.state.tak)) return null;
    const f = raw.split(FS);
    const desc = f[3];
    const info = f[4] || '';
    const rev = /REV=(\d{4})/.exec(info);
    if (desc === '9' && rev) {
      const p = this.state.pending[rev[1]];
      if (p) {
        const acct = this.account(p.pan);
        if (acct) {
          acct.balance += p.amount;
          acct.history.unshift({ t: nowStamp(), desc: 'REVERSAL', amount: p.amount, bal: acct.balance });
        }
        delete this.state.pending[rev[1]];
        this.onChange();
      }
    }
    if (desc === 'F') {
      const sp = parseSupplyInfo(info);
      if (sp) this.supply = sp;
    }
    const ser = /SER=(\d{4})/.exec(info);
    if (desc === 'B' && ser) {
      delete this.state.pending[ser[1]];
      this.onChange();
    }
    return null;
  }

  generateKeyChange(luno: string): { message: string; tpk: string; tak: string } {
    const tpk = randomHex(16);
    const tak = randomHex(16);
    const enc = (k: string) => tdesEcb(this.state.tmk, k.slice(0, 16)) + tdesEcb(this.state.tmk, k.slice(16, 32));
    return {
      message: buildKeyChange3(luno, enc(tpk), kcv(tpk), enc(tak), kcv(tak)),
      tpk,
      tak
    };
  }
}

export class HttpHost implements HostAdapter {
  name = 'Baobab Host NDC Switch';
  lastEmvReply: Record<string, unknown> | null = null;
  constructor(public url: string) {}

  async send(raw: string, meta?: { atmId?: string; luno?: string; emvDe55?: string; emvApduLog?: unknown[] }): Promise<string | null> {
    this.lastEmvReply = null;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    try {
      const bodyObj: Record<string, unknown> = {
        ndc: readable(raw),
        atm_id: meta?.atmId || 'BASIA001',
        luno: meta?.luno || '001'
      };
      if (meta?.emvDe55) bodyObj.emv_de55 = meta.emvDe55;
      if (meta?.emvApduLog && meta.emvApduLog.length) bodyObj.emv_apdu_log = meta.emvApduLog;
      const res = await fetch(`${this.url.replace(/\/$/, '')}/ndc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyObj),
        signal: ctl.signal
      });
      if (!res.ok) return null;
      const j = (await res.json()) as { ndc?: string | null; emv?: Record<string, unknown> | null };
      this.lastEmvReply = j.emv ?? null;
      return j.ndc ? fromReadable(j.ndc) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
