// node tests/test-quiet-band.js "$PWD"
// Whole-packet FFT includes both edges against silence. All levels here are
// digital. This test cannot predict the sound pressure of a real speaker.
'use strict';
const assert = require('node:assert/strict'), dir = process.argv[2] || process.cwd();
const Air = global.Air = require(dir + '/air.js');
global.RS = require(dir + '/rs.js');
const {channel, rng} = require(dir + '/tests/channel.js');
const db = power => 10 * Math.log10(Math.max(1e-30, power));
function stats(x, fs) {
  let n = 1;
  while (n < x.length + fs / 5) n *= 2;
  const re = new Float64Array(n), im = new Float64Array(n);
  re.set(x);
  let peak = 0, energy = 0;
  for (const v of x) { peak = Math.max(peak, Math.abs(v)); energy += v * v; }
  Air._fft(re, im, false);
  function power(lo, hi) {
    let e = 0;
    for (let k = Math.ceil(n * lo / fs); k < n * hi / fs; k++) e += re[k] ** 2 + im[k] ** 2;
    return 2 * e / (n * x.length);
  }
  const mean = energy / x.length, below = hz => db(power(20, hz) / mean);
  const direct = {peak, rms:db(mean), under14000:below(14000), under15500:below(15500), under17000:below(17000), under18000:below(18000)};
  // Illustrative speaker y = x + 0.05*x². Extract only its difference terms
  // from the analytic signal's squared magnitude to avoid folding a second
  // harmonic into the low band on 44.1 kHz and 48 kHz devices.
  for (let k = 1; k < n / 2; k++) { re[k] *= 2; im[k] *= 2; }
  re.fill(0, n / 2); im.fill(0, n / 2);
  Air._fft(re, im, true);
  for (let k = 0; k < n; k++) { re[k] = 0.025 * (re[k] ** 2 + im[k] ** 2) / (n * n); im[k] = 0; }
  Air._fft(re, im, false);
  // Most sustained payload beats fall below the 1.7 kHz chirp bandwidth.
  // The higher band is sensitive to broadband transients at the reset.
  return {...direct, mix:db(power(80, 4000)), transient:db(power(1700, 5000))};
}
console.log('Strong band at full scale. Peak linear, under* relative dB, RMS and model levels dBFS.');
for (const fs of [48000, 44100]) {
  for (const mode of ['FAST', 'SILENT', 'CHIRP6', 'C32', 'C64', 'C96']) {
    const coherent = Air.mode(mode).coherent, tx = new Air(fs, 17062.5), r = rng(3143);
    const msg = Uint8Array.from({length:coherent ? 146 : 19}, () => 256 * r());
    const wf = tx.encode(msg, mode, 1), s = stats(wf, fs);
    console.log(fs, mode, Object.entries(s).map(([k,v]) => k + '=' + v.toFixed(2)).join(' '));
    assert.ok(s.peak <= 1 && s.under15500 < -100);
    if (!coherent) continue;
    // The old abrupt sweep reset measured -86 to -82 dBFS on this fixture.
    assert.ok(s.transient < -90 && s.mix < -46);
    assert.ok(s.peak <= 0.96 && s.rms > -9.5 && s.rms < -8.5);
    const rx = new Air(fs === 44100 ? 48000 : 44100, tx.F0), got = [];
    rx.onFrame = (bytes, gear) => got.push([bytes, gear]);
    rx.feed(channel(wf, fs, {outFs:rx.fs, ppm:60, noise:0.01, seed:7}));
    assert.deepEqual(got, [[msg, mode]]);
  }
}

// Replay the same verified beacon and message through the bundled v23
// encoder and the current production path at the same volume. The comparison
// includes changes in level. No normalization to equal RMS after transmission.
global.JamWatch = require(dir + '/jam.js').JamWatch;
global.LongSync = require(dir + '/longsync.js');
const load = (file, name) => new Function(require('node:fs').readFileSync(dir+'/'+file,'utf8')+';return '+name)();
const Modem = load('modem.js', 'Modem'), {wire} = load('core.js', 'RN');
(async () => {
  const gg = await require(dir+'/lib/ggwave.js')({print(){}, printErr(){}});
  const from = Uint8Array.of(11,31,48,57), r = rng(23);
  const beacon = wire.checked(wire.beacon(from, [{short:from, next:3}]), 3);
  const msg = wire.checked(wire.fragsOf(from, 3, Uint8Array.from({length:120}, () => 256*r()))[0], 3);
  for (const fs of [48000,44100]) {
    const p = gg.getDefaultParameters();
    p.sampleRateInp = 48000; p.sampleRateOut = fs; p.soundMarkerThreshold = 4;
    const tx = Object.assign(new Modem(), {gg, inst:gg.init(p), ctx:{sampleRate:fs}});
    const marker = Math.round(16*1024*fs/48000);
    for (const [kind,bytes,fast] of [['beacon',beacon,false], ['piece',msg,false], ['fast',msg,true]]) {
      const native = gg.encode(tx.inst, bytes, tx.protocolId(fast), 100);
      const old = new Float32Array(native.buffer.slice(native.byteOffset, native.byteOffset+native.byteLength));
      const wave = tx._waveform(bytes, 'ULTRASOUND', 'LOW', fast);
      assert.ok(Math.abs(old.length-wave.length) < 12);
      const a = stats(old,fs), b = stats(wave,fs);
      const first = stats(wave.slice(0,marker),fs), last = stats(wave.slice(-marker),fs);
      const delta = first.mix-stats(old.slice(0,marker),fs).mix;
      console.log(fs, kind, 'model dB change, initial marker', delta.toFixed(2),
        'packet', (b.mix-a.mix).toFixed(2), 'packet RMS change', (b.rms-a.rms).toFixed(2));
      assert.ok(b.peak < a.peak && b.rms > a.rms-0.8 && b.under14000 < -95);
      assert.ok(first.peak < 0.28 && last.peak < 0.28 && delta < -18 && b.mix < a.mix-1);
      assert.deepEqual(tx.loopback(bytes, 'ULTRASOUND', 'LOW', fast), bytes);
    }
    // At long range the first and last copies must still be identical
    // and full strength, with no dependence on the device sample rate.
    const group = tx._waveform(beacon, 'ULTRASOUND', 'LOW', false, 4);
    const at = LongSync.samples(fs), n = Math.round(tx.airtime(beacon.length, 'ULTRASOUND')*fs);
    assert.deepEqual(group.slice(at,at+n),group.slice(-n));
    const level = stats(group.slice(at,at+marker),fs).rms;
    assert.ok(level > -16.1 && level < -15.8);
    gg.free(tx.inst);
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
