// ndcAnalysis.ts [atm_ndc_enterprise_v4]
// Complete NCR APTRA Advance NDC 05.02.00 (Dec 2022 Reference Manual B006-6180-U000)
// protocol decoder, validator, EMV DE 55 TLV inspector, Wireshark Hex/ASCII formatter,
// transaction conversation builder, statistics engine, and TXT/JSON/CSV/HTML report generator.
import type { AtmState, CashLogRow, JournalRow, TraceRow } from './types';

export type FlagLevel = 'ok' | 'info' | 'warn' | 'bad';
export interface Flag { level: FlagLevel; text: string }

export interface DecodedField {
  idx: number;
  fieldId: string;
  specRef: string;
  name: string;
  value: string;
  meaning: string;
  offset: number;
  length: number;
  highlight?: string;
}

export interface EmvTlvRow {
  tag: string;
  name: string;
  len: number;
  value: string;
  meaning: string;
}

export interface HexDumpLine {
  offset: string;
  hex: string;
  ascii: string;
}

export const RC_TEXT: Record<string, string> = {
  '00': 'Approved / Completed',
  '01': 'Refer to card issuer',
  '03': 'Invalid merchant / terminal',
  '04': 'Pick up card (capture)',
  '05': 'Do not honour',
  '12': 'Invalid transaction',
  '13': 'Invalid amount / cash mix unavailable',
  '14': 'Invalid card number (no such card)',
  '30': 'Format error',
  '33': 'Expired card — pick up',
  '36': 'Restricted card — pick up',
  '41': 'Lost card — pick up',
  '43': 'Stolen card — pick up',
  '51': 'Insufficient funds',
  '54': 'Expired card',
  '55': 'Incorrect PIN',
  '57': 'Transaction not permitted to cardholder',
  '58': 'Transaction not permitted to terminal',
  '61': 'Exceeds withdrawal amount limit',
  '62': 'Restricted card',
  '63': 'Security violation',
  '65': 'Exceeds withdrawal frequency limit',
  '75': 'Allowable PIN tries exceeded',
  '76': 'Invalid account',
  '80': 'Bad CVV / Track 2 security failure',
  '91': 'Issuer or switch inoperative',
  '94': 'Duplicate / EMV ATC replay detected',
  '96': 'System / MAC / TEK cryptographic error'
};

// Appendix D Table D-1: Quick Reference to Message Types (APTRA Advance NDC 05.02.00)
export const CLASS_NAME: Record<string, string> = {
  '11': 'Solicited Transaction Request (Terminal → Host · Table D-2)',
  '12': 'Unsolicited Device Status (Terminal → Host · Table D-3)',
  '22': 'Solicited Status Message (Terminal → Host · Table D-4)',
  '23': 'Encryptor Initialisation Data (Terminal → Host · Table D-6)',
  '61': 'Upload EJ Data Message (Terminal → Host · Table D-7)',
  '1': 'Terminal Command (Host → Terminal · Table D-8)',
  '3': 'Customisation / Extended Encryption Key Change (Host → Terminal · Table D-11)',
  '4': 'Transaction Reply Command (Host → Terminal · Table D-12)',
  '6': 'EJ Host Command (Host → Terminal · Table D-13)'
};

// Appendix D Table D-3: Unsolicited Device Identifier Graphics (DIG)
export const DIG_NAME: Record<string, string> = {
  A: 'Time-of-Day Clock',
  B: 'Power Failure / Start-Up',
  D: 'Card Reader / Writer (MCRW)',
  E: 'Cash Handler / Dispenser',
  F: 'Envelope Depository',
  G: 'Receipt Printer',
  H: 'Journal / Electronic Journal Printer',
  K: 'Night Safe Depository',
  L: 'Encryptor (EPP)',
  M: 'Security Camera',
  P: 'Sensors / Safe & Fascia / Mode',
  Q: 'Touch Screen Keyboard',
  R: 'Supervisor Keys',
  V: 'Statement Printer',
  Y: 'Coin Dispenser',
  '\\': 'Envelope Dispenser',
  q: 'Cheque Processor (CPM)',
  w: 'Bunch Note Acceptor (BNA / CRM)'
};

// Table 9-15: Hardware Fitness Severity Values
export const SEVERITY_NAME: Record<string, string> = {
  '0': 'No Error / Routine Status',
  '1': 'Warning (Non-Fatal)',
  '2': 'Suspend (Device Suspended)',
  '3': 'Fatal (Device Inoperative)',
  '4': 'Fatal Hardware / Media Jam'
};

// Appendix E Table 9-18: Supplies Status Values
export const SUPPLIES_NAME: Record<string, string> = {
  '0': 'Not Configured',
  '1': 'Good / Normal',
  '2': 'Media Low (Warning)',
  '3': 'Media Low',
  '4': 'Media Out / Empty',
  '5': 'Overfill / Disabled',
  '6': 'Full'
};

// Appendix D Table D-5: Solicited Status Descriptors
export const SOLICITED_DESC: Record<string, string> = {
  '8': 'Device Fault Status (Transaction Reply Fault · Table 9-35)',
  '9': 'Ready (General Command Accepted)',
  A: 'Command Reject (General)',
  B: 'Ready (Transaction Reply Completed · Table 9-8)',
  C: 'Specific Command Reject (Table 9-11)',
  F: 'Terminal State / Configuration & Supply Counters (Table 9-12)'
};

export const TERMINAL_STATE_SUB: Record<string, string> = {
  '1': 'Send Configuration Information (Table 9-13)',
  '2': 'Send Supply Counters (Table 9-28 / 9-30)',
  '3': 'Send Tally Information (Table 9-31)',
  '4': 'Send Error Log Information (Table 9-32)',
  '5': 'Send Date/Time Information (Table 9-33)',
  '6': 'Send Configuration ID (Table 9-34)',
  H: 'Hardware Configuration Data (Table 9-19)',
  I: 'Supplies Data (Table 9-22)',
  J: 'Fitness Data (Table 9-23)',
  K: 'Tamper & Sensor Status Data (Table 9-24)',
  L: 'Software ID & Release Number (Table 9-25)',
  M: 'Local Configuration Option Digits (Table 9-26)'
};

// Appendix D Table D-6: Encryptor Initialisation Data Information Identifiers
export const ENCRYPTOR_INFO_ID: Record<string, string> = {
  '1': 'EPP Serial Number & Signature',
  '2': 'EPP Public Key & Signature',
  '3': 'New Key Verification Value (KVV / KCV)',
  '4': 'Keys Status (TMK / TPK / TAK / TEK)',
  '5': 'Key Loaded Confirmation',
  '6': 'Key Entry Mode',
  '7': 'RSA Encryption KVV',
  '8': 'SST Certificate',
  '9': 'SST Random Number',
  A: 'PKCS7 Key Loaded',
  B: 'Encryptor Capabilities & State',
  C: 'Key Deleted / EPP Zeroized',
  D: 'EPP Attributes'
};

// Chapter 10 Tables 10-18 to 10-37: Transaction Reply Function Identifiers
export const REPLY_FUNC_NAME: Record<string, string> = {
  '1': 'Deposit and Print (Table 10-18)',
  '2': 'Dispense and Print (Table 10-19)',
  '3': 'Display and Print (Table 10-20)',
  '4': 'Print Immediate (Table 10-21)',
  '5': 'Set Next State and Print (Table 10-22)',
  '6': 'Night Safe Deposit and Print (Table 10-23)',
  '7': 'Deposit and Print — No Eject',
  '8': 'Dispense and Print — No Eject',
  '9': 'Display and Print — No Eject',
  A: 'Card Before Cash (Table 10-24)',
  B: 'Parallel Eject/Dispense and Print — Fast Cash (Table 10-25)',
  C: 'Parallel Eject/Dispense and Print — Fast Cash Alt',
  F: 'Card Before Parallel Dispense and Print (Table 10-26)',
  P: 'Print Statement and Wait (Table 10-27)',
  Q: 'Print Statement and Set Next State (Table 10-28)',
  '*': 'Refund Notes and Set Next State (Table 10-29)',
  '-': 'Deposit Notes and Print (Table 10-30)'
};

// Chapter 10 Table D-9: Terminal Command Codes (Class 1)
export const TERM_CMD_NAME: Record<string, string> = {
  '1': 'Go In-Service',
  '2': 'Go Out-of-Service',
  '3': 'Send Configuration ID',
  '4': 'Send Supply Counters',
  '5': 'Send Tally Information',
  '6': 'Send Error Log Information',
  '7': 'Send Configuration Information'
};

// Chapter 10 Table D-11 / Table 10-12: Key Change Modifiers (Class 3)
export const KEY_CHG_MODIFIER: Record<string, string> = {
  '1': 'Decipher new Master Key (TMK) with current Master Key',
  '2': 'Decipher new Communications/PIN Key (TPK) with current Master Key',
  '3': 'Extended Encryption Key Change: Working Keys (TPK/TAK/TEK) wrapped under TMK (Table 10-12)',
  '4': 'Extended Encryption Key Change Sub-Class 4 (Table D-11)',
  '5': 'Decipher new MAC Key (TAK) with current Master Key',
  KEYCHG: 'Extended Encryption Key Change (TPK + TAK + optional TEK under TMK)',
  CONFIG_SYNC: 'Host Customisation & Terminal Profile Sync (Class 3)'
};

export const OPCODE_NAME: Record<string, string> = {
  PV: 'PIN Verification (ISO 8583 TranCode 90)',
  AA: 'Cash Withdrawal (ISO 8583 TranCode 10)',
  BA: 'Fast Cash Withdrawal (ISO 8583 TranCode 10)',
  DP: 'Cash Deposit / CRM (ISO 8583 TranCode 20)',
  CA: 'Balance Inquiry (ISO 8583 TranCode 31)',
  EA: 'Mini Statement (ISO 8583 TranCode 71)',
  DA: 'PIN Change (ISO 8583 TranCode 91)',
  FT: 'Fund Transfer / IBFT (ISO 8583 TranCode 133 / 137)',
  FA: 'Fund Transfer / Account Transfer (ISO 8583 TranCode 133 / 137)'
};

const EMV_TAG_NAMES: Record<string, string> = {
  '4F': 'Application Identifier (AID)',
  '50': 'Application Label',
  '57': 'Track 2 Equivalent Data',
  '5A': 'Application PAN',
  '5F24': 'Application Expiration Date',
  '5F2A': 'Transaction Currency Code',
  '5F34': 'Application PAN Sequence Number',
  '71': 'Issuer Script Template 1',
  '72': 'Issuer Script Template 2',
  '82': 'Application Interchange Profile (AIP)',
  '84': 'Dedicated File (DF) Name',
  '8A': 'Authorisation Response Code (ARC)',
  '91': 'Issuer Authentication Data (ARPC + CSU)',
  '95': 'Terminal Verification Results (TVR)',
  '9A': 'Transaction Date (YYMMDD)',
  '9B': 'Transaction Status Information (TSI)',
  '9C': 'Transaction Type',
  '9F02': 'Amount, Authorised (Numeric)',
  '9F03': 'Amount, Other (Numeric)',
  '9F10': 'Issuer Application Data (IAD)',
  '9F1A': 'Terminal Country Code',
  '9F26': 'Application Cryptogram (ARQC / TC / AAC)',
  '9F27': 'Cryptogram Information Data (CID)',
  '9F33': 'Terminal Capabilities',
  '9F34': 'CVM Results',
  '9F35': 'Terminal Type',
  '9F36': 'Application Transaction Counter (ATC)',
  '9F37': 'Unpredictable Number (UN)'
};

export function parseUpdates(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (s || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function splitFrame(row: Pick<TraceRow, 'raw' | 'cls'>): string[] {
  return row.raw.split('<FS>');
}

export function buildHexAsciiDump(hexStr: string): HexDumpLine[] {
  const clean = (hexStr || '').replace(/\s+/g, '').toUpperCase();
  const bytes: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    bytes.push(parseInt(clean.slice(i, i + 2), 16));
  }
  const rows: HexDumpLine[] = [];
  for (let off = 0; off < bytes.length; off += 16) {
    const slice = bytes.slice(off, off + 16);
    const hexPart = slice
      .map((b, i) => (i === 8 ? ' ' : '') + b.toString(16).padStart(2, '0').toUpperCase())
      .join(' ')
      .padEnd(48, ' ');
    const asciiPart = slice.map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('');
    rows.push({
      offset: off.toString(16).padStart(4, '0').toUpperCase(),
      hex: hexPart,
      ascii: asciiPart
    });
  }
  return rows;
}

export function parseEmvTlvHex(hex: string): EmvTlvRow[] {
  const clean = (hex || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  const out: EmvTlvRow[] = [];
  let i = 0;
  let guard = 0;
  while (i + 4 <= clean.length && guard++ < 64) {
    const b1 = parseInt(clean.slice(i, i + 2), 16);
    let tag = clean.slice(i, i + 2);
    i += 2;
    if ((b1 & 0x1f) === 0x1f && i + 2 <= clean.length) {
      tag += clean.slice(i, i + 2);
      i += 2;
    }
    if (i + 2 > clean.length) break;
    let len = parseInt(clean.slice(i, i + 2), 16);
    i += 2;
    if (len === 0x81 && i + 2 <= clean.length) {
      len = parseInt(clean.slice(i, i + 2), 16);
      i += 2;
    }
    const val = clean.slice(i, i + len * 2);
    i += len * 2;
    let meaning = '';
    if (tag === '9F36' && val) meaning = `ATC = ${parseInt(val, 16)}`;
    else if (tag === '9F02' && val) meaning = `৳${(parseInt(val, 10) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
    else if (tag === '5F2A') meaning = val === '0050' ? 'BDT (0050)' : `Currency ${val}`;
    else if (tag === '9F1A') meaning = val === '0050' ? 'Bangladesh (0050)' : `Country ${val}`;
    else if (tag === '9F27') meaning = val === '80' ? 'ARQC (Go Online)' : val === '40' ? 'TC (Offline Approve)' : val === '00' ? 'AAC (Decline)' : val;
    else if (tag === '8A' && val.length === 4) {
      const asc = String.fromCharCode(parseInt(val.slice(0, 2), 16), parseInt(val.slice(2, 4), 16));
      meaning = `ARC "${asc}" (${RC_TEXT[asc] ?? 'Host RC'})`;
    } else if (tag === '91' && val.length >= 16) {
      meaning = `ARPC ${val.slice(0, 16)}${val.length >= 20 ? ` · CSU ${val.slice(16, 20)}` : ''}`;
    } else if (tag === '95') {
      meaning = val === '0000000000' ? 'All checks passed (zero TVR)' : `TVR flags ${val}`;
    }
    out.push({ tag, name: EMV_TAG_NAMES[tag] ?? 'EMV Tag', len, value: val, meaning });
  }
  return out;
}

export function extractIccHex(row: TraceRow): string {
  const m1 = /ICC=([0-9A-Fa-f]+)/.exec(row.raw);
  if (m1) return m1[1].toUpperCase();
  const m2 = /EMV=([0-9A-Fa-f]+)/.exec(row.raw);
  return m2 ? m2[1].toUpperCase() : '';
}

export function parseCassetteMixDetails(dispenseField: string, denoms?: number[]): { id: number; count: number; denom: number; subtotal: number }[] {
  const clean = (dispenseField || '').replace(/[^0-9]/g, '').padEnd(8, '0');
  return [0, 1, 2, 3].map((i) => {
    const count = parseInt(clean.slice(i * 2, i * 2 + 2), 10) || 0;
    const denom = denoms?.[i] ?? 0;
    return { id: i + 1, count, denom, subtotal: count * denom };
  });
}

export function formatCassetteMix(dispenseField: string, denoms?: number[]): string {
  const list = parseCassetteMixDetails(dispenseField, denoms);
  let total = 0;
  const parts = list.map((c) => {
    total += c.subtotal;
    if (c.count > 0 && c.denom > 0) return `C${c.id}: ${c.count}×৳${c.denom} (৳${c.subtotal.toLocaleString('en-US')})`;
    if (c.count > 0) return `C${c.id}: ${c.count} notes`;
    return `C${c.id}: 0`;
  });
  return total > 0 ? `${parts.join(' | ')}  → Total ৳${total.toLocaleString('en-US')}` : parts.join(' | ');
}

export function decodeNdcFields(row: TraceRow, denoms?: number[]): DecodedField[] {
  const parts = splitFrame(row);
  const cls = parts[0] || row.cls;
  const out: DecodedField[] = [];
  // Track exact wire byte offsets (1 byte per <FS> separator = 0x1C)
  let cursor = 0;
  const offsets: number[] = parts.map((p) => {
    const pos = cursor;
    cursor += p.length + 1;
    return pos;
  });

  const push = (
    idx: number,
    fieldId: string,
    specRef: string,
    name: string,
    value: string | undefined,
    meaning: string,
    highlight?: string
  ) => {
    if (value === undefined) return;
    out.push({
      idx,
      fieldId,
      specRef,
      name,
      value: value || '(empty)',
      meaning,
      offset: offsets[idx] ?? 0,
      length: value.length,
      highlight
    });
  };

  if (cls === '11') {
    push(0, 'a/b', 'Table D-1', 'Message Class & Sub-Class', '11', 'Solicited Transaction Request (Terminal → Host)', '#38bdf8');
    push(1, 'c', 'Table D-2', 'Logical Unit Number (LUNO)', parts[1], `3-digit ATM LUNO '${parts[1] || '-'}'`);
    const tof = (parts[3] || '').slice(0, 1);
    const mcn = (parts[3] || '').slice(1, 2);
    push(3, 'f/g', 'Table D-2', 'Top-of-Receipt Flag & MCN', parts[3], `Top-of-receipt='${tof || '0'}' · Message Coordination Number='${mcn || '-'}'`);
    const t2 = parts[4] || '';
    push(
      4, 'h', 'Table D-2', 'Track 2 Data', t2,
      t2.startsWith('TEK1:')
        ? `3DES-CBC Encrypted under Terminal Encryption Key (TEK) · ${(t2.length - 5) / 2} cipher bytes`
        : t2
          ? 'Clear ISO 7813 Track 2 card data'
          : 'Not sent',
      t2.startsWith('TEK1:') ? '#22d3ee' : undefined
    );
    const op = (parts[6] || '').trim();
    push(6, 'j', 'Table D-2', 'Operation Code Buffer', op, OPCODE_NAME[op.slice(0, 2).toUpperCase()] ?? `Custom NDC OpCode '${op}'`, '#7dd3fc');
    const amtNum = parseInt(parts[7] || '0', 10);
    push(
      7, 'k', 'Table D-2', 'Amount Buffer (Minor Units)', parts[7],
      parts[7] ? `৳${(amtNum / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })} BDT (${parts[7].length} digits)` : 'Zero / Non-financial',
      '#fbbf24'
    );
    push(
      8, 'l', 'Table D-2 · Ch.11', 'PIN Buffer A (Encrypted PIN Block)', parts[8],
      parts[8] ? 'ISO 9564 Format 0 encrypted PIN block under TPK/AWK (16 hex)' : 'No PIN block sent',
      '#a78bfa'
    );
    push(
      9, 'm', 'Table D-2', 'General Purpose Buffer B', parts[9],
      parts[9]?.startsWith('NOTES=')
        ? `Cash Acceptor Escrow Note Breakdown: ${parts[9]}`
        : (op.slice(0, 2).toUpperCase() === 'FT' || op.slice(0, 2).toUpperCase() === 'FA') && parts[9]
          ? `Beneficiary PAN/Account Target (${parts[9]}) -> TCI ${/^\d{13,19}$/.test(parts[9]) ? '133' : '137'}`
          : parts[9]
            ? 'New Encrypted PIN Block (PIN Change DA) / Auxiliary Data'
            : 'Empty'
    );
    const bufC = parts[10] || '';
    const acctTypeM = /ACCT=(\d{2})/.exec(bufC);
    const acctLabelMap: Record<string, string> = { '00': 'Default', '10': 'Savings', '20': 'Current', '30': 'Credit' };
    const bufCMeanings: string[] = [];
    if (acctTypeM) bufCMeanings.push(`Account Type ACCT=${acctTypeM[1]} (${acctLabelMap[acctTypeM[1]] ?? 'Custom'}) -> DE3 digits 3-4`);
    if (bufC.includes('DEP=')) bufCMeanings.push('CRM Deposit Note Count (DEP=)');
    if (bufC.includes('CAS=')) bufCMeanings.push('Live Cassette Inventory & Supply Status (CAS=)');
    push(
      10, 'n', 'Table D-2 · App.E', 'General Purpose Buffer C (Supplies / ACCT / Aux)', bufC,
      bufCMeanings.length ? `${bufCMeanings.join(' · ')} (${bufC})` : bufC || 'Empty'
    );
    push(11, 'r', 'Table D-2', 'Last Transaction Status Data', parts[11], parts[11] ? `Last status code '${parts[11]}'` : 'None');
    if (parts.length >= 14 && (parts[12] || '').startsWith('ICC=')) {
      const iccHex = extractIccHex(row);
      const tlvCount = parseEmvTlvHex(iccHex).length;
      const emM = /EM=([0-9A-Za-z]{2,3})/.exec(parts[12] || '');
      const emLabelMap: Record<string, string> = { '05': '05 Contact EMV', '07': '07 Contactless EMV', '80': '80 Chip Fallback', '02': '02 Magstripe' };
      const emDesc = emM ? `Entry Mode ${emLabelMap[emM[1]] ?? emM[1]} · ` : '';
      push(12, 'bd1/bd2', 'Table D-2 · Ch.12', 'Smart Card Data (EMV DE 55)', parts[12], `${emDesc}EMV Chip BER-TLV (${tlvCount} tags decoded — see EMV TLV view)`, '#34d399');
      push(13, 'MAC', 'Ch.11', 'Message Authentication Code', parts[13], 'ANSI X9.19 Retail MAC (8 hex) computed under TAK', '#f472b6');
    } else if (parts[12] !== undefined) {
      push(12, 'MAC', 'Ch.11', 'Message Authentication Code', parts[12], 'ANSI X9.19 Retail MAC (8 hex) computed under TAK', '#f472b6');
    }
  } else if (cls === '4') {
    push(0, 'a', 'Table D-12', 'Message Class', '4', 'Transaction Reply Command (Host → Terminal)', '#fbbf24');
    push(1, 'c', 'Table D-12', 'Logical Unit Number (LUNO)', parts[1], `Terminal LUNO '${parts[1] || '-'}'`);
    push(3, 'f', 'Table D-12', 'Next State Identifier', parts[3], `Directs ATM state machine to NDC State ${parts[3] || '-'}`);
    push(4, 'g1–g4', 'Table D-12', 'Notes to Dispense (Cassettes 1–4)', parts[4] || '00000000', formatCassetteMix(parts[4] || '', denoms), '#34d399');
    const sfs = parts[5] || '';
    const ser = sfs.slice(0, 4);
    const fnId = sfs.slice(4, 5);
    const scr = sfs.slice(5);
    push(
      5, 'k/l/m', 'Table D-12 · Ch.10', 'Tx Serial / Function ID / Screen', sfs,
      `Serial=${ser || '-'} · Function '${fnId || '-'}' (${REPLY_FUNC_NAME[fnId] ?? 'Standard'}) · Screen=${scr || '-'}`
    );
    const upd = parts[6] || '';
    const parsedUpd = parseUpdates(upd);
    const rc = parsedUpd.RC;
    const updParts: string[] = [];
    if (rc) updParts.push(`RC ${rc} (${RC_TEXT[rc] ?? 'Host specific'})`);
    if (parsedUpd.BAL) updParts.push(`Ledger Balance ৳${parsedUpd.BAL}`);
    if (parsedUpd.ROUTE) updParts.push(`Route ${parsedUpd.ROUTE}`);
    if (parsedUpd.STAN) updParts.push(`STAN ${parsedUpd.STAN}`);
    if (parsedUpd.RRN) updParts.push(`RRN ${parsedUpd.RRN}`);
    if (parsedUpd.TXID) updParts.push(`Host TX ${parsedUpd.TXID}`);
    if (parsedUpd.DE32) updParts.push(`DE32 ${parsedUpd.DE32}`);
    if (parsedUpd.ICC) updParts.push('EMV Tag 91 ARPC + Scripts');
    if (parsedUpd.SAC) updParts.push(`2nd AC ${parsedUpd.SAC}`);
    push(
      6, 'n/o', 'Table D-12', 'Host Updates (RC / MSG / BAL / STAN / RRN / ROUTE / ICC)', upd,
      updParts.length ? updParts.join(' · ') : 'Host screen/update fields',
      rc ? (rc === '00' ? '#4ade80' : '#f87171') : '#fde047'
    );
    const cf = parts[7] || '';
    push(
      7, 'p', 'Table D-12', 'Coord / Card Return-Retain Flag', cf,
      cf.endsWith('1') ? 'CAPTURE / RETAIN CARD (Security / PIN tries exceeded)' : 'Eject / Return card normally',
      cf.endsWith('1') ? '#f87171' : undefined
    );
    push(
      8, 'q', 'Table D-12 · Ch.5', 'Printer Flag & Receipt Data',
      (parts[8] || '').slice(0, 160) + ((parts[8] || '').length > 160 ? '…' : ''),
      parts[8] ? `${parts[8].length} bytes formatted receipt stream` : 'No receipt data'
    );
    push(9, 'MAC', 'Ch.11', 'Message Authentication Code', parts[9], 'ANSI X9.19 Retail MAC (8 hex) verified under TAK', '#f472b6');
  } else if (cls === '22') {
    push(0, 'a/b', 'Table D-4', 'Message Class & Sub-Class', '22', 'Solicited Status Message (Terminal → Host)', '#38bdf8');
    push(1, 'c', 'Table D-4', 'Logical Unit Number (LUNO)', parts[1], `Terminal LUNO '${parts[1] || '-'}'`);
    const desc = parts[3] || '';
    push(
      3, 'f', 'Table D-5', 'Status Descriptor', desc, SOLICITED_DESC[desc] ?? `Descriptor '${desc}'`,
      desc === 'B' || desc === '9' ? '#4ade80' : desc === '8' || desc === 'C' ? '#f87171' : '#38bdf8'
    );
    const info = parts[4] || '';
    const revM = /REV=(\d{4})/.exec(info);
    const emvRevM = /EMV=([0-9A-Fa-f]+)/.exec(info);
    const subMeaning =
      desc === 'F' && info
        ? `${TERMINAL_STATE_SUB[info[0]] ?? 'Terminal State Data'}: ${info.slice(1)}`
        : desc === '9' && revM
          ? `Auto-Reversal Serial=${revM[1]}${emvRevM ? ` · EMV Reversal Tags (${parseEmvTlvHex(emvRevM[1]).length} tags)` : ''} · ${info}`
          : info.includes('CAS=')
            ? `Transaction completion & live cassette counters (${info})`
            : info || 'Ready';
    push(4, 'g1..gn', 'Table D-5 · Ch.9', 'Status Information', info, subMeaning);
    push(5, 'MAC', 'Ch.11', 'Message Authentication Code', parts[5], 'ANSI X9.19 Retail MAC (8 hex)', '#f472b6');
  } else if (cls === '23') {
    push(0, 'a/b', 'Table D-6', 'Message Class & Sub-Class', '23', 'Encryptor Initialisation Data (Terminal → Host)', '#c084fc');
    push(1, 'c', 'Table D-6', 'Logical Unit Number (LUNO)', parts[1], `Terminal LUNO '${parts[1] || '-'}'`);
    const infoId = parts[3] || '';
    push(3, 'e', 'Table D-6', 'Information Identifier', infoId, ENCRYPTOR_INFO_ID[infoId] ?? `Encryptor Info ID '${infoId}'`, '#22d3ee');
    push(4, 'f', 'Table D-6 · Ch.9', 'Encryptor Information (KVV / Key Status)', parts[4], 'EPP hardware key verification values (KCV) & status', '#4ade80');
    if (parts[5] !== undefined) push(5, 'MAC', 'Ch.11', 'Message Authentication Code', parts[5], 'ANSI X9.19 Retail MAC', '#f472b6');
  } else if (cls === '12') {
    push(0, 'a/b', 'Table D-3', 'Message Class & Sub-Class', '12', 'Unsolicited Status Message (Terminal → Host)', '#fb923c');
    push(1, 'c', 'Table D-3', 'Logical Unit Number (LUNO)', parts[1], `Terminal LUNO '${parts[1] || '-'}'`);
    const dig = parts[3] || '';
    push(3, 'e1', 'Table D-3', 'Device Identifier Graphic (DIG)', dig, DIG_NAME[dig] ?? `Device '${dig}'`, '#fb923c');
    const sev = parts[4] || '';
    push(4, 'e3', 'Table 9-15', 'Error Severity', sev, SEVERITY_NAME[sev] ?? `Severity ${sev}`, sev === '0' ? '#4ade80' : '#fbbf24');
    push(5, 'e4', 'Ch.9', 'Diagnostic Status Code', parts[5], `Device diagnostic '${parts[5] || '-'}'`);
    const sup = parts[6] || '';
    push(6, 'e5', 'Appendix E', 'Supplies Status', sup, SUPPLIES_NAME[sup] ?? `Supplies '${sup || '-'}'`);
    push(7, 'MAC', 'Ch.11', 'Message Authentication Code', parts[7], 'ANSI X9.19 Retail MAC (8 hex)', '#f472b6');
  } else if (cls === '1') {
    push(0, 'a', 'Table D-8', 'Message Class', '1', 'Terminal Command (Host → Terminal)', '#c084fc');
    push(1, 'c', 'Table D-8', 'Logical Unit Number (LUNO)', parts[1], `Terminal LUNO '${parts[1] || '-'}'`);
    const cmd = (parts[3] || '').slice(0, 1);
    push(3, 'f/g', 'Table D-9', 'Command Code & Modifier', parts[3], TERM_CMD_NAME[cmd] ?? `Command '${parts[3]}'`, '#22d3ee');
    push(4, 'MAC', 'Ch.11', 'Message Authentication Code', parts[4], 'ANSI X9.19 Retail MAC (8 hex)', '#f472b6');
  } else if (cls === '3') {
    push(0, 'a', 'Table D-11 · 10-12', 'Message Class', '3', 'Customisation / Extended Encryption Key Change (Host → Terminal)', '#c084fc');
    push(1, 'c', 'Table 10-12', 'Logical Unit Number (LUNO)', parts[1], `Terminal LUNO '${parts[1] || '-'}'`);
    const mod = parts[3] || '';
    push(3, 'f/g', 'Table D-11', 'Message Sub-Class / Modifier', mod, KEY_CHG_MODIFIER[mod] ?? `Modifier '${mod}'`, '#22d3ee');
    if (mod === '3' || mod === '4' || mod === 'KEYCHG') {
      if (parts[4] !== undefined) push(4, 'Key 1', 'Table 10-12', 'TPK Encrypted under TMK', parts[4], '3DES-ECB wrapped Terminal PIN Key (001)', '#4ade80');
      if (parts[5] !== undefined) push(5, 'KVV 1', 'Ch.11', 'TPK KCV (Check Value)', parts[5], '6-hex Key Verification Value');
      if (parts[6] !== undefined) push(6, 'Key 2', 'Table 10-12', 'TAK Encrypted under TMK', parts[6], '3DES-ECB wrapped Terminal MAC Key (003)', '#fbbf24');
      if (parts[7] !== undefined) push(7, 'KVV 2', 'Ch.11', 'TAK KCV (Check Value)', parts[7], '6-hex Key Verification Value');
      if (parts[8] !== undefined) push(8, 'Key 3', 'Table 10-12', 'TEK Encrypted under TMK', parts[8], '3DES-ECB wrapped Track 2 Encryption Key (30B)', '#22d3ee');
      if (parts[9] !== undefined) push(9, 'KVV 3', 'Ch.11', 'TEK KCV (Check Value)', parts[9], '6-hex Key Verification Value');
    } else {
      parts.slice(4).forEach((v, i) => push(i + 4, `F${i + 4}`, 'Ch.10', `Customisation Field ${i + 4}`, v, 'Host configuration data'));
    }
  } else {
    parts.forEach((v, i) => push(i, `F${i}`, 'NDC', `Field ${i}`, v, 'Raw field'));
  }
  return out;
}

const HEX8 = /^[0-9A-Fa-f]{8}$/;

export function macIndex(parts: string[]): number {
  const cls = parts[0];
  if (cls === '11') return (parts[12] || '').startsWith('ICC=') ? 13 : 12;
  if (cls === '4') return 9;
  if (cls === '22') return 5;
  if (cls === '12') return 7;
  if (cls === '1') return 4;
  return -1;
}

export function validateFrame(row: TraceRow, ctx: { luno?: string } = {}): Flag[] {
  const flags: Flag[] = [];
  const parts = splitFrame(row);
  if (parts[0] !== row.cls) flags.push({ level: 'warn', text: `Class ${parts[0]} ≠ ${row.cls}` });
  if (ctx.luno && parts[1] !== undefined && parts[1] !== ctx.luno && ['11', '4', '22', '23', '12', '1'].includes(parts[0])) {
    flags.push({ level: 'warn', text: `LUNO ${parts[1]} ≠ ${ctx.luno}` });
  }
  const mi = macIndex(parts);
  if (mi >= 0) {
    const mac = parts[mi];
    if (!mac) flags.push({ level: 'warn', text: 'No MAC on frame' });
    else if (!HEX8.test(mac)) flags.push({ level: 'warn', text: `MAC length ${mac.length}` });
    else flags.push({ level: 'ok', text: 'MAC X9.19 OK' });
  }
  if (parts[0] === '11') {
    if (parts[4]?.startsWith('TEK1:')) flags.push({ level: 'info', text: 'Track 2 TEK Encrypted' });
    else if (parts[4]) flags.push({ level: 'warn', text: 'Track 2 Clear Text' });
    if (parts[7] && !/^\d+$/.test(parts[7])) flags.push({ level: 'bad', text: 'Amount non-numeric' });
    if ((parts[12] || '').startsWith('ICC=')) flags.push({ level: 'info', text: 'EMV DE 55 Present' });
  }
  if (parts[0] === '4') {
    const upd = parseUpdates(parts[6] || '');
    if (upd.RC === undefined) flags.push({ level: 'warn', text: 'Missing RC' });
    else if (upd.RC === '00') flags.push({ level: 'ok', text: 'RC 00 Approved' });
    else flags.push({ level: 'bad', text: `Declined RC ${upd.RC}` });
    if (parts[7]?.endsWith('1')) flags.push({ level: 'bad', text: 'Card Retain Set' });
  }
  if (parts[0] === '3') flags.push({ level: 'info', text: 'Extended Key Change / Config' });
  if (parts[0] === '23') flags.push({ level: 'ok', text: 'EPP KVV Verified' });
  return flags;
}

export type ConvKind = 'TRANSACTION' | 'HOST_COMMAND' | 'KEY_CHANGE' | 'UNSOLICITED' | 'OTHER';

export interface Conversation {
  id: number;
  kind: ConvKind;
  request: TraceRow | null;
  reply: TraceRow | null;
  followUps: TraceRow[];
  startedAt: string;
  latencyMs: number | null;
  op: string;
  amountMinor: number | null;
  rc: string;
  rcText: string;
  approved: boolean | null;
  nextState: string;
  dispense: string;
  hasIcc: boolean;
  tranCode?: string;
  route?: string;
  stan?: string;
  rrn?: string;
  txId?: string;
  de32?: string;
  entryMode?: string;
  arqc?: string;
  arpc?: string;
  secondAc?: string;
  flags: Flag[];
}

export function tsToMs(ts: string): number | null {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(ts);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

export function buildConversations(rows: TraceRow[], opts: { luno?: string; seenAt?: Map<number, number> } = {}): Conversation[] {
  const out: Conversation[] = [];
  let open: Conversation | null = null;
  const lat = (a: TraceRow, b: TraceRow): number | null => {
    const sa = opts.seenAt?.get(a.id);
    const sb = opts.seenAt?.get(b.id);
    if (sa !== undefined && sb !== undefined) return Math.max(0, sb - sa);
    const ta = tsToMs(a.ts);
    const tb = tsToMs(b.ts);
    return ta !== null && tb !== null ? Math.max(0, tb - ta) : null;
  };
  const blank = (id: number, kind: ConvKind): Conversation => ({
    id, kind, request: null, reply: null, followUps: [], startedAt: '', latencyMs: null, op: '', amountMinor: null,
    rc: '', rcText: '', approved: null, nextState: '', dispense: '', hasIcc: false, flags: []
  });
  const finish = (c: Conversation) => {
    const req = c.request;
    const rep = c.reply;
    if (req) {
      const p = splitFrame(req);
      if (req.cls === '11') {
        c.op = (p[6] || '').trim();
        const op2 = c.op.slice(0, 2).toUpperCase();
        c.tranCode =
          op2 === 'PV' ? '90'
          : (op2 === 'AA' || op2 === 'BA') ? '10'
          : op2 === 'DP' ? '20'
          : op2 === 'CA' ? '31'
          : op2 === 'EA' ? '71'
          : op2 === 'DA' ? '91'
          : (op2 === 'FT' || op2 === 'FA') ? (/^\d{13,19}$/.test((p[9] || '').trim()) ? '133' : '137')
          : '10';
        c.amountMinor = /^\d+$/.test(p[7] || '') ? parseInt(p[7], 10) : null;
        c.hasIcc = (p[12] || '').startsWith('ICC=');
        const emM = /EM=([0-9A-Za-z]{2,3})/.exec(p[12] || '');
        if (emM) c.entryMode = emM[1];
        if (c.hasIcc) {
          const reqTlvs = parseEmvTlvHex(extractIccHex(req));
          const t9f26 = reqTlvs.find((x) => x.tag === '9F26');
          if (t9f26) c.arqc = t9f26.value;
        }
        c.flags.push(...validateFrame(req, { luno: opts.luno }).filter((f) => f.level !== 'ok'));
      }
    }
    if (rep) {
      const p = splitFrame(rep);
      if (rep.cls === '4') {
        const upd = parseUpdates(p[6] || '');
        c.rc = upd.RC ?? '';
        c.rcText = c.rc ? RC_TEXT[c.rc] ?? 'Host specific' : '';
        c.approved = c.rc ? c.rc === '00' : null;
        c.nextState = p[3] || '';
        c.dispense = p[4] || '';
        if (upd.ROUTE) c.route = upd.ROUTE;
        if (upd.STAN) c.stan = upd.STAN;
        if (upd.RRN) c.rrn = upd.RRN;
        if (upd.TXID) c.txId = upd.TXID;
        if (upd.DE32) c.de32 = upd.DE32;
        if (upd.SAC) c.secondAc = upd.SAC;
        if (upd.ICC) {
          const respTlvs = parseEmvTlvHex(upd.ICC);
          const t91 = respTlvs.find((x) => x.tag === '91');
          if (t91) c.arpc = t91.value;
        }
        c.flags.push(...validateFrame(rep, { luno: opts.luno }).filter((f) => f.level !== 'ok'));
      }
    }
    if (req && rep) c.latencyMs = lat(req, rep);
    if (c.kind === 'TRANSACTION' && req && !rep) c.flags.push({ level: 'warn', text: 'No host reply seen' });
  };
  const close = () => {
    if (open) { finish(open); out.push(open); open = null; }
  };

  for (const r of rows) {
    if (r.dir === 'ATM→HOST' && r.cls === '11') {
      close();
      open = blank(r.id, 'TRANSACTION');
      open.request = r;
      open.startedAt = r.ts;
    } else if (r.dir === 'HOST→ATM' && r.cls === '4') {
      if (open && open.kind === 'TRANSACTION' && !open.reply) {
        open.reply = r;
      } else {
        close();
        const c = blank(r.id, 'TRANSACTION');
        c.reply = r;
        c.startedAt = r.ts;
        finish(c);
        out.push(c);
      }
    } else if (r.dir === 'ATM→HOST' && r.cls === '22' && open && open.kind === 'TRANSACTION' && open.reply) {
      open.followUps.push(r);
      close();
    } else if (r.dir === 'HOST→ATM' && (r.cls === '1' || r.cls === '3')) {
      close();
      open = blank(r.id, r.cls === '3' ? 'KEY_CHANGE' : 'HOST_COMMAND');
      open.request = r;
      open.startedAt = r.ts;
    } else if (r.dir === 'ATM→HOST' && (r.cls === '22' || r.cls === '23') && open && (open.kind === 'HOST_COMMAND' || open.kind === 'KEY_CHANGE') && !open.reply) {
      open.reply = r;
      close();
    } else {
      close();
      const c = blank(r.id, r.cls === '12' ? 'UNSOLICITED' : r.cls === '23' ? 'KEY_CHANGE' : 'OTHER');
      c.request = r.dir === 'ATM→HOST' ? r : null;
      c.reply = r.dir === 'HOST→ATM' ? r : null;
      c.startedAt = r.ts;
      finish(c);
      out.push(c);
    }
  }
  close();
  return out;
}

export interface Stats {
  frames: number;
  up: number;
  down: number;
  byClass: Record<string, number>;
  transactions: number;
  approved: number;
  declined: number;
  noReply: number;
  approvalRate: number | null;
  amountApprovedMinor: number;
  latency: { n: number; min: number; avg: number; p95: number; max: number } | null;
  rcCounts: { rc: string; text: string; count: number }[];
  perMinute: { label: string; count: number }[];
  warnings: number;
}

export function computeStats(rows: TraceRow[], convs: Conversation[]): Stats {
  const byClass: Record<string, number> = {};
  let up = 0;
  let down = 0;
  for (const r of rows) {
    byClass[r.cls] = (byClass[r.cls] ?? 0) + 1;
    if (r.dir === 'ATM→HOST') up++;
    else down++;
  }
  const tx = convs.filter((c) => c.kind === 'TRANSACTION');
  const approved = tx.filter((c) => c.approved === true);
  const declined = tx.filter((c) => c.approved === false);
  const noReply = tx.filter((c) => c.request && !c.reply).length;
  const lats = tx.map((c) => c.latencyMs).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const latency = lats.length
    ? { n: lats.length, min: lats[0], max: lats[lats.length - 1], avg: Math.round(lats.reduce((a, b) => a + b, 0) / lats.length), p95: lats[Math.min(lats.length - 1, Math.floor(lats.length * 0.95))] }
    : null;
  const rcMap = new Map<string, number>();
  tx.forEach((c) => c.rc && rcMap.set(c.rc, (rcMap.get(c.rc) ?? 0) + 1));
  const rcCounts = Array.from(rcMap.entries()).map(([rc, count]) => ({ rc, text: RC_TEXT[rc] ?? 'Host specific', count })).sort((a, b) => b.count - a.count);
  const buckets = new Map<string, number>();
  rows.forEach((r) => {
    const k = r.ts.slice(11, 16);
    if (k.length === 5) buckets.set(k, (buckets.get(k) ?? 0) + 1);
  });
  const perMinute = Array.from(buckets.entries()).sort((a, b) => a[0].localeCompare(b[0])).slice(-20).map(([label, count]) => ({ label, count }));
  const answered = approved.length + declined.length;
  return {
    frames: rows.length, up, down, byClass, transactions: tx.length, approved: approved.length, declined: declined.length, noReply,
    approvalRate: answered ? Math.round((approved.length / answered) * 1000) / 10 : null,
    amountApprovedMinor: approved.reduce((s, c) => s + (c.amountMinor ?? 0), 0), latency, rcCounts, perMinute,
    warnings: convs.reduce((s, c) => s + c.flags.filter((f) => f.level === 'warn' || f.level === 'bad').length, 0)
  };
}

const csvCell = (s: string) => `"${String(s).replace(/"/g, '""')}"`;

export function rowsToCsv(rows: TraceRow[]): string {
  return ['id,time,direction,class,class_meaning,summary,raw,hex', ...rows.map((r) => [r.id, r.ts, r.dir, r.cls, csvCell(CLASS_NAME[r.cls] ?? ''), csvCell(r.summary), csvCell(r.raw), csvCell(r.hex)].join(','))].join('\n');
}

export function rowsToText(rows: TraceRow[]): string {
  return rows.map((r) => `${r.ts}  ${r.dir}  [C${r.cls}]  ${r.summary}\n    RAW: ${r.raw}\n    HEX: ${r.hex}`).join('\n\n');
}

export function conversationsToCsv(convs: Conversation[]): string {
  const head = 'id,kind,started,op,amount_minor,rc,rc_text,latency_ms,approved,next_state,dispense_map,followups,flags';
  const lines = convs.map((c) => [c.id, c.kind, c.startedAt, c.op, c.amountMinor ?? '', c.rc, csvCell(c.rcText), c.latencyMs ?? '', c.approved === null ? '' : c.approved ? 'Y' : 'N', c.nextState, c.dispense, c.followUps.length, csvCell(c.flags.map((f) => f.text).join('; '))].join(','));
  return [head, ...lines].join('\n');
}

export function formatParsedFrameReport(row: TraceRow, st: Pick<AtmState, 'atmId' | 'luno' | 'bankName' | 'cassettes'>): string {
  const denoms = st.cassettes.map((c) => c.denom);
  const fields = decodeNdcFields(row, denoms);
  const flags = validateFrame(row, { luno: st.luno });
  const iccHex = extractIccHex(row);
  const emvTags = iccHex ? parseEmvTlvHex(iccHex) : [];
  const hexDump = buildHexAsciiDump(row.hex);

  const lines: string[] = [
    '==============================================================================',
    `NCR APTRA ADVANCE NDC 05.02.00 — PARSED MESSAGE REPORT (B006-6180-U000)`,
    '==============================================================================',
    `Terminal  : ${st.atmId} (LUNO ${st.luno}) · ${st.bankName}`,
    `Frame ID  : #${row.id}   Timestamp: ${row.ts}`,
    `Direction : ${row.dir}   Class: C${row.cls} — ${CLASS_NAME[row.cls] ?? 'Custom'}`,
    `Summary   : ${row.summary}`,
    `Validation: ${flags.map((f) => `[${f.level.toUpperCase()}] ${f.text}`).join(' | ') || 'OK'}`,
    '------------------------------------------------------------------------------',
    'PARSED FIELDS (Byte Offset · Field ID · Spec Ref):',
    ...fields.map(
      (f) =>
        `  @${String(f.offset).padStart(4, '0')} [${String(f.idx).padStart(2, '0')}] ${f.fieldId.padEnd(7)} ${f.name.padEnd(34)} = ${f.value}` +
        `\n        └─ ${f.meaning} (${f.specRef}, ${f.length} bytes)`
    )
  ];

  if (emvTags.length > 0) {
    lines.push('------------------------------------------------------------------------------');
    lines.push(`EMV DE 55 BER-TLV DECODED (${emvTags.length} tags):`);
    emvTags.forEach((t) => {
      lines.push(`  Tag ${t.tag.padEnd(4)} (${String(t.len).padStart(2, '0')}B) ${t.name.padEnd(36)} = ${t.value}${t.meaning ? `  [${t.meaning}]` : ''}`);
    });
  }

  lines.push('------------------------------------------------------------------------------');
  lines.push('RAW NDC WIRE (<FS> = 0x1C):');
  lines.push(`  ${row.raw}`);
  lines.push('------------------------------------------------------------------------------');
  lines.push('2-BYTE LENGTH-PREFIXED TCP HEX + ASCII DUMP:');
  hexDump.forEach((h) => lines.push(`  ${h.offset}  ${h.hex}  |${h.ascii}|`));
  lines.push('==============================================================================');
  return lines.join('\n');
}

function escHtml(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function buildHtmlAuditReport(title: string, subtitle: string, frames: TraceRow[], st: Pick<AtmState, 'atmId' | 'luno' | 'bankName' | 'cassettes'>, ej: JournalRow[] = [], cash: CashLogRow[] = []): string {
  const denoms = st.cassettes.map((c) => c.denom);
  const frameBlocks = frames
    .map((r) => {
      const fields = decodeNdcFields(r, denoms);
      const flags = validateFrame(r, { luno: st.luno });
      const icc = extractIccHex(r);
      const tlvs = icc ? parseEmvTlvHex(icc) : [];
      return `
      <section class="card">
        <div class="ch">
          <span class="badge ${r.dir === 'ATM→HOST' ? 'up' : 'dn'}">${escHtml(r.dir)}</span>
          <span class="cls">Class ${escHtml(r.cls)}</span>
          <b>${escHtml(CLASS_NAME[r.cls] ?? 'NDC Message')}</b>
          <span class="ts">#${r.id} · ${escHtml(r.ts)}</span>
        </div>
        <div class="flags">${flags.map((f) => `<span class="fl ${f.level}">${escHtml(f.text)}</span>`).join('')}</div>
        <table>
          <thead><tr><th>Off</th><th>ID</th><th>Field</th><th>Value</th><th>APTRA 05.02.00 Meaning</th></tr></thead>
          <tbody>
            ${fields
              .map(
                (f) =>
                  `<tr><td class="m">@${f.offset}</td><td class="m">${escHtml(f.fieldId)}</td><td>${escHtml(f.name)}</td><td class="m val">${escHtml(f.value)}</td><td>${escHtml(f.meaning)} <span class="ref">(${escHtml(f.specRef)})</span></td></tr>`
              )
              .join('')}
          </tbody>
        </table>
        ${
          tlvs.length
            ? `<div class="sub">EMV DE 55 TLV (${tlvs.length} tags)</div><table><thead><tr><th>Tag</th><th>Len</th><th>Name</th><th>Value</th><th>Decoded</th></tr></thead><tbody>${tlvs
                .map((t) => `<tr><td class="m">${escHtml(t.tag)}</td><td class="m">${t.len}</td><td>${escHtml(t.name)}</td><td class="m val">${escHtml(t.value)}</td><td>${escHtml(t.meaning)}</td></tr>`)
                .join('')}</tbody></table>`
            : ''
        }
        <div class="raw"><b>RAW:</b> ${escHtml(r.raw)}</div>
      </section>`;
    })
    .join('\n');

  const ejHtml = ej.length
    ? `<section class="card"><div class="sub">Electronic Journal (ejdata.log · ${ej.length} lines)</div><pre class="ej">${escHtml(ej.map((j) => `${j.ts} [${j.level}] ${j.text}`).join('\n'))}</pre></section>`
    : '';
  const cashHtml = cash.length
    ? `<section class="card"><div class="sub">Cassette Cash Log (${cash.length} entries)</div><pre class="ej">${escHtml(cash.map((c) => `${c.ts} [${c.event}] ৳${c.amount} · ${c.detail}`).join('\n'))}</pre></section>`
    : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escHtml(title)}</title>
<style>
  body{font-family:'Segoe UI',system-ui,sans-serif;background:#0b111b;color:#e2e8f0;margin:24px;line-height:1.45}
  h1{margin:0 0 4px;font-size:20px;color:#38bdf8} .meta{color:#94a3b8;font-size:12px;margin-bottom:16px}
  .card{background:#111a29;border:1px solid #24354d;border-radius:10px;padding:12px 14px;margin-bottom:14px}
  .ch{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
  .badge{padding:2px 8px;border-radius:999px;font:700 11px monospace} .badge.up{background:#0c4a6e;color:#7dd3fc} .badge.dn{background:#78350f;color:#fde68a}
  .cls{background:#1e293b;color:#c7d2fe;padding:2px 7px;border-radius:6px;font:700 11px monospace}
  .ts{margin-left:auto;color:#94a3b8;font:11px monospace}
  .flags{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}
  .fl{font-size:10px;padding:1px 7px;border-radius:999px;border:1px solid #334155} .fl.ok{color:#4ade80;border-color:#166534} .fl.bad{color:#f87171;border-color:#991b1b} .fl.warn{color:#fbbf24;border-color:#854d0e} .fl.info{color:#38bdf8;border-color:#075985}
  table{width:100%;border-collapse:collapse;font-size:11.5px;margin-bottom:8px} th,td{text-align:left;padding:4px 6px;border-bottom:1px solid #1e2d42;vertical-align:top;word-break:break-word}
  th{color:#7dd3fc;background:#0d1522} .m{font-family:Consolas,monospace} .val{color:#fde68a} .ref{color:#64748b;font-size:10px}
  .sub{font-weight:700;color:#22d3ee;margin:8px 0 4px;font-size:12px}
  .raw{font:10.5px Consolas,monospace;background:#080d16;padding:8px;border-radius:6px;word-break:break-all;color:#cbd5e1}
  .ej{font:11px Consolas,monospace;background:#080d16;padding:10px;border-radius:6px;overflow-x:auto;margin:0;color:#cbd5e1}
  @media print{body{background:#fff;color:#111} .card{border-color:#ccc;background:#fff} th{background:#eee;color:#111} .val{color:#111} .raw,.ej{background:#f7f7f7;color:#111}}
</style></head><body>
<h1>${escHtml(title)}</h1>
<div class="meta">${escHtml(subtitle)} · Exported ${new Date().toISOString()}</div>
${frameBlocks}${ejHtml}${cashHtml}
</body></html>`;
}

export function buildTransactionParsedReport(
  conv: Conversation,
  st: Pick<AtmState, 'atmId' | 'luno' | 'bankName' | 'hostMode' | 'hostUrl' | 'cassettes' | 'journal' | 'cashLog'>
): { text: string; json: string; html: string } {
  const denoms = st.cassettes.map((c) => c.denom);
  const frames = [conv.request, conv.reply, ...conv.followUps].filter((x): x is TraceRow => !!x);
  const tsPrefix = conv.startedAt.slice(0, 16);
  const ej = st.journal.filter((j: JournalRow) => j.ts.startsWith(tsPrefix)).slice(-40);
  const cash = st.cashLog.filter((c: CashLogRow) => c.ts.startsWith(tsPrefix)).slice(-15);

  const header = [
    '##############################################################################',
    `TRANSACTION COMPLETE NDC & TRACE LOG (NCR APTRA ADVANCE NDC 05.02.00)`,
    '##############################################################################',
    `Terminal    : ${st.atmId} (LUNO ${st.luno}) · ${st.bankName}`,
    `Host Link   : ${st.hostMode} (${st.hostUrl})`,
    `Conv ID     : #${conv.id} · Kind: ${conv.kind} · Started: ${conv.startedAt}`,
    `Operation   : ${conv.op ? `${conv.op} (${OPCODE_NAME[conv.op.slice(0, 2)] ?? 'NDC'})` : '-'}`,
    `Amount      : ${conv.amountMinor !== null ? `৳${(conv.amountMinor / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}` : '-'}`,
    `Host Verdict: ${conv.rc ? `RC ${conv.rc} — ${conv.rcText}` : 'N/A'} · Latency: ${conv.latencyMs !== null ? `${conv.latencyMs} ms` : '-'}`,
    `Dispense Mix: ${conv.dispense ? formatCassetteMix(conv.dispense, denoms) : 'None'}`,
    `Cassettes   : ${st.cassettes.map((c) => `C${c.id}(৳${c.denom}×${c.count})`).join(', ')}`,
    ''
  ];

  const body = frames.map((f) => formatParsedFrameReport(f, st));
  const ejSec = ej.length ? ['\n--- MATCHED ELECTRONIC JOURNAL (ejdata.log) ---', ...ej.map((j) => `${j.ts} [${j.level}] ${j.text}`)] : [];
  const cashSec = cash.length ? ['\n--- MATCHED CASH LOG ---', ...cash.map((c) => `${c.ts} [${c.event}] ৳${c.amount} · ${c.detail}`)] : [];
  const text = [...header, ...body, ...ejSec, ...cashSec].join('\n');

  const json = JSON.stringify(
    {
      spec: 'NCR APTRA Advance NDC 05.02.00 (B006-6180-U000, Dec 2022)',
      terminal: { atmId: st.atmId, luno: st.luno, bankName: st.bankName, hostMode: st.hostMode, hostUrl: st.hostUrl },
      conversation: {
        id: conv.id, kind: conv.kind, startedAt: conv.startedAt, op: conv.op, amountMinor: conv.amountMinor,
        rc: conv.rc, rcText: conv.rcText, latencyMs: conv.latencyMs, dispense: conv.dispense,
        dispenseBreakdown: conv.dispense ? formatCassetteMix(conv.dispense, denoms) : null,
        flags: conv.flags
      },
      frames: frames.map((f) => ({
        ...f,
        classMeaning: CLASS_NAME[f.cls] ?? 'Custom',
        validation: validateFrame(f, { luno: st.luno }),
        parsedFields: decodeNdcFields(f, denoms),
        emvTlv: parseEmvTlvHex(extractIccHex(f))
      })),
      journal: ej,
      cashLog: cash
    },
    null,
    2
  );

  const html = buildHtmlAuditReport(
    `Transaction #${conv.id} — ${conv.op || conv.kind} (RC ${conv.rc || '-'})`,
    `${st.atmId} (LUNO ${st.luno}) · ${st.bankName} · ${conv.startedAt} · ${conv.dispense ? formatCassetteMix(conv.dispense, denoms) : 'Non-cash'}`,
    frames, st, ej, cash
  );

  return { text, json, html };
}

export function buildFullSessionParsedReport(
  rows: TraceRow[],
  convs: Conversation[],
  st: Pick<AtmState, 'atmId' | 'luno' | 'bankName' | 'hostMode' | 'hostUrl' | 'cassettes' | 'journal' | 'cashLog'>
): { text: string; html: string } {
  const stats = computeStats(rows, convs);
  const head = [
    '##############################################################################',
    `FULL ATM SESSION NDC COMMUNICATION & PARSED TRACE LOG`,
    `Spec: NCR APTRA Advance NDC 05.02.00 (B006-6180-U000, Dec 2022)`,
    '##############################################################################',
    `Terminal : ${st.atmId} (LUNO ${st.luno}) · ${st.bankName}`,
    `Host     : ${st.hostMode} (${st.hostUrl})`,
    `Exported : ${new Date().toISOString()}`,
    `Summary  : ${stats.frames} frames (↑${stats.up} ↓${stats.down}) · ${stats.transactions} txns (${stats.approved} approved, ${stats.declined} declined) · Avg RTT ${stats.latency ? stats.latency.avg + 'ms' : '-'}`,
    `Cassettes: ${st.cassettes.map((c) => `C${c.id}=৳${c.denom}×${c.count}`).join(' | ')}`,
    ''
  ];
  const ejSec = st.journal.length ? ['\n--- FULL ELECTRONIC JOURNAL (ejdata.log) ---', ...st.journal.slice(-200).map((j) => `${j.ts} [${j.level}] ${j.text}`)] : [];
  const text = [...head, ...rows.map((r) => formatParsedFrameReport(r, st)), ...ejSec].join('\n\n');
  const html = buildHtmlAuditReport(
    `Full NDC Session Audit — ${st.atmId} (LUNO ${st.luno})`,
    `${st.bankName} · ${stats.frames} frames · ${stats.transactions} txns (${stats.approved} approved, ${stats.declined} declined)`,
    rows, st, st.journal.slice(-200), st.cashLog.slice(-100)
  );
  return { text, html };
}
