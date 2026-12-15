// Node test: jamming. Frames from another phone, ordinary room sound, and a jammer, all on one microphone track,
// fed block by block through the modem's own band code (modem.js _bands: the leak rule and jam.js).
//   node tests/test-jam.js "$PWD" [scenario names…]
// Checks: no false alarms in a quiet room with frames going by; a jammer on one band is flagged within ~10 s and the
// other band keeps working; a jammer already running at start is still flagged; a jammer on both inaudible bands
// sends phones to the audible one (when allowed); how much a single tone and a pulsed jammer hurt.
const fs = require('fs'), vm = require('vm');
const dir = process.argv[2], only = process.argv.slice(3);
global.RS = require(dir + '/rs.js');
const Air = global.Air = require(dir + '/air.js');
const { JamWatch, Bands } = require(dir + '/jam.js'); global.JamWatch = JamWatch;
vm.runInThisContext(fs.readFileSync(dir + '/modem.js', 'utf8') + ';global.Modem = Modem;');
const { channel, scene, rng } = require(dir + '/tests/channel.js');
const FS = 48000;

const r = rng(7);
const white = (n, sigma) => { const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = r.gauss() * sigma; return x; };
const rms = x => { let s = 0; for (const v of x) s += v * v; return Math.sqrt(s / x.length); };
const scaleTo = (x, target) => { const g = target / (rms(x) || 1); for (let i = 0; i < x.length; i++) x[i] *= g; return x; };
const bandNoise = (n, lo, hi, sigma) => scaleTo(Air.bandLimit(white(n, 1), FS, lo, hi, 1e9).subarray(0, n), sigma);
const payload = n => Uint8Array.from({ length: n }, () => Math.floor(r() * 256));
const eq = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i]);

// One run: `secs` of sound. frames: [{ t, band, mode, len }] sent by the other phone at gain G (after a desk-like
// room); jam(t, n) returns jammer samples to add. Returns deliveries and the jam flag history.
function run(secs, frames, jam, o = {}) {
  const N = Math.round(secs * FS), y = new Float32Array(N), G = o.gain || 0.003;
  // the room: hiss from the microphone, plus louder sound below 4 kHz (voices, traffic, air conditioning)
  y.set(white(N, 0.0006)); const low = bandNoise(N, 80, 3500, o.room ?? 0.01); for (let i = 0; i < N; i++) y[i] += low[i];
  const tx = {}, sent = [];
  for (const f of frames) {
    const band = f.band, a = tx[band] || (tx[band] = new Air(FS, Modem.BANDS[band])), bytes = payload(f.len || 40);
    const wf = a.encode(bytes, f.mode || 'CHIRP7', 0.5 * (Modem.LOUD[band] || 1)), ch = channel(wf, FS, { ...scene('desk', sent.length + 3), noise: 0, lead: 0, tail: 0.3 });
    if (f.cut) ch.fill(0, 0, Math.round(f.cut * FS));    // the start of the frame missed: heard, but never read
    const g = f.gain || G, at = Math.round(f.t * FS); for (let i = 0; i < ch.length && at + i < N; i++) y[at + i] += g * ch[i];
    sent.push({ ...f, bytes, end: f.t + wf.length / FS });
  }
  if (jam) { const j = jam(N); for (let i = 0; i < N; i++) y[i] += j[i]; }
  const m = new Modem(); m.ctx = { sampleRate: FS }; for (const b of Object.keys(Modem.BANDS)) m._air(b);
  const got = [], flags = [];
  m.onFrame = (b, mode, info) => got.push({ bytes: b, band: info.band, t: pos / FS });
  m.onJam = (band, on) => flags.push({ band, on, t: pos / FS });
  let pos = 0;
  for (; pos + 1024 <= N; pos += 1024) {
    const blk = y.subarray(pos, pos + 1024); let s = 0; for (const v of blk) s += v * v;
    for (const a of Object.values(m.airs)) a.feed(blk);
    m._bands(1024 / FS, s / 1024);
  }
  const ok = sent.map(f => got.some(g => eq(g.bytes, f.bytes)));
  return { ok, sent, flags, m };
}
// in-band power of the other phone's signal at the microphone, for setting jammer strength
const sigPow = (G = 0.003) => (G * 0.5) ** 2 / 2 * 0.5;           // after the desk room, about half the energy arrives in the direct sound
const jamFor = (lo, hi, dbOverSignal, G) => N => bandNoise(N, lo, hi, Math.sqrt(sigPow(G) * 10 ** (dbOverSignal / 10) * (hi - lo) / 1500));
const firstFlag = (res, band) => { const f = res.flags.find(x => x.band === band && x.on); return f ? f.t : null; };
const report = (name, res, extra = '') => {
  const by = {}; res.sent.forEach((f, i) => { const k = f.band + (f.tag ? ' ' + f.tag : ''); by[k] = by[k] || [0, 0]; by[k][1]++; if (res.ok[i]) by[k][0]++; });
  console.log('  ' + name.padEnd(44) + Object.entries(by).map(([k, v]) => k + ' ' + v[0] + '/' + v[1]).join('   ') +
    '   flags: ' + (res.flags.length ? res.flags.map(f => f.band + (f.on ? ' jammed@' : ' clear@') + f.t.toFixed(0) + 's').join(', ') : 'none') + extra);
};
let fail = false; const expect = (c, msg) => { if (!c) { fail = true; console.log('    FAIL: ' + msg); } };
const want = n => !only.length || only.some(o => n.includes(o));
const every = (from, to, step, band, extra = {}) => { const out = []; for (let t = from; t + 12 < to; t += step) out.push({ t, band, ...extra }); return out; };

console.log('Jamming, simulated room (frames: Room speed, 40 bytes, ~10 s each)');

if (want('quiet')) {   // no jammer, frames in both bands back to back: nothing may be flagged
  const res = run(90, [...every(2, 90, 30, 'LOW'), ...every(17, 90, 30, 'HIGH')], null);
  report('quiet room, frames in both bands', res);
  expect(!res.flags.length, 'false alarm in a quiet room'); expect(res.ok.every(Boolean), 'frames lost in a quiet room');
}
if (want('loudroom')) {   // a loud room (voices at 4x the level): still no false alarm in the inaudible bands
  const res = run(60, every(2, 60, 20, 'LOW'), null, { room: 0.04 });
  report('loud room (talking), frames in Strong', res);
  expect(!res.flags.some(f => f.band !== 'AUD'), 'false alarm in a loud room');
}
if (want('strong')) {   // noise across the Strong band from 25 s, 20 dB over the signal; frames in both bands throughout
  const res = run(80, [...every(2, 80, 26, 'LOW'), ...every(14, 80, 26, 'HIGH')], N => { const j = jamFor(16900, 18750, 20)(N); j.fill(0, 0, 25 * FS); return j; });
  report('Strong band jammed from 25 s (+20 dB)', res);
  const t = firstFlag(res, 'LOW'); expect(t !== null && t < 25 + 12, 'Strong band jam not flagged within 12 s');
  expect(!res.flags.some(f => f.band === 'HIGH' && f.on), 'Quiet band falsely flagged');
  expect(res.sent.every((f, i) => f.band !== 'HIGH' || res.ok[i]), 'Quiet band frames lost while only Strong was jammed');
  expect(Bands.pick(res.m.jam, false) === 'HIGH', 'band choice should move to Quiet');
}
if (want('fromstart')) {   // the jammer was already on when the app started: no quiet level to compare with
  const res = run(40, every(14, 40, 26, 'HIGH'), jamFor(16900, 18750, 25));
  report('Strong band jammed from the start (+25 dB)', res);
  expect(firstFlag(res, 'LOW') !== null, 'jam present at start not flagged');
  expect(res.ok.every(Boolean), 'Quiet band frames lost');
}
if (want('both')) {   // noise across both inaudible bands; the audible band still works
  const res = run(60, [...every(2, 60, 20, 'AUD', { tag: '' }), ...every(12, 60, 20, 'LOW')], jamFor(16900, 20600, 20));
  report('Strong + Quiet jammed (+20 dB), frames in Audible', res);
  expect(firstFlag(res, 'LOW') !== null && firstFlag(res, 'HIGH') !== null, 'both bands should be flagged');
  expect(res.sent.every((f, i) => f.band !== 'AUD' || res.ok[i]), 'Audible frames lost');
  expect(Bands.pick(res.m.jam, true) === 'AUD', 'should pick Audible when allowed');
  expect(Bands.pick(res.m.jam, false) !== 'AUD', 'must not pick Audible when not allowed');
}
// what real devices showed: false alarms from frames that are heard but not read, from a phone held right next to
// the sender, and from a faint steady whine (a charger, a screen) in an otherwise silent room
if (want('unread')) {   // loud frames whose start was missed, back to back: loud, in-band, never read, not a jammer
  const res = run(80, every(2, 80, 12.5, 'LOW', { cut: 1.5, gain: 0.03 }), null);
  report('frames heard but never read (loud, back to back)', res);
  expect(!res.flags.length, 'unread frames taken for a jammer');
}
if (want('close')) {   // the other phone 10 cm away: frames 25 dB louder than usual
  const res = run(70, every(2, 70, 13, 'LOW', { gain: 0.05 }), null);
  report('sender right next to the phone', res);
  expect(!res.flags.length, 'false alarm with the sender close'); expect(res.ok.every(Boolean), 'close frames lost');
}
if (want('whine')) {   // silent room, a faint steady 18.2 kHz whine at -66 dB of full scale
  const res = run(60, every(30, 60, 13, 'LOW'), N => { const x = new Float32Array(N), w = 2 * Math.PI * 18200 / FS; for (let i = 0; i < N; i++) x[i] = 0.0007 * Math.sin(w * i); return x; }, { room: 0.0002 });
  report('silent room with a faint electronic whine', res);
  expect(!res.flags.length, 'faint whine taken for a jammer');
}
// how much each kind of jammer hurts frames in the band it sits in (no claims checked: these are measurements)
if (want('tone')) for (const db of [0, 10, 20, 25]) {
  const res = run(36, every(2, 36, 11, 'LOW'), N => { const a = Math.sqrt(2 * sigPow() * 10 ** (db / 10)), w = 2 * Math.PI * 17800 / FS, x = new Float32Array(N); for (let i = 0; i < N; i++) x[i] = a * Math.sin(w * i + 0.3); return x; });
  report('one steady tone in the band, +' + db + ' dB', res);
}
if (want('pulse')) for (const db of [10, 20]) {
  const res = run(36, every(2, 36, 11, 'LOW'), N => { const j = jamFor(16900, 18750, db)(N); for (let i = 0; i < N; i++) if (Math.floor(i / (0.2 * FS)) % 2) j[i] = 0; return j; });
  report('noise bursts, 200 ms on / off, +' + db + ' dB', res);
}
if (want('noise')) for (const db of [-5, 0, 5, 10]) {
  const res = run(36, every(2, 36, 11, 'LOW'), jamFor(16900, 18750, db));
  report('steady noise over the band, ' + (db >= 0 ? '+' : '') + db + ' dB', res);
}
if (fail) { console.log('\nSOME CHECKS FAILED'); process.exitCode = 1; } else console.log('\nall jam checks passed');
