// WebAudio synthesiser for ATM hardware sounds (no audio files needed)
class AtmSound {
  private ctx: AudioContext | null = null;
  muted = false;

  private get(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  tone(freq: number, ms: number, type: OscillatorType = 'sine', vol = 0.12, delayMs = 0) {
    const ctx = this.get();
    if (!ctx) return;
    const t0 = ctx.currentTime + delayMs / 1000;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.0008, t0 + ms / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + ms / 1000 + 0.02);
  }

  key() {
    this.tone(1350, 55);
  }
  fdk() {
    this.tone(1100, 60, 'triangle');
  }
  attention() {
    this.tone(1650, 90);
    this.tone(1950, 110, 'sine', 0.12, 130);
  }
  error() {
    this.tone(320, 240, 'square', 0.08);
  }
  cardMove() {
    for (let i = 0; i < 6; i++) this.tone(180 + i * 12, 45, 'sawtooth', 0.04, i * 55);
  }
  motor(notes: number) {
    const clicks = Math.min(Math.max(notes, 3), 16);
    for (let i = 0; i < clicks; i++) this.tone(210 + (i % 3) * 40, 38, 'square', 0.05, i * 80);
  }
  /** quick flutter of clicks while notes are counted */
  count(n: number) {
    const k = Math.min(Math.max(n, 2), 14);
    for (let i = 0; i < k; i++) this.tone(520 + (i % 5) * 35, 26, 'square', 0.035, i * 45);
  }
  shutter() {
    this.tone(480, 120, 'sawtooth', 0.05);
    this.tone(300, 150, 'sawtooth', 0.04, 90);
  }
  printer(ms = 2000) {
    const n = Math.floor(ms / 55);
    for (let i = 0; i < n; i++) this.tone(130 + (i % 4) * 25, 40, 'sawtooth', 0.035, i * 55);
  }
  tear() {
    this.tone(900, 40, 'sawtooth', 0.04);
    this.tone(700, 60, 'sawtooth', 0.04, 40);
  }
}

export const sound = new AtmSound();
