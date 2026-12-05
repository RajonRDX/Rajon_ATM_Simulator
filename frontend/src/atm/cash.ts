/*
 * Cash handling helpers shared by the ATM engine and the embedded host.
 *
 *  - Bangladeshi note denominations
 *  - "Supply snapshot": the cassette status the ATM reports to the host
 *      CST=<id>:<denom>:<count>:<status>[,...][;REJ=<n>][;BIN=<denom>:<n>[,...]]
 *      status: 1 OK, 3 LOW, 4 EMPTY, 5 DISABLED/FAULT, 6 FULL
 *  - Withdrawal planner  (host side: which notes come out of which cassette)
 *  - Deposit stacking planner (host side: which cassette each counted note goes into)
 */

export const BDT_DENOMS = [1000, 500, 200, 100, 50, 20, 10, 5, 2] as const;
export const DEPOSIT_DENOMS = [1000, 500, 200, 100, 50, 20, 10, 5, 2];
export const MAX_DEPOSIT_NOTES = 200;
export const DEFAULT_CAPACITY = 3000;

export type SupplyStatus = '1' | '3' | '4' | '5' | '6';

export interface SupplyCassette {
  id: number;
  denom: number;
  count: number;
  status: SupplyStatus;
}

export interface SupplySnapshot {
  cassettes: SupplyCassette[];
  rejectBin: number;
  depositBin: Record<number, number>;
}

export interface CassetteLike {
  id: number;
  denom: number;
  count: number;
  low: number;
  capacity?: number;
  disabled?: boolean;
}

export function cassetteStatusCode(c: CassetteLike): SupplyStatus {
  if (c.disabled) return '5';
  if (c.count <= 0) return '4';
  if (c.count >= (c.capacity ?? DEFAULT_CAPACITY)) return '6';
  if (c.count <= c.low) return '3';
  return '1';
}

export function statusLabel(code: string): 'OK' | 'LOW' | 'EMPTY' | 'FAULT' | 'FULL' {
  switch (code) {
    case '3':
      return 'LOW';
    case '4':
      return 'EMPTY';
    case '5':
      return 'FAULT';
    case '6':
      return 'FULL';
    default:
      return 'OK';
  }
}

export function buildSupplyInfo(cassettes: CassetteLike[], rejectBin: number, depositBin: Record<number, number>): string {
  const cst = cassettes.map((c) => `${c.id}:${c.denom}:${Math.max(0, c.count)}:${cassetteStatusCode(c)}`).join(',');
  const bin = Object.entries(depositBin)
    .filter(([, n]) => n > 0)
    .map(([d, n]) => `${d}:${n}`)
    .join(',');
  return `CST=${cst};REJ=${rejectBin}${bin ? `;BIN=${bin}` : ''}`;
}

export function parseSupplyInfo(s: string): SupplySnapshot | null {
  const m = /CST=([0-9:,]+)/.exec(s);
  if (!m) return null;
  const cassettes: SupplyCassette[] = m[1]
    .split(',')
    .map((p) => p.split(':'))
    .filter((p) => p.length >= 4)
    .map((p) => ({ id: +p[0], denom: +p[1], count: +p[2], status: p[3] as SupplyStatus }));
  const rej = /REJ=(\d+)/.exec(s);
  const bin: Record<number, number> = {};
  const bm = /BIN=([0-9:,]+)/.exec(s);
  if (bm) bm[1].split(',').forEach((p) => {
    const [d, n] = p.split(':');
    if (d && n) bin[+d] = +n;
  });
  return { cassettes, rejectBin: rej ? +rej[1] : 0, depositBin: bin };
}

/** "DEP=1000:3,500:2" -> { 1000: 3, 500: 2 } */
export function encodeDepositNotes(notes: Record<number, number>): string {
  return Object.entries(notes)
    .filter(([, n]) => n > 0)
    .sort((a, b) => +b[0] - +a[0])
    .map(([d, n]) => `${d}:${n}`)
    .join(',');
}

export function parseDepositNotes(s: string): Record<number, number> {
  const m = /DEP=([0-9:,]+)/.exec(s);
  const out: Record<number, number> = {};
  if (m)
    m[1].split(',').forEach((p) => {
      const [d, n] = p.split(':');
      if (d && n) out[+d] = +n;
    });
  return out;
}

/** "1:3,2:2,3:0,4:10" -> [3,2,0,10] indexed by cassette position */
export function parseStacking(s: string | undefined, n = 4): number[] | null {
  if (!s) return null;
  const out = new Array(n).fill(0);
  s.split(',').forEach((p) => {
    const [id, cnt] = p.split(':');
    const i = +id - 1;
    if (i >= 0 && i < n) out[i] = +cnt || 0;
  });
  return out;
}

export function totalOfNotes(notes: Record<number, number>): number {
  return Object.entries(notes).reduce((a, [d, n]) => a + +d * n, 0);
}

export function countOfNotes(notes: Record<number, number>): number {
  return Object.values(notes).reduce((a, n) => a + n, 0);
}

// ---------------------------------------------------------------------------
// Withdrawal planner
// ---------------------------------------------------------------------------

export interface PlanResult {
  ok: boolean;
  notes: number[]; // per cassette position (same order as the input list)
  error: string;
}

/**
 * Chooses the note mix for a withdrawal using ONLY cassettes that can dispense
 * (count > 0 and status OK / LOW / FULL). Cassettes that are EMPTY or DISABLED are skipped, so the
 * amount is paid out of the remaining cassettes. When several cassettes hold the same denomination
 * the fuller one is drained first.
 */
export function planWithdrawal(amount: number, cassettes: SupplyCassette[], maxNotes = 50): PlanResult {
  const zero = new Array(cassettes.length).fill(0) as number[];
  if (amount <= 0) return { ok: false, notes: zero, error: 'INVALID AMOUNT' };

  const usable = cassettes
    .map((c, idx) => ({ ...c, idx }))
    .filter((c) => c.count > 0 && c.denom > 0 && c.status !== '4' && c.status !== '5');
  if (!usable.length) return { ok: false, notes: zero, error: 'NO CASH AVAILABLE IN ATM' };

  const denoms = Array.from(new Set(usable.map((c) => c.denom))).sort((a, b) => b - a);
  const avail: Record<number, number> = {};
  usable.forEach((c) => (avail[c.denom] = (avail[c.denom] ?? 0) + c.count));
  const smallest = denoms[denoms.length - 1];
  if (amount % smallest !== 0) return { ok: false, notes: zero, error: `USE MULTIPLES OF ${smallest}` };

  // max value reachable with denominations denoms[i..]
  const reach: number[] = new Array(denoms.length + 1).fill(0);
  for (let i = denoms.length - 1; i >= 0; i--) reach[i] = reach[i + 1] + denoms[i] * avail[denoms[i]];
  if (reach[0] < amount) return { ok: false, notes: zero, error: 'ATM CANNOT PAY THIS AMOUNT (LOW CASH)' };

  const take: number[] = new Array(denoms.length).fill(0);
  let steps = 0;
  const dfs = (i: number, rem: number, left: number): boolean => {
    if (rem === 0) return true;
    if (i >= denoms.length || left <= 0 || rem > reach[i] || ++steps > 200000) return false;
    const d = denoms[i];
    const maxTake = Math.min(Math.floor(rem / d), avail[d], left);
    for (let t = maxTake; t >= 0; t--) {
      take[i] = t;
      if (dfs(i + 1, rem - t * d, left - t)) return true;
    }
    take[i] = 0;
    return false;
  };
  if (!dfs(0, amount, maxNotes)) {
    return { ok: false, notes: zero, error: `AMOUNT NOT AVAILABLE (MAX ${maxNotes} NOTES)` };
  }

  // spread each denomination over its cassettes, fuller cassette first
  const notes = [...zero];
  denoms.forEach((d, i) => {
    let need = take[i];
    const pool = usable.filter((c) => c.denom === d).map((c) => ({ idx: c.idx, left: c.count }));
    while (need > 0) {
      pool.sort((a, b) => b.left - a.left);
      const p = pool[0];
      if (!p || p.left <= 0) break;
      p.left -= 1;
      notes[p.idx] += 1;
      need -= 1;
    }
  });
  return { ok: true, notes, error: '' };
}

// ---------------------------------------------------------------------------
// Deposit stacking planner
// ---------------------------------------------------------------------------

export interface StackPlan {
  stack: number[]; // notes added to each cassette position
  bin: Record<number, number>; // notes with no cassette -> deposit bin
}

/**
 * Decides which cassette every counted deposit note is stacked into. A note goes into a cassette with
 * the same denomination that is enabled and not full (emptiest first so the same-denomination
 * cassettes stay balanced). Everything else goes to the deposit bin.
 */
export function planDeposit(
  notes: Record<number, number>,
  cassettes: (SupplyCassette & { capacity?: number })[]
): StackPlan {
  const stack = new Array(cassettes.length).fill(0) as number[];
  const bin: Record<number, number> = {};
  Object.entries(notes).forEach(([ds, n]) => {
    const d = +ds;
    let left = n;
    while (left > 0) {
      const pool = cassettes
        .map((c, idx) => ({ c, idx, free: (c.capacity ?? DEFAULT_CAPACITY) - (c.count + stack[idx]) }))
        .filter((p) => p.c.denom === d && p.c.status !== '5' && p.free > 0)
        .sort((a, b) => a.c.count + stack[a.idx] - (b.c.count + stack[b.idx]));
      if (!pool.length) break;
      stack[pool[0].idx] += 1;
      left -= 1;
    }
    if (left > 0) bin[d] = (bin[d] ?? 0) + left;
  });
  return { stack, bin };
}
