// node tests/test-combine.js "$PWD" [trials]
// Compare four individual copies with the same samples aligned and accumulated.
// The preamble detector is tested separately. Here we know frame boundaries to
// within a few milliseconds. Clock errors produce fractional offsets with each
// repeat. Each entire continuous burst passes through one room impulse response.
const fs = require('node:fs'), assert = require('node:assert/strict');
const dir = process.argv[2], trials = +(process.argv[3] || 8);
assert.ok(Number.isInteger(trials) && trials > 0);
const WaveCombiner = require(dir + '/combine.js');
const { rng, channel, scene } = require(dir + '/tests/channel.js');
global.Air = require(dir + '/air.js');
global.RS = require(dir + '/rs.js');
global.JamWatch = require(dir + '/jam.js').JamWatch;
const load = (name, expr) => require('vm').runInThisContext(fs.readFileSync(dir + '/' + name, 'utf8') + ';' + expr);
const { wire } = load('core.js', 'RN');
const { Modem, UltrasoundRx } = load('modem.js', '({Modem, UltrasoundRx})');
const FS = 48000, U = 'ULTRASOUND';
const ms = [];
function decode(samples, rate, sent) {
  let received = 0;
  const rx = new UltrasoundRx(rate, () => {}, b => {
    if (!b) return;
    assert.deepEqual(b, sent);
    received++;
  }, b => !!wire.parse(b)?.checked);
  rx.feed(samples);
  assert.ok(received <= 1);
  return received;
}
function power(samples) {
  let p = 0;
  for (let j = 0; j < samples.length; j++) p += samples[j]**2;
  return p / samples.length;
}
(async () => {
  const gg = await require(dir + '/lib/ggwave.js')({print(){}, printErr(){}});
  const tx = Object.assign(new Modem(), {gg, inst: gg.init(gg.getDefaultParameters()),ctx:{sampleRate:FS}});
  // dB refers to signal power relative to broadband white noise, excluding the
  // added out-of-band tone. All comparisons at a level use identical samples.
  const results = [-9,-12,-15].map(db => ({db, first:0, any2:0, combined2:0, any4:0, combined4:0}));
  for (let seed = 1; seed <= trials; seed++) {
    const random = rng(1559*seed), bytes = n => Uint8Array.from({length:n}, () => random()*256);
    const frame = wire.checked(wire.fragsOf(bytes(4),seed,bytes(120))[0],seed);
    const rate = seed % 2 ? 44100 : 48000, ppm = [80,-95,-150,180][seed%4];
    const wave = tx._waveform(frame, U);
    const gap = FS*0.25, step = wave.length + gap;
    const burst = new Float32Array(4*step);
    for (let j = 0; j < 4; j++) burst.set(wave, j*step);
    const y = channel(burst, FS, scene('room', seed, {
      lead:0.08+random()*0.008-0.004, tail:0.16, ppm, noise:0, outFs:rate
    }));
    const size = Math.round((wave.length/FS + 0.2) * rate);
    const level = Math.sqrt(power(y.subarray(Math.round(0.08*rate),Math.round((0.08+wave.length/FS)*rate))));
    const noise = Float32Array.from({length:y.length}, () => random.gauss());
    for (const row of results) {
      const stack = new WaveCombiner(rate), gain = 10 ** (row.db / 20) / level;
      let any = 0, combined = 0;
      for (let j = 0; j < 4; j++) {
        const offset = Math.round(j*step/FS*rate);
        const x = new Float32Array(size);
        for (let k = 0; k < size; k++) {
          const t = k+offset;
          // A much louder low-frequency tone must not control the alignment.
          x[k] = 0.001 * (noise[t] + gain*y[t] + 9 * Math.sin(2*Math.PI*652*t/rate));
        }
        if (j === 1) x.fill(0, 20000, 21024);
        any |= decode(x, rate, frame);
        const t0 = performance.now();
        const sum = stack.add(x);
        ms.push(performance.now()-t0);
        assert.equal(stack.count, j+1);
        assert.equal(sum.length, x.length);
        if (j === 0) row.first += any;
        if (j === 1 || j === 3) {
          combined |= any | decode(sum, rate, frame);
          row['any'+(j+1)] += any;
          row['combined'+(j+1)] += combined;
        }
      }
      stack.reset();
      assert.equal(stack.count,0); assert.equal(stack.used,0);
      assert.equal(power(stack.add(new Float32Array(size))),0);
    }
  }
  const beacon = wire.checked(wire.beacon(Uint8Array.of(1,2,3,4), []), 0);
  for (const rate of [44100,48000,96000]) {
    const c = new WaveCombiner(rate);
    const x = Float32Array.from({length:rate}, (_,j) => Math.sin(j*2*Math.PI*17250/rate));
    const y = c.add(x);
    let dot = 0; for (let j = 0; j < x.length; j++) dot += x[j]*y[j];
    assert(dot / x.length / Math.sqrt(power(x)*power(y)) > 0.98, 'zero phase and alignment at '+rate);
    c.reset();
    const clear = channel(tx._waveform(beacon,U), FS, scene('room',4,{
      outFs:rate, lead:0.08, tail:0.12, ppm:120, noise:0
    }));
    for (let j = 0; j < 4; j++) {
      const copy = clear.slice();
      copy.copyWithin(0, Math.round(0.00010*rate*j*1.75));
      const sum = c.add(copy);
      assert.equal(c.used, j+1);
      assert.equal(decode(sum, rate, beacon), 1);
    }
  }
  console.log('Trials per level:',trials, results);
  console.log('Median combiner ms per copy', ms.sort((a,b)=>a-b)[ms.length>>1].toFixed(1));
  if (trials >= 8) {
    const weak = results[1];
    assert.ok(weak.combined4 > weak.any4 && weak.combined4 >= trials*0.75, 'loss of weak-signal gain');
  }
  gg.free(tx.inst);
})().catch(e=>{console.error(e);process.exitCode=1});
