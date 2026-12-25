export class AudioFx {
  constructor() {
    this.ctx = null;
    this.enabled = true;
  }

  ensure() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      this.ctx = new Ctx();
    }
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  setEnabled(value) {
    this.enabled = !!value;
    if (this.enabled) this.ensure();
  }

  _tone(freq, duration = 0.08, type = "sine", volume = 0.04, delay = 0) {
    if (!this.enabled) return;
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(volume, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  tick() {
    this._tone(640, 0.055, "square", 0.018);
  }

  freeze() {
    this._tone(220, 0.14, "triangle", 0.05);
    this._tone(440, 0.18, "sine", 0.04, 0.03);
  }

  star() {
    this._tone(880, 0.08, "sine", 0.035);
    this._tone(1320, 0.12, "sine", 0.03, 0.06);
  }

  win() {
    [523, 659, 784, 1046].forEach((f, i) => this._tone(f, 0.16, "sine", 0.045, i * 0.11));
  }

  fail() {
    this._tone(220, 0.12, "sawtooth", 0.03);
    this._tone(160, 0.18, "sawtooth", 0.025, 0.1);
  }

  click() {
    this._tone(420, 0.04, "sine", 0.02);
  }
}
