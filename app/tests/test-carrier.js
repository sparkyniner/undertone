// node tests/test-carrier.js "$PWD"
// All receivers run together. A loud ggwave transmission followed by a quiet room used to
// produce a stream of false starts in the Strong receiver, even after the sound stopped.
const assert = require('node:assert/strict');
const dir = process.argv[2];
global.RS = require(dir + '/rs.js');
const Air = require(dir + '/air.js'), { rng } = require(dir + '/tests/channel.js');
const ggwave = require(dir + '/lib/ggwave.js');

(async () => {
  const fs = 48000, band = 17062.5, rx = new Air(fs, band);
  const gg = await ggwave({ print() {}, printErr() {} }), inst = gg.init(gg.getDefaultParameters());
  const bytes = Uint8Array.from({ length: 50 }, (_, i) => i);
  const raw = gg.encode(inst, bytes, gg.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FAST, 100);
  const wave = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  assert.ok(wave.length > fs);
  const r = rng(1), samples = Float32Array.from({ length: wave.length + 6 * fs },
    (_, i) => r.gauss() * 1e-5 + (i < wave.length ? 0.2 * wave[i] : 0));
  let starts = 0, losses = 0, busy = 0;
  rx.onStart = () => starts++;
  rx.onLost = () => losses++;
  for (let i = 0; i < samples.length; i += 1024) {
    rx.feed(samples.subarray(i, i + 1024));
    if (i > wave.length + fs && rx.busy) busy++;
  }
  // Check the rolling sum against a fresh sum over the actual last 64 ms.
  let energy = 0;
  for (let j = rx.n - rx.LC; j < rx.n; j++) energy += rx.bRe[j % rx.R] ** 2 + rx.bIm[j % rx.R] ** 2;
  console.log('Strong after ggwave:', { starts, losses, busy, energyRatio: rx.eRun / energy });
  assert.ok(Math.abs(rx.eRun / energy - 1) < 0.001);
  assert.deepEqual([starts, losses, busy], [0, 0, 0]);

  // A genuine weaker frame must still trigger and decode.
  const got = [];
  rx.onFrame = b => got.push(b);
  rx.feed(new Air(fs, band).encode(bytes, 'FAST', 0.0001));
  rx.feed(new Float32Array(fs));
  assert.deepEqual(got, [bytes]);
  console.log('Weak Strong frame decoded after ggwave');
})().catch(err => { console.error(err); process.exitCode = 1; });
