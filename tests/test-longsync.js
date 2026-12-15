// node tests/test-longsync.js "$PWD" [rooms per rate]
// The receiver sees a stream of ordinary mic blocks with an unknown start.
// All signals are generated in memory.
const assert = require('node:assert/strict');
const dir = process.argv[2], trials = Number(process.argv[3] || 12);
const { channel, scene, rng, fft } = require(dir + '/tests/channel.js');
const Air = require(dir + '/air.js'), LongSync = require(dir + '/longsync.js');
global.RS = require(dir + '/rs.js');
const fs = 48000;

function stream(sync, x) {
  const sizes = [1024, 257, 512, 2048, 333];
  for (let i = 0, step = 0; i < x.length; step++) {
    const next = i + sizes[step % sizes.length];
    sync.feed(x.subarray(i, next)); i = next;
  }
}

// Every possible header, alternating device rates, with random phase relative
// to the FFT windows. Check availability of the guard before the first copy.
for (const rate of [44100, 48000]) {
  const hits = [];
  const s = new LongSync(rate, h => {
    assert(h.at - s.n > rate * 0.08);
    hits.push(h);
  });
  for (let length = 1; length <= 140; length++) {
    const copies = (length % 2 === 0) === (rate === 44100) ? 2 : 4;
    const lead = (length * 137) % 4500;
    const x = LongSync.encode(rate, length, copies);
    assert.equal(x.length, LongSync.samples(rate));
    const start = s.n + lead;
    s.feed(new Float32Array(lead)); stream(s,x);
    assert.equal(hits.length, length);
    const hit = hits.at(-1);
    assert.deepEqual([hit.length,hit.copies], [length,copies]);
    assert(Math.abs(hit.at - start - x.length) <= rate*0.00025);
    assert(!s.busy);
  }
  s.reset(); assert.equal(s.n, 0);
  // A truncated prefix releases carrier sense and never yields a header.
  const prefix = LongSync.encode(rate,17,2);
  stream(s,prefix.subarray(0, Math.floor(rate*0.18)));
  assert(s.busy); s.feed(new Float32Array(rate)); assert(!s.busy);
  assert.equal(hits.length, 140);
  // No large volume jump relative to a full-level ggwave packet, and
  // little energy outside the intended frequency band.
  const re = new Float64Array(65536), im = new Float64Array(re.length);
  re.set(prefix); fft(re, im);
  let inBand = 0, out = 0;
  for (let i = 0; i < re.length/2; i++) {
    const hz = i*rate/re.length, p = re[i]**2 + im[i]**2;
    if (hz >= 15000 && hz <= 19000) inBand += p; else out += p;
  }
  assert(out < 1e-5 * inBand);
  const rms = Math.sqrt(prefix.reduce((s,v) => s + v*v, 0) / prefix.length);
  assert(rms > 0.20 && rms < 0.26);
}
assert.throws(() => LongSync.encode(fs, 141, 2));
assert.throws(() => LongSync.encode(fs, 11, 3));
console.log('280 valid preambles, no truncation or level regression');

// Noise and echoes. Noise is white and broadband, relative to the RMS
// of the whole prefix, including its gaps. Hide all timing from LongSync.
for (const rate of [48000,44100]) {
  let decoded = 0, worst = 0;
  for (let seed = 1; seed <= trials; seed++) {
    const r = rng(seed*4919), length = 1+Math.floor(r()*140), copies = r()<0.5 ? 2 : 4;
    const ppm = 200*r()-100, lead = 0.1+r()*0.4;
    const x = LongSync.encode(fs,length,copies);
    const mic = channel(x,fs,scene('room',seed,{ noise: 10**(15/20), lead, ppm, outFs:rate, tail:0.15 }));
    const hits = [], s = new LongSync(rate,h => {
      assert(h.at - s.n > rate * 0.08);
      hits.push(h);
    });
    stream(s,mic);
    assert(hits.length <= 1);
    if (!hits.length) continue;
    const h = hits[0];
    assert.deepEqual([h.length,h.copies],[length,copies]);
    const offset = Math.abs(h.at/rate*(1+ppm*1e-6) - lead - x.length/fs);
    assert(offset < 0.020);
    worst = Math.max(offset,worst); decoded++;
  }
  console.log(rate+' Hz, room, -15 dB: '+decoded+'/'+trials+' correct, worst offset '+(1000*worst).toFixed(2)+' ms');
  assert(decoded >= trials*0.95);
}

// Ordinary ggwave carriers must never arm the long-burst receiver.
(async () => {
  const g = await require(dir+'/lib/ggwave.js')({print(){},printErr(){}});
  const inst = g.init(g.getDefaultParameters()), r = rng(888);
  const s = new LongSync(fs, () => assert.fail('spurious header'));
  for (const id of [g.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FAST, g.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FASTEST]) {
    for (const size of [17,55,76]) {
      const raw = g.encode(inst, Uint8Array.from({length:size},() => 256*r()), id, 100);
      stream(s,new Float32Array(raw.buffer,raw.byteOffset,raw.byteLength/4));
      s.feed(new Float32Array(20000));
    }
  }
  g.free(inst);
  const air = new Air(fs, 17062.5);
  for (const m of ['FAST','CHIRP6','CHIRP7']) stream(s, air.encode(new Uint8Array(17),m,0.3));
  for (let j=0; j<60; j++) {
    const hz = 15000 + r()*4500;
    stream(s,Float32Array.from({length:fs},(_,i) => 0.02*r.gauss() + (j%2 ? 0.1*Math.sin(2*Math.PI*i*hz/fs) : 0)));
  }
  assert(!s.busy); console.log('No false headers in noise, tones, ggwave or Roomnet frames');
})().catch(e => { console.error(e); process.exitCode = 1; });
