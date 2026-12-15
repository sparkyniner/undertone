// Node: frame delivery through the simulated room (tests/channel.js), for each modem and condition.
//   node tests/test-air.js "$PWD" [trials] [engine names…]      FRAME=200 sets the frame size (default 60 bytes)
const dir = process.argv[2], TRIALS = +process.argv[3] || 20, only = process.argv.slice(4);
global.RS = require(dir + '/rs.js');
const { channel, scene, SCENES, rng } = require(dir + '/tests/channel.js');
const fs0 = 48000, engines = {};
try { const Old = require(dir + '/tests/old-quiet.js'); engines['old silent'] = { make: fs => new Old(fs, { f0: 19000, symbolSec: 4096 / 48000 }), enc: (e, b) => e.encode(b, 0.5) }; } catch (_) {}
try { const Air = require(dir + '/air.js'); for (const m of [...Air.MODES.map(m => m.name), 'CHIRP6', 'CHIRP7', 'CHIRP8', 'CHIRP9']) engines[m] = { make: fs => new Air(fs), enc: (e, b) => e.encode(b, m, 0.5) }; } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
const variants = [['', {}], ['@44.1k', { outFs: 44100, ppm: 80 }]];
const r = rng(42), payload = n => Uint8Array.from({ length: n }, () => Math.floor(r() * 256));
const eq = (a, b) => a && a.length === b.length && a.every((v, i) => v === b[i]);
let fail = false;
for (const [name, E] of Object.entries(engines)) {
  if (only.length && !only.some(o => name.includes(o))) continue;
  const size = +process.env.FRAME || 60, tx = E.make(fs0), bytes = payload(size), wf = E.enc(tx, bytes), secs = wf.length / fs0;
  console.log('\n' + name + ' — ' + size + '-byte frame, ' + secs.toFixed(1) + ' s on air, ' + (size / secs).toFixed(1) + ' B/s net');
  // Same speaker volume for every mode: the noise is set against a one-tone signal at that volume, so a mode whose
  // signal is quieter on average (many tones at once) gets the lower signal-to-noise ratio it would really have.
  let p2 = 0; for (const v of wf) p2 += v * v; const loud = (0.5 / Math.SQRT2) / Math.sqrt(p2 / wf.length);
  if (loud > 1.2) console.log('  (average level ' + (20 * Math.log10(1 / loud)).toFixed(1) + ' dB below a one-tone mode at the same volume)');
  for (const [vn, extra] of variants) for (const sc of (process.env.SCENES ? process.env.SCENES.split(',') : Object.keys(SCENES))) {
    let ok = 0, wrong = 0;
    for (let t = 0; t < TRIALS; t++) {
      const sn = scene(sc, t + 1, extra); sn.noise = (sn.noise || 0) * loud;
      const y = channel(wf, fs0, sn), rx = E.make(extra.outFs || fs0); let got = null, n = 0; rx.onFrame = f => { got = f; n++; };
      for (let o = 0; o < y.length; o += 1024) rx.feed(y.subarray(o, Math.min(o + 1024, y.length)));
      if (eq(got, bytes) && n === 1) ok++; else if (got) wrong++;
    }
    console.log('  ' + (sc + vn).padEnd(13) + String(ok).padStart(3) + '/' + TRIALS + (wrong ? '   WRONG DATA DELIVERED: ' + wrong : ''));
    if (wrong) fail = true;
  }
}
if (fail) process.exitCode = 1;
