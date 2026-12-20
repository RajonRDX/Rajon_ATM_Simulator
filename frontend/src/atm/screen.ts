import type { AtmState, FdkId } from './types';
import { fdkLabels } from './engine';
import { bdt, maskPan } from './util';
import { noteCanvas } from './notes';
import { cassetteStatusCode, countOfNotes, totalOfNotes } from './cash';

export const SCREEN_W = 800;
export const SCREEN_H = 600;
/** Canvas y of the 4 FDK rows (matches the 3D button positions). */
export const FDK_ROWS = [83, 228, 372, 517];
export const LEFT_KEYS: FdkId[] = ['F', 'G', 'H', 'I'];
export const RIGHT_KEYS: FdkId[] = ['A', 'B', 'C', 'D'];

type C = CanvasRenderingContext2D;
const MONO = '"Consolas","Courier New",monospace';
const SANS = '"Segoe UI","Nirmala UI","Noto Sans Bengali",Arial,sans-serif';

const CX = SCREEN_W / 2;
const GOLD = '#ffcf4a';
const MINT = '#34e8b0';
const SKY = '#7cc8ff';
const DIM = '#9db8d6';

// --------------------------------------------------------------------------- primitives
function rrect(c: C, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function text(c: C, s: string, x: number, y: number, size: number, color = '#fff', weight = 'bold', align: CanvasTextAlign = 'center') {
  c.font = `${weight} ${size}px ${SANS}`;
  c.fillStyle = color;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.fillText(s, x, y);
}

function mono(c: C, s: string, x: number, y: number, size: number, color = '#cfe8ff', align: CanvasTextAlign = 'center') {
  c.font = `${size}px ${MONO}`;
  c.fillStyle = color;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.fillText(s, x, y);
}

function wrap(c: C, s: string, maxW: number, maxLines = 3): string[] {
  const words = s.split(' ');
  const lines: string[] = [];
  let cur = '';
  words.forEach((w) => {
    const t = cur ? `${cur} ${w}` : w;
    if (c.measureText(t).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else cur = t;
  });
  if (cur) lines.push(cur);
  return lines.slice(0, maxLines);
}

function glass(c: C, x: number, y: number, w: number, h: number, r = 18, tint = 'rgba(255,255,255,0.07)', stroke = 'rgba(255,255,255,0.18)') {
  c.save();
  c.shadowColor = 'rgba(0,0,0,0.35)';
  c.shadowBlur = 18;
  c.shadowOffsetY = 6;
  c.fillStyle = tint;
  rrect(c, x, y, w, h, r);
  c.fill();
  c.restore();
  c.strokeStyle = stroke;
  c.lineWidth = 1.5;
  rrect(c, x, y, w, h, r);
  c.stroke();
  const g = c.createLinearGradient(0, y, 0, y + h * 0.5);
  g.addColorStop(0, 'rgba(255,255,255,0.10)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  rrect(c, x, y, w, h * 0.5, r);
  c.fill();
}

// [atm_ui_ndc_monitor] Vibrant aurora/sunset-inspired colorful LCD background
function background(c: C, t: number) {
  const g = c.createLinearGradient(0, 0, SCREEN_W, SCREEN_H);
  g.addColorStop(0, '#0b102d');
  g.addColorStop(0.45, '#172554');
  g.addColorStop(0.8, '#1e1b4b');
  g.addColorStop(1, '#092434');
  c.fillStyle = g;
  c.fillRect(0, 0, SCREEN_W, SCREEN_H);

  const glow = (x: number, y: number, r: number, col: string) => {
    const rg = c.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, col);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = rg;
    c.fillRect(0, 0, SCREEN_W, SCREEN_H);
  };
  glow(150 + Math.sin(t * 0.35) * 36, 125, 340, 'rgba(34,211,238,0.30)');
  glow(660 + Math.cos(t * 0.28) * 36, 480, 360, 'rgba(236,72,153,0.25)');
  glow(640 + Math.sin(t * 0.22) * 28, 120, 290, 'rgba(251,191,36,0.18)');
  glow(180 + Math.cos(t * 0.25) * 28, 520, 300, 'rgba(52,211,153,0.22)');

  c.fillStyle = 'rgba(255,255,255,0.055)';
  for (let x = 20; x < SCREEN_W; x += 28) for (let y = 70; y < SCREEN_H; y += 28) c.fillRect(x, y, 1.4, 1.4);
}

function header(c: C, s: AtmState) {
  c.fillStyle = 'rgba(2,10,24,0.62)';
  c.fillRect(0, 0, SCREEN_W, 48);
  const g = c.createLinearGradient(0, 0, SCREEN_W, 0);
  g.addColorStop(0, '#14b8a6');
  g.addColorStop(0.5, GOLD);
  g.addColorStop(1, '#6366f1');
  c.fillStyle = g;
  c.fillRect(0, 48, SCREEN_W, 2.5);

  c.fillStyle = GOLD;
  c.beginPath();
  c.arc(236, 24, 15, 0, Math.PI * 2);
  c.fill();
  text(c, (s.bankName || 'B').trim()[0]?.toUpperCase() ?? 'B', 236, 25, 18, '#0b2a4d');
  text(c, (s.bankName || 'BANK').toUpperCase().slice(0, 20), 260, 24, 19, '#ffffff', 'bold', 'left');

  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  text(c, `${hh}:${mm}`, 566, 24, 18, '#ffffff', 'bold', 'right');
  c.fillStyle = s.hostOnline ? MINT : '#f87171';
  c.beginPath();
  c.arc(590, 24, 5, 0, Math.PI * 2);
  c.fill();
}

// --------------------------------------------------------------------------- icons
type Icon = 'withdraw' | 'deposit' | 'balance' | 'pin' | 'statement' | 'bolt' | 'back' | 'cancel' | 'confirm' | 'again' | 'print' | 'exit';

function iconFor(label: string): Icon {
  const l = label.toUpperCase();
  if (l.includes('FAST')) return 'bolt';
  if (l.includes('WITHDRAW')) return 'withdraw';
  if (l.includes('DEPOSIT') && !l.includes('CANCEL') && !l.includes('CONFIRM')) return 'deposit';
  if (l.includes('BALANCE')) return 'balance';
  if (l.includes('PRINT')) return 'print';
  if (l.includes('PIN')) return 'pin';
  if (l.includes('MINI')) return 'statement';
  if (l.includes('ANOTHER')) return 'again';
  if (l.includes('CONFIRM') || l.includes('CONTINUE')) return 'confirm';
  if (l.includes('BACK')) return 'back';
  if (l.includes('CANCEL')) return 'cancel';
  return 'exit';
}

function tint(icon: Icon): { a: string; b: string } {
  if (icon === 'cancel' || icon === 'exit') return { a: '#7f1d1d', b: '#ef4444' };
  if (icon === 'confirm' || icon === 'print') return { a: '#14532d', b: '#22c55e' };
  if (icon === 'bolt') return { a: '#78350f', b: '#f59e0b' };
  if (icon === 'back' || icon === 'again') return { a: '#1e3a8a', b: '#60a5fa' };
  if (icon === 'deposit') return { a: '#134e4a', b: '#2dd4bf' };
  return { a: '#1e3a8a', b: '#38bdf8' };
}

function drawIcon(c: C, icon: Icon, x: number, y: number, r: number) {
  const col = tint(icon);
  const g = c.createLinearGradient(x - r, y - r, x + r, y + r);
  g.addColorStop(0, col.b);
  g.addColorStop(1, col.a);
  c.fillStyle = g;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = 'rgba(255,255,255,0.55)';
  c.lineWidth = 1.5;
  c.stroke();

  c.save();
  c.translate(x, y);
  const k = r / 20;
  c.scale(k, k);
  c.strokeStyle = '#fff';
  c.fillStyle = '#fff';
  c.lineWidth = 3.2;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.beginPath();
  switch (icon) {
    case 'withdraw':
      c.moveTo(0, -11);
      c.lineTo(0, 7);
      c.moveTo(-7, 0);
      c.lineTo(0, 8);
      c.lineTo(7, 0);
      c.moveTo(-10, 12);
      c.lineTo(10, 12);
      break;
    case 'deposit':
      c.moveTo(0, 9);
      c.lineTo(0, -8);
      c.moveTo(-7, -1);
      c.lineTo(0, -9);
      c.lineTo(7, -1);
      c.moveTo(-10, 12);
      c.lineTo(10, 12);
      break;
    case 'balance':
      c.font = `bold 22px ${SANS}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText('৳', 0, 1);
      c.restore();
      return;
    case 'pin':
      c.rect(-8, -2, 16, 12);
      c.moveTo(-5, -2);
      c.arc(0, -3, 5, Math.PI, 0);
      break;
    case 'statement':
      c.moveTo(-9, -8);
      c.lineTo(9, -8);
      c.moveTo(-9, 0);
      c.lineTo(9, 0);
      c.moveTo(-9, 8);
      c.lineTo(3, 8);
      break;
    case 'bolt':
      c.moveTo(3, -12);
      c.lineTo(-7, 2);
      c.lineTo(0, 2);
      c.lineTo(-3, 12);
      c.lineTo(8, -3);
      c.lineTo(1, -3);
      c.closePath();
      c.fill();
      break;
    case 'back':
      c.moveTo(10, 0);
      c.lineTo(-8, 0);
      c.moveTo(-1, -8);
      c.lineTo(-9, 0);
      c.lineTo(-1, 8);
      break;
    case 'cancel':
    case 'exit':
      c.moveTo(-8, -8);
      c.lineTo(8, 8);
      c.moveTo(8, -8);
      c.lineTo(-8, 8);
      break;
    case 'confirm':
      c.moveTo(-9, 1);
      c.lineTo(-3, 8);
      c.lineTo(10, -8);
      break;
    case 'again':
      c.arc(0, 0, 9, -0.5, Math.PI * 1.35);
      c.moveTo(7, -9);
      c.lineTo(8, -2);
      c.lineTo(1, -4);
      break;
    case 'print':
      c.rect(-9, -2, 18, 10);
      c.moveTo(-5, -2);
      c.lineTo(-5, -10);
      c.lineTo(5, -10);
      c.lineTo(5, -2);
      break;
  }
  c.stroke();
  c.restore();
}

// --------------------------------------------------------------------------- FDK labels
function labels(c: C, s: AtmState) {
  const l = fdkLabels(s);
  const draw = (keys: FdkId[], left: boolean) => {
    keys.forEach((k, i) => {
      const lab = l[k];
      if (!lab) return;
      const y = FDK_ROWS[i];
      const ic = iconFor(lab);
      const col = tint(ic);
      c.font = `bold 17px ${SANS}`;
      const lines = wrap(c, lab, 118, 2);
      const tw = Math.max(...lines.map((t) => c.measureText(t).width));
      const w = Math.min(196, Math.max(120, tw + 78));
      const h = 58;
      const x = left ? 6 : SCREEN_W - 6 - w;

      c.save();
      c.shadowColor = 'rgba(0,0,0,0.45)';
      c.shadowBlur = 12;
      const g = c.createLinearGradient(x, y - h / 2, x + w, y + h / 2);
      g.addColorStop(0, 'rgba(14,32,62,0.92)');
      g.addColorStop(1, 'rgba(10,22,44,0.92)');
      c.fillStyle = g;
      rrect(c, x, y - h / 2, w, h, 16);
      c.fill();
      c.restore();
      c.strokeStyle = `${col.b}aa`;
      c.lineWidth = 2;
      rrect(c, x, y - h / 2, w, h, 16);
      c.stroke();

      c.fillStyle = col.b;
      if (left) rrect(c, x, y - 14, 5, 28, 2);
      else rrect(c, x + w - 5, y - 14, 5, 28, 2);
      c.fill();

      const ix = left ? x + 32 : x + w - 32;
      drawIcon(c, ic, ix, y, 18);
      c.fillStyle = '#fff';
      c.font = `bold 17px ${SANS}`;
      c.textBaseline = 'middle';
      c.textAlign = left ? 'left' : 'right';
      const tx = left ? x + 58 : x + w - 58;
      lines.forEach((t, j) => c.fillText(t, tx, y + (j - (lines.length - 1) / 2) * 20));
    });
  };
  draw(LEFT_KEYS, true);
  draw(RIGHT_KEYS, false);
}

function banner(c: C, s: AtmState, y = 520) {
  if (!s.banner) return;
  c.font = `bold 18px ${SANS}`;
  const w = Math.min(420, c.measureText(s.banner).width + 48);
  c.save();
  c.shadowColor = 'rgba(239,68,68,0.55)';
  c.shadowBlur = 16;
  c.fillStyle = 'rgba(185,28,28,0.95)';
  rrect(c, CX - w / 2, y - 22, w, 44, 22);
  c.fill();
  c.restore();
  text(c, s.banner, CX, y, 18, '#fff');
}

// --------------------------------------------------------------------------- illustrations
function cardIcon(c: C, x: number, y: number, s: number, tilt = 0, t = 0) {
  c.save();
  c.translate(x, y);
  c.rotate(tilt);
  c.scale(s, s);
  c.shadowColor = 'rgba(0,0,0,0.4)';
  c.shadowBlur = 18;
  const g = c.createLinearGradient(-62, -40, 62, 40);
  g.addColorStop(0, '#14b8a6');
  g.addColorStop(1, '#4f46e5');
  c.fillStyle = g;
  rrect(c, -62, -40, 124, 80, 10);
  c.fill();
  c.shadowBlur = 0;
  c.strokeStyle = 'rgba(255,255,255,0.6)';
  c.lineWidth = 2;
  c.stroke();
  c.fillStyle = '#f5d76e';
  rrect(c, -46, -16, 26, 20, 4);
  c.fill();
  c.fillStyle = 'rgba(255,255,255,0.85)';
  c.fillRect(-46, 18, 74, 5);
  c.fillRect(-46, 27, 42, 4);
  c.save();
  rrect(c, -62, -40, 124, 80, 10);
  c.clip();
  const sx = ((t * 60) % 260) - 130;
  const sh = c.createLinearGradient(sx - 30, 0, sx + 30, 0);
  sh.addColorStop(0, 'rgba(255,255,255,0)');
  sh.addColorStop(0.5, 'rgba(255,255,255,0.35)');
  sh.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = sh;
  c.fillRect(-70, -45, 140, 90);
  c.restore();
  c.restore();
}

function noteFan(c: C, x: number, y: number, denoms: number[], w: number, t: number) {
  const h = w * (176 / 384);
  const n = denoms.length;
  denoms.forEach((d, i) => {
    c.save();
    c.translate(x + (i - (n - 1) / 2) * w * 0.32, y + Math.sin(t * 1.6 + i) * 3);
    c.rotate((i - (n - 1) / 2) * 0.16);
    c.shadowColor = 'rgba(0,0,0,0.45)';
    c.shadowBlur = 14;
    c.drawImage(noteCanvas(d), -w / 2, -h / 2, w, h);
    c.restore();
  });
}

function receiptIcon(c: C, x: number, y: number, s: number) {
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  c.shadowColor = 'rgba(0,0,0,0.4)';
  c.shadowBlur = 14;
  c.fillStyle = '#f4f1e8';
  c.beginPath();
  c.moveTo(-34, -48);
  c.lineTo(34, -48);
  c.lineTo(34, 48);
  for (let i = 0; i < 7; i++) c.lineTo(34 - (i + 0.5) * 9.7, i % 2 === 0 ? 40 : 48);
  c.lineTo(-34, 48);
  c.closePath();
  c.fill();
  c.shadowBlur = 0;
  c.fillStyle = '#6b7280';
  for (let i = 0; i < 6; i++) c.fillRect(-24, -34 + i * 11, i % 2 ? 36 : 48, 4);
  c.restore();
}

function lockIcon(c: C, x: number, y: number, s: number) {
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  c.strokeStyle = GOLD;
  c.lineWidth = 9;
  c.beginPath();
  c.arc(0, -14, 22, Math.PI, 0);
  c.lineTo(22, -2);
  c.moveTo(-22, -14);
  c.lineTo(-22, -2);
  c.stroke();
  c.fillStyle = GOLD;
  rrect(c, -34, -6, 68, 52, 8);
  c.fill();
  c.fillStyle = '#0b2a4d';
  c.beginPath();
  c.arc(0, 14, 7, 0, Math.PI * 2);
  c.fill();
  c.fillRect(-3, 16, 6, 16);
  c.restore();
}

function shieldIcon(c: C, x: number, y: number, s: number) {
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  const g = c.createLinearGradient(0, -50, 0, 54);
  g.addColorStop(0, '#34d399');
  g.addColorStop(1, '#059669');
  c.fillStyle = g;
  c.beginPath();
  c.moveTo(0, -50);
  c.lineTo(40, -34);
  c.lineTo(36, 14);
  c.quadraticCurveTo(30, 40, 0, 54);
  c.quadraticCurveTo(-30, 40, -36, 14);
  c.lineTo(-40, -34);
  c.closePath();
  c.fill();
  c.strokeStyle = '#fff';
  c.lineWidth = 8;
  c.lineCap = 'round';
  c.beginPath();
  c.moveTo(-16, 2);
  c.lineTo(-4, 16);
  c.lineTo(18, -12);
  c.stroke();
  c.restore();
}

function spinner(c: C, x: number, y: number, r: number, t: number) {
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + t * 6;
    c.strokeStyle = `rgba(52,232,176,${0.12 + 0.88 * (i / 12)})`;
    c.lineWidth = Math.max(3, r / 7);
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(x + Math.cos(a) * r * 0.6, y + Math.sin(a) * r * 0.6);
    c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    c.stroke();
  }
}

function bigArrow(c: C, x: number, y: number, angle: number, t: number, color = GOLD) {
  const bob = Math.sin(t * 6) * 8;
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.translate(bob, 0);
  c.shadowColor = 'rgba(255,207,74,0.7)';
  c.shadowBlur = 16;
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(34, 0);
  c.lineTo(0, -28);
  c.lineTo(0, -11);
  c.lineTo(-34, -11);
  c.lineTo(-34, 11);
  c.lineTo(0, 11);
  c.lineTo(0, 28);
  c.closePath();
  c.fill();
  c.restore();
}

function checkIcon(c: C, x: number, y: number, ok: boolean) {
  c.save();
  c.shadowColor = ok ? 'rgba(34,197,94,0.7)' : 'rgba(239,68,68,0.7)';
  c.shadowBlur = 24;
  c.fillStyle = ok ? '#22c55e' : '#ef4444';
  c.beginPath();
  c.arc(x, y, 42, 0, Math.PI * 2);
  c.fill();
  c.restore();
  c.strokeStyle = '#fff';
  c.lineWidth = 9;
  c.lineCap = 'round';
  c.beginPath();
  if (ok) {
    c.moveTo(x - 20, y + 2);
    c.lineTo(x - 5, y + 18);
    c.lineTo(x + 22, y - 16);
  } else {
    c.moveTo(x - 17, y - 17);
    c.lineTo(x + 17, y + 17);
    c.moveTo(x + 17, y - 17);
    c.lineTo(x - 17, y + 17);
  }
  c.stroke();
}

function warnIcon(c: C, x: number, y: number) {
  c.fillStyle = '#f59e0b';
  c.beginPath();
  c.moveTo(x, y - 46);
  c.lineTo(x + 48, y + 38);
  c.lineTo(x - 48, y + 38);
  c.closePath();
  c.fill();
  c.fillStyle = '#1f2937';
  c.font = `bold 52px ${SANS}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText('!', x, y + 10);
}

function wrench(c: C, x: number, y: number, t: number) {
  c.save();
  c.translate(x, y);
  c.rotate(Math.sin(t * 2) * 0.15);
  c.strokeStyle = GOLD;
  c.lineWidth = 12;
  c.lineCap = 'round';
  c.beginPath();
  c.moveTo(-30, 34);
  c.lineTo(18, -14);
  c.stroke();
  c.beginPath();
  c.arc(26, -22, 20, 0, Math.PI * 2);
  c.stroke();
  c.restore();
}

function dots(c: C, n: number, y: number, min = 4, max = 12) {
  const total = Math.max(min, Math.min(max, Math.max(n, min)));
  const gap = 46;
  const x0 = CX - ((total - 1) * gap) / 2;
  for (let i = 0; i < total; i++) {
    const x = x0 + i * gap;
    c.beginPath();
    c.arc(x, y, 14, 0, Math.PI * 2);
    if (i < n) {
      c.save();
      c.shadowColor = MINT;
      c.shadowBlur = 14;
      c.fillStyle = MINT;
      c.fill();
      c.restore();
    } else {
      c.strokeStyle = 'rgba(255,255,255,0.4)';
      c.lineWidth = 3;
      c.stroke();
    }
  }
}

function chip(c: C, label: string, x: number, y: number, color: string, fg = '#fff', size = 14) {
  c.font = `bold ${size}px ${SANS}`;
  const w = c.measureText(label).width + 22;
  c.fillStyle = color;
  rrect(c, x - w / 2, y - 14, w, 28, 14);
  c.fill();
  text(c, label, x, y + 1, size, fg);
}

function firstName(full: string): string {
  const after = full.includes('/') ? full.split('/')[1] : full;
  const w = after.trim().split(/\s+/)[0] || 'CUSTOMER';
  return w.charAt(0) + w.slice(1).toLowerCase();
}

/** Denominations the cassettes can pay out right now. */
function availableDenoms(s: AtmState): number[] {
  const set = new Set<number>();
  s.cassettes.forEach((c) => {
    const st = cassetteStatusCode(c);
    if (c.count > 0 && st !== '4' && st !== '5') set.add(c.denom);
  });
  return Array.from(set).sort((a, b) => b - a);
}

/** Rows of "[note] x n  subtotal" used by deposit / dispense screens. */
function noteRows(c: C, rows: { denom: number; count: number }[], x: number, y: number, w: number, rowH: number, shown?: (n: number) => number) {
  rows.forEach((r, i) => {
    const yy = y + i * rowH;
    const nh = rowH - 6;
    const nw = nh * (384 / 176);
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.4)';
    c.shadowBlur = 6;
    c.drawImage(noteCanvas(r.denom), x, yy, nw, nh);
    c.restore();
    const n = shown ? shown(r.count) : r.count;
    text(c, `× ${n}`, x + nw + 16, yy + nh / 2, 24, '#ffffff', 'bold', 'left');
    text(c, bdt(r.denom * n), x + w, yy + nh / 2, 22, GOLD, 'bold', 'right');
  });
}

function cashHint(c: C, t: number) {
  noteFan(c, CX, 290 + Math.sin(t * 3) * 6, [500, 100], 150, t);
  text(c, 'NO NOTES YET', CX, 372, 18, DIM);
}


// [atm_ui_ndc_monitor_v2] Rich colorful poster backdrops & 6-slide ATM LCD attract screens
function drawSlidePosterBg(c: C, slide: number, t: number) {
  const palettes: [string, string, string, string][] = [
    ['#071a33', '#0f3d5e', '#115e59', 'rgba(251,191,36,0.24)'],   // 0: Emerald-Gold Welcome
    ['#130d38', '#312e81', '#0f4c5c', 'rgba(52,211,153,0.26)'],   // 1: CRM Cash Deposit
    ['#09142c', '#1e3a8a', '#4c1d95', 'rgba(56,189,248,0.28)'],   // 2: EMV 4.4 Chip Security
    ['#1a0f3c', '#701a75', '#c2410c', 'rgba(251,191,36,0.30)'],   // 3: Twilight Skyline 24/7
    ['#1f0c24', '#7f1d1d', '#78350f', 'rgba(251,146,60,0.24)'],   // 4: PIN Protection
    ['#06202b', '#0f4c75', '#1b262c', 'rgba(168,85,247,0.24)']    // 5: All Services Showcase
  ];
  const [c0, c1, c2, orb] = palettes[slide % palettes.length];
  const g = c.createLinearGradient(0, 50, SCREEN_W, SCREEN_H);
  g.addColorStop(0, c0);
  g.addColorStop(0.55, c1);
  g.addColorStop(1, c2);
  c.fillStyle = g;
  c.fillRect(0, 50, SCREEN_W, SCREEN_H - 50);

  const glow = (x: number, y: number, r: number, col: string) => {
    const rg = c.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, col);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = rg;
    c.fillRect(0, 50, SCREEN_W, SCREEN_H - 50);
  };
  glow(180 + Math.sin(t * 0.6 + slide) * 40, 160, 320, orb);
  glow(640 + Math.cos(t * 0.5 + slide) * 40, 440, 340, 'rgba(34,211,238,0.22)');

  // Subtle geometric dot pattern
  c.fillStyle = 'rgba(255,255,255,0.045)';
  for (let x = 24; x < SCREEN_W; x += 32) {
    for (let y = 74; y < SCREEN_H; y += 32) {
      c.fillRect(x, y, 1.5, 1.5);
    }
  }
}

function drawSkylinePoster(c: C, t: number) {
  // Sunset sun glow inside the LCD
  const sun = c.createRadialGradient(CX, 320, 14, CX, 320, 220);
  sun.addColorStop(0, 'rgba(254,240,138,0.92)');
  sun.addColorStop(0.38, 'rgba(251,146,60,0.45)');
  sun.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = sun;
  c.fillRect(40, 130, 720, 260);

  // Twinkling stars
  for (let i = 0; i < 28; i++) {
    const sx = 60 + ((i * 97) % 680);
    const sy = 105 + ((i * 43) % 120);
    c.fillStyle = `rgba(255,255,255,${0.35 + 0.35 * Math.sin(t * 3 + i)})`;
    c.beginPath();
    c.arc(sx, sy, i % 3 === 0 ? 1.8 : 1.1, 0, Math.PI * 2);
    c.fill();
  }

  // Stylized colorful Dhaka financial skyline silhouette
  const base = 365;
  const towers: [number, number, number, string][] = [
    [60, 46, 115, '#1e1b4b'], [112, 38, 150, '#312e81'], [156, 56, 130, '#1e293b'],
    [218, 44, 178, '#3b0764'], [268, 60, 120, '#1e1b4b'], [334, 48, 195, '#172554'],
    [388, 54, 165, '#312e81'], [448, 44, 185, '#1e1b4b'], [498, 58, 140, '#3b0764'],
    [562, 42, 160, '#172554'], [610, 52, 125, '#1e293b'], [668, 46, 145, '#312e81']
  ];
  towers.forEach(([bx, bw, bh, col], idx) => {
    c.fillStyle = col;
    c.fillRect(bx, base - bh, bw, bh);
    c.fillStyle = idx % 3 === 0 ? '#22d3ee' : idx % 3 === 1 ? '#f472b6' : '#fbbf24';
    c.fillRect(bx, base - bh, bw, 3);
    for (let wy = base - bh + 12; wy < base - 10; wy += 14) {
      for (let wx = bx + 7; wx < bx + bw - 8; wx += 11) {
        if ((wx + wy + idx) % 3 === 0) continue;
        c.fillStyle = (wx + idx) % 2 === 0 ? 'rgba(253,224,71,0.8)' : 'rgba(56,189,248,0.75)';
        c.fillRect(wx, wy, 5, 6);
      }
    }
  });
  // Waterfront shimmer
  const wg = c.createLinearGradient(0, base, 0, base + 42);
  wg.addColorStop(0, 'rgba(30,27,75,0.85)');
  wg.addColorStop(1, 'rgba(15,23,42,0.1)');
  c.fillStyle = wg;
  c.fillRect(50, base, 690, 42);
  for (let i = 0; i < 24; i++) {
    const rx = 70 + ((i * 61) % 640);
    const ry = base + 6 + (i % 5) * 6;
    c.fillStyle = i % 2 === 0 ? 'rgba(251,191,36,0.35)' : 'rgba(56,189,248,0.32)';
    c.fillRect(rx + Math.sin(t * 2 + i) * 4, ry, 28, 2.5);
  }
}

function drawEmvChipGraphic(c: C, x: number, y: number, t: number) {
  c.save();
  c.translate(x, y);
  // Concentric glowing EMV/contactless waves
  for (let i = 1; i <= 3; i++) {
    const rad = 52 + i * 24 + ((t * 22) % 24);
    const alpha = Math.max(0, 0.45 - (rad - 52) / 140);
    c.strokeStyle = `rgba(56,189,248,${alpha.toFixed(2)})`;
    c.lineWidth = 2.5;
    c.beginPath();
    c.arc(0, 0, rad, 0, Math.PI * 2);
    c.stroke();
  }
  // Golden metallic EMV contact pad
  const g = c.createLinearGradient(-56, -42, 56, 42);
  g.addColorStop(0, '#fef08a');
  g.addColorStop(0.5, '#f59e0b');
  g.addColorStop(1, '#b45309');
  rrect(c, -56, -42, 112, 84, 14);
  c.fillStyle = g;
  c.fill();
  c.strokeStyle = '#78350f';
  c.lineWidth = 2.5;
  c.stroke();
  // Contact lines
  c.strokeStyle = 'rgba(120,53,15,0.75)';
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(-56, -14); c.lineTo(56, -14);
  c.moveTo(-56, 14); c.lineTo(56, 14);
  c.moveTo(-18, -42); c.lineTo(-18, 42);
  c.moveTo(18, -42); c.lineTo(18, 42);
  c.stroke();
  rrect(c, -18, -14, 36, 28, 4);
  c.fillStyle = 'rgba(254,240,138,0.45)';
  c.fill();
  c.restore();
}

function drawIdleAttract(c: C, s: AtmState, t: number) {
  const period = 5.5;
  const totalSlides = 6;
  const slide = Math.floor(t / period) % totalSlides;
  const local = t % period;
  const fade = Math.min(1, local / 0.45, (period - local) / 0.45);

  drawSlidePosterBg(c, slide, t);

  c.save();
  c.globalAlpha = Math.max(0, fade);

  if (slide === 0) {
    text(c, 'WELCOME', CX, 108, 48, GOLD);
    text(c, 'স্বাগতম', CX, 156, 28, '#ffffff', 'normal');
    cardIcon(c, CX - 42 + Math.sin(t * 2) * 7, 272, 1.75, -0.09, t);
    bigArrow(c, 650, 420, Math.PI * 0.14, t);
    text(c, 'PLEASE INSERT YOUR CARD', CX - 24, 386, 27);
    text(c, 'কার্ডটি প্রবেশ করান', CX - 24, 422, 20, SKY, 'normal');
    mono(c, 'EMV CHIP & DEBIT CARDS ACCEPTED  ▸', CX - 24, 456, 15, DIM);
  } else if (slide === 1) {
    chip(c, 'SMART CRM • INSTANT CREDIT', CX, 92, 'rgba(16,185,129,0.9)', '#04231a', 13);
    text(c, 'CASH WITHDRAWAL & DEPOSIT', CX, 134, 30, GOLD);
    noteFan(c, CX, 268, [100, 200, 500, 1000], 225, t);
    text(c, 'COUNT  •  DEPOSIT  •  WITHDRAW', CX, 404, 24);
    mono(c, 'BDT 1,000  ·  500  ·  200  ·  100  ·  50  NOTES', CX, 442, 15, SKY);
  } else if (slide === 2) {
    chip(c, 'EMV 4.4 CCD • HSM PROTECTED', CX, 92, 'rgba(56,189,248,0.88)', '#041b2d', 13);
    text(c, 'CHIP & PIN SECURITY', CX, 134, 32, '#ffffff');
    drawEmvChipGraphic(c, CX, 265, t);
    text(c, 'DYNAMIC ARQC / ARPC CRYPTOGRAM', CX, 396, 22, GOLD);
    mono(c, 'VISA  •  MASTERCARD  •  Rajon_Simulator  •  NPSB', CX, 434, 16, SKY); // [atm_rebrand_hide_creds]
  } else if (slide === 3) {
    text(c, (s.bankName || 'BANK').toUpperCase().slice(0, 24), CX, 96, 30, GOLD);
    text(c, '24 / 7 NATIONWIDE SMART BANKING', CX, 130, 18, '#e0f2fe', 'normal');
    drawSkylinePoster(c, t);
    text(c, 'FAST • RELIABLE • ALWAYS OPEN', CX, 428, 22, '#ffffff');
    mono(c, `${s.location || 'DHAKA'}  ·  ATM ${s.atmId}`, CX, 460, 14, SKY);
  } else if (slide === 4) {
    chip(c, 'SECURITY REMINDER', CX, 92, 'rgba(245,158,11,0.92)', '#1f1300', 13);
    text(c, 'PROTECT YOUR SECRET PIN', CX, 134, 34, GOLD);
    shieldIcon(c, CX, 262, 1.95);
    text(c, 'NEVER SHARE YOUR PIN WITH ANYONE', CX, 396, 22);
    text(c, 'পিন গোপন রাখুন — কাউকে বলবেন না', CX, 432, 18, SKY, 'normal');
  } else {
    text(c, 'AVAILABLE SERVICES', CX, 96, 32, GOLD);
    const items: [string, string, string][] = [
      ['FAST CASH', '৳1,000 · 2,000 · 5,000', '#10b981'],
      ['CASH DEPOSIT', 'Instant CRM Credit', '#38bdf8'],
      ['BALANCE INQUIRY', 'Real-Time Ledger', '#a855f7'],
      ['MINI STATEMENT', 'Recent 5 Entries', '#f59e0b'],
      ['PIN CHANGE', 'Encrypted via HSM', '#f472b6'],
      ['EMV CHIP READY', 'CCD CV5 Verified', '#22d3ee']
    ];
    items.forEach(([title, sub, col], idx) => {
      const colIdx = idx % 2;
      const rowIdx = Math.floor(idx / 2);
      const bx = 92 + colIdx * 320;
      const by = 142 + rowIdx * 102;
      glass(c, bx, by, 296, 84, 16, 'rgba(15,23,42,0.58)', col);
      c.fillStyle = col;
      rrect(c, bx + 12, by + 18, 6, 48, 3);
      c.fill();
      text(c, title, bx + 32, by + 32, 17, '#ffffff', 'bold', 'left');
      mono(c, sub, bx + 32, by + 58, 13, SKY, 'left');
    });
  }
  c.restore();

  // Slide indicator dots (6 screens)
  for (let i = 0; i < totalSlides; i++) {
    const active = i === slide;
    const dx = CX - ((totalSlides - 1) * 20) / 2 + i * 20;
    rrect(c, dx - (active ? 10 : 4), 494, active ? 20 : 8, 8, 4);
    c.fillStyle = active ? GOLD : 'rgba(255,255,255,0.32)';
    c.fill();
  }

  glass(c, 200, 522, 400, 46, 23, 'rgba(15,23,42,0.65)', 'rgba(52,211,153,0.75)');
  text(c, 'INSERT CARD TO BEGIN', CX, 546, 17, '#ffffff', 'bold');
}

// --------------------------------------------------------------------------- main
export function drawScreen(c: C, s: AtmState, t: number) {
  background(c, t);
  header(c, s);
  const ph = s.phase;

  if (s.mode === 'OUT_OF_SERVICE' && ph === 'IDLE') {
    warnIcon(c, CX, 230);
    text(c, 'TEMPORARILY OUT OF SERVICE', CX, 340, 32);
    text(c, 'সাময়িকভাবে সেবা বন্ধ আছে', CX, 385, 22, SKY, 'normal');
    mono(c, 'PLEASE USE ANOTHER ATM', CX, 435, 20);
    return;
  }
  if (s.mode === 'SUPERVISOR' && ph === 'IDLE') {
    wrench(c, CX, 230, t);
    text(c, 'SUPERVISOR MODE', CX, 340, 36, GOLD);
    mono(c, 'USE THE SUPERVISOR PANEL TO REPLENISH,', CX, 400, 19);
    mono(c, 'LOAD KEYS AND INJECT FAULTS', CX, 430, 19);
    return;
  }

  switch (ph) {
    case 'IDLE':
      drawIdleAttract(c, s, t);
      return;
    case 'CARD_READ':
      cardIcon(c, CX, 230, 1.6, 0, t);
      spinner(c, CX, 365, 26, t);
      text(c, s.chip.entryMode === '07' ? 'READING CONTACTLESS CARD' : s.chip.entryMode === '02' ? 'READING MAGSTRIPE' : 'CHIP READING...', CX, 435, 28);
      mono(c, s.chip.issuerCustody ? `${s.chip.issuerCustody}` : 'PLEASE WAIT...', CX, 475, 16, SKY);
      return;
    case 'ACCT_SELECT':
      text(c, 'SELECT ACCOUNT TYPE', CX, 108, 30, GOLD);
      text(c, 'Choose account for this session', CX, 144, 17, DIM, 'normal');
      glass(c, 224, 196, 352, 160, 18);
      mono(c, 'DE3 PROCESSING CODE DIGITS 3-4', CX, 248, 15, SKY);
      text(c, 'SAVINGS (10) · CURRENT (20)', CX, 284, 18, '#ffffff');
      text(c, 'CREDIT (30) · DEFAULT (00)', CX, 316, 18, MINT);
      labels(c, s);
      return;
    case 'PIN':
      lockIcon(c, CX, 160, 1.4);
      text(c, 'ENTER YOUR PIN', CX, 262, 34);
      dots(c, s.pinLen, 335);
      mono(c, 'PRESS ENTER WHEN FINISHED', CX, 398, 19);
      mono(c, 'PRESS CANCEL TO EXIT', CX, 428, 16, SKY);
      banner(c, s, 490);
      labels(c, s);
      return;
    case 'MENU': {
      text(c, s.card ? `Hello, ${firstName(s.card.name)}` : 'SELECT A SERVICE', CX, 96, 30, GOLD);
      text(c, 'Select a service using the buttons', CX, 128, 16, DIM, 'normal');
      if (s.card) {
        glass(c, 222, 152, 356, 96, 18);
        c.fillStyle = '#f5d76e';
        rrect(c, 244, 178, 40, 30, 6);
        c.fill();
        mono(c, maskPan(s.card.pan), 300, 190, 22, '#ffffff', 'left');
        mono(c, s.card.name, 244, 226, 16, SKY, 'left');
        mono(c, `${s.card.expiry.slice(2)}/${s.card.expiry.slice(0, 2)}`, 560, 226, 16, '#ffffff', 'right');
      }
      noteFan(c, CX, 372, [1000, 500, 100], 190, t);
      const av = availableDenoms(s);
      mono(c, `NOTES AVAILABLE: ${av.length ? av.join(' · ') : 'NONE'}`, CX, 470, 15, av.length ? MINT : '#f87171');
      mono(c, 'PRESS CANCEL ON THE KEYPAD TO EXIT', CX, 560, 14, DIM);
      labels(c, s);
      return;
    }
    case 'DEPOSIT': {
      const d = s.deposit;
      text(c, d.status === 'REVIEW' ? 'CONFIRM CASH DEPOSIT' : 'CASH DEPOSIT', CX, 92, 30, GOLD); // [atm_deposit_flow_fix]
      const label =
        d.status === 'REVIEW'
          ? 'CHECK NOTES COUNT & SUM, THEN CONFIRM'
          : d.status === 'COUNTING'
            ? 'COUNTING NOTES...'
            : d.status === 'STACKING'
              ? 'STACKING NOTES...'
              : d.status === 'RETURNING'
                ? 'RETURNING NOTES...'
                : 'INSERT NOTES IN THE DEPOSIT SLOT';
      chip(c, label, CX, 128, d.status === 'REVIEW' ? 'rgba(16,185,129,0.95)' : d.status === 'ACCEPTING' ? 'rgba(20,184,166,0.9)' : 'rgba(234,179,8,0.95)', d.status === 'ACCEPTING' || d.status === 'REVIEW' ? '#fff' : '#1f1300', 14);
      glass(c, 214, 154, 372, 310, 18);
      const rows = Object.entries(d.notes)
        .filter(([, n]) => n > 0)
        .map(([dn, n]) => ({ denom: +dn, count: n }))
        .sort((a, b) => b.denom - a.denom);
      if (!rows.length) cashHint(c, t);
      else noteRows(c, rows, 232, 168, 336, Math.min(46, 250 / rows.length));
      c.fillStyle = 'rgba(255,255,255,0.18)';
      c.fillRect(232, 418, 336, 1);
      text(c, `${countOfNotes(d.notes)} NOTES`, 232, 440, 17, DIM, 'bold', 'left');
      text(c, bdt(totalOfNotes(d.notes)), 568, 440, 28, '#ffffff', 'bold', 'right');
      if (d.status === 'COUNTING' || d.status === 'STACKING') {
        const prog = (Math.sin(t * 5) + 1) / 2;
        rrect(c, 232, 486, 336, 10, 5);
        c.fillStyle = 'rgba(255,255,255,0.12)';
        c.fill();
        const bg2 = c.createLinearGradient(232, 0, 568, 0);
        bg2.addColorStop(0, MINT); bg2.addColorStop(0.5, GOLD); bg2.addColorStop(1, '#38bdf8');
        rrect(c, 232 + prog * 180, 486, 156, 10, 5);
        c.fillStyle = bg2;
        c.fill();
      }
      if (d.rejected > 0) mono(c, `NOTES REJECTED: ${d.rejected}`, CX, 478, 14, '#fca5a5');
      if (d.status === 'REVIEW') mono(c, 'PRESS CONFIRM DEPOSIT OR ADD MORE NOTES', CX, 560, 14, MINT);
      else if (d.status === 'ACCEPTING') mono(c, 'USE THE DEPOSIT PANEL TO INSERT NOTES, THEN CONFIRM', CX, 560, 14, DIM);
      banner(c, s, 518);
      labels(c, s);
      return;
    }
    case 'AMOUNT': {
      text(c, 'WITHDRAWAL AMOUNT', CX, 100, 30, GOLD);
      const amt = parseInt(s.amount || '0', 10);
      glass(c, 214, 150, 372, 104, 20, 'rgba(0,0,0,0.35)', 'rgba(52,232,176,0.8)');
      text(c, bdt(amt), CX, 202, 38, '#ffffff');
      const av = availableDenoms(s);
      const min = av.length ? Math.min(...av) : 100;
      mono(c, `MULTIPLES OF ${min} • MAX BDT 40,000`, CX, 292, 17);
      mono(c, 'USE THE KEYPAD, THEN PRESS ENTER', CX, 322, 16, SKY);
      mono(c, 'NOTES AVAILABLE', CX, 372, 14, DIM);
      let x = CX - (av.length * 78) / 2 + 39;
      av.forEach((d) => {
        c.save();
        c.shadowColor = 'rgba(0,0,0,0.4)';
        c.shadowBlur = 8;
        c.drawImage(noteCanvas(d), x - 36, 392, 72, 33);
        c.restore();
        x += 78;
      });
      banner(c, s, 490);
      labels(c, s);
      return;
    }
    case 'RECEIPT_OPT':
      text(c, 'PRINT TRANSACTION RECEIPT?', CX, 120, 28, GOLD);
      glass(c, 214, 180, 372, 150, 18);
      text(c, 'Would you like a paper receipt?', CX, 232, 20, '#ffffff', 'normal');
      mono(c, 'GREEN MODE SKIPS THERMAL PRINT', CX, 276, 15, MINT);
      labels(c, s);
      return;
    case 'TRANSFER_ACCT':
      text(c, 'FUND TRANSFER', CX, 100, 30, GOLD);
      text(c, 'ENTER BENEFICIARY PAN OR ACCOUNT', CX, 140, 17, SKY);
      glass(c, 214, 180, 372, 96, 18, 'rgba(0,0,0,0.35)', 'rgba(56,189,248,0.8)');
      mono(c, s.transferTarget || '____ ____ ____ ____', CX, 228, 24, '#ffffff');
      mono(c, /^\d{13,19}$/.test(s.transferTarget) ? 'DETECTED: CARD PAN (TCI 133)' : s.transferTarget.length >= 6 ? 'DETECTED: ACCOUNT NO (TCI 137)' : '6 TO 19 DIGITS VIA KEYPAD', CX, 312, 15, MINT);
      banner(c, s, 490);
      labels(c, s);
      return;
    case 'TRANSFER_AMT': {
      text(c, 'TRANSFER AMOUNT', CX, 100, 30, GOLD);
      const xamt = parseInt(s.amount || '0', 10);
      glass(c, 214, 150, 372, 104, 20, 'rgba(0,0,0,0.35)', 'rgba(52,232,176,0.8)');
      text(c, bdt(xamt), CX, 202, 38, '#ffffff');
      mono(c, `TO: ${s.transferTarget}`, CX, 292, 16, SKY);
      mono(c, 'PRESS ENTER OR CONFIRM TRANSFER', CX, 324, 15, DIM);
      banner(c, s, 490);
      labels(c, s);
      return;
    }
    case 'OLDPIN':
      lockIcon(c, CX, 160, 1.25);
      text(c, 'PIN CHANGE — STEP 1 OF 2', CX, 246, 20, GOLD);
      text(c, 'ENTER YOUR CURRENT PIN', CX, 284, 28);
      dots(c, s.newPinLen, 345, 4, 4);
      mono(c, 'PRESS ENTER TO VERIFY & CONTINUE', CX, 408, 18);
      banner(c, s, 480);
      labels(c, s);
      return;
    case 'NEWPIN':
    case 'NEWPIN2':
      lockIcon(c, CX, 160, 1.25);
      text(c, ph === 'NEWPIN' ? 'ENTER NEW 4-DIGIT PIN' : 'RE-ENTER NEW PIN TO CONFIRM', CX, 270, 26);
      dots(c, s.newPinLen, 345, 4, 4);
      mono(c, 'PRESS ENTER WHEN FINISHED', CX, 408, 18);
      banner(c, s, 480);
      labels(c, s);
      return;
    case 'PROCESSING':
      spinner(c, CX, 225, 44, t);
      text(c, 'PLEASE WAIT', CX, 326, 34);
      mono(c, s.chip.arqc ? 'EMV ARQC VERIFYING WITH HOST...' : 'CONTACTING HOST...', CX, 374, 18);
      mono(c, s.chip.arqc ? `ARQC ${s.chip.arqc} · PIN BLOCK TPK` : 'PIN BLOCK ENCRYPTED UNDER TPK', CX, 408, 15, SKY);
      if (s.chip.issuerCustody) chip(c, s.chip.issuerCustody, CX, 454, 'rgba(16,185,129,0.2)', MINT, 12);
      return;
    case 'INFO': {
      const info = s.info;
      text(c, info?.title ?? '', CX, 100, 26, GOLD);
      const lines = info?.lines ?? [];
      glass(c, 214, 138, 372, 360, 20);
      const big = lines.length <= 2;
      lines.forEach((ln, i) => {
        if (big) text(c, ln, CX, 250 + i * 80, i === 0 ? 22 : 44, i === 0 ? SKY : '#ffffff');
        else mono(c, ln, 232, 168 + i * 32, 17, '#ffffff', 'left');
      });
      labels(c, s);
      return;
    }
    case 'RESULT': {
      const r = s.result;
      checkIcon(c, CX, 168, !!r?.ok);
      text(c, r?.title ?? '', CX, 262, 30);
      (r?.lines ?? []).forEach((ln, i) => {
        c.font = `20px ${SANS}`;
        const lc = wrap(c, ln, 380, 2);
        text(c, lc[0] ?? ln, CX, 316 + i * 36, 20, '#cfe8ff', 'normal');
      });
      labels(c, s);
      return;
    }
    case 'TAKE_CARD':
      text(c, 'PLEASE TAKE YOUR CARD', CX, 120, 34, GOLD);
      cardIcon(c, CX - 30, 280, 1.7, -0.1, t);
      bigArrow(c, 660, 460, Math.PI * 0.12, t);
      mono(c, 'CARD IS AT THE READER, BELOW THE SCREEN', CX - 30, 420, 16, SKY);
      if (Math.floor(t * 2) % 2 === 0) mono(c, '● ● ●', CX, 515, 26, GOLD);
      return;
    case 'TAKE_CASH': {
      const d = s.dispenser;
      const ret = d.kind === 'RETURN';
      const rows = d.notes;
      const total = rows.reduce((a, n) => a + n.count * n.denom, 0);
      const cnt = rows.reduce((a, n) => a + n.count, 0);
      if (d.status === 'COUNTING') {
        const p = Math.max(0, Math.min(1, (Date.now() - d.startedAt) / Math.max(1, d.durationMs)));
        text(c, ret ? 'RETURNING YOUR NOTES' : 'COUNTING YOUR CASH', CX, 96, 30, GOLD);
        glass(c, 214, 130, 372, 330, 18);
        noteRows(c, rows, 232, 146, 336, Math.min(48, 270 / Math.max(rows.length, 1)), (n) => Math.floor(n * p));
        const shownNotes = rows.reduce((a, n) => a + Math.floor(n.count * p), 0);
        c.fillStyle = 'rgba(255,255,255,0.18)';
        c.fillRect(232, 408, 336, 1);
        text(c, `${shownNotes} / ${cnt} NOTES`, 232, 432, 17, DIM, 'bold', 'left');
        c.fillStyle = 'rgba(255,255,255,0.12)';
        rrect(c, 232, 448, 336, 8, 4);
        c.fill();
        c.fillStyle = MINT;
        rrect(c, 232, 448, Math.max(8, 336 * p), 8, 4);
        c.fill();
        mono(c, 'PLEASE WAIT...', CX, 500, 18);
      } else if (d.status === 'PRESENTED') {
        text(c, ret ? 'PLEASE TAKE YOUR NOTES' : 'PLEASE TAKE YOUR CASH', CX, 96, 32, GOLD);
        glass(c, 214, 130, 372, 300, 18);
        noteRows(c, rows, 232, 144, 336, Math.min(48, 250 / Math.max(rows.length, 1)));
        c.fillStyle = 'rgba(255,255,255,0.18)';
        c.fillRect(232, 392, 336, 1);
        text(c, `${cnt} NOTES`, 232, 412, 17, DIM, 'bold', 'left');
        text(c, bdt(total), 568, 412, 26, '#ffffff', 'bold', 'right');
        bigArrow(c, CX, 490, Math.PI / 2, t);
        mono(c, 'CASH IS IN THE DISPENSER SLOT BELOW', CX, 548, 14, SKY);
      } else {
        text(c, 'THANK YOU', CX, 300, 40);
      }
      return;
    }
    case 'TAKE_RECEIPT':
      text(c, 'PLEASE TAKE YOUR RECEIPT', CX, 130, 34, GOLD);
      receiptIcon(c, CX, 290, 1.8);
      bigArrow(c, 140, 470, Math.PI * 0.88, t);
      mono(c, 'RECEIPT SLOT IS BELOW THE SCREEN', CX, 440, 16, SKY);
      return;
    case 'THANKS':
      shieldIcon(c, CX, 225, 1.7);
      text(c, 'THANK YOU FOR BANKING', CX, 372, 32);
      text(c, `WITH ${(s.bankName || 'US').toUpperCase().slice(0, 22)}`, CX, 416, 24, GOLD);
      text(c, 'ধন্যবাদ', CX, 462, 24, '#ffffff', 'normal');
      return;
    case 'CAPTURED':
      warnIcon(c, CX, 215);
      text(c, 'CARD RETAINED', CX, 326, 36, '#fca5a5');
      mono(c, s.banner || 'SEE YOUR BANK', CX, 382, 19, '#ffffff');
      mono(c, 'PLEASE CONTACT YOUR BANK', CX, 422, 19, SKY);
      return;
  }
}
