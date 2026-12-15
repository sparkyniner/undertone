// channel.js — a simulated room between a phone speaker and a phone microphone, for modem tests.
// Not a model of any particular room: it produces the impairments that are known to break acoustic data links,
// with adjustable severity, so two modem designs can be compared on the same conditions.
//   early reflections  → notches in the frequency response (some tones nearly vanish for the whole frame)
//   diffuse reverb     → every symbol leaks into the following ones
//   tilt               → small speakers get weaker with every kHz above ~19 kHz
//   noise, clicks      → broadband hiss and short loud bursts
//   ppm / outFs        → the two devices' sample clocks differ slightly, or one runs at 44.1 kHz
//   drops              → the receiving browser loses blocks of samples (dropFill: the gap is noticed and filled with silence)
function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = 2 * Math.PI / len * (inverse ? 1 : -1), wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) { const a = i + k, b = a + len / 2, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
function rng(seed) { let s = seed >>> 0 || 1; const u = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296; u.gauss = () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u()); return u; }

// x: Float32Array at fs. Returns Float32Array at o.outFs (default fs), with o.lead/o.tail seconds of room noise around it.
function channel(x, fs, o = {}) {
  const r = rng(o.seed || 1), lead = Math.round((o.lead ?? 0.5) * fs), tail = Math.round((o.tail ?? 0.6) * fs);
  const rt60 = o.rt60 || 0, hLen = Math.max(1, Math.round((rt60 ? rt60 : 0.03) * fs));
  const h = new Float64Array(hLen); h[0] = 1;
  for (const e of o.reflections || []) { const d = Math.round(e.ms / 1000 * fs); if (d < hLen) h[d] += (e.sign || 1) * Math.pow(10, e.db / 20); }
  if (rt60) { const t = new Float64Array(hLen); let en = 0; const start = Math.round(0.004 * fs);
    for (let i = start; i < hLen; i++) { t[i] = r.gauss() * Math.exp(-6.9 * i / (rt60 * fs)); en += t[i] * t[i]; }
    const g = Math.sqrt(Math.pow(10, -(o.drr ?? 10) / 10) / en); for (let i = start; i < hLen; i++) h[i] += t[i] * g; }
  let n = 1; while (n < x.length + hLen) n <<= 1;
  const xr = new Float64Array(n), xi = new Float64Array(n), hr = new Float64Array(n), hi = new Float64Array(n);
  xr.set(x); hr.set(h); fft(xr, xi); fft(hr, hi);
  const tilt = o.tilt || 0, knee = o.knee || 19000, ripple = o.ripple || 0, rp = [r() * 6.28, r() * 6.28, 300 + r() * 500];
  for (let k = 0; k <= n / 2; k++) {
    const f = k * fs / n; let db = -tilt * Math.max(0, (f - knee) / 1000) + ripple * Math.sin(rp[0] + f / rp[2]);
    if (o.cutoff && f > o.cutoff) db -= 60 * (f - o.cutoff) / 1000;
    const g = Math.pow(10, db / 20), a = xr[k] * hr[k] - xi[k] * hi[k], b = xr[k] * hi[k] + xi[k] * hr[k];
    xr[k] = a * g; xi[k] = b * g; if (k && k < n / 2) { xr[n - k] = xr[k]; xi[n - k] = -xi[k]; }
  }
  fft(xr, xi, true);
  const len = x.length + hLen; let pw = 0; for (let i = 0; i < len; i++) pw += xr[i] * xr[i];
  const rms = Math.sqrt(pw / x.length), sigma = (o.noise || 0) * (o.refRms || rms);
  let y = new Float32Array(lead + len + tail);
  for (let i = 0; i < y.length; i++) y[i] = (i >= lead && i < lead + len ? xr[i - lead] : 0) + (sigma ? r.gauss() * sigma : 0);
  for (let c = 0; c < (o.clicks || 0); c++) { const at = lead + Math.floor(r() * len), w = Math.round(fs * (0.005 + r() * 0.025)), a = (o.clickLevel || 8) * rms; for (let i = at; i < Math.min(y.length, at + w); i++) y[i] += r.gauss() * a; }
  const ratio = (fs / (o.outFs || fs)) * (1 + (o.ppm || 0) * 1e-6);
  if (Math.abs(ratio - 1) > 1e-9) {   // windowed-sinc resampling (8 taps each side)
    const out = new Float32Array(Math.floor((y.length - 20) / ratio)), cut = Math.min(1, 1 / ratio);
    for (let i = 0; i < out.length; i++) { const p = i * ratio, j = Math.floor(p); let acc = 0;
      for (let k = j - 7; k <= j + 8; k++) { if (k < 0 || k >= y.length) continue; const d = (p - k) * cut, w = 0.5 + 0.5 * Math.cos(Math.PI * (p - k) / 8.5);
        acc += y[k] * (Math.abs(d) < 1e-9 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d)) * w * cut; }
      out[i] = acc; }
    y = out;
  }
  for (let d = 0; d < (o.drops || 0); d++) { const at = lead + Math.floor(r() * (y.length - lead - tail)), nDrop = o.dropLen || 1024; if (o.dropFill) y.fill(0, at, at + nDrop); else y = Float32Array.from([...y.subarray(0, at), ...y.subarray(at + nDrop)]); }
  return y;
}
// Conditions of increasing difficulty; each call draws a new random room of that kind.
// Reflections get weaker the later they arrive (longer path, more absorption): level = -(base + perMs·delay) ± spread dB.
const refl = (r, n, maxMs, base, perMs, spread = 3) => Array.from({ length: n }, () => { const ms = 0.2 + r() * maxMs; return { ms, db: -(base + perMs * ms) + (r() * 2 - 1) * spread, sign: r() < 0.5 ? -1 : 1 }; });
const SCENES = {
  clean: (r) => ({ noise: 0.3 }),                                                                                       // no room at all
  near:  (r) => ({ reflections: refl(r, 2, 3, 6, 1.0), rt60: 0.3, drr: 18, tilt: 6, ripple: 2, noise: 0.2 }),           // phones side by side, 10–20 cm: direct sound dominates and is ~8 dB louder than on the desk
  desk:  (r) => ({ reflections: refl(r, 3, 6, 3, 0.8), rt60: 0.2, drr: 9, tilt: 6, ripple: 2, noise: 0.5 }),           // two phones on a table, facing
  room:  (r) => ({ reflections: refl(r, 5, 20, 2, 0.6), rt60: 0.35, drr: 4, tilt: 10, ripple: 3, noise: 1.0 }),        // a metre or two apart in a furnished room
  away:  (r) => ({ reflections: refl(r, 5, 9, -6, 0.9), rt60: 0.35, drr: 0, tilt: 10, ripple: 3, noise: 1.0 }),        // speaker pointing away: reflections louder than the direct sound
  weak:  (r) => ({ reflections: refl(r, 3, 10, 3, 0.6), rt60: 0.25, drr: 6, tilt: 18, knee: 19300, ripple: 3, noise: 1.0 }),   // speaker falls off steeply above 19.3 kHz
  hard:  (r) => ({ reflections: refl(r, 5, 25, 1, 0.25), rt60: 0.45, drr: 1, tilt: 12, ripple: 4, noise: 1.5, clicks: 2 }),   // large bare room, strong late echoes, clicks
};
function scene(name, seed, extra = {}) { const r = rng(seed * 7919 + 13); return { ...SCENES[name](r), seed, ...extra }; }
module.exports = { channel, scene, SCENES, rng, fft };
