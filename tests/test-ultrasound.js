// node tests/test-ultrasound.js "$PWD"
// Actual ggwave waveforms through deterministic rooms. Compare the stock WASM
// decoder against the live receive path, using the same packets and samples.
const dir = process.argv[2], assert = require('node:assert/strict');
const { channel, scene, rng } = require(dir + '/tests/channel.js');
global.RS = require(dir + '/rs.js');
global.Air = require(dir + '/air.js');
global.JamWatch = require(dir + '/jam.js').JamWatch;
const Modem = require('vm').runInThisContext(require('fs').readFileSync(dir + '/modem.js', 'utf8') + ';Modem');
const U = 'ULTRASOUND', fs = 48000, r = rng(73);
const bytes = n => Uint8Array.from({ length: n }, () => r() * 256);
const same = (a,b) => a && a.length === b.length && a.every((v,i) => v === b[i]);

(async () => {
  const gg = await require(dir + '/lib/ggwave.js')({ print(){}, printErr(){} });
  function modem(rate = fs, stock = false) {
    const p = gg.getDefaultParameters(), m = new Modem();
    p.sampleRateInp = stock ? rate : fs; p.sampleRateOut = rate; p.soundMarkerThreshold = 4;
    m.ctx = { sampleRate: rate }; m.gg = gg; m.inst = gg.init(p); m.protocol = U;
    m.frames = []; m.losses = []; m.starts = []; m.info = [];
    m.onFrame = (b, mode, info) => { assert.equal(mode, U); m.frames.push(b); m.info.push(info); };
    m.onStart = mode => m.starts.push(mode);
    m.onLost = (mode, len) => m.losses.push([mode, len]);
    return m;
  }
  const tx = modem(), encode = (b, fast = false) => tx._waveform(b,U,'LOW',fast);
  for (const size of [1,2,3,4,7,11,12,14,15,31,50,51,55,76,139,140]) {
    const b = bytes(size);
    assert.equal(tx.airtime(size, U), encode(b).length / fs);
    assert.deepEqual(tx.loopback(b, U), b);
    assert.equal(tx.airtime(size, U, true), encode(b,true).length / fs);
    assert.deepEqual(tx.loopback(b, U, 'LOW', true), b);
  }
  assert.throws(() => encode(bytes(141)), /1\.\.140/);

  for (const [name, n, rate, trials] of [['room',64,fs,12], ['hard',64,fs,12], ['hard',12,fs,12], ['room',50,44100,3]]) {
    let before = 0, after = 0, stockMs = 0, liveMs = 0;
    for (let t = 0; t < trials; t++) {
      const b = bytes(n), w = encode(b), live = modem(rate), stock = modem(rate, true);
      const y = channel(w, fs, scene(name,t+1,{ lead: 0.3 + r()*0.15, outFs: rate }));
      let at = performance.now();
      for (let i = 0; i+1024 <= y.length; i += 1024) {
        const f = gg.decode(stock.inst,new Int8Array(y.buffer, i*4,4096));
        if (f && f.length) stock.frames.push(new Uint8Array(f));
      }
      stockMs += performance.now()-at;
      at = performance.now();
      for (let i = 0; i+1024 <= y.length; i += 1024) live._onAudio(y.subarray(i,i+1024),i);
      liveMs += performance.now()-at;
      if (stock.frames.length === 1 && same(stock.frames[0], b)) before++;
      assert.ok(live.frames.length <= 1, 'duplicate delivery');
      if (live.frames.length) { assert.deepEqual(live.frames[0],b); after++; }
      assert.equal(live.reading, false);
      gg.free(stock.inst); gg.free(live.inst);
    }
    console.log(name, n+' B', rate+' Hz', 'stock', before+'/'+trials, 'live', after+'/'+trials,
      'total decoder time (ms)', Math.round(stockMs), Math.round(liveMs));
    assert.ok(after >= before && after >= trials*0.9);
  }

  // The marker sits below Strong, so energy in Strong misses the start of the
  // packet. The data itself used to trip the jam alarm after several frames.
  {
    const m = modem(), b = Uint8Array.from({length:50}, (_,i) => i), w = encode(b), g = rng(1);
    for (const band of Object.keys(Modem.BANDS)) m._air(band);
    const alarms = []; m.onJam = (...args) => alarms.push(args);
    let at = 0;
    for (let k = 0; k < 5; k++) {
      for (let i = 0; i < w.length + 24000; i += 1024) {
        const x = Float32Array.from({ length: 1024 }, (_,j) => g.gauss()*1e-5 + (w[i+j] || 0)*0.02);
        m._onAudio(x,at); at += x.length;
        if (i >= 0.16*fs && i < w.length - 0.1*fs) {
          assert.ok(m.busy(0.05,'LOW') && m.reading && m.receiving, 'carrier dropped inside frame');
        }
      }
    }
    assert.deepEqual(m.frames, Array(5).fill(b));
    assert.deepEqual(m.starts, Array(5).fill(U)); assert.deepEqual(m.losses, []);
    assert.deepEqual(alarms, []); assert.ok(!m.reading);
    gg.free(m.inst);
    console.log('Five quiet ggwave frames, no mid-frame idle, false jams or duplicate receptions');
  }
  {
    const m = modem(), b = bytes(50), w = encode(b);
    // Drop 42 ms of audio, lose the end marker completely, then receive the
    // next packet immediately. WASM alone may keep waiting for the old marker.
    const x = new Float32Array(w.length*2+48000);
    x.set(w.subarray(0,w.length-16*1024),987); x.set(w,w.length+24000);
    for (let i = 0; i+1024 <= x.length; i += 1024) {
      if (i === 47*1024 || i === 48*1024) continue;
      m._onAudio(x.subarray(i,i+1024),i);
    }
    assert.equal(m.gaps,1); assert.deepEqual(m.frames,[b,b]);
    assert.deepEqual(m.losses,[]); gg.free(m.inst);
  }
  {
    const m = modem(), b = bytes(50), w = encode(b);
    const x = new Float32Array(w.length+8192);
    x.set(w.subarray(0,22*1024)); // length and marker only
    for (let i = 0; i < x.length; i += 1024) m._onAudio(x.subarray(i,i+1024),i);
    assert.deepEqual(m.frames,[]); assert.deepEqual(m.losses,[[U,b.length]]);
    // Both receive paths must honour a rejected packet.
    m.validateUltrasound = () => false;
    x.set(w);
    for (let i = 0; i < x.length; i += 1024) m._onAudio(x.subarray(i,i+1024),x.length+i);
    assert.deepEqual(m.frames,[]); assert.deepEqual(m.losses,[[U,b.length],[U,b.length]]);
    gg.free(m.inst);
  }
  {
    const m = modem(), b = bytes(20), w = encode(b);
    const x = new Float32Array(w.length+8192); x.set(w);
    for (let i = 0; i < x.length; i += 1024) m._onAudio(x.subarray(i,i+1024),i);
    assert.deepEqual(m.frames,[b]);
    // Suspending and reopening the tab must reset the duplicate filter's clock.
    m.gg = { decode: () => b };
    m._onAudio(new Float32Array(1024), x.length + fs*300);
    assert.deepEqual(m.frames,[b,b]);
    gg.free(m.inst);
  }
  {
    const m = modem(), g = rng(54), x = new Float32Array(1024);
    let phase = 0, frequency;
    for (let i = 0; i < 60*fs; i += 1024) {
      if (!(i % (40*1024))) frequency = 15000+g()*5000;
      for (let j = 0; j < x.length; j++) x[j] = g.gauss()*0.01 + 0.1*Math.sin(phase += 2*Math.PI*frequency/fs);
      m._onAudio(x,i);
    }
    assert.deepEqual(m.frames,[]); assert.deepEqual(m.starts,[]); assert.deepEqual(m.losses,[]);
    gg.free(m.inst);
  }
  // The same receiver must resynchronise mid-stream after a corrupted length.
  // Simulate an interrupted 140-byte packet immediately before a quiet FASTEST
  // packet with its trailer missing, followed by a normal FAST packet.
  {
    const m = modem(), a = bytes(55), b = bytes(34), quick = encode(a,true), regular = encode(b);
    const cut = encode(bytes(140)).subarray(0,36*1024);
    const x = new Float32Array(cut.length + quick.length + regular.length + 48*1024);
    x.set(cut); x.set(quick.subarray(0,quick.length-16*1024),cut.length+12*1024);
    x.set(regular,cut.length+quick.length+24*1024);
    const g = rng(1);
    for (let i = 0; i < x.length; i++) x[i] = x[i]*0.004 + g.gauss()*1e-5;
    for (let i = 0; i < x.length; i += 1024) m._onAudio(x.subarray(i,i+1024),i);
    assert.deepEqual(m.frames,[a,b]); assert.deepEqual(m.losses,[[U,140]]);
    assert.deepEqual(m.info.map(f => f.fast),[true,false]);
    assert.ok(m.info.every(f => f.quality > 0.9 && f.quality <= 1));
    assert.ok(!m.reading); gg.free(m.inst);
  }
  {
    // Native recovery after our header was destroyed must yield exactly one
    // delivery and no loss. Mock its result at the trailer, as in a real run.
    const m = modem(), b = bytes(50), w = encode(b), x = new Float32Array(w.length+24*1024);
    x.set(w); x.fill(0,16*1024,22*1024);
    let block = 0;
    m.gg = { decode: () => (++block === w.length/1024 - 6 ? b : null) };
    for (let i = 0; i < x.length; i += 1024) m._onAudio(x.subarray(i,i+1024),i);
    assert.deepEqual(m.frames,[b]); assert.deepEqual(m.losses,[]);
    assert.ok(!m.reading); gg.free(m.inst);
  }
  for (const fast of [false,true]) {
    const m = modem(), b = bytes(55), wave = encode(b,fast);
    for (const ppm of [500,-500,800,-800]) {
      const x = channel(wave,fs,scene('desk',5,{ppm}));
      for (let i = 0; i+1024 <= x.length; i += 1024) m._onAudio(x.subarray(i,i+1024));
    }
    assert.deepEqual(m.frames,Array(4).fill(b)); assert.deepEqual(m.losses,[]);
    assert.ok(m.info.every(f => f.fast === fast)); gg.free(m.inst);
  }
  gg.free(tx.inst);
  console.log('Ultrasound tests passed');
})().catch(err => { console.error(err); process.exitCode = 1; });
