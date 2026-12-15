// quiet.js — near-silent modem: 16-tone MFSK above 18 kHz, one tone at a time (no audible
// intermodulation), raised-cosine edges (no clicks), Reed-Solomon FEC.
// Tones are absolute frequencies (f0 + i·125 Hz), so devices with different sample rates agree.
// Frame: [0,15]×3 (timing) · sweep 0..15 (sync + per-tone calibration) · len byte · RS(len+nsym) bytes.
// Each byte = 2 symbols. Symbol = N samples (2048 → ~11.7 B/s at 48 kHz; 4096 → half speed, +3 dB).

const RS = global.RS || require("./../rs.js");
class QuietEngine {
  constructor(sampleRate, opts = {}) {
    this.fs = sampleRate;
    this.symbolSec = opts.symbolSec || 2048 / 48000;          // symbol duration in seconds (absolute, like the tones)
    this.N = Math.round(this.fs * this.symbolSec);
    this.f0 = opts.f0 || 20000;
    this.spacing = 125;
    this.tones = 16;
    this.nsym = 8;
    this.hop = Math.round(this.N / 4);
    this.ramp = Math.round(this.fs * 0.002);
    this.onFrame = () => {};
    this.freqs = Array.from({ length: this.tones }, (_, i) => this.f0 + i * this.spacing);
    this.coeffs = this.freqs.map(f => 2 * Math.cos(2 * Math.PI * f / this.fs));
    this.maxFreq = this.freqs[this.tones - 1];
    this.PRE = [0, 15, 0, 15, 0, 15];
    this.SWEEP = Array.from({ length: 16 }, (_, i) => i);
    this.HEAD = this.PRE.length + this.SWEEP.length;
    this.ring = new Float32Array(this.N * 64);
    this.wpos = 0; this.total = 0; this.lastProcessed = 0;
    this.hist = [];
    this.gain = new Float32Array(this.tones).fill(1);
    this.noise = 1e-4; this.lastTone = 0; this.busyUntil = 0;
    this._resetRx();
  }

  bytesPerSecond() { return this.fs / this.N / 2; }
  airtime(n) { return (this.HEAD + 2 * (1 + n + this.nsym)) * this.N / this.fs + 0.1; }
  // carrier sense: a strong tone in our band recently, or a frame being received
  get busy() { return this.state === 'rx' || this.total < this.busyUntil; }

  // ---------- TX ----------
  symbolsFor(bytes) {
    const cw = RS.encode(bytes, this.nsym), syms = [...this.PRE, ...this.SWEEP];
    const push = b => { syms.push(b >> 4, b & 15); };
    push(bytes.length); for (const b of cw) push(b);
    return syms;
  }
  encode(bytes, volume = 0.5) {
    const syms = this.symbolsFor(bytes), out = new Float32Array(syms.length * this.N);
    let phase = 0;
    for (let s = 0; s < syms.length; s++) {
      const w = 2 * Math.PI * this.freqs[syms[s]] / this.fs;
      for (let i = 0; i < this.N; i++) {
        let env = 1;
        if (i < this.ramp) env = 0.5 - 0.5 * Math.cos(Math.PI * i / this.ramp);
        else if (i >= this.N - this.ramp) env = 0.5 - 0.5 * Math.cos(Math.PI * (this.N - i) / this.ramp);
        out[s * this.N + i] = volume * env * Math.sin(phase);
        phase += w; if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
      }
    }
    return out;
  }

  // ---------- RX ----------
  _resetRx() { this.state = 'idle'; this.symStart = 0; this.symbols = []; this.need = 0; }

  feed(f32) {
    for (let i = 0; i < f32.length; i++) { this.ring[this.wpos] = f32[i]; this.wpos = (this.wpos + 1) % this.ring.length; }
    this.total += f32.length;
    while (this.total - this.lastProcessed >= this.hop) {
      this.lastProcessed += this.hop;
      if (this.lastProcessed >= this.N) this._hopAt(this.lastProcessed);
    }
  }

  _mags(end) {
    const mags = new Float32Array(this.tones), start = end - this.N, R = this.ring.length;
    for (let t = 0; t < this.tones; t++) {
      const c = this.coeffs[t]; let s1 = 0, s2 = 0;
      for (let i = 0; i < this.N; i++) { const s0 = this.ring[(start + i) % R] + c * s1 - s2; s2 = s1; s1 = s0; }
      mags[t] = Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2));
    }
    return mags;
  }

  _hopAt(end) {
    const m = this._mags(end);
    // noise floor: slow average of the median tone magnitude; carrier sense: peak well above it
    const sorted = Float32Array.from(m).sort(); const med = sorted[this.tones >> 1], peak = sorted[this.tones - 1];
    this.noise = 0.98 * this.noise + 0.02 * med;
    if (peak > 6 * this.noise && peak > 1e-3) this.busyUntil = this.total + this.N;
    this.hist.push({ end, m }); if (this.hist.length > 160) this.hist.shift();
    if (this.state === 'idle') this._detect();
    else if (end >= this.symStart + this.N) this._readSymbol();
  }

  _dominant(m, gain) {
    let bi = 0, bv = -1;
    for (let i = 0; i < m.length; i++) { const v = m[i] / (gain ? gain[i] : 1); if (v > bv) { bv = v; bi = i; } }
    return bi;
  }
  _norm(m) { let t = 1e-9; for (let i = 0; i < m.length; i++) t += m[i]; return t; }

  _detect() {
    // Look for the 16-symbol sweep (64 hops) ending at a hop boundary in recent history.
    const H = this.hist, L = this.SWEEP.length * 4;
    if (H.length < L + 2) return;
    const scoreAt = e => {           // sweep ends at hop index e (exclusive)
      let score = 0;
      for (let k = 0; k < L; k++) {
        const h = H[e - L + k].m, want = this.SWEEP[k >> 2];
        if ((k & 3) === 1 || (k & 3) === 2) score += h[want] / this._norm(h);   // middle hops only (clean of edges)
      }
      return score / (L / 2);
    };
    // trigger when the score peaked two hops ago (so we have seen both sides of the peak)
    const e = H.length - 2;
    if (e < L) return;
    const s = scoreAt(e);
    if (s < 0.3) return;                                                  // chance level is 1/16
    for (let d = -2; d <= 2; d++) if (d !== 0 && e + d >= L && e + d <= H.length && scoreAt(e + d) > s) return;
    // fine timing: slide the boundary by fractions of a hop and keep the best sweep match
    const B0 = H[e - 1].end, Nn = this.N;
    let bestB = B0, bestV = -1, bestG = null;
    for (let d = -this.hop; d <= this.hop; d += Math.max(1, this.hop >> 2)) {
      const B = B0 + d; if (B - this.SWEEP.length * Nn < this.total - this.ring.length + Nn) continue;
      const g = new Float32Array(this.tones); let v = 0;
      for (let t = 0; t < this.tones; t++) {
        const m = this._mags(B - (this.tones - 1 - t) * Nn);           // window exactly over sweep symbol t
        g[t] = m[t]; v += m[t] / this._norm(m);
      }
      if (v > bestV) { bestV = v; bestB = B; bestG = g; }
    }
    // calibration from the sweep, smoothed (speaker response is smooth) and limited to 9 dB of correction
    const sm = new Float32Array(this.tones);
    for (let t = 0; t < this.tones; t++) { const a = bestG[Math.max(0, t - 1)], b = bestG[t], c = bestG[Math.min(this.tones - 1, t + 1)]; sm[t] = (a + 2 * b + c) / 4; }
    const gmax = Math.max(...sm);
    for (let t = 0; t < this.tones; t++) this.gain[t] = Math.max(sm[t], 0.35 * gmax, 1e-6);
    this.state = 'rx';
    this.symStart = bestB;                               // data starts right after the sweep
    this.symbols = []; this.need = 2;
  }

  _readSymbol() {
    // centre the analysis window on the symbol (skip the hop containing the edges)
    const m = this._mags(this.symStart + this.N);
    this.symbols.push(this._dominant(m, this.gain));
    this.symStart += this.N;
    if (this.symbols.length === 2 && this.need === 2) {
      const len = (this.symbols[0] << 4) | this.symbols[1];
      if (len === 0 || len > 160) return this._resetRx();
      this.need = 2 + 2 * (len + this.nsym);
    }
    if (this.need > 2 && this.symbols.length >= this.need) {
      const n = (this.need - 2) / 2, cw = new Uint8Array(n);
      for (let i = 0; i < n; i++) cw[i] = (this.symbols[2 + 2 * i] << 4) | this.symbols[3 + 2 * i];
      const msg = RS.decode(cw, this.nsym);
      this._resetRx(); this.hist.length = 0;
      if (msg) this.onFrame(msg);
    }
  }

  // in-memory loopback for tests. `gainCurve` simulates an uneven speaker (per-tone multipliers).
  loopback(bytes, noise = 0, gainCurve = null, resampleTo = null) {
    let wf = this.encode(bytes, 0.5);
    if (gainCurve) {  // apply per-symbol gain according to the tone of that symbol
      const syms = this.symbolsFor(bytes);
      for (let s = 0; s < syms.length; s++) { const g = gainCurve[syms[s]]; for (let i = 0; i < this.N; i++) wf[s * this.N + i] *= g; }
    }
    let rx = this;
    if (resampleTo && resampleTo !== this.fs) {   // linear resample to another engine's rate
      rx = new QuietEngine(resampleTo, { f0: this.f0, symbolSec: this.symbolSec });
      const ratio = this.fs / resampleTo, out = new Float32Array(Math.floor(wf.length / ratio));
      for (let i = 0; i < out.length; i++) { const p = i * ratio, j = Math.floor(p), f = p - j; out[i] = wf[j] * (1 - f) + (wf[j + 1] || 0) * f; }
      wf = out;
    }
    const padded = new Float32Array(wf.length + rx.N * 10);
    for (let i = 0; i < padded.length; i++) padded[i] = (i >= rx.N * 3 && i - rx.N * 3 < wf.length ? wf[i - rx.N * 3] : 0) + (noise ? (Math.random() * 2 - 1) * noise : 0);
    let got = null; const prev = rx.onFrame; rx.onFrame = f => { got = f; };
    for (let o = 0; o < padded.length; o += 1024) rx.feed(padded.subarray(o, Math.min(o + 1024, padded.length)));
    rx.onFrame = prev; return got;
  }
}
if (typeof module !== 'undefined') module.exports = QuietEngine;
