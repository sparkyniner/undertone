// Range test page: the listener's count, and the signal through the modem. node tests/test-rangepage.js "$PWD"
const dir = process.argv[2] || process.cwd(), assert = require('assert');
global.RS = require(dir + '/rs.js'); global.ChirpLib = require(dir + '/chirp.js');
const Air = require(dir + '/air.js'), R = require(dir + '/range.js'), T = R.Tracker;

// frame round trip, and not mistaken for an app frame
{ const b = R.frame({ run: 0xBEEF, n: 300, seg: 290, dm: 125, period: 6.25, size: 12 }), p = R.parse(b);
  assert.deepStrictEqual(p, { run: 0xBEEF, n: 300, seg: 290, dm: 125, period: 6.25, size: 12 }); assert.notStrictEqual(b[0], 0x52);
  assert.strictEqual(R.parse(Uint8Array.of(0x52, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0)), null); assert.strictEqual(R.frame({ run: 1, n: 0, seg: 0, size: 50 }).length, 50); }

// a sender: one signal every P ms; `hear(n)` says whether the listener gets number n
const P = 6000;
function play(tr, { run = 7, from = 0, to, t0 = 0, hear, seg = () => 0, dm = () => 0, mode = () => 'CHIRP7', each }) {
  for (let n = from; n <= to; n++) { const now = t0 + (n - from + 1) * P; if (each) each(n, now - P / 2);
    if (hear(n)) tr.ping({ run, n, seg: seg(n), dm: dm(n), period: P / 1000, size: 12 }, mode(n), 'LOW', { snr: 12, fixed: 0, cap: 8 }, now); }
  return t0 + (to - from + 1) * P;
}
// 1. all heard, then 7 of 10
{ const tr = new T(); tr.listening(0); let t = play(tr, { to: 9, hear: () => true }); let v = tr.view(t).live; assert.deepStrictEqual([v.got, v.sent], [10, 10]);
  t = play(tr, { from: 10, to: 19, t0: t, hear: n => n % 3 !== 0 }); v = tr.view(t).live; assert.deepStrictEqual([v.got, v.sent], [17, 20]); assert.strictEqual(tr.view(t).dots.filter(x => !x).length, 3); }
// 2. trailing silence is counted, up to the quiet limit
{ const tr = new T(); tr.listening(0); const t = play(tr, { to: 4, hear: () => true });
  assert.strictEqual(tr.view(t + 5 * P + 100).live.sent, 9); assert.strictEqual(tr.view(t + 1e7).live.sent, 5 + Math.floor(T.QUIET / P - 0.3)); assert.ok(tr.view(t + 1e7).quiet); }
// 3. the listener is carried: its own distance splits the rows, and a row with nothing heard still counts what was sent
{ const tr = new T(); tr.listening(0); tr.setOwn(10, 0);
  let t = play(tr, { to: 9, hear: () => true }); tr.setOwn(50, t + P / 2);
  t = play(tr, { from: 10, to: 19, t0: t, hear: n => n % 2 === 0 }); tr.setOwn(200, t + P / 2);
  t = play(tr, { from: 20, to: 29, t0: t, hear: () => false });
  const rows = tr.all(t + P / 2); assert.deepStrictEqual(rows.map(r => [r.dm, r.got, r.sent]), [[10, 10, 10], [50, 5, 10], [200, 0, 10]]); }
// 4. the sender is carried: its distance and "part start" travel in the signal, missed ones go to the right row
{ const tr = new T(); tr.listening(0);
  const seg = n => n < 10 ? 0 : n < 20 ? 10 : 20, dm = n => n < 10 ? 10 : n < 20 ? 40 : 80;
  const t = play(tr, { to: 29, seg, dm, hear: n => n < 10 || (n >= 13 && n < 18) || n === 27 });
  assert.deepStrictEqual(tr.all(t + P / 2).map(r => [r.dm, r.got, r.sent]), [[10, 10, 10], [40, 5, 10], [80, 1, 10]]); }
// 5. a listener that turns on late does not count what was sent before
{ const tr = new T(); tr.listening(20 * P + 100); const t = play(tr, { from: 0, to: 29, hear: n => n >= 24 });
  const v = tr.view(t).live; assert.strictEqual(v.got, 6); assert.strictEqual(v.sent, 10); }     // numbers 20 to 29 began after it turned on
// 6. the sender starts again: a new row; a speed change: a new row; the same signal twice: once
{ const tr = new T(); tr.listening(0); let t = play(tr, { to: 4, hear: () => true });
  t = play(tr, { run: 8, to: 4, t0: t, hear: n => n > 0 }); tr.ping({ run: 8, n: 4, seg: 0, dm: 0, period: 6, size: 12 }, 'CHIRP7', 'HIGH', {}, t);
  t = play(tr, { run: 8, from: 5, to: 9, t0: t, seg: () => 5, mode: () => 'CHIRP6', hear: () => true });
  assert.deepStrictEqual(tr.all(t).map(r => [r.mode, r.got, r.sent]), [['CHIRP7', 5, 5], ['CHIRP7', 4, 5], ['CHIRP6', 5, 5]]); }
// 7. pause closes the row; text output
{ const tr = new T(); tr.listening(0); const t = play(tr, { to: 3, dm: () => 25, hear: n => n !== 2 }); tr.pause(t); assert.strictEqual(tr.view(t).live, null);
  assert.deepStrictEqual(tr.rows.map(r => [r.dm, r.got, r.sent]), [[25, 3, 4]]); const txt = R.text(tr.rows); assert.ok(/2\.5 m\s+Room\s+strong\s+12 B\s+3\/4\s+75%\s+12 dB/.test(txt), txt); }
// 8. through the modem, both sizes, three speeds
for (const mode of ['CHIRP7', 'CHIRP6', 'FAST']) for (const size of [12, 50]) { const a = new Air(48000, 17062.5), b = R.frame({ run: 9, n: 3, seg: 0, dm: 30, period: a.airtime(size, mode) + 1.3, size });
  const got = a.loopback(b, mode); assert.ok(got && R.parse(got).n === 3 && R.parse(got).dm === 30, mode + ' ' + size); console.log(mode.padEnd(7), String(size).padStart(2) + ' B', a.airtime(size, mode).toFixed(1) + ' s'); }
console.log('range page: all checks passed');
