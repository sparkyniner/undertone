// Node: is each speed inaudible? Sound people can hear lies below about 17–18 kHz (adults rarely hear above 16).
// Each speed's transmission at full volume, its spectrum averaged over the whole frame (Welch, 4096-point Hann
// windows); the loudest part of any 100 Hz band below 17 kHz, and below 18 kHz, compared with the speed's own band.
// A speed passes if everything below 17 kHz is at least 60 dB under its own signal (a 60 dB drop is a thousandth of
// the amplitude: from loud to below the noise of a quiet room).
//   node tests/test-quiet.js "$PWD"
const dir = process.argv[2]; global.RS = require(dir + '/rs.js'); const Air = require(dir + '/air.js');
const FS = 48000, NF = 4096;
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) { const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const p = i + k, q = p + len / 2, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
      re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } } }
}
function spectrum(x) {
  const P = new Float64Array(NF / 2), w = Float64Array.from({ length: NF }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NF)); let n = 0;
  for (let o = 0; o + NF <= x.length; o += NF / 2) { const re = new Float64Array(NF), im = new Float64Array(NF); for (let i = 0; i < NF; i++) re[i] = x[o + i] * w[i]; fft(re, im); for (let k = 0; k < NF / 2; k++) P[k] += re[k] * re[k] + im[k] * im[k]; n++; }
  return P.map(v => v / n);
}
const band = (P, lo, hi) => { let m = 0; const step = 100; for (let f = lo; f < hi; f += step) { let s = 0; for (let k = Math.floor(f / FS * NF); k < Math.floor((f + step) / FS * NF); k++) s += P[k]; m = Math.max(m, s); } return m; };
const db = v => 10 * Math.log10(v);
const bytes = Uint8Array.from({ length: 50 }, (_, i) => (i * 73 + 11) & 255), modes = ['CHIRP9', 'CHIRP8', 'CHIRP7', 'CHIRP6', 'SILENT', 'FAST', 'TURBO', 'W16', 'W32', 'W64'];
// two bands: the quiet one must leave nothing below 17 kHz, the strong one (17.1–18.6 kHz, meant to be faintly
// audible to young ears at most) nothing below 15.5 kHz
let bad = [];
for (const [bn, f0, edge, lo, hi] of [['quiet band', 18937.5, 17000, 18500, 21000], ['strong band', 17062.5, 15500, 16600, 19200]]) {
  console.log(bn + '\nspeed    own band   loudest 100 Hz below ' + edge / 1000 + ' kHz   peak level');
  for (const m of modes) {
    let wf; try { wf = new Air(FS, f0).encode(bytes, m, 1); } catch (e) { continue; }
    const P = spectrum(wf), own = band(P, lo, hi), below = band(P, 20, edge);
    const peak = wf.reduce((a, v) => Math.max(a, Math.abs(v)), 0), d = db(below / own);
    const ok = d <= -60; if (!ok) bad.push(m + ' (' + bn + ')');
    console.log(m.padEnd(8), '   0 dB', ('   ' + d.toFixed(0) + ' dB').padStart(18), ('   ' + peak.toFixed(2)).padStart(12), ok ? '' : '  ← leaks below the band');
  }
}
// the speeds meant for automatic use must pass
const auto = bad.filter(m => m.startsWith('CHIRP') || m.startsWith('FAST') || m.startsWith('SILENT'));
if (auto.length) { console.log('FAIL: leakage below the band in ' + auto.join(', ')); process.exitCode = 1; }
else console.log('quiet tests passed' + (bad.length ? ' (louder below the band, manual only: ' + bad.join(', ') + ')' : ''));
