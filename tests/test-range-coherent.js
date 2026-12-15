// node tests/test-range-coherent.js "$PWD"
// Offline range-page checks. No microphone, speaker, network or recordings.
const assert = require('node:assert/strict'), dir = process.argv[2] || process.cwd();
global.RS = require(dir + '/rs.js');
const Air = require(dir + '/air.js'), R = require(dir + '/range.js');

for (const mode of ['C32', 'C64', 'C96']) for (const fs of [44100, 48000]) {
  const air = new Air(fs, 17062.5);
  const duration = air.airtime(146, mode), ms = Math.round(duration * 1000) + 1200;
  const packed = n => R.frame({ size: 146, run: 221, seg: 0, n, dm: 10, period: ms / 1000, limit: 10 });
  const signal = packed(4);
  assert.equal(air.encode(signal, mode, 0.5).length / fs, duration);
  const got = air.loopback(signal, mode);
  assert.deepEqual(got, signal);
  assert.deepEqual(R.parse(got), { size: 146, run: 221, seg: 0, n: 4, dm: 10, period: ms / 1000, limit: 10 });
  got[88] ^= 32;
  assert.equal(R.parse(got), null);
  assert.equal(R.parse(packed(10)), null);

  // The listener misses two leading packets, one in the middle and two at
  // the end. A duplicate, a late packet and long silence cannot skew results.
  const tr = new R.Tracker();
  tr.listening(0);
  for (const n of [2, 3, 3, 4, 2, 6, 7]) tr.ping(R.parse(packed(n)), mode, 'LOW', {}, (n + 1) * ms);
  const view = tr.view(11 * ms);
  assert.equal(view.done, true);
  assert.equal(view.live.got, 5);
  assert.equal(view.live.sent, 10);
  assert.equal(view.dots.filter(Boolean).length, 5);
  assert.equal(R.rate(view.live), (500000 / (10 * ms - 1200)).toFixed(1));
  assert.equal(tr.view(600000).live.sent, 10);
  assert.match(R.text(tr.all(600000)), /Coherent (32|64|96) +strong +146 B +5\/10 +50%.* B\/s/);
  tr.setOwn(30, 600000);
  assert.equal(tr.all(600000).length, 1);
  console.log(mode, fs, duration.toFixed(3) + ' s', '5/10', R.rate(view.live) + ' B/s');
}

// Existing results from older versions lack a period. Short frames contain
// no full data piece. Neither should show an invented throughput figure.
assert.equal(R.rate({size: 55, band: 'GG', got: 8, sent: 10}), null);
assert.equal(R.rate({size: 17, band: 'GG', got: 8, sent: 10, period: 4000}), null);
assert.equal(R.rate({size: 55, band: 'GG', got: 8, sent: 10, period: 4000}), '8.0');
assert.equal(R.rate({size: 50, band: 'LOW', got: 0, sent: 10, period: 5000}), '0.0');
console.log('Coherent range checks passed');
