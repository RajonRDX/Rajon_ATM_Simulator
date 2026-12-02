// WebAudio Synthesizer for authentic NCR ATM hardware sounds (No external MP3 files required)

class AtmSoundEngine {
  private ctx: AudioContext | null = null;
  public muted: boolean = false;

  private getContext(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  // Standard EPP / FDK tactile key beep
  playKeyBeep(freq = 1350, durationMs = 55) {
    const ctx = this.getContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000);
  }

  // Attention double-beep (Take Card / Take Cash / Timeout C00)
  playAttentionBeep() {
    this.playKeyBeep(1650, 90);
    setTimeout(() => this.playKeyBeep(1950, 110), 120);
  }

  // Error / Bad PIN / Command Reject tone
  playErrorBeep() {
    this.playKeyBeep(340, 220);
  }

  // Mechanical Cash Dispenser note counting + shutter opening sound
  playCashDispenseMotor(noteCount: number = 4) {
    const ctx = this.getContext();
    if (!ctx) return;
    const clicks = Math.min(Math.max(noteCount, 2), 14);
    for (let i = 0; i < clicks; i++) {
      setTimeout(() => {
        this.playKeyBeep(220 + (i % 3) * 40, 35);
      }, i * 75);
    }
    // Shutter clunk open at end of bill pick
    setTimeout(() => {
      this.playKeyBeep(520, 120);
    }, clicks * 75 + 60);
  }
}

export const atmAudio = new AtmSoundEngine();
