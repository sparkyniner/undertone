// node tests/test-ultra-range.js "$PWD" [seeds per scene]
// Compare two decoders on the *same* captured sound. Range is represented by weakening the
// received signal at a fixed microphone noise level. Turning dB into metres requires hardware.
const assert = require('node:assert/strict');
const dir = process.argv[2], trials = Number(process.argv[3] || 32);
assert.ok(Number.isInteger(trials) && trials > 0);
const { channel, scene, rng } = require(dir + '/tests/channel.js');
global.Air = require(dir + '/air.js');
global.RS = require(dir + '/rs.js');
global.JamWatch = require(dir + '/jam.js').JamWatch;
const load = (file, name) => require('vm').runInThisContext(require('fs').readFileSync(dir + '/' + file, 'utf8') + ';' + name);
const { wire, eq, FRAG_DATA } = load('core.js', 'RN'), Modem = load('modem.js', 'Modem');
const fs = 48000, mode = 'ULTRASOUND', gap = 0.45; // mean of app.js's 300–600 ms inter-frame pause
const levels = [12, 6, 3, 0, -3, -6, -9, -12];

function rms(x, start, count) {
  let power = 0;
  for (let i = start; i < start + count; i++) power += x[i] ** 2;
  return Math.sqrt(power / count);
}

// The room, sample-clock offset, timing, message and noise sequence stay fixed across
// speed choices and attenuation steps. Set broadband SNR over the transmitted interval.
function capture(wave, name, seed, lead, ppm) {
  const signal = channel(wave, fs, scene(name, seed, { lead, ppm, noise: 0 }));
  const r = rng(10000 + seed), noise = new Float32Array(signal.length);
  for (let i = 0; i < noise.length; i++) noise[i] = r.gauss() * 0.001;
  const start = Math.round(lead * fs / (1 + ppm * 1e-6));
  const length = Math.round(wave.length / (1 + ppm * 1e-6));
  const scale = rms(noise, start, length) / rms(signal, start, length);
  return db => {
    const gain = scale * 10 ** (db / 20), samples = new Float32Array(signal.length);
    for (let i = 0; i < samples.length; i++) samples[i] = noise[i] + signal[i] * gain;
    return samples;
  };
}

(async () => {
  const gg = await require(dir + '/lib/ggwave.js')({ print() {}, printErr() {} });
  const params = gg.getDefaultParameters();
  params.sampleRateInp = params.sampleRateOut = fs;
  params.soundMarkerThreshold = 4;
  const modem = () => Object.assign(new Modem(), { gg, inst: gg.init(params), ctx: { sampleRate: fs }, protocol: mode });
  const tx = modem();
  assert.ok(tx.airtime(55, mode, true) < tx.airtime(55, mode, false));
  function compare(samples, sent) {
    const stock = gg.init(params), live = modem(), old = [], now = [];
    live.validateUltrasound = b => !!wire.parse(b);
    live.onFrame = b => now.push(b);
    try {
      for (let i = 0; i + 1024 <= samples.length; i += 1024) {
        const b = gg.decode(stock, new Int8Array(samples.buffer, i * 4, 4096));
        if (b && b.length) old.push(new Uint8Array(b));
        live._onAudio(samples.subarray(i, i + 1024), i);
      }
      assert.ok(now.length <= 1, 'duplicate frame');
      if (now.length) assert.deepEqual(now[0], sent, 'incorrect frame passed wire validation');
      return { stock: old.length === 1 && eq(old[0], sent), live: now.length === 1 };
    } finally { gg.free(stock); gg.free(live.inst); }
  }

  console.log('One checked 55-byte fragment per trial. Columns show exact frames received and useful bytes/s.');
  console.log('Rates include a ' + gap + ' s gap after each ' + FRAG_DATA + '-byte piece. Excludes discovery, requests and spare pieces.');
  const combined = levels.map(db => ({ db, fast: { stock: 0, live: 0 }, fastest: { stock: 0, live: 0 } }));
  for (const name of ['desk', 'room']) {
    const stats = levels.map(db => ({ db, fast: { stock: 0, live: 0 }, fastest: { stock: 0, live: 0 } }));
    for (let seed = 1; seed <= trials; seed++) {
      const r = rng(9001 * seed), bytes = n => Uint8Array.from({ length: n }, () => r() * 256);
      const frame = wire.checked(wire.fragsOf(bytes(4), seed, bytes(3 * FRAG_DATA))[0], seed & 255);
      assert.equal(frame.length, 55);
      const lead = 0.3 + r() * 0.2, ppm = (2 * r() - 1) * 80;
      for (const speed of ['fast', 'fastest']) {
        const faster = speed === 'fastest';
        const wave = tx._waveform(frame, mode, 'LOW', faster);
        assert.equal(wave.length / fs, tx.airtime(frame.length, mode, faster));
        const sampleAt = capture(wave, name, seed, lead, ppm);
        for (const row of stats) {
          const result = compare(sampleAt(row.db), frame);
          row[speed].stock += +result.stock;
          row[speed].live += +result.live;
        }
      }
    }
    for (const [i, row] of stats.entries()) {
      for (const speed of ['fast', 'fastest']) {
        combined[i][speed].stock += row[speed].stock;
        combined[i][speed].live += row[speed].live;
      }
    }
    report(name, stats, trials);
  }
  report('both', combined, trials * 2);
  if (trials >= 16) {
    const weak = combined.filter(row => row.db === -6 || row.db === -9);
    const received = decoder => weak.reduce((sum, row) => sum + row.fast[decoder], 0);
    assert.ok(received('live') > received('stock'), 'weak-signal FAST recovery regressed');
  }
  function report(name, stats, count) {
    const cell = (n, faster) => {
      const rate = FRAG_DATA * n / count / (tx.airtime(55, mode, faster) + gap);
      return (n + '/' + count + ' ' + rate.toFixed(2)).padStart(15);
    };
    console.log(name, 'SNR dB'.padStart(6), ...['FAST stock', 'FAST live', 'FASTEST stock', 'FASTEST live'].map(s => s.padStart(15)));
    for (const row of stats) {
      console.log(' '.repeat(name.length), String(row.db).padStart(6), cell(row.fast.stock, false), cell(row.fast.live, false),
        cell(row.fastest.stock, true), cell(row.fastest.live, true));
    }
  }
  gg.free(tx.inst);
})().catch(err => { console.error(err); process.exitCode = 1; });
