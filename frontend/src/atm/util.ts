// NDC control separators
export const FS = '\x1c';
export const GS = '\x1d';
export const RS = '\x1e';

export const pad2 = (n: number) => String(n).padStart(2, '0');

export function nowStamp(d = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(
    d.getMinutes()
  )}:${pad2(d.getSeconds())}`;
}

export const maskPan = (pan: string) =>
  pan.length < 10 ? pan : `${pan.slice(0, 6)}${'*'.repeat(pan.length - 10)}${pan.slice(-4)}`;

export const bdt = (n: number) => `BDT ${n.toLocaleString('en-US')}.00`;

export function readable(raw: string): string {
  return raw.split(FS).join('<FS>').split(GS).join('<GS>').split(RS).join('<RS>');
}

export function fromReadable(s: string): string {
  return s.split('<FS>').join(FS).split('<GS>').join(GS).split('<RS>').join(RS);
}

/** 2-byte big-endian length header + payload, as used on NDC TCP links. */
export function toFramedHex(raw: string): string {
  const bytes = Array.from(raw).map((c) => c.charCodeAt(0) & 0xff);
  const len = bytes.length;
  return [(len >> 8) & 0xff, len & 0xff, ...bytes]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- Bangladeshi taka helpers
const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

/** Western digits -> Bangla digits (1000 -> ১০০০). */
export const toBn = (n: number | string) => String(n).replace(/\d/g, (d) => BN_DIGITS[+d]);

/** "৳ 12,500" style amount without decimals. */
export const taka = (n: number) => `৳ ${n.toLocaleString('en-US')}`;

export function cardScheme(pan: string): string {
  if (/^4/.test(pan)) return 'VISA';
  if (/^(5[1-5]|2[2-7])/.test(pan)) return 'MASTERCARD';
  if (/^3[47]/.test(pan)) return 'AMEX';
  if (/^62/.test(pan)) return 'UNIONPAY';
  if (/^35/.test(pan)) return 'JCB';
  return 'DEBIT';
}

export function luhnOk(pan: string): boolean {
  if (!/^\d{12,19}$/.test(pan)) return false;
  let sum = 0;
  let dbl = false;
  for (let i = pan.length - 1; i >= 0; i--) {
    let d = pan.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** Card holder name as printed: "RAHMAN/TANVIR MR" -> "TANVIR RAHMAN". */
export function niceName(name: string): string {
  const [last, rest] = name.split('/');
  if (!rest) return name.trim();
  return `${rest.replace(/\b(MR|MRS|MS|DR)\b\.?/g, '').trim()} ${last.trim()}`.trim();
}
