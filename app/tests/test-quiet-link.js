// node tests/test-quiet-link.js "$PWD" /path/to/v23/roomnet [room count]
// Replay v23 and the current modem with exactly the same message,
// attenuation, echoes, clock drift, start offset and microphone noise.
// Each receiver uses its own full decoding path and the checked wire format.
'use strict';
const assert = require('node:assert/strict'), read = require('node:fs').readFileSync;
const dir = process.argv[2], baseline = process.argv[3], trials = Number(process.argv[4] || 8);
assert.ok(dir && baseline && Number.isInteger(trials) && trials > 0, 'Pass the current and v23 directories and optionally the number of rooms');
const {channel, scene, rng} = require(dir+'/tests/channel.js');
global.RS = require(dir+'/rs.js');
global.Air = require(dir+'/air.js');
global.JamWatch = require(dir+'/jam.js').JamWatch;
const load = (file, name) => new Function(read(file, 'utf8')+';return '+name)();
const {wire} = load(dir+'/core.js', 'RN');
const models = [baseline,dir].map(path => load(path+'/modem.js', 'Modem'));
const fs = 48000, mode = 'ULTRASOUND', me = Uint8Array.of(11,31,48,57);
(async () => {
  const gg = await require(dir+'/lib/ggwave.js')({print(){},printErr(){}});
  const params = gg.getDefaultParameters();
  params.sampleRateInp = params.sampleRateOut = fs;
  params.soundMarkerThreshold = 4;
  const modem = Type => Object.assign(new Type(), {gg, inst:gg.init(params), ctx:{sampleRate:fs},
    protocol:mode, validateUltrasound:b => !!wire.parse(b)?.checked});
  const senders = models.map(modem);
  const counts = [0,0];
  let total = 0;
  for (const [kind,fast] of [['beacon',false], ['fragment',false], ['fragment',true]]) {
    // Shared linear channel gain, expressed as dB relative to 0.004.
    // No normalization of each waveform to a target received SNR.
    const rows = [0,-6,-9,-12,-15].map(db => ({db, old:0, now:0, oldOnly:0, newOnly:0}));
    for (let seed = 1; seed <= trials; seed++) {
      const r = rng(99+seed), lead = .25+.18*r(), ppm = 160*r()-80;
      const payload = kind === 'beacon' ? wire.beacon(me,[{short:me,next:seed}]) :
        wire.fragsOf(me,seed,Uint8Array.from({length:120}, () => 256*r()))[0];
      const msg = wire.checked(payload,seed);
      const waves = senders.map(tx => tx._waveform(msg,mode,'LOW',fast));
      assert.equal(waves[0].length,waves[1].length);
      const clean = waves.map(w => channel(w,fs,scene('room',seed,{lead,ppm,noise:0})));
      const noise = Float32Array.from(clean[0], () => .001*r.gauss());
      for (const row of rows) {
        const gain = .004*10**(row.db/20);
        const [prev,cur] = clean.map((w,idx) => {
          const y = Float32Array.from(w,(v,i) => noise[i]+v*gain), rx = modem(models[idx]), got = [];
          rx.onFrame = b => got.push(b);
          for (let i = 0; i+1024 <= y.length; i+=1024) rx._onAudio(y.subarray(i,i+1024),i);
          gg.free(rx.inst);
          assert.ok(got.length <= 1, 'duplicate delivery');
          if (got.length) assert.deepEqual(got[0],msg);
          counts[idx] += got.length;
          return got.length;
        });
        total++;
        row.old += prev; row.now += cur;
        row.oldOnly += Number(prev>cur); row.newOnly += Number(cur>prev);
      }
    }
    console.log(kind, fast ? 'fast' : 'standard', trials, rows);
  }
  for (const tx of senders) gg.free(tx.inst);
  console.log('v23', counts[0], 'current', counts[1], 'of', total);
})().catch(err => { console.error(err); process.exitCode = 1; });
