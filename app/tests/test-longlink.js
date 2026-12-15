// node tests/test-longlink.js "$PWD" [room count, default 8]
// The same continuous microphone input goes to two live modems. Only one can
// use the training signal and stack repeats. Neither gets the start time,
// intervening silence boundaries, channel, clock skew, payload or noise level.
const assert = require('node:assert/strict');
const dir = process.argv[2], trials = Number(process.argv[3] ?? 8);
assert.ok(Number.isInteger(trials) && trials >= 0);
const { channel, scene, rng } = require(dir + '/tests/channel.js');
global.Air = require(dir + '/air.js');
global.RS = require(dir + '/rs.js');
global.JamWatch = require(dir + '/jam.js').JamWatch;
global.LongSync = require(dir + '/longsync.js');
global.WaveCombiner = require(dir + '/combine.js');
const load = (file, name) => require('vm').runInThisContext(require('fs').readFileSync(dir + '/' + file, 'utf8') + ';' + name);
const { wire } = load('core.js', 'RN'), Modem = load('modem.js', 'Modem');
const U = 'ULTRASOUND', fs = 48000;
const bytes = (n, r) => Uint8Array.from({ length: n }, () => r() * 256);
const sender = Uint8Array.of(11, 21, 32, 42);
const beacon = seed => wire.checked(wire.beacon(sender, [{ short: sender, next: seed }]), seed);
const fragment = seed => wire.checked(wire.fragsOf(sender, seed, bytes(120, rng(7919*seed)))[0], seed);

function join(arrays) {
  const out = new Float32Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) { out.set(a, at); at += a.length; }
  return out;
}

function play(rx, samples, skip = -1, probe = null) {
  for (let i = 0; i + 1024 <= samples.length; i += 1024) {
    if (i === skip) continue;
    rx._onAudio(samples.subarray(i, i+1024), i);
    if (probe) probe((i + 1024) / rx.ctx.sampleRate);
  }
}

// Set SNR using only the first payload's active span so gaps and the
// training signal's volume can't skew - or artificially improve - the result.
function noisy(clean, at, count, db, seed) {
  let energy = 0;
  for (let i = at; i < at+count; i++) energy += clean[i] ** 2;
  const r = rng(1921*seed), gain = 0.001 * Math.sqrt(count / energy) * 10 ** (db/20);
  return Float32Array.from(clean, s => s * gain + 0.001 * r.gauss());
}

(async () => {
  const gg = await require(dir + '/lib/ggwave.js')({ print(){}, printErr(){} });
  function modem(rate = fs, stack = true) {
    const m = new Modem(), p = gg.getDefaultParameters();
    p.sampleRateInp = fs; p.sampleRateOut = rate; p.soundMarkerThreshold = 4;
    m.gg = gg; m.inst = gg.init(p); m.ctx = { sampleRate: rate }; m.protocol = U;
    m.validateUltrasound = b => !!wire.parse(b);
    m.validateCombined = stack ? b => !!wire.parse(b)?.checked : null;
    m.got = []; m.meta = []; m.lost = []; m.alarms = [];
    m.onFrame = (b, mode, info) => {
      assert.equal(mode, U);
      assert.equal(wire.parse(b)?.checked, true);
      m.got.push(b); m.meta.push(info);
    };
    m.onLost = (mode, n) => m.lost.push([mode, n]);
    m.onJam = (band, on) => { if (on) m.alarms.push(band); };
    m.close = () => gg.free(m.inst);
    m.encode = (b, copies = 1, fast = false) => {
      const y = m._waveform(b, U, 'LOW', fast, copies);
      const error = Math.abs(y.length - rate * m.airtime(b.length, U, fast, copies));
      assert.ok(error < 12, 'incorrect airtime by ' + error + ' samples');
      return y;
    };
    return m;
  }

  // Real rates in both directions. No reset or artificial clock alignment
  // at packet boundaries. Include a repeated payload in a *later* turn.
  for (const [out, input, ppm] of [[fs, 44100, -85], [44100, fs, 97]]) {
    const tx = modem(out), rx = modem(input);
    // Include the other receivers in one run. Long bursts used to be
    // mistaken for interference by the Strong band carrier detector.
    if (input === fs) for (const band of Object.keys(Modem.BANDS)) rx._air(band);
    const a = beacon(71), b = fragment(45), c = beacon(72);
    const first = tx.encode(a, 2), data = tx.encode(b, 4), next = tx.encode(c, 1, true);
    const gap = new Float32Array(Math.round(0.455*out)), lead = 0.29653;
    const wave = join([first, gap, data, gap, next, gap, first]);
    const y = channel(wave, out, scene('desk', 61, { outFs: input, ppm, lead, noise: 0.4 }));
    for (let i = 0; i < y.length; i++) y[i] *= 0.025;
    const dataStart = lead + (first.length + gap.length) / out;
    const skip = Math.round((dataStart + data.length/out*0.34)*input/1024)*1024;
    const from = dataStart + LongSync.samples(out)/out;
    play(rx, y, skip, t => {
      if (t > from + 0.25 && t < dataStart + data.length/out - 0.15)
        assert.ok(rx.reading && rx.busy(0.05, 'LOW'), 'busy dropped within burst at ' + t);
    });
    assert.equal(rx.gaps, 1);
    assert.deepEqual(rx.got, [a,b,c,a], 'missed, corrupted or duplicate frame at ' + input);
    assert.deepEqual(rx.meta.map(m => m.copies || 1), [2,4,1,2]);
    assert.equal(rx.meta[2].fast, true);
    assert.deepEqual(rx.lost, []);
    assert.deepEqual(rx.alarms, []);
    assert.equal(rx.reading, false);
    tx.close(); rx.close();
    console.log(out + ' → ' + input + ' Hz, ' + ppm + ' ppm: 2× / 4× / fast / 2×, one audio block lost, all correct');
  }

  const tx = modem();
  {
    // Join halfway through a burst's first copy. A receiver without the
    // training signal must still deliver exactly one of the remaining copies.
    const rx = modem(), b = beacon(9), group = tx.encode(b, 4);
    const late = LongSync.samples(fs) + Math.round(fs * tx.airtime(b.length, U) / 2);
    play(rx, join([group.subarray(late), new Float32Array(fs)]));
    assert.deepEqual(rx.got, [b], 'late listener missed or duplicated the frame');
    assert.ok(!rx.reading && !rx.repeat);
    rx.close();
  }
  {
    // A bad checksum repeated four times is still bad. Silence after an
    // abandoned burst must also release the channel before the next sender.
    const rx = modem(), wrong = beacon(3), good = beacon(4);
    wrong[wrong.length-1] ^= 1;
    const corrupt = tx.encode(wrong, 4), cut = tx.encode(beacon(5), 2);
    cut.fill(0, LongSync.samples(fs) + 1000);
    const silence = new Float32Array(fs);
    const y = join([silence, corrupt, silence, cut, silence, tx.encode(good), silence]);
    play(rx, y);
    assert.deepEqual(rx.got, [good]); assert.ok(!rx.reading && !rx.receiving);
    rx.close();
  }
  {
    // In-band interference and unrelated audio cannot manufacture a frame.
    const rx = modem(), r = rng(913);
    const y = Float32Array.from({length: 24*fs}, (_, i) => 0.01*r.gauss() +
      0.05*Math.sin(2*Math.PI*i*(15100+Math.floor(i/13300)*47)/fs));
    play(rx, y);
    assert.deepEqual(rx.got, []); assert.ok(!rx.reading);
    rx.close();
  }

  {
    // Persistent electronic whines on a ggwave bin and between bins.
    // With no suppression the same wrong nibble can win in every copy.
    const b = fragment(11), x = tx.encode(b, 2);
    const clean = channel(x, fs, scene('room',4,{ noise:0.80, lead:0.37, ppm:62 }));
    const rms = Math.sqrt(clean.reduce((a,s)=>a+s*s,0)/clean.length);
    for (const f of [17250,17262,16640,18438]) {
      const rx = modem();
      const y = Float32Array.from(clean,(s,i)=>s*0.001/rms + 0.001*Math.sin(2*Math.PI*f*i/fs));
      play(rx,y);
      assert.deepEqual(rx.got,[b], 'persistent tone at ' + f);
      rx.close();
    }
    console.log('Decoded all four tests with persistent in-band tones');
  }
  const stats = [-9,-12,-15].map(db => ({ db, independent: 0, adaptive: 0, combined: 0 }));
  for (let seed = 1; seed <= trials; seed++) {
    const b = fragment(seed), wave = tx.encode(b, 4), r = rng(seed*1559);
    const ppm = (2*r() - 1)*80, lead = 0.18 + r()*0.28;
    const clean = channel(wave, fs, scene('room', seed, { lead, ppm, noise: 0 }));
    const start = Math.round((lead*fs + LongSync.samples(fs)) / (1 + ppm*1e-6));
    const count = Math.round(fs*tx.airtime(b.length,U,false,1) / (1 + ppm*1e-6));
    for (const row of stats) {
      const y = noisy(clean, start, count, row.db, seed);
      const solo = modem(fs, false), live = modem(fs);
      try {
        play(solo, y); play(live, y);
        for (const data of [...solo.got, ...live.got]) assert.deepEqual(data, b, 'incorrect bytes');
        assert.ok(live.got.length <= 1, 'duplicate burst at ' + row.db + ' dB, seed ' + seed);
        row.independent += Number(!!solo.got.length);
        row.adaptive += Number(!!live.got.length);
        row.combined += Number(!!live.meta[0]?.combined);
      } finally { solo.close(); live.close(); }
    }
  }
  tx.close();
  if (trials) {
    console.log('Four identical transmissions per trial, checked ' + fragment(1).length + '-byte fragment, ' + trials + ' simulated rooms per level.');
    for (const row of stats) console.log(row.db + ' dB: ' + row.independent + ' independent, ' + row.adaptive + ' with combining enabled, ' + row.combined + ' decoded by combining');
    if (trials >= 8) {
      const total = key => stats.reduce((sum, row) => sum+row[key], 0);
      assert.ok(total('adaptive') > total('independent'), 'no weak-signal improvement');
      assert.ok(total('combined') > 0, 'no successful combinations');
    }
  }
  console.log('Long-link tests passed');
})().catch(err => { console.error(err); process.exitCode = 1; });
