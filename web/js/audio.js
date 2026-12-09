// Mic analyser + band-split onset detector (port of obsFxLens beat-detector):
// bands full / bass <140 Hz / mids 300-2.5k / highs >5k, onset when energy > ratio x ~1 s
// running average and rising, with min interval and a silence gate.
// Without a mic it synthesises a 124 BPM pattern so everything still moves.

const N = 512;
const BANDS = ['full', 'bass', 'mid', 'high'];

export class AudioEngine {
  constructor() {
    this.ok = false;
    this.fft = new Uint8Array(N);
    this.wave = new Uint8Array(N);
    this.tex = new Uint8Array(N * 2);
    this.level = { full: 0, bass: 0, mid: 0, high: 0 };   // auto-gained loudness 0..1
    this.flash = { full: 0, bass: 0, mid: 0, high: 0 };   // beat flashes 0..1
    this.st = {};
    for (const b of BANDS) this.st[b] = { avg: 0.01, prev: 0, last: -10, peak: 0.05, count: 0 };
    this.sensitivity = 1.0;
    this.listeners = [];
    this.bassTimes = [];
    this.bpm = 0;
    this.binHz = 48000 / (N * 2);
  }

  onBeat(fn) { this.listeners.push(fn); }

  async start() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = this.ctx.createMediaStreamSource(stream);
      this.an = this.ctx.createAnalyser();
      this.an.fftSize = N * 2;
      this.an.smoothingTimeConstant = 0.55;
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      src.connect(this.an);
      this.an.connect(mute);          // WebKit only pulls analysers that reach the destination
      mute.connect(this.ctx.destination);
      this.binHz = this.ctx.sampleRate / (N * 2);
      this.ok = true;
      this.resume();
      // if the mic goes away (device change), fall back and try again
      stream.getAudioTracks().forEach(t => t.addEventListener('ended', () => { this.ok = false; this.retry(); }));
    } catch (e) {
      console.warn('mic unavailable, using synthetic beat', e);
      this.binHz = 48000 / (N * 2);
      this.retry();
    }
  }

  // keep asking: permission may be granted later in System Settings
  retry() {
    clearTimeout(this.retryT);
    this.retryT = setTimeout(() => { if (!this.ok) this.start(); }, 4000);
  }

  resume() { if (this.ctx && this.ctx.state !== 'running') this.ctx.resume(); }

  synth(t) {
    const bpm = 124, beat = (t * bpm / 60);
    const ph = beat % 1, kick = Math.exp(-ph * 9), hat = Math.exp(-((beat * 2) % 1) * 18) * 0.6;
    const snare = (Math.floor(beat) % 2 === 1) ? Math.exp(-ph * 7) : 0;
    for (let i = 0; i < N; i++) {
      const x = i / N;
      let v = 0.18 * Math.exp(-x * 4) + 0.05 * Math.random();
      if (i < 6) v += kick * 0.9;
      else if (i > 12 && i < 100) v += snare * 0.45 * (1 - x) + 0.08 * Math.sin(t * 2 + i * 0.3) ** 2;
      else if (i > 200) v += hat * 0.35;
      this.fft[i] = Math.min(255, v * 255);
      this.wave[i] = 128 + 90 * Math.sin(i * 0.12 + t * 9) * (0.3 + kick * 0.7) * Math.sin(i * 0.013);
    }
  }

  bandEnergy(lo, hi) {
    const a = Math.max(0, Math.floor(lo / this.binHz)), b = Math.min(N - 1, Math.ceil(hi / this.binHz));
    let s = 0;
    for (let i = a; i <= b; i++) { const v = this.fft[i] / 255; s += v * v * v; }
    return s / Math.max(1, b - a + 1);
  }

  update(t, dt) {
    // WebKit may start the context suspended; keep nudging it
    if (this.ok && this.ctx.state !== 'running' && t - (this.lastResume || 0) > 1) { this.lastResume = t; this.ctx.resume(); }
    if (this.ok && this.ctx.state === 'running') {
      this.an.getByteFrequencyData(this.fft);
      this.an.getByteTimeDomainData(this.wave);
    } else this.synth(t);
    this.tex.set(this.fft, 0);
    this.tex.set(this.wave, N);

    const e = {
      full: this.bandEnergy(20, 16000),
      bass: this.bandEnergy(20, 140),
      mid: this.bandEnergy(300, 2500),
      high: this.bandEnergy(5000, 16000),
    };
    const ratio = 1.25 + 0.6 / Math.max(0.3, this.sensitivity);
    const minInt = { full: 0.12, bass: 0.18, mid: 0.12, high: 0.08 };
    for (const b of BANDS) {
      const s = this.st[b], v = Number.isFinite(e[b]) ? e[b] : 0;
      s.avg += (v - s.avg) * Math.min(1, dt / 1.0);
      s.peak = Math.max(v, s.peak * Math.exp(-dt / 4));
      this.level[b] = Math.min(1, v / Math.max(s.peak, 1e-4));
      this.flash[b] *= Math.exp(-dt * 4);
      if (v > s.avg * ratio && v > s.prev && v > 0.002 && t - s.last > minInt[b]) {
        s.last = t;
        s.count++;
        this.flash[b] = 1;
        if (b === 'bass') this.tempo(t);
        for (const fn of this.listeners) fn(b, s.count);
      }
      s.prev = v;
    }
  }

  tempo(t) {
    this.bassTimes.push(t);
    if (this.bassTimes.length > 24) this.bassTimes.shift();
    const iv = [];
    for (let i = 1; i < this.bassTimes.length; i++) {
      let d = this.bassTimes[i] - this.bassTimes[i - 1];
      while (d > 0 && d < 0.33) d *= 2;
      while (d > 1.0) d /= 2;
      if (d > 0.33) iv.push(d);
    }
    if (iv.length > 3) {
      iv.sort((a, b) => a - b);
      this.bpm = Math.round(60 / iv[iv.length >> 1]);
    }
  }
}
