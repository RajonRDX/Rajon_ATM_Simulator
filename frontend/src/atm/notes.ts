/*
 * Stylised Bangladeshi taka notes for the simulator (canvas artwork - no image files needed).
 * These are SPECIMEN illustrations (colour scheme, Bengali numerals, shapla, mosque dome, guilloche)
 * and carry a "SPECIMEN" overprint. They are not reproductions of legal tender.
 */

export interface NoteStyle {
  a: string; // main colour
  b: string; // highlight colour
  ink: string; // text / ornament colour
  bn: string; // Bengali numerals
  words: string; // Bengali words
  en: string; // English words
}

export const NOTE_STYLES: Record<number, NoteStyle> = {
  1000: { a: '#5b3a8c', b: '#b9a0e6', ink: '#f4ecff', bn: '১০০০', words: 'এক হাজার টাকা', en: 'ONE THOUSAND TAKA' },
  500: { a: '#0b7c8c', b: '#8fe0e6', ink: '#eafcff', bn: '৫০০', words: 'পাঁচশত টাকা', en: 'FIVE HUNDRED TAKA' },
  200: { a: '#9a8a1d', b: '#ece48c', ink: '#fffde8', bn: '২০০', words: 'দুইশত টাকা', en: 'TWO HUNDRED TAKA' },
  100: { a: '#1f5fae', b: '#9cc4f5', ink: '#eaf3ff', bn: '১০০', words: 'একশত টাকা', en: 'ONE HUNDRED TAKA' },
  50: { a: '#c4661a', b: '#f6c08a', ink: '#fff3e6', bn: '৫০', words: 'পঞ্চাশ টাকা', en: 'FIFTY TAKA' },
  20: { a: '#2f8a4c', b: '#a8e6b8', ink: '#effff3', bn: '২০', words: 'বিশ টাকা', en: 'TWENTY TAKA' },
  10: { a: '#c2467a', b: '#f6b3cf', ink: '#fff0f6', bn: '১০', words: 'দশ টাকা', en: 'TEN TAKA' },
  5: { a: '#6b7280', b: '#d1d5db', ink: '#f9fafb', bn: '৫', words: 'পাঁচ টাকা', en: 'FIVE TAKA' },
  2: { a: '#8a4b2f', b: '#e3b79c', ink: '#fff4ec', bn: '২', words: 'দুই টাকা', en: 'TWO TAKA' }
};

const BN_FONT = '"Nirmala UI","Noto Sans Bengali","Vrinda","Shonar Bangla","Segoe UI",Arial,sans-serif';

function style(d: number): NoteStyle {
  return NOTE_STYLES[d] ?? { a: '#475569', b: '#cbd5e1', ink: '#f8fafc', bn: String(d), words: '', en: `${d} TAKA` };
}

function rr(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function shapla(c: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string) {
  c.save();
  c.translate(cx, cy);
  c.fillStyle = color;
  c.strokeStyle = 'rgba(0,0,0,0.18)';
  c.lineWidth = Math.max(1, r * 0.04);
  for (let ring = 0; ring < 2; ring++) {
    const n = ring === 0 ? 8 : 6;
    for (let i = 0; i < n; i++) {
      c.save();
      c.rotate((i / n) * Math.PI * 2 + (ring ? Math.PI / n : 0));
      c.beginPath();
      c.moveTo(0, 0);
      c.quadraticCurveTo(r * 0.34, -r * 0.5, 0, -r * (ring ? 0.7 : 1));
      c.quadraticCurveTo(-r * 0.34, -r * 0.5, 0, 0);
      c.globalAlpha = ring ? 0.95 : 0.7;
      c.fill();
      c.globalAlpha = 1;
      c.stroke();
      c.restore();
    }
  }
  c.fillStyle = '#facc15';
  c.beginPath();
  c.arc(0, 0, r * 0.14, 0, Math.PI * 2);
  c.fill();
  c.restore();
}

function mosque(c: CanvasRenderingContext2D, cx: number, base: number, w: number, color: string) {
  c.save();
  c.fillStyle = color;
  const h = w * 0.55;
  c.fillRect(cx - w / 2, base - h * 0.45, w, h * 0.45);
  c.beginPath();
  c.arc(cx, base - h * 0.45, w * 0.26, Math.PI, 0);
  c.fill();
  c.fillRect(cx - 1, base - h * 0.45 - w * 0.36, 2, w * 0.1);
  [-1, 1].forEach((s) => {
    const x = cx + s * w * 0.42;
    c.fillRect(x - w * 0.03, base - h * 0.95, w * 0.06, h * 0.95);
    c.beginPath();
    c.arc(x, base - h * 0.95, w * 0.045, Math.PI, 0);
    c.fill();
  });
  [-0.28, 0, 0.28].forEach((o) => {
    c.save();
    c.globalCompositeOperation = 'destination-out';
    c.beginPath();
    c.arc(cx + o * w, base - h * 0.2, w * 0.05, Math.PI, 0);
    c.fillRect(cx + o * w - w * 0.05, base - h * 0.2, w * 0.1, h * 0.2);
    c.fill();
    c.restore();
  });
  c.restore();
}

/** Draws one note onto an existing context at 0,0 with size w x h. */
export function drawNote(c: CanvasRenderingContext2D, denom: number, w: number, h: number) {
  const st = style(denom);
  c.save();
  // base
  const g = c.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, st.a);
  g.addColorStop(0.55, st.b);
  g.addColorStop(1, st.a);
  c.fillStyle = g;
  rr(c, 0, 0, w, h, h * 0.045);
  c.fill();
  c.clip();

  // guilloche background
  c.globalAlpha = 0.16;
  c.strokeStyle = st.ink;
  c.lineWidth = Math.max(0.6, w * 0.0016);
  for (let k = 0; k < 3; k++) {
    const cx = w * (0.2 + k * 0.3);
    const cy = h * 0.5;
    for (let i = 0; i < 14; i++) {
      c.beginPath();
      c.ellipse(cx, cy, h * (0.12 + i * 0.035), h * (0.5 - i * 0.02), (i * Math.PI) / 14, 0, Math.PI * 2);
      c.stroke();
    }
  }
  c.globalAlpha = 1;

  // border
  c.strokeStyle = st.ink;
  c.globalAlpha = 0.8;
  c.lineWidth = Math.max(1.2, w * 0.006);
  rr(c, w * 0.018, h * 0.04, w * 0.964, h * 0.92, h * 0.03);
  c.stroke();
  c.globalAlpha = 0.35;
  rr(c, w * 0.03, h * 0.075, w * 0.94, h * 0.85, h * 0.02);
  c.stroke();
  c.globalAlpha = 1;

  // left medallion: shapla in oval window
  c.save();
  c.fillStyle = 'rgba(255,255,255,0.18)';
  c.strokeStyle = st.ink;
  c.lineWidth = Math.max(1, w * 0.004);
  c.beginPath();
  c.ellipse(w * 0.2, h * 0.52, w * 0.115, h * 0.34, 0, 0, Math.PI * 2);
  c.fill();
  c.stroke();
  c.restore();
  shapla(c, w * 0.2, h * 0.55, h * 0.27, st.ink);

  // mosque vignette, bottom centre
  c.globalAlpha = 0.55;
  mosque(c, w * 0.52, h * 0.88, w * 0.26, st.ink);
  c.globalAlpha = 1;

  // titles
  c.fillStyle = st.ink;
  c.textBaseline = 'middle';
  c.textAlign = 'center';
  c.font = `bold ${Math.round(h * 0.105)}px ${BN_FONT}`;
  c.fillText('বাংলাদেশ ব্যাংক', w * 0.52, h * 0.15);
  c.font = `bold ${Math.round(h * 0.075)}px Arial, sans-serif`;
  c.globalAlpha = 0.9;
  c.fillText('BANGLADESH BANK', w * 0.52, h * 0.255);
  c.globalAlpha = 1;

  // words
  c.font = `bold ${Math.round(h * 0.085)}px ${BN_FONT}`;
  c.fillText(st.words, w * 0.52, h * 0.4);
  c.font = `bold ${Math.round(h * 0.056)}px Arial, sans-serif`;
  c.globalAlpha = 0.85;
  c.fillText(st.en, w * 0.52, h * 0.485);
  c.globalAlpha = 1;

  // big numerals (right)
  c.textAlign = 'right';
  const big = st.bn.length >= 4 ? 0.3 : st.bn.length === 3 ? 0.34 : 0.4;
  c.font = `bold ${Math.round(h * big)}px ${BN_FONT}`;
  c.shadowColor = 'rgba(0,0,0,0.35)';
  c.shadowBlur = h * 0.03;
  c.fillText(st.bn, w * 0.955, h * 0.7);
  c.shadowBlur = 0;
  c.font = `bold ${Math.round(h * 0.13)}px Arial, sans-serif`;
  c.fillText(`৳ ${denom}`, w * 0.955, h * 0.88);

  // corner numerals
  c.textAlign = 'left';
  c.font = `bold ${Math.round(h * 0.1)}px Arial, sans-serif`;
  c.fillText(String(denom), w * 0.05, h * 0.11);
  c.textAlign = 'right';
  c.fillText(String(denom), w * 0.95, h * 0.11);

  // serial
  c.textAlign = 'left';
  c.font = `${Math.round(h * 0.062)}px "Courier New", monospace`;
  c.globalAlpha = 0.85;
  const serial = `AB ${String(4000000 + ((denom * 7919) % 5000000)).padStart(7, '0')}`;
  c.fillText(serial, w * 0.05, h * 0.9);
  c.globalAlpha = 1;

  // security thread
  c.fillStyle = 'rgba(255,255,255,0.35)';
  c.fillRect(w * 0.385, 0, w * 0.012, h);

  // specimen overprint
  c.save();
  c.translate(w * 0.5, h * 0.5);
  c.rotate(-0.28);
  c.globalAlpha = 0.2;
  c.fillStyle = '#000';
  c.textAlign = 'center';
  c.font = `bold ${Math.round(h * 0.2)}px Arial, sans-serif`;
  c.fillText('SPECIMEN', 0, 0);
  c.restore();
  c.restore();
}

const cache = new Map<string, HTMLCanvasElement>();
const urlCache = new Map<string, string>();

/** Cached canvas for a note (default 384x176 = BD note ratio ~2.18). */
export function noteCanvas(denom: number, w = 384, h = 176): HTMLCanvasElement {
  const key = `${denom}:${w}x${h}`;
  let cv = cache.get(key);
  if (!cv) {
    cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const c = cv.getContext('2d');
    if (c) drawNote(c, denom, w, h);
    cache.set(key, cv);
  }
  return cv;
}

/** Cached data-URL for use in <img>. */
export function noteDataUrl(denom: number, w = 384, h = 176): string {
  const key = `${denom}:${w}x${h}`;
  let u = urlCache.get(key);
  if (!u) {
    u = noteCanvas(denom, w, h).toDataURL('image/png');
    urlCache.set(key, u);
  }
  return u;
}

/** A "damaged / unrecognised" note for the reject demo. */
export function drawDamagedNote(c: CanvasRenderingContext2D, w: number, h: number) {
  c.save();
  c.fillStyle = '#9ca3af';
  rr(c, 0, 0, w, h, 6);
  c.fill();
  c.strokeStyle = '#ef4444';
  c.lineWidth = 4;
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(w, h);
  c.moveTo(w, 0);
  c.lineTo(0, h);
  c.stroke();
  c.restore();
}
