/*
 * Receipt printer engine.
 *
 * The HOST decides the receipt layout. It sends the receipt as the printer-data lines of the NDC
 * Transaction Reply (field "printerFlag + lines separated by GS"). Each line may start with ONE tag group:
 *
 *   [FMT]  or [FMT:40]     first line only: the host layout is complete (no ATM header / footer);
 *                          optional number = printer columns (default 32)
 *   [C] [R] [L]            centre / right / left aligned text
 *   [B]  [D]               bold / double-size text; flags combine: [CB] [CBD] [RB]
 *   [KV]Label|Value        label on the left, value on the right  ([KVB] = bold)
 *   [RULE] [RULE:=] [RULE:*]   full-width rule using - (default), = or *
 *   [BAR]DATA              Code-39 barcode (A-Z 0-9 - . space $ / + %)
 *   [LOGO]                 bank logo block
 *   [FEED] [FEED:3]        blank lines
 *   [CUT]                  tear / cut mark
 *
 * Placeholders the ATM fills in (everything else the host fills itself):
 *   {DATE} {TIME} {ATM} {LUNO} {PAN} {BANK} {LOC} {CITY} {SER}
 *   {NOTES}     (own line) notes paid out, one line per denomination
 *   {DEPNOTES}  (own line) notes counted in a deposit, one line per denomination
 *   {NOTECOUNT} total number of notes
 *
 * A line with no tag is printed left aligned. If the host sends no [FMT] line the ATM adds its own
 * header (bank, ATM, date, card) and "THANK YOU" footer around the host lines.
 */

export type RAlign = 'L' | 'C' | 'R';

export interface RLine {
  kind: 'TEXT' | 'RULE' | 'KV' | 'BARCODE' | 'FEED' | 'CUT' | 'LOGO';
  text: string;
  right?: string;
  align: RAlign;
  bold: boolean;
  big: boolean;
  ch?: string;
  n?: number;
}

export interface ReceiptContext {
  bankName: string;
  atmId: string;
  luno: string;
  pan: string; // masked
  location: string;
  city: string;
  serial: string;
  date?: Date;
  dispensed?: { denom: number; count: number }[];
  deposited?: { denom: number; count: number }[];
}

export interface BuiltReceipt {
  rows: RLine[];
  plain: string[];
  hostFormatted: boolean;
  cols: number;
}

const p2 = (n: number) => String(n).padStart(2, '0');
const money = (n: number) => n.toLocaleString('en-US');

function wrapText(s: string, cols: number): string[] {
  if (s.length <= cols) return [s];
  const out: string[] = [];
  let cur = '';
  s.split(' ').forEach((w) => {
    if (w.length > cols) {
      if (cur) out.push(cur);
      for (let i = 0; i < w.length; i += cols) out.push(w.slice(i, i + cols));
      cur = '';
      return;
    }
    const t = cur ? `${cur} ${w}` : w;
    if (t.length > cols) {
      out.push(cur);
      cur = w;
    } else cur = t;
  });
  if (cur) out.push(cur);
  return out;
}

function fill(s: string, x: ReceiptContext): string {
  const d = x.date ?? new Date();
  const notes = (x.dispensed ?? x.deposited ?? []).reduce((a, n) => a + n.count, 0);
  return s
    .replace(/\{DATE\}/g, `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`)
    .replace(/\{TIME\}/g, `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`)
    .replace(/\{ATM\}/g, x.atmId)
    .replace(/\{LUNO\}/g, x.luno)
    .replace(/\{PAN\}/g, x.pan)
    .replace(/\{BANK\}/g, x.bankName)
    .replace(/\{LOC\}/g, x.location)
    .replace(/\{CITY\}/g, x.city)
    .replace(/\{SER\}/g, x.serial)
    .replace(/\{NOTECOUNT\}/g, String(notes));
}

function noteLines(list: { denom: number; count: number }[] | undefined): RLine[] {
  return (list ?? [])
    .filter((n) => n.count > 0)
    .map((n) => ({ kind: 'KV' as const, text: `${n.count} x ${money(n.denom)}`, right: money(n.count * n.denom), align: 'L' as const, bold: false, big: false }));
}

function parseOne(raw: string, cols: number, x: ReceiptContext): RLine[] {
  const m = /^\[([A-Z0-9:=*#\-+ ]*)\](.*)$/.exec(raw);
  const blank = (o: Partial<RLine>): RLine => ({ kind: 'TEXT', text: '', align: 'L', bold: false, big: false, ...o });
  if (!m) return wrapText(fill(raw, x), cols).map((t) => blank({ text: t }));
  const tag = m[1];
  const body = m[2];

  if (tag.startsWith('RULE')) return [blank({ kind: 'RULE', ch: tag.split(':')[1]?.[0] || '-' })];
  if (tag.startsWith('FEED')) return [blank({ kind: 'FEED', n: Math.min(10, parseInt(tag.split(':')[1] || '1', 10) || 1) })];
  if (tag === 'CUT') return [blank({ kind: 'CUT' })];
  if (tag === 'LOGO') return [blank({ kind: 'LOGO', text: x.bankName, align: 'C' })];
  if (tag === 'BAR') return [blank({ kind: 'BARCODE', text: fill(body, x).toUpperCase(), align: 'C' })];
  if (tag.startsWith('KV')) {
    const flags = tag.slice(2);
    const [l, ...r] = fill(body, x).split('|');
    return [blank({ kind: 'KV', text: l, right: r.join('|'), bold: flags.includes('B'), big: flags.includes('D') })];
  }
  if (/^[CRLBD]+$/.test(tag)) {
    const align: RAlign = tag.includes('C') ? 'C' : tag.includes('R') ? 'R' : 'L';
    const big = tag.includes('D');
    return wrapText(fill(body, x), big ? Math.floor(cols / 2) : cols).map((t) => blank({ text: t, align, bold: tag.includes('B'), big }));
  }
  return wrapText(fill(raw, x), cols).map((t) => blank({ text: t }));
}

export function plainOf(rows: RLine[], cols: number): string[] {
  const out: string[] = [];
  rows.forEach((r) => {
    if (r.kind === 'RULE') out.push((r.ch || '-').repeat(cols));
    else if (r.kind === 'FEED') for (let i = 0; i < (r.n ?? 1); i++) out.push('');
    else if (r.kind === 'CUT') out.push('- - - - - - - 8< - - - - - - -'.slice(0, cols));
    else if (r.kind === 'BARCODE') out.push(`|| ${r.text} ||`);
    else if (r.kind === 'KV') {
      const gap = Math.max(1, cols - r.text.length - (r.right ?? '').length);
      out.push(`${r.text}${' '.repeat(gap)}${r.right ?? ''}`);
    } else if (r.kind === 'LOGO') out.push(`[ ${r.text} ]`);
    else {
      const pad = r.align === 'C' ? Math.max(0, Math.floor((cols - r.text.length) / 2)) : r.align === 'R' ? Math.max(0, cols - r.text.length) : 0;
      out.push(' '.repeat(pad) + r.text);
    }
  });
  return out;
}

export function buildReceipt(hostLines: string[], x: ReceiptContext, defaultCols = 32): BuiltReceipt {
  let cols = defaultCols;
  let lines = hostLines.filter((l) => l !== undefined);
  let hostFormatted = false;
  const f = /^\[FMT(?::(\d{2}))?\]/.exec(lines[0] ?? '');
  if (f) {
    hostFormatted = true;
    if (f[1]) cols = Math.max(24, Math.min(48, parseInt(f[1], 10)));
    const rest = (lines[0] ?? '').replace(/^\[FMT(?::\d{2})?\]/, '');
    lines = rest ? [rest, ...lines.slice(1)] : lines.slice(1);
  }

  const rows: RLine[] = [];
  const t = (o: Partial<RLine>): RLine => ({ kind: 'TEXT', text: '', align: 'L', bold: false, big: false, ...o });

  if (!hostFormatted) {
    const d = x.date ?? new Date();
    rows.push(t({ kind: 'LOGO', text: x.bankName, align: 'C' }));
    rows.push(t({ text: x.bankName.slice(0, cols), align: 'C', bold: true }));
    rows.push(t({ text: `${x.location}, ${x.city}`.slice(0, cols), align: 'C' }));
    rows.push(t({ text: `ATM ${x.atmId}  LUNO ${x.luno}`, align: 'C' }));
    rows.push(t({ text: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}  ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`, align: 'C' }));
    if (x.pan) rows.push(t({ text: `CARD ${x.pan}`, align: 'C' }));
    rows.push(t({ kind: 'RULE', ch: '-' }));
  }

  lines.forEach((ln) => {
    const bare = ln.replace(/^\[[A-Z0-9:=*#\-+ ]*\]/, '').trim();
    if (bare === '{NOTES}') rows.push(...noteLines(x.dispensed));
    else if (bare === '{DEPNOTES}') rows.push(...noteLines(x.deposited));
    else rows.push(...parseOne(ln, cols, x));
  });

  if (!hostFormatted) {
    if (x.dispensed?.some((n) => n.count > 0) && !lines.some((l) => l.includes('{NOTES}'))) {
      rows.push(t({ kind: 'RULE', ch: '-' }));
      rows.push(t({ text: 'NOTES DISPENSED', bold: true }));
      rows.push(...noteLines(x.dispensed));
    }
    if (x.deposited?.some((n) => n.count > 0) && !lines.some((l) => l.includes('{DEPNOTES}'))) {
      rows.push(t({ kind: 'RULE', ch: '-' }));
      rows.push(t({ text: 'NOTES COUNTED', bold: true }));
      rows.push(...noteLines(x.deposited));
    }
    rows.push(t({ kind: 'RULE', ch: '-' }));
    rows.push(t({ text: 'THANK YOU', align: 'C', bold: true }));
    rows.push(t({ kind: 'FEED', n: 1 }));
  }

  return { rows, plain: plainOf(rows, cols), hostFormatted, cols };
}

// ---------------------------------------------------------------------------------- Code 39
const C39: Record<string, string> = {
  '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn', '4': 'nnnwwnnnw', '5': 'wnnwwnnnn',
  '6': 'nnwwwnnnn', '7': 'nnnwnnwnw', '8': 'wnnwnnwnn', '9': 'nnwwnnwnn', A: 'wnnnnwnnw', B: 'nnwnnwnnw',
  C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn', F: 'nnwnwwnnn', G: 'nnnnnwwnw', H: 'wnnnnwwnn',
  I: 'nnwnnwwnn', J: 'nnnnwwwnn', K: 'wnnnnnnww', L: 'nnwnnnnww', M: 'wnwnnnnwn', N: 'nnnnwnnww',
  O: 'wnnnwnnwn', P: 'nnwnwnnwn', Q: 'nnnnnnwww', R: 'wnnnnnwwn', S: 'nnwnnnwwn', T: 'nnnnwnwwn',
  U: 'wwnnnnnnw', V: 'nwwnnnnnw', W: 'wwwnnnnnn', X: 'nwnnwnnnw', Y: 'wwnnwnnnn', Z: 'nwwnwnnnn',
  '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '*': 'nwnnwnwnn', $: 'nwnwnwnnn', '/': 'nwnwnnnwn',
  '+': 'nwnnnwnwn', '%': 'nnnwnwnwn'
};

function barcode(c: CanvasRenderingContext2D, data: string, cx: number, y: number, maxW: number, h: number) {
  const text = `*${data.replace(/[^0-9A-Z\-. $/+%]/g, '')}*`;
  const nar = 2;
  const wide = 5;
  let total = 0;
  for (const ch of text) {
    const p = C39[ch];
    if (!p) continue;
    for (const e of p) total += e === 'w' ? wide : nar;
    total += nar;
  }
  const k = Math.min(1, maxW / Math.max(total, 1));
  let x = cx - (total * k) / 2;
  c.fillStyle = '#111827';
  for (const ch of text) {
    const p = C39[ch];
    if (!p) continue;
    for (let i = 0; i < p.length; i++) {
      const w = (p[i] === 'w' ? wide : nar) * k;
      if (i % 2 === 0) c.fillRect(x, y, w, h);
      x += w;
    }
    x += nar * k;
  }
}

// ---------------------------------------------------------------------------------- canvas
const CHAR_W = 12;
const PAD = 18;
const LINE_H = 25;
const MONO = '"Courier New","Consolas",monospace';

export interface RenderedReceipt {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

export function receiptHeight(rows: RLine[]): number {
  let h = 28;
  rows.forEach((r) => {
    if (r.kind === 'FEED') h += (r.n ?? 1) * LINE_H;
    else if (r.kind === 'RULE') h += 16;
    else if (r.kind === 'BARCODE') h += 78;
    else if (r.kind === 'LOGO') h += 54;
    else if (r.kind === 'CUT') h += 24;
    else h += r.big ? LINE_H * 1.8 : LINE_H;
  });
  return Math.ceil(h + 34);
}

export function renderReceipt(rows: RLine[], cols = 32, scale = 1): RenderedReceipt {
  const W = cols * CHAR_W + PAD * 2;
  const H = receiptHeight(rows);
  const cv = document.createElement('canvas');
  cv.width = Math.round(W * scale);
  cv.height = Math.round(H * scale);
  const c = cv.getContext('2d')!;
  c.scale(scale, scale);

  // thermal paper
  const g = c.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, '#efeadb');
  g.addColorStop(0.08, '#f8f5ea');
  g.addColorStop(0.92, '#f8f5ea');
  g.addColorStop(1, '#ebe6d6');
  c.fillStyle = g;
  c.fillRect(0, 0, W, H);

  const ink = '#1f2430';
  c.textBaseline = 'middle';
  let y = 22;

  rows.forEach((r) => {
    if (r.kind === 'FEED') {
      y += (r.n ?? 1) * LINE_H;
      return;
    }
    if (r.kind === 'RULE') {
      c.fillStyle = ink;
      c.font = `15px ${MONO}`;
      c.textAlign = 'left';
      c.globalAlpha = 0.75;
      c.fillText((r.ch || '-').repeat(cols), PAD, y + 8);
      c.globalAlpha = 1;
      y += 16;
      return;
    }
    if (r.kind === 'CUT') {
      c.strokeStyle = '#6b7280';
      c.setLineDash([6, 5]);
      c.beginPath();
      c.moveTo(PAD, y + 10);
      c.lineTo(W - PAD, y + 10);
      c.stroke();
      c.setLineDash([]);
      c.fillStyle = '#6b7280';
      c.font = `13px ${MONO}`;
      c.textAlign = 'left';
      c.fillText('✂', PAD + 2, y + 9);
      y += 24;
      return;
    }
    if (r.kind === 'LOGO') {
      c.fillStyle = ink;
      c.beginPath();
      c.arc(W / 2, y + 22, 20, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#f8f5ea';
      c.font = `bold 22px Arial, sans-serif`;
      c.textAlign = 'center';
      c.fillText((r.text.trim()[0] || 'B').toUpperCase(), W / 2, y + 23);
      y += 54;
      return;
    }
    if (r.kind === 'BARCODE') {
      barcode(c, r.text, W / 2, y + 4, W - PAD * 2, 46);
      c.fillStyle = ink;
      c.font = `13px ${MONO}`;
      c.textAlign = 'center';
      c.fillText(r.text, W / 2, y + 64);
      y += 78;
      return;
    }

    c.fillStyle = ink;
    const size = r.big ? 34 : 20;
    c.font = `${r.bold || r.big ? 'bold ' : ''}${size}px ${MONO}`;
    const lh = r.big ? LINE_H * 1.8 : LINE_H;
    const cy = y + lh / 2;
    if (r.kind === 'KV') {
      c.textAlign = 'left';
      c.fillText(r.text, PAD, cy);
      c.textAlign = 'right';
      c.fillText(r.right ?? '', W - PAD, cy);
    } else if (r.align === 'C') {
      c.textAlign = 'center';
      c.fillText(r.text, W / 2, cy);
    } else if (r.align === 'R') {
      c.textAlign = 'right';
      c.fillText(r.text, W - PAD, cy);
    } else {
      c.textAlign = 'left';
      c.fillText(r.text, PAD, cy);
    }
    y += lh;
  });

  // torn zig-zag edge
  c.fillStyle = '#0b1118';
  c.beginPath();
  c.moveTo(0, H);
  const step = 10;
  for (let x = 0; x <= W + step; x += step) {
    c.lineTo(x, H - ((x / step) % 2 === 0 ? 0 : 9));
  }
  c.lineTo(W, H);
  c.closePath();
  c.globalCompositeOperation = 'destination-out';
  c.fill();
  c.globalCompositeOperation = 'source-over';

  return { canvas: cv, width: W, height: H };
}
