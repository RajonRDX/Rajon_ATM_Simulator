// emvcore.ts - EMV CCD (Cryptogram Version 5, Triple DES) primitives for the ATM chip + kernel.
// Mirrors the host's emv_core.py bit for bit (cross-checked by the test-suite).
import { tdesEcb } from './crypto';

export const H = (s: string) => s.replace(/\s/g, '').toUpperCase();
export const hexBytes = (h: string): number[] => (H(h).match(/../g) ?? []).map((x) => parseInt(x, 16));
export const bytesHex = (b: number[]) => b.map((x) => (x & 0xff).toString(16).padStart(2, '0')).join('').toUpperCase();
export const xorHexStr = (a: string, c: string) => {
  const x = hexBytes(a), y = hexBytes(c);
  return bytesHex(x.map((v, i) => v ^ y[i]));
};
export function oddParity(keyHex: string): string {
  return bytesHex(
    hexBytes(keyHex).map((byte) => {
      const v = byte & 0xfe;
      let ones = 0;
      for (let i = 1; i < 8; i++) if ((v >> i) & 1) ones++;
      return v | (ones % 2 ? 0 : 1);
    })
  );
}
const des = (k8: string, block: string, decrypt = false) => tdesEcb(k8, block, decrypt); // 8-byte key -> K1K1K1 = single DES
export const kcv = (k: string) => tdesEcb(k, '0000000000000000').slice(0, 6);

function pad2(d: string): string {
  let x = d + '80';
  while (x.length % 16) x += '0';
  return x;
}
/** ISO 9797-1 MAC algorithm 3, padding method 2. */
export function retailMacHex(key: string, data: string): string {
  const k1 = key.slice(0, 16);
  const k2 = key.length >= 32 ? key.slice(16, 32) : k1;
  const d = pad2(H(data));
  let blk = '0000000000000000';
  for (let i = 0; i < d.length; i += 16) blk = des(k1, xorHexStr(blk, d.slice(i, i + 16)));
  blk = des(k2, blk, true);
  return des(k1, blk);
}

// ---------------------------------------------------------------- BER-TLV
export interface Tlv { tag: string; length: number; value: string; constructed: boolean }
export function parseTlv(input: string): Tlv[] {
  const h = H(input);
  const out: Tlv[] = [];
  let i = 0;
  while (i < h.length) {
    if (h.slice(i, i + 2) === '00' || h.slice(i, i + 2) === 'FF') { i += 2; continue; }
    let tag = h.slice(i, i + 2); i += 2;
    if ((parseInt(tag, 16) & 0x1f) === 0x1f) {
      for (;;) { const n = h.slice(i, i + 2); tag += n; i += 2; if (!(parseInt(n, 16) & 0x80)) break; }
    }
    let ln = parseInt(h.slice(i, i + 2), 16); i += 2;
    if (ln & 0x80) { const n = ln & 0x7f; ln = parseInt(h.slice(i, i + n * 2), 16); i += n * 2; }
    const value = h.slice(i, i + ln * 2);
    if (value.length < ln * 2) throw new Error(`TLV truncated at ${tag}`);
    i += ln * 2;
    out.push({ tag, length: ln, value, constructed: !!(parseInt(tag.slice(0, 2), 16) & 0x20) });
  }
  return out;
}
export const tlvMap = (h: string): Record<string, string> => Object.fromEntries(parseTlv(h).map((t) => [t.tag, t.value]));
export function tlv(tag: string, value: string): string {
  const n = value.length / 2;
  const ln = n < 128 ? n.toString(16).padStart(2, '0') : n < 256 ? '81' + n.toString(16).padStart(2, '0') : '82' + n.toString(16).padStart(4, '0');
  return (tag + ln + value).toUpperCase();
}
export const tlvList = (pairs: [string, string][]) => pairs.map(([t, v]) => tlv(t, v)).join('');
export function parseDol(input: string): [string, number][] {
  const h = H(input);
  const out: [string, number][] = [];
  let i = 0;
  while (i < h.length) {
    let tag = h.slice(i, i + 2); i += 2;
    if ((parseInt(tag, 16) & 0x1f) === 0x1f) { for (;;) { const n = h.slice(i, i + 2); tag += n; i += 2; if (!(parseInt(n, 16) & 0x80)) break; } }
    out.push([tag, parseInt(h.slice(i, i + 2), 16)]); i += 2;
  }
  return out;
}
export function buildDolData(dol: string, values: Record<string, string>): string {
  return parseDol(dol).map(([t, n]) => (values[t] ?? '').slice(0, n * 2).padEnd(n * 2, '0')).join('');
}
/** split data received for a DOL back into tag values (what the card does with CDOL data) */
export function splitDolData(dol: string, data: string): Record<string, string> {
  const out: Record<string, string> = {};
  let p = 0;
  parseDol(dol).forEach(([t, n]) => { out[t] = data.slice(p, p + n * 2); p += n * 2; });
  return out;
}

// ---------------------------------------------------------------- keys
export function deriveIccMasterKey(imk: string, pan: string, psn: string): string {
  const y = (pan + psn.padStart(2, '0')).slice(-16).padStart(16, '0');
  const zl = tdesEcb(imk, y);
  const zr = tdesEcb(imk, xorHexStr(y, 'FFFFFFFFFFFFFFFF'));
  return oddParity(zl + zr);
}
export function deriveSessionKey(mk: string, atc: string): string {
  const a = atc.padStart(4, '0');
  return tdesEcb(mk, a + 'F0' + '0000000000') + tdesEcb(mk, a + '0F' + '0000000000');
}

// ---------------------------------------------------------------- CCD cryptogram
export const AC_INPUT_TAGS = ['9F02', '9F03', '9F1A', '95', '5F2A', '9A', '9C', '9F37', '82', '9F36'];
export const AC_INPUT_LEN: Record<string, number> = { '9F02': 6, '9F03': 6, '9F1A': 2, '95': 5, '5F2A': 2, '9A': 3, '9C': 1, '9F37': 4, '82': 2, '9F36': 2 };
export const iadCvr = (iad: string) => iad.slice(6, 16);
export function acInputData(tags: Record<string, string>, cvr?: string): string {
  const parts = AC_INPUT_TAGS.map((t) => {
    const v = (tags[t] ?? '').toUpperCase();
    if (v.length !== AC_INPUT_LEN[t] * 2) throw new Error(`tag ${t} missing or wrong length for cryptogram input`);
    return v;
  });
  const c = cvr ?? iadCvr(tags['9F10'] ?? '');
  if (c.length !== 10) throw new Error('CVR must be 5 bytes');
  return parts.join('') + c;
}
export const applicationCryptogram = (sk: string, input: string) => retailMacHex(sk, input);
export const arpcMethod2 = (sk: string, arqc: string, csu: string, pad = '') => retailMacHex(sk, arqc + csu + pad).slice(0, 8);

// ---------------------------------------------------------------- CVR / CSU / IAD
export interface CvrFlags {
  ac2?: 'AAC' | 'TC' | 'NOT_REQ'; ac1?: 'AAC' | 'TC' | 'ARQC'; cda?: boolean; dda?: boolean; issuerAuthNotPerformed?: boolean; issuerAuthFailed?: boolean;
  pinTryNibble?: number; offlinePinPerformed?: boolean; offlinePinFailed?: boolean; pinTryExceeded?: boolean; lastOnlineNotCompleted?: boolean;
  scriptFailed?: boolean; goOnlineNextSet?: boolean; unableOnline?: boolean; scriptCount?: number; odaFailedPrev?: boolean;
}
export function encodeCvr(f: CvrFlags = {}): string {
  const ac2 = { AAC: 0x00, TC: 0x40, NOT_REQ: 0x80 }[f.ac2 ?? 'NOT_REQ'];
  const ac1 = { AAC: 0x00, TC: 0x10, ARQC: 0x20 }[f.ac1 ?? 'ARQC'];
  const b1 = ac2 | ac1 | (f.cda ? 8 : 0) | (f.dda ? 4 : 0) | (f.issuerAuthNotPerformed ? 2 : 0) | (f.issuerAuthFailed ? 1 : 0);
  const b2 = (((f.pinTryNibble ?? 3) & 0xf) << 4) | (f.offlinePinPerformed ? 8 : 0) | (f.offlinePinFailed ? 4 : 0) | (f.pinTryExceeded ? 2 : 0) | (f.lastOnlineNotCompleted ? 1 : 0);
  const b4 = (((f.scriptCount ?? 0) & 0xf) << 4) | (f.scriptFailed ? 8 : 0) | (f.odaFailedPrev ? 4 : 0) | (f.goOnlineNextSet ? 2 : 0) | (f.unableOnline ? 1 : 0);
  return bytesHex([b1, b2, 0, b4, 0]);
}
export function decodeCvr(cvr: string) {
  const [b1, b2, b3, b4] = hexBytes(cvr);
  return {
    secondGac: ['AAC', 'TC', 'Second GENERATE AC not requested', 'RFU'][b1 >> 6],
    firstGac: ['AAC', 'TC', 'ARQC', 'RFU'][(b1 >> 4) & 3],
    cdaPerformed: !!(b1 & 8), ddaPerformed: !!(b1 & 4), issuerAuthNotPerformed: !!(b1 & 2), issuerAuthFailed: !!(b1 & 1),
    pinTryCounter: b2 >> 4, offlinePinVerified: !!(b2 & 8), offlinePinFailed: !!(b2 & 4), pinTryLimitExceeded: !!(b2 & 2), lastOnlineNotCompleted: !!(b2 & 1),
    lowerOfflineCountExceeded: !!(b3 & 0x80), upperOfflineCountExceeded: !!(b3 & 0x40),
    scriptCommandsOk: b4 >> 4, scriptFailed: !!(b4 & 8), odaFailedPrevious: !!(b4 & 4), goOnlineNextSet: !!(b4 & 2), unableToGoOnline: !!(b4 & 1)
  };
}
export function buildIad(dki: string, cvr: string, counters = '0000000000000000', cci = 'A5', disc = ''): string {
  const iad = '0F' + cci + dki + cvr + counters + '0F' + disc.padEnd(30, '0').slice(0, 30);
  if (iad.length !== 64) throw new Error('IAD must be 32 bytes');
  return iad;
}
export function decodeIad(iad: string) {
  if (iad.length !== 64) return { valid: false as const, reason: `IAD length ${iad.length / 2} bytes, CCD requires 32` };
  return { valid: iad.slice(0, 2) === '0F' && iad.slice(32, 34) === '0F', cci: iad.slice(2, 4), dki: iad.slice(4, 6), cvr: iad.slice(6, 16), counters: iad.slice(16, 32), cvrDecoded: decodeCvr(iad.slice(6, 16)) };
}
export function decodeCsu(csu: string) {
  const [b1, b2] = hexBytes(csu);
  return {
    pinTryCounter: b1 & 0xf, issuerApproves: !!(b2 & 0x80), cardBlock: !!(b2 & 0x40), applicationBlock: !!(b2 & 0x20),
    updatePinTryCounter: !!(b2 & 0x10), setGoOnlineNext: !!(b2 & 8), byProxy: !!(b2 & 4)
  };
}

// ---------------------------------------------------------------- bit decoders (for the inspector UI)
type BitTable = Record<number, string[]>;
function bits(h: string, table: BitTable): string[] {
  const v = hexBytes(h);
  const out: string[] = [];
  Object.entries(table).forEach(([bi, names]) => names.forEach((n, bit) => { if (n && (v[+bi] ?? 0) & (0x80 >> bit)) out.push(n); }));
  return out;
}
export const TVR_TABLE: BitTable = {
  0: ['Offline data authentication was not performed', 'SDA failed', 'ICC data missing', 'Card appears on terminal exception file', 'DDA failed', 'CDA failed', 'SDA selected', 'XDA selected'],
  1: ['ICC and terminal have different application versions', 'Expired application', 'Application not yet effective', 'Requested service not allowed for card product', 'New card', '', '', ''],
  2: ['Cardholder verification was not successful', 'Unrecognised CVM', 'PIN Try Limit exceeded', 'PIN entry required and PIN pad not present or not working', 'PIN entry required, PIN pad present, but PIN was not entered', 'Online CVM captured', '', ''],
  3: ['Transaction exceeds floor limit', 'Lower consecutive offline limit exceeded', 'Upper consecutive offline limit exceeded', 'Transaction selected randomly for online processing', 'Merchant forced transaction online', '', '', ''],
  4: ['Default TDOL used', 'Issuer authentication failed', 'Script processing failed before final GENERATE AC', 'Script processing failed after final GENERATE AC', '', '', '', '']
};
export const TSI_TABLE: BitTable = { 0: ['Offline data authentication was performed', 'Cardholder verification was performed', 'Card risk management was performed', 'Issuer authentication was performed', 'Terminal risk management was performed', 'Script processing was performed', '', ''] };
export const AIP_TABLE: BitTable = { 0: ['', 'SDA supported', 'DDA supported', 'Cardholder verification is supported', 'Terminal risk management is to be performed', 'Issuer authentication is supported', 'On device cardholder verification is supported', 'CDA supported'] };
export const decodeTvr = (h: string) => bits(h, TVR_TABLE);
export const decodeTsi = (h: string) => bits(h, TSI_TABLE);
export const decodeAip = (h: string) => bits(h, AIP_TABLE);
export const decodeCid = (h: string) => ['AAC (declined)', 'TC (approved offline)', 'ARQC (go online)', 'RFU'][(parseInt(h, 16) >> 6) & 3];
export const CVM_CODES: Record<number, string> = { 0: 'Fail CVM processing', 1: 'Plaintext PIN by ICC', 2: 'Enciphered PIN verified online', 3: 'Plaintext PIN by ICC and signature', 4: 'Enciphered PIN by ICC', 5: 'Enciphered PIN by ICC and signature', 0x1e: 'Signature', 0x1f: 'No CVM required' };
export const CVM_COND: Record<number, string> = { 0: 'Always', 1: 'If unattended cash', 2: 'If not unattended cash/manual/cashback', 3: 'If terminal supports the CVM', 4: 'If manual cash', 5: 'If purchase with cashback' };
export function decodeCvmList(h: string) {
  const v = hexBytes(h);
  const rules: { raw: string; method: string; applyNextIfFails: boolean; condition: string }[] = [];
  for (let i = 8; i + 1 < v.length; i += 2) rules.push({ raw: bytesHex(v.slice(i, i + 2)), method: CVM_CODES[v[i] & 0x3f] ?? `code ${(v[i] & 0x3f).toString(16)}`, applyNextIfFails: !!(v[i] & 0x40), condition: CVM_COND[v[i + 1]] ?? `cond ${v[i + 1]}` });
  return { amountX: bytesHex(v.slice(0, 4)), amountY: bytesHex(v.slice(4, 8)), rules };
}
export const TAG_NAMES: Record<string, string> = {
  '4F': 'Application Identifier (AID)', '50': 'Application Label', '57': 'Track 2 Equivalent Data', '5A': 'Application PAN', '5F20': 'Cardholder Name',
  '5F24': 'Application Expiration Date', '5F25': 'Application Effective Date', '5F28': 'Issuer Country Code', '5F2A': 'Transaction Currency Code', '5F30': 'Service Code',
  '5F34': 'PAN Sequence Number', '82': 'Application Interchange Profile', '84': 'Dedicated File (DF) Name', '87': 'Application Priority Indicator', '8A': 'Authorisation Response Code',
  '8C': 'CDOL1', '8D': 'CDOL2', '8E': 'CVM List', '91': 'Issuer Authentication Data', '94': 'Application File Locator', '95': 'Terminal Verification Results', '9A': 'Transaction Date',
  '9B': 'Transaction Status Information', '9C': 'Transaction Type', '9F02': 'Amount, Authorised', '9F03': 'Amount, Other', '9F07': 'Application Usage Control',
  '9F08': 'Application Version Number (ICC)', '9F09': 'Application Version Number (Terminal)', '9F0D': 'IAC - Default', '9F0E': 'IAC - Denial', '9F0F': 'IAC - Online',
  '9F10': 'Issuer Application Data', '9F13': 'Last Online ATC Register', '9F17': 'PIN Try Counter', '9F1A': 'Terminal Country Code', '9F1E': 'IFD Serial Number',
  '9F26': 'Application Cryptogram', '9F27': 'Cryptogram Information Data', '9F33': 'Terminal Capabilities', '9F34': 'CVM Results', '9F35': 'Terminal Type',
  '9F36': 'Application Transaction Counter', '9F37': 'Unpredictable Number', '9F38': 'PDOL', '9F40': 'Additional Terminal Capabilities', '9F42': 'Application Currency Code',
  '77': 'Response Message Template Format 2', '70': 'Record Template', '6F': 'FCI Template', 'A5': 'FCI Proprietary Template', '61': 'Application Template', '9F12': 'Application Preferred Name', '9F11': 'Issuer Code Table Index'
};
