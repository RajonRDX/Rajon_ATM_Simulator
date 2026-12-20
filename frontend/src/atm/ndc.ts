import { FS, GS } from './util';
import { retailMac } from './crypto';

/*
 * NDC-style wire messages.
 * NOTE: field order follows the layout used in the first simulator. It is a working
 * placeholder until it is checked against the NCR APTRA Advance NDC reference manual.
 */

export interface Req11 {
  luno: string;
  coord: string;
  track2: string;
  opcode: string;
  amountMinor: number;
  pinBuf: string;
  bufB: string;
  bufC: string;
  /** EMV field for chip transactions: 'ICC=<TLV hex>;EM=<entry mode>' [atm_chip] */
  icc?: string;
}

export interface Reply4 {
  luno: string;
  nextState: string;
  notes: [number, number, number, number];
  serial: string;
  func: string;
  screen: string;
  update: Record<string, string>;
  coord: string;
  cardFlag: string;
  printerFlag: string;
  receipt: string[];
}

export function withMac(body: string, tak: string): string {
  return `${body}${FS}${retailMac(tak, body)}`;
}

export function macOk(raw: string, tak: string): boolean {
  const i = raw.lastIndexOf(FS);
  if (i < 0) return false;
  return retailMac(tak, raw.slice(0, i)) === raw.slice(i + 1);
}

export function encodeUpdate(u: Record<string, string>): string {
  return Object.entries(u)
    .map(([k, v]) => `${k}=${v.split(';').join(',')}`)
    .join(';');
}

export function decodeUpdate(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  s.split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i)] = p.slice(i + 1);
  });
  return out;
}

// ---------------------------------------------------------------------------
// Cash handler buffers carried inside the transaction request / status messages.
//
//   Buffer C of every Transaction Request (11) and every cash-related Solicited
//   Status (22) carries the live cassette picture, so the host always builds the
//   dispense / deposit note fields of its Transaction Reply (4) from what is
//   really in the safe:
//       CAS=<type>:<denomination>:<notes 5 digits>:<supply 1|3|4>,...
//       supply  1 = good   3 = media low   4 = media out
//
//   Buffer B of a deposit request (opcode DP) carries the notes counted in escrow:
//       NOTES=<denomination>:<count>,...
// ---------------------------------------------------------------------------
export interface CasInfo {
  id: number;
  denom: number;
  count: number;
  supply: string;
}

export function encodeCas(list: CasInfo[]): string {
  return `CAS=${list.map((c) => `${c.id}:${c.denom}:${String(Math.max(0, c.count)).padStart(5, '0')}:${c.supply}`).join(',')}`;
}

export function decodeCas(s: string): CasInfo[] {
  const m = /CAS=([0-9:,]+)/.exec(s || '');
  if (!m) return [];
  return m[1]
    .split(',')
    .map((p) => p.split(':'))
    .filter((p) => p.length >= 3)
    .map((p) => ({ id: parseInt(p[0], 10), denom: parseInt(p[1], 10), count: parseInt(p[2], 10) || 0, supply: p[3] || '1' }));
}

export function encodeNotes(notes: Record<string, number>): string {
  return `NOTES=${Object.keys(notes)
    .map((d) => parseInt(d, 10))
    .filter((d) => (notes[String(d)] || 0) > 0)
    .sort((a, b) => b - a)
    .map((d) => `${d}:${notes[String(d)]}`)
    .join(',')}`;
}

export function decodeNotes(s: string): Record<string, number> {
  const out: Record<string, number> = {};
  const m = /NOTES=([0-9:,]*)/.exec(s || '');
  if (!m) return out;
  m[1].split(',').forEach((p) => {
    const [d, n] = p.split(':');
    const dn = parseInt(d, 10);
    const cn = parseInt(n, 10);
    if (dn > 0 && cn > 0) out[String(dn)] = (out[String(dn)] || 0) + cn;
  });
  return out;
}

export function buildRequest11(p: Req11 & { tak: string }): string {
  const fields = [
    '11',
    p.luno.padStart(3, '0'),
    '',
    `0${p.coord}`,
    p.track2,
    '',
    p.opcode.padEnd(8, ' ').slice(0, 8),
    String(p.amountMinor).padStart(12, '0'),
    p.pinBuf,
    p.bufB,
    p.bufC,
    '20000100000000'
  ];
  if (p.icc) fields.push(p.icc); // [atm_chip]
  return withMac(fields.join(FS), p.tak);
}

export function parseRequest11(raw: string): Req11 | null {
  const f = raw.split(FS);
  if (f[0] !== '11' || f.length < 12) return null;
  const iccField = f.length >= 14 && (f[12] || '').startsWith('ICC=') ? f[12] : undefined;
  return {
    luno: f[1],
    coord: (f[3] || '').slice(1, 2),
    track2: f[4],
    opcode: f[6],
    amountMinor: parseInt(f[7] || '0', 10) || 0,
    pinBuf: f[8],
    bufB: f[9],
    bufC: f[10],
    ...(iccField ? { icc: iccField } : {})
  };
}

export function buildReply4(
  p: Omit<Reply4, 'update' | 'receipt'> & { update: Record<string, string>; receipt: string[]; tak: string }
): string {
  const fields = [
    '4',
    p.luno.padStart(3, '0'),
    '',
    p.nextState.padStart(3, '0'),
    p.notes.map((n) => String(n).padStart(2, '0')).join(''),
    `${p.serial}${p.func}${p.screen.padStart(3, '0')}`,
    encodeUpdate(p.update),
    `${p.coord}${p.cardFlag}`,
    `${p.printerFlag}${p.receipt.join(GS)}`
  ];
  return withMac(fields.join(FS), p.tak);
}

export function parseReply4(raw: string): Reply4 | null {
  const f = raw.split(FS);
  if (f[0] !== '4' || f.length < 9) return null;
  const n = (f[4] || '00000000').padEnd(8, '0');
  const num = (i: number) => parseInt(n.substr(i, 2), 10) || 0;
  const fgh = f[5] || '';
  const lm = f[8] || '0';
  return {
    luno: f[1],
    nextState: f[3],
    notes: [num(0), num(2), num(4), num(6)],
    serial: fgh.slice(0, 4),
    func: fgh.slice(4, 5),
    screen: fgh.slice(5, 8),
    update: decodeUpdate(f[6] || ''),
    coord: (f[7] || '').slice(0, 1),
    cardFlag: (f[7] || '').slice(1, 2),
    printerFlag: lm.slice(0, 1),
    receipt: lm.length > 1 ? lm.slice(1).split(GS) : []
  };
}

/** Solicited status (class 2 / sub-class 2). descriptor B = ready, 9 = specific command reject. */
export function buildStatus22(luno: string, descriptor: string, info: string, tak: string): string {
  return withMac(['22', luno.padStart(3, '0'), '', descriptor, info].join(FS), tak);
}

/** Unsolicited device status (class 1 / sub-class 2). */
export function buildUnsol12(
  luno: string,
  device: string,
  severity: string,
  diag: string,
  supplies: string,
  tak: string
): string {
  return withMac(['12', luno.padStart(3, '0'), '', device, severity, diag, supplies].join(FS), tak);
}

/** Terminal command (host to ATM). 1 = go in service, 2 = go out of service, 3 = send config, 4 = send supply counters. */
export function buildTermCmd1(luno: string, code: string, tak: string): string {
  return withMac(['1', luno.padStart(3, '0'), '', code].join(FS), tak);
}

/** Extended encryption key change (host to ATM): new TPK/TAK under the TMK plus their KCVs. */
export function buildKeyChange3(
  luno: string,
  tpkEnc: string,
  tpkKcv: string,
  takEnc: string,
  takKcv: string
): string {
  return ['3', luno.padStart(3, '0'), '', 'KEYCHG', tpkEnc, tpkKcv, takEnc, takKcv].join(FS);
}

export function summarise(raw: string): { cls: string; summary: string } {
  const f = raw.split(FS);
  switch (f[0]) {
    case '11': {
      const op = (f[6] || '').trim();
      const acctM = /ACCT=(\d{2})/.exec(f[10] || '');
      const emM = /EM=([0-9A-Za-z]{2,3})/.exec(f[12] || '');
      return {
        cls: '11',
        summary:
          `Transaction Request  op='${op}'  amt=${(parseInt(f[7] || '0', 10) / 100).toFixed(2)}` +
          (acctM ? `  ACCT=${acctM[1]}` : '') +
          (emM ? `  EM=${emM[1]}` : '') +
          (/^NOTES=/.test(f[9] || '') ? `  ${f[9]}` : '') +
          (decodeCas(f[10] || '').length ? `  cassettes=${decodeCas(f[10]).map((c) => `${c.count}x${c.denom}`).join('/')}` : '')
      };
    }
    case '4': {
      const u = decodeUpdate(f[6] || '');
      return {
        cls: '4',
        summary: `Transaction Reply  RC=${u.RC ?? '--'}  ${u.MSG ?? ''}  notes=${(f[4] || '').trim()}` +
          (u.ROUTE ? `  ROUTE=${u.ROUTE}` : '') +
          (u.TXID ? `  TXID=${u.TXID}` : '') +
          (u.STAN ? `  STAN=${u.STAN}` : '') +
          (u.ICC ? '  ICC=91' : '')
      };
    }
    case '22':
      return { cls: '22', summary: `Solicited Status  descriptor=${f[3]}  ${f[4] ?? ''}` };
    case '12':
      return { cls: '12', summary: `Unsolicited Status  device=${f[3]}  severity=${f[4]}  diag=${f[5]}  supplies=${f[6]}` };
    case '1': {
      const names: Record<string, string> = {
        '1': 'Go In-Service',
        '2': 'Go Out-of-Service',
        '3': 'Send Configuration',
        '4': 'Send Supply Counters'
      };
      return { cls: '1', summary: `Terminal Command  ${names[f[3]] ?? f[3]}` };
    }
    // [atm_ndc_enterprise_v4] APTRA 05.02.00 Class 23 (Encryptor Init Data) & Class 3 summaries
    case '23': {
      const idMap: Record<string, string> = { '3': 'New KVV', '4': 'Keys Status', '5': 'Key Loaded', C: 'Key Deleted' };
      return { cls: '23', summary: `Encryptor Init Data [${idMap[f[3]] ?? f[3]}]  ${f[4] ?? ''}` };
    }
    case '3':
      return { cls: '3', summary: f[3] === 'CONFIG_SYNC' ? `Host Config Sync  ${(f[4] || '').slice(0, 60)}` : `Extended Encryption Key Change [${f[3]}]  TPK=${f[5] || '-'} TAK=${f[7] || '-'}${f[9] ? ` TEK=${f[9]}` : ''}` };
    default:
      return { cls: f[0] || '?', summary: 'Unknown message' };
  }
}
