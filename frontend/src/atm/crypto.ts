import CryptoJS from 'crypto-js';

const HEX = CryptoJS.enc.Hex;
const OPTS = { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.NoPadding };

export function xorHex(a: string, b: string): string {
  const out: string[] = [];
  for (let i = 0; i < a.length; i += 2) {
    out.push(((parseInt(a.substr(i, 2), 16) ^ parseInt(b.substr(i, 2), 16)) & 0xff).toString(16).padStart(2, '0'));
  }
  return out.join('').toUpperCase();
}

/**
 * Enforces standard DES odd parity on every byte (matching Thales payShield 10K HSM & Baobab Host Key Ceremony).
 * When 3 odd-parity components are XORed, the raw XOR has even parity; this restores odd parity so the
 * combined TMK hex and KCV match the printed PIN mailer and Host database 100%!
 */
export function enforceDesOddParity(hexStr: string): string {
  const clean = hexStr.replace(/\s/g, '').toUpperCase();
  const out: string[] = [];
  for (let i = 0; i < clean.length; i += 2) {
    const byteVal = parseInt(clean.substr(i, 2), 16) & 0xfe;
    let ones = 0;
    for (let bit = 1; bit < 8; bit++) {
      if ((byteVal >> bit) & 1) ones++;
    }
    const parityBit = ones % 2 === 1 ? 0 : 1;
    out.push(((byteVal | parityBit) & 0xff).toString(16).padStart(2, '0'));
  }
  return out.join('').toUpperCase();
}

export function isHex(s: string, len?: number): boolean {
  return /^[0-9A-Fa-f]+$/.test(s) && (len === undefined || s.length === len);
}

export function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Array.from(a)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

/**
 * Triple-DES ECB, no padding.
 * Expands 32-hex (16-byte) double-length keys to 48-hex (24-byte K1 || K2 || K1)
 * so CryptoJS matches PyCryptodome & Thales HSM 100%.
 */
/** 3DES-CBC, IV = 0, ASCII text zero-padded to 8 bytes. Used to send Track 2 under the terminal TEK ('TEK1:<hex>'). */
export function tdesCbcEncryptText(keyHex: string, text: string): string {
  let hex = asciiToHex(text);
  while (hex.length % 16 !== 0) hex += '00';
  let prev = '0000000000000000';
  let out = '';
  for (let i = 0; i < hex.length; i += 16) {
    prev = tdesEcb(keyHex, xorHex(hex.substr(i, 16), prev));
    out += prev;
  }
  return out;
}

export function tdesEcb(keyHex: string, blockHex: string, decrypt = false): string {
  const cleanKey = keyHex.replace(/\s/g, '').toUpperCase();
  const expandedKey =
    cleanKey.length === 32
      ? cleanKey + cleanKey.slice(0, 16)
      : cleanKey.length === 16
      ? cleanKey + cleanKey + cleanKey
      : cleanKey;
  const key = HEX.parse(expandedKey);
  if (!decrypt) {
    return CryptoJS.TripleDES.encrypt(HEX.parse(blockHex), key, OPTS).ciphertext.toString(HEX).toUpperCase();
  }
  const params = CryptoJS.lib.CipherParams.create({ ciphertext: HEX.parse(blockHex) });
  return CryptoJS.TripleDES.decrypt(params, key, OPTS).toString(HEX).toUpperCase();
}

function desEcb(keyHex: string, blockHex: string, decrypt = false): string {
  const key = HEX.parse(keyHex);
  if (!decrypt) {
    return CryptoJS.DES.encrypt(HEX.parse(blockHex), key, OPTS).ciphertext.toString(HEX).toUpperCase();
  }
  const params = CryptoJS.lib.CipherParams.create({ ciphertext: HEX.parse(blockHex) });
  return CryptoJS.DES.decrypt(params, key, OPTS).toString(HEX).toUpperCase();
}

/** Key Check Value: encrypt 8 zero bytes, keep first 3 bytes (6 hex chars). */
export function kcv(keyHex: string): string {
  return tdesEcb(keyHex, '0000000000000000').slice(0, 6);
}

/** ISO 9564 format 0 (ANSI X9.8) clear PIN block. */
export function buildIso0(pin: string, pan: string): string {
  const pinField = `0${pin.length.toString(16).toUpperCase()}${pin}`.padEnd(16, 'F');
  const panField = `0000${pan.slice(-13, -1)}`;
  return xorHex(pinField, panField);
}

export function extractIso0(clearBlock: string, pan: string): string | null {
  const panField = `0000${pan.slice(-13, -1)}`;
  const pinField = xorHex(clearBlock, panField);
  if (pinField[0] !== '0') return null;
  const len = parseInt(pinField[1], 16);
  if (len < 4 || len > 12) return null;
  const pin = pinField.substr(2, len);
  return /^\d+$/.test(pin) ? pin : null;
}

export function encryptPin(pin: string, pan: string, tpk: string): string {
  return tdesEcb(tpk, buildIso0(pin, pan));
}

export function decryptPin(block: string, pan: string, tpk: string): string | null {
  if (!isHex(block, 16)) return null;
  return extractIso0(tdesEcb(tpk, block, true), pan);
}

function asciiToHex(s: string): string {
  return Array.from(s)
    .map((c) => (c.charCodeAt(0) & 0xff).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

/** ANSI X9.19 style retail MAC (DES-CBC with K1, final decrypt K2 / encrypt K1). Returns 8 hex chars. */
export function retailMac(takHex: string, message: string): string {
  const k1 = takHex.slice(0, 16);
  const k2 = takHex.length >= 32 ? takHex.slice(16, 32) : k1;
  let hex = asciiToHex(message);
  while (hex.length % 16 !== 0 || hex.length === 0) hex += '00';
  let block = '0000000000000000';
  for (let i = 0; i < hex.length; i += 16) {
    block = desEcb(k1, xorHex(block, hex.substr(i, 16)));
  }
  block = desEcb(k2, block, true);
  block = desEcb(k1, block);
  return block.slice(0, 8);
}
