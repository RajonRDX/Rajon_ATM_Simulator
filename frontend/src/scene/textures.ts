import * as THREE from 'three';
import type { CardInfo } from '../atm/types';
import { noteCanvas } from '../atm/notes';
import { renderReceipt, type RLine } from '../atm/receipt';

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export function tex(c: HTMLCanvasElement): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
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

export function labelTexture(text: string, bg: string, fg: string, size = 54): THREE.CanvasTexture {
  const cv = makeCanvas(128, 96);
  const c = cv.getContext('2d')!;
  c.fillStyle = bg;
  c.fillRect(0, 0, 128, 96);
  const g = c.createLinearGradient(0, 0, 0, 96);
  g.addColorStop(0, 'rgba(255,255,255,0.35)');
  g.addColorStop(0.5, 'rgba(255,255,255,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.25)');
  c.fillStyle = g;
  c.fillRect(0, 0, 128, 96);
  c.fillStyle = fg;
  c.font = `bold ${size}px Arial, sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, 64, 50);
  return tex(cv);
}

export function arrowTexture(dir: 'left' | 'right'): THREE.CanvasTexture {
  const cv = makeCanvas(128, 64);
  const c = cv.getContext('2d')!;
  const g = c.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0, '#d7dce2');
  g.addColorStop(1, '#8b939d');
  c.fillStyle = g;
  c.fillRect(0, 0, 128, 64);
  c.fillStyle = '#1f2937';
  c.beginPath();
  if (dir === 'left') {
    c.moveTo(34, 32);
    c.lineTo(78, 10);
    c.lineTo(78, 54);
  } else {
    c.moveTo(94, 32);
    c.lineTo(50, 10);
    c.lineTo(50, 54);
  }
  c.closePath();
  c.fill();
  return tex(cv);
}

export function headerTexture(): THREE.CanvasTexture {
  // [atm_ndc_enterprise_v4] High-DPI 2048x300 fascia sign so Rajon_Simulator renders razor-sharp
  const cv = makeCanvas(2048, 300);
  const c = cv.getContext('2d')!;
  const g = c.createLinearGradient(0, 0, 2048, 0);
  g.addColorStop(0, '#072740');
  g.addColorStop(0.55, '#0b4a6f');
  g.addColorStop(1, '#086985');
  c.fillStyle = g;
  c.fillRect(0, 0, 2048, 300);

  c.fillStyle = 'rgba(255,255,255,0.10)';
  c.fillRect(0, 0, 2048, 8);
  c.fillStyle = '#ffd23f';
  c.fillRect(0, 276, 2048, 24);

  c.save();
  c.shadowColor = 'rgba(0, 0, 0, 0.55)';
  c.shadowBlur = 12;
  c.shadowOffsetY = 4;
  c.fillStyle = '#ffffff';
  c.font = '800 124px "Segoe UI", Arial, sans-serif';
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  c.fillText('Rajon_Simulator', 84, 142);
  c.restore();

  c.font = '700 64px "Segoe UI", Arial, sans-serif';
  c.fillStyle = '#bae6fd';
  c.textAlign = 'right';
  c.textBaseline = 'middle';
  c.fillText('ATM  •  24 / 7', 1964, 142);

  const t = tex(cv);
  t.anisotropy = 16;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

export function noteTexture(denom: number): THREE.CanvasTexture {
  return tex(noteCanvas(denom));
}

export function cardTexture(card: CardInfo): THREE.CanvasTexture {
  const cv = makeCanvas(512, 324);
  const c = cv.getContext('2d')!;
  const first = card.pan[0];
  const [a, b] = first === '4' ? ['#1e3a8a', '#38bdf8'] : first === '5' || first === '2' ? ['#7c2d12', '#fb923c'] : ['#064e3b', '#34d399'];
  const g = c.createLinearGradient(0, 0, 512, 324);
  g.addColorStop(0, a);
  g.addColorStop(1, b);
  c.fillStyle = g;
  rr(c, 0, 0, 512, 324, 28);
  c.fill();
  /* [EMV_ISO7816_CHIP_RENDER] Metallic ISO 7816 6-pad EMV contact chip */
  const cg = c.createLinearGradient(40, 100, 118, 160);
  cg.addColorStop(0, '#f8e08e');
  cg.addColorStop(0.45, '#d4af37');
  cg.addColorStop(1, '#9f7a1c');
  c.fillStyle = cg;
  rr(c, 40, 100, 78, 60, 10);
  c.fill();
  c.strokeStyle = '#6b4f0b';
  c.lineWidth = 2;
  c.stroke();
  c.beginPath();
  c.moveTo(40, 120); c.lineTo(66, 120);
  c.moveTo(40, 140); c.lineTo(66, 140);
  c.moveTo(92, 120); c.lineTo(118, 120);
  c.moveTo(92, 140); c.lineTo(118, 140);
  c.moveTo(66, 100); c.lineTo(66, 160);
  c.moveTo(92, 100); c.lineTo(92, 160);
  c.stroke();
  rr(c, 69, 114, 20, 32, 5);
  c.stroke();
  c.fillStyle = '#ffffff';
  c.font = 'bold 30px Arial, sans-serif';
  c.textAlign = 'left';
  c.fillText('DEBIT', 40, 56);
  c.font = 'bold 34px "Courier New", monospace';
  c.fillText(card.pan.replace(/(\d{4})(?=\d)/g, '$1 '), 40, 218);
  c.font = '24px "Courier New", monospace';
  c.fillText(card.name, 40, 270);
  c.textAlign = 'right';
  c.fillText(`${card.expiry.slice(2)}/${card.expiry.slice(0, 2)}`, 472, 270);
  // scheme mark
  if (first === '4') {
    c.font = 'italic bold 44px Arial, sans-serif';
    c.fillText('VISA', 472, 60);
  } else if (first === '5' || first === '2') {
    c.fillStyle = '#ef4444';
    c.beginPath();
    c.arc(420, 50, 26, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = 'rgba(250,204,21,0.9)';
    c.beginPath();
    c.arc(452, 50, 26, 0, Math.PI * 2);
    c.fill();
  }
  return tex(cv);
}

export const PAPER_W = 0.1;

export function receiptTexture(rows: RLine[], cols = 32): { texture: THREE.CanvasTexture; length: number } {
  const r = renderReceipt(rows, cols, 1);
  return { texture: tex(r.canvas), length: (r.height / r.width) * PAPER_W };
}
