// Node: how far each speed reaches. The simulated room (tests/channel.js, "room": a metre or two apart in a furnished
// room) with more and more noise added: every 6 dB more noise is what doubling the distance does to the signal.
// For each speed, the most noise at which nearly every frame still arrives.
//   node tests/test-range.js "$PWD" [trials] [speed names…]        FRAME=24 sets the frame size (default 24 bytes)
const dir = process.argv[2], TRIALS = +process.argv[3] || 8, only = process.argv.slice(4);
global.RS = require(dir + '/rs.js');
const Air = require(dir + '/air.js'), { channel, scene, rng } = require(dir + '/tests/channel.js');
const modes = only.length ? only : ['SILENT', 'FAST', 'CHIRP6', 'CHIRP7', 'CHIRP8', 'CHIRP9'], SC = process.env.SCENE || 'room';
const r = rng(7), size = +process.env.FRAME || 24, bytes = Uint8Array.from({ length: size }, () => Math.floor(r() * 256));
const eq = (a, b) => a && a.length === b.length && a.every((v, i) => v === b[i]);
const reach = {}; let wrongAny = 0;
for (const mode of modes) {
  const wf = new Air(48000).encode(bytes, mode, 0.5), secs = wf.length / 48000, row = []; let best = null;
  for (let db = 0; db <= 36; db += 3) {
    let ok = 0, wrong = 0;
    for (let t = 0; t < TRIALS; t++) {
      const sn = scene(SC, 100 + t, t % 2 ? { outFs: 44100, ppm: 60 } : {}); sn.noise = (sn.noise || 0.3) * Math.pow(10, db / 20);
      const y = channel(wf, 48000, sn), rx = new Air(sn.outFs || 48000); let got = null; rx.onFrame = f => { if (!got) got = f; };
      for (let o = 0; o < y.length; o += 1024) rx.feed(y.subarray(o, Math.min(o + 1024, y.length)));
      if (eq(got, bytes)) ok++; else if (got) wrong++;
    }
    wrongAny += wrong; row.push('+' + db + ':' + ok + (wrong ? '!' + wrong : ''));
    if (ok >= TRIALS - 1) best = db;
    if (ok === 0) break;
  }
  reach[mode] = best;
  console.log(mode.padEnd(7), secs.toFixed(1).padStart(5) + ' s', '  ' + row.join(' '), '  →', best === null ? 'never reliable' : 'reliable up to +' + best + ' dB');
}
const base = reach.SILENT;
if (base !== null && base !== undefined) {
  console.log('\nReach compared with SILENT (each +6 dB ≈ twice the distance):');
  for (const m of modes) if (reach[m] !== null) console.log('  ' + m.padEnd(7) + ' ' + Math.pow(10, (reach[m] - base) / 20).toFixed(1) + '×');
}
if (wrongAny) { console.log('\nWRONG DATA DELIVERED: ' + wrongAny); process.exitCode = 1; }
