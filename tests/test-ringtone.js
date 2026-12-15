// node tests/test-ringtone.js "$PWD" [rooms per scenario]
// Test the mixed samples delivered to Web Audio. No live microphone or speaker.
'use strict';
const assert = require('node:assert/strict'), read = require('node:fs').readFileSync;
const dir = process.argv[2] || process.cwd(), trials = Number(process.argv[3] || 6);
global.RS = require(dir + '/rs.js');
global.Air = require(dir + '/air.js');
global.JamWatch = require(dir + '/jam.js').JamWatch;
const {channel, scene, rng} = require(dir + '/tests/channel.js');
const Modem = new Function(read(dir + '/modem.js','utf8') + ';return Modem')();
function modem(rate) {
  return Object.assign(new Modem(), {protocol:'RING', ctx:{sampleRate:rate}});
}
function spectrum(x, fs) {
  const n = 2**Math.ceil(Math.log2(x.length+1000));
  const re = new Float64Array(n), im = new Float64Array(n);
  re.set(x); Air._fft(re,im,false);
  let total = 0, melody = 0, data = 0, spill = 0;
  for (let k = 0; k < n/2; k++) {
    const hz = k*fs/n, power = re[k]**2+im[k]**2;
    total += power;
    if (hz < 3200) melody += power;
    if (hz > 3700 && hz < 6100) data += power;
    if (hz >= 15000) spill += power;
  }
  assert.ok(melody > data && data > total*.01);
  return 10*Math.log10(spill/total);
}
function replay(y, rate) {
  const rx = modem(rate), frames = [];
  rx.onFrame = (b,mode,info) => {
    assert.equal(mode,'RING'); assert.equal(info.band,'AUD');
    frames.push(b);
  };
  for (let i = 0; i < y.length; i+=1024) rx._onAudio(y.subarray(i,i+1024), i);
  return frames;
}
const random = rng(951);
let maxSpill = -Infinity, checks = 0;
for (const rate of [44100,48000]) {
  const tx = modem(rate);
  for (const n of [11,17,24,55,146,200]) {
    const msg = Uint8Array.from({length:n},()=>256*random());
    const x = tx._waveform(msg,'RING','AUD');
    const spill = spectrum(x, rate);
    maxSpill = Math.max(spill, maxSpill);
    assert.ok(spill < -95, String(spill));
    assert.equal(x.length,Math.round(tx.airtime(n,'RING')*rate));
    assert.ok(x.every(v=>Math.abs(v)<1));
    tx.volume = 20;
    const soft = tx._waveform(msg,'RING','AUD');
    assert.ok(soft.every((v,i)=>Math.abs(v-x[i]*.2) < 1e-6));
    tx.volume = 100;
    assert.throws(()=>tx._waveform(msg,'ULTRASOUND','LOW'),/Ringtone/);
    assert.throws(()=>tx._dual(msg,msg),/Ringtone/);
    assert.throws(()=>tx._waveform(msg,'RING','AUD',false,2),/Unsupported/);
    for (const outFs of [44100,48000]) {
      const y = channel(x,rate,{seed:n, noise:.02,ppm:outFs===rate?-60:70,outFs});
      assert.deepEqual(replay(y,outFs),[msg]); checks++;
    }
  }
}
console.log('Mixed-rate loopbacks', checks, 'highest energy above 15 kHz relative to total', maxSpill.toFixed(1),'dB');
for (const name of ['desk','room']) {
  let ok=0;
  for (const n of [17,55,146]) for (let seed=1; seed<=trials; seed++) {
    const rate = seed%2 ? 44100 : 48000, outFs = rate===44100 ? 48000 : 44100;
    const tx = modem(rate), r = rng(31337*seed);
    const msg = Uint8Array.from({length:n}, () => 256*r());
    const wave = tx._waveform(msg,'RING','AUD');
    const cfg = scene(name,seed,{ppm:160*r()-80,outFs,refRms:0.105});
    const got = replay(channel(wave,rate,cfg),outFs);
    assert.ok(got.length <= 1);
    if (got.length) { assert.deepEqual(got[0],msg); ok++; }
  }
  console.log(name,ok+'/'+(3*trials));
  assert.ok(ok >= .90*3*trials);
}
// A gated microphone can stay at zero until a very small residual. Discovery
// must still be allowed, and a real frame must take priority over that floor.
{
  const rx = modem(48000), a = rx._air('AUD');
  a.nf = 0; a.pw = 1e-12;
  assert.equal(rx.busy(.05,'AUD'),false);
  a.state = 'rx';
  assert.equal(rx.busy(.05,'AUD'),true);
  a.state = 'idle'; a.pw = 1e-5;
  assert.equal(rx.busy(.05,'AUD'),true);
}
