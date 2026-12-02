/*
 * Bangladeshi taka banknote artwork, drawn with canvas so no image files are needed.
 * The notes are stylised look-alikes for the simulator (colour family, Bangla numerals,
 * shapla watermark, monument motif) and are always stamped SPECIMEN.
 */
import { toBn } from './util';

export const BD_DENOMS = [1000, 500, 200, 100, 50, 20, 10];

export const BN_FONT = '"Nirmala UI","Vrinda","Noto Sans Bengali","SolaimanLipi","Siyam Rupali",sans-serif';

interface NoteStyle {
  dark: string;
  mid: string;
  light: string;
  ink: string;
  words: string;
}

const STYLES: Record<number, NoteStyle> = {
  1000: { dark: '#5b3f8f', mid: '#9a78c9', light: '#e9dcf7', ink: '#3a2466', words: 'এক হাজার টাকা' },
  500: { dark: '#1c6a7d', mid: '#58a9ba', light: '#d9f0f2', ink: '#0f4552', words: 'পাঁচশত টাকা' },
  200: { dark: '#a37a12', mid: '#dcb84a', light: '#fbf1c9', ink: '#6b4e06', words: 'দুইশত টাকা' },
  100: { dark: '#2a5aa3', mid: '#6f9bd8', light: '#dfeafa', ink: '#173a70', words: 'একশত টাকা' },
  50: { dark: '#b0582a', mid: '#e39a66', light: '#fbe6d3', ink: '#74340f', words: 'পঞ্চাশ টাকা' },
  20: { dark: '#2f7d4f', mid: '#7cc497', light: '#def3e4', ink: '#17502e', words: 'বিশ টাকা' },
  10: { dark: '#b0457a', mid: '#e190b6', light: '#fbe1ee', ink: '#74204b', words: 'দশ টাকা' }
};

export function noteStyle(denom: number): NoteStyle {
  return STYLES[denom] ?? { dark: '#44607c', mid: '#8fb0cf', light: '#e4eef7', ink: '#22384d', words: `${toBn(denom)} টাকা` };
}

/** Main colour of a note, for chips and bars in the UI. */
export const noteColor = (denom: number) => noteStyle(denom).mid;

type C = CanvasRenderingContext2D;

function rr(c: C, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/** Shapla (water lily), the national emblem flower, used as the watermark motif. */
function shapla(c: C, x: number, y: number, r: number, stroke: string, fill: string) {
  c.save();
  c.translate(x, y);
  c.strokeStyle = stroke;
  c.fillStyle = fill;
  c.lineWidth = Math.max(1, r * 0.04);
  for (let ring = 0; ring < 2; ring++) {
    const n = ring === 0 ? 10 : 6;
    const len = ring === 0 ? r : r * 0.62;
    for (let i = 0; i < n; i++) {
      c.save();
      c.rotate((i / n) * Math.PI * 2 + ring * 0.3);
      c.beginPath();
      c.moveTo(0, 0);
      c.quadraticCurveTo(len * 0.28, -len * 0.55, 0, -len);
      c.quadraticCurveTo(-len * 0.28, -len * 0.55, 0, 0);
      c.fill();
      c.stroke();
      c.restore();
    }
  }
  c.beginPath();
  c.arc(0, 0, r * 0.16, 0, Math.PI * 2);
  c.fillStyle = stroke;
  c.fill();
  c.restore();
}

/** National Martyrs' Memorial style silhouette: nested isosceles prisms. */
function monument(c: C, x: number, base: number, w: number, h: number, color: string) {
  c.save();
  c.fillStyle = color;
  for (let i = 0; i < 4; i++) {
    const k = 1 - i * 0.2;
    c.globalAlpha = 0.28 + i * 0.16;
    c.beginPath();
    c.moveTo(x - (w / 2) * k, base);
    c.lineTo(x, base - h * (0.55 + i * 0.15));
    c.lineTo(x + (w / 2) * k, base);
    c.closePath();
    c.fill();
  }
  c.globalAlpha = 0.5;
  c.fillRect(x - w * 0.62, base, w * 1.24, h * 0.05);
  c.restore();
}

function guilloche(c: C, x: number, y: number, r: number, color: string) {
  c.save();
  c.strokeStyle = color;
  c.lineWidth = 1;
  for (let k = 0; k < 3; k++) {
    c.beginPath();
    for (let a = 0; a <= Math.PI * 2 + 0.01; a += 0.03) {
      const rad = r * (0.72 + 0.28 * Math.sin(a * (7 + k * 2) + k));
      const px = x + Math.cos(a) * rad;
      const py = y + Math.sin(a) * rad;
      if (a === 0) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
    c.stroke();
  }
  c.restore();
}

/** Paints one note face into the rectangle (0,0)-(w,h). */
export function paintNote(c: C, denom: number, w: number, h: number) {
  const st = noteStyle(denom);
  const u = h / 230; // design unit: artwork is laid out for a 512 x 230 note
  c.save();

  // paper
  const g = c.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, st.light);
  g.addColorStop(0.45, '#fffdf6');
  g.addColorStop(1, st.light);
  c.fillStyle = g;
  rr(c, 0, 0, w, h, 6 * u);
  c.fill();
  c.save();
  rr(c, 0, 0, w, h, 6 * u);
  c.clip();

  // colour wash on the right two thirds
  const g2 = c.createLinearGradient(w * 0.3, 0, w, 0);
  g2.addColorStop(0, 'rgba(255,255,255,0)');
  g2.addColorStop(0.5, st.mid + 'aa');
  g2.addColorStop(1, st.dark + 'dd');
  c.fillStyle = g2;
  c.fillRect(0, 0, w, h);

  // fine line pattern
  c.strokeStyle = st.dark + '2e';
  c.lineWidth = 1;
  for (let i = -h; i < w; i += 7 * u) {
    c.beginPath();
    c.moveTo(i, h);
    c.lineTo(i + h, 0);
    c.stroke();
  }
  guilloche(c, w * 0.52, h * 0.52, h * 0.44, st.dark + '55');
  guilloche(c, w * 0.52, h * 0.52, h * 0.3, st.ink + '44');

  // watermark window with shapla
  c.fillStyle = 'rgba(255,255,255,0.72)';
  c.beginPath();
  c.ellipse(w * 0.15, h * 0.52, h * 0.3, h * 0.36, 0, 0, Math.PI * 2);
  c.fill();
  shapla(c, w * 0.15, h * 0.52, h * 0.24, st.dark + '88', st.mid + '33');

  // monument
  monument(c, w * 0.52, h * 0.82, h * 0.62, h * 0.62, st.ink);

  // security thread
  c.fillStyle = st.ink + '66';
  for (let y = 0; y < h; y += 16 * u) c.fillRect(w * 0.335, y, 3 * u, 10 * u);

  // frame
  c.strokeStyle = st.dark;
  c.lineWidth = 3 * u;
  rr(c, 5 * u, 5 * u, w - 10 * u, h - 10 * u, 4 * u);
  c.stroke();
  c.strokeStyle = st.dark + '66';
  c.lineWidth = 1;
  rr(c, 10 * u, 10 * u, w - 20 * u, h - 20 * u, 3 * u);
  c.stroke();

  // texts
  c.textBaseline = 'middle';
  c.fillStyle = st.ink;
  c.textAlign = 'center';
  c.font = `bold ${22 * u}px ${BN_FONT}`;
  c.fillText('বাংলাদেশ ব্যাংক', w * 0.52, 30 * u);
  c.font = `${12 * u}px ${BN_FONT}`;
  c.fillText('চাহিবামাত্র ইহার বাহককে দিতে বাধ্য থাকিবে', w * 0.52, 50 * u);

  // big Bangla numeral top-left, western numeral right
  c.textAlign = 'left';
  c.font = `bold ${40 * u}px ${BN_FONT}`;
  c.fillStyle = st.dark;
  c.fillText(toBn(denom), 20 * u, 36 * u);
  c.textAlign = 'right';
  c.font = `bold ${58 * u}px Georgia, "Times New Roman", serif`;
  c.fillStyle = '#ffffff';
  c.strokeStyle = st.ink;
  c.lineWidth = 2.5 * u;
  c.strokeText(String(denom), w - 22 * u, h * 0.5);
  c.fillText(String(denom), w - 22 * u, h * 0.5);

  c.textAlign = 'right';
  c.fillStyle = '#ffffff';
  c.font = `bold ${19 * u}px ${BN_FONT}`;
  c.fillText(st.words, w - 22 * u, h - 46 * u);
  c.font = `bold ${13 * u}px Arial, sans-serif`;
  c.fillText('TAKA', w - 22 * u, h - 24 * u);

  c.textAlign = 'left';
  c.fillStyle = st.ink;
  c.font = `bold ${30 * u}px ${BN_FONT}`;
  c.fillText(`৳${toBn(denom)}`, 20 * u, h - 30 * u);

  // serial + specimen
  c.font = `${11 * u}px "Courier New", monospace`;
  c.fillStyle = '#9b1c1c';
  c.textAlign = 'left';
  c.fillText(`কখ ${toBn(String(denom * 7919 + 1234567).padStart(7, '0').slice(0, 7))}`, w * 0.36, h - 22 * u);
  c.save();
  c.translate(w * 0.52, h * 0.6);
  c.rotate(-0.16);
  c.textAlign = 'center';
  c.font = `bold ${17 * u}px Arial, sans-serif`;
  c.fillStyle = 'rgba(155,28,28,0.55)';
  c.fillText('SPECIMEN • নমুনা', 0, 0);
  c.restore();

  c.restore();
  c.restore();
}

const cache = new Map<string, HTMLCanvasElement>();

/** Cached note bitmap (default 512 x 230). */
export function noteCanvas(denom: number, w = 512, h = 230): HTMLCanvasElement {
  const key = `${denom}:${w}x${h}`;
  let cv = cache.get(key);
  if (!cv) {
    cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const c = cv.getContext('2d');
    if (c) paintNote(c, denom, w, h);
    cache.set(key, cv);
  }
  return cv;
}

const urlCache = new Map<number, string>();

/** PNG data URL of a note, for <img> tags in the HTML panels. */
export function noteUrl(denom: number): string {
  let u = urlCache.get(denom);
  if (!u) {
    u = noteCanvas(denom, 384, 172).toDataURL('image/png');
    urlCache.set(denom, u);
  }
  return u;
}

/** Fonts load lazily; call once they are ready so cached notes are repainted with Bangla glyphs. */
export function resetNoteCache() {
  cache.clear();
  urlCache.clear();
}
