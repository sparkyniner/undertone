// node tests/test-coherent.js "$PWD" [trials per scene, default 4] [--bare]
// Test 146-byte production packets. --bare reproduces the 134-byte experiment
// before the 12-byte receipt and addressing header was added. Each case uses
// an independent synthetic channel at fixed relative SNR, not measured range.
'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs');
const dir = process.argv[2], trials = Number(process.argv[3] ?? 4);
assert.ok(Number.isInteger(trials) && trials >= 0);
global.Air = require(dir + '/air.js');
global.RS = require(dir + '/rs.js');
global.LongSync = require(dir + '/longsync.js');
global.WaveCombiner = require(dir + '/combine.js');
global.JamWatch = require(dir + '/jam.js').JamWatch;
const load = (file, name) => new Function(fs.readFileSync(dir+'/'+file, 'utf8')+';return '+name)();
const Modem = load('modem.js','Modem'), { wire, SEAL } = load('core.js','RN');
const { rng, channel, scene } = require(dir + '/tests/channel.js');
const rate = 48000, strong = Modem.BANDS.LOW, gears = ['C32', 'C64'];
const bytes = (n, r) => Uint8Array.from({length:n}, () => Math.floor(r()*256));
const bare = process.argv.includes('--bare');
function packet(seed) {
  const x = bytes(100, rng(31337*seed));
  const frames = wire.fragsOf(x.slice(0,4), SEAL, x);
  const packed = bare ? wire.pack(frames) : wire.burst(x.slice(4,8), x.slice(8,12), 0, 1, frames);
  assert.equal(packed.length, bare ? 134 : 146);
  return packed;
}
function play(rx, audio) {
  for(let off=0;off<audio.length;off+=1024) rx.feed(audio.subarray(off,off+1024));
}
function checkHeader(mode) {
  const m = Air.mode(mode), other = Air.MODES.filter(k => k.wave && k !== m);
  for(const gear of other) {
    assert.notEqual(m.code >> 4, gear.code >> 4);
    assert.notEqual(m.code & 15, gear.code & 15);
  }
}
for(const mode of gears) {
  checkHeader(mode);
  const m = new Modem();
  assert.ok(m.isWave(mode) && m.isAir(mode));
  assert.throws(() => m._waveform(new Uint8Array(201),mode,'LOW'), /1\.\.200/);
}
const tx = new Air(rate,strong);
for(const mode of gears) {
  // Valid header and leading reference symbols, damaged body. No partial,
  // silently corrected garbage, or delivery through another modem is valid.
  const wf = tx.encode(packet(77),mode,0.4), rx = new Air(rate,strong);
  wf.fill(0, Math.floor(0.80 * rate));
  rx.onFrame = () => assert.fail('delivered a truncated ' + mode + ' packet');
  rx.feed(new Float32Array(rate/2)); play(rx,wf); rx.feed(new Float32Array(rate/2));
  assert.equal(rx.stats.failed, 1);
  // A perfectly coded frame with a valid header but a checksum calculated for
  // another length must be rejected, even if only the last byte disappears.
  const fake = new Air(rate,strong), base = fake._frame;
  fake._frame = function(data,code,M) {
    const frame = base.call(this,data.subarray(0,data.length-1),code,M);
    frame.set(base.call(this,data,code,M).subarray(0,4));
    return frame;
  };
  assert.equal(fake.loopback(packet(77),mode), null);
}

async function mixedRate() {
  const gg = await require(dir + '/lib/ggwave.js')({print(){},printErr(){}});
  const r = rng(8313);
  for(const fsIn of [44100,48000]) {
    const fsOut = fsIn === 48000 ? 44100 : 48000;
    const sender = new Modem(), receiver = new Modem(), params = gg.getDefaultParameters();
    sender.ctx = {sampleRate:fsIn};
    receiver.ctx = {sampleRate:fsOut};
    params.sampleRateInp = rate; params.sampleRateOut = fsOut; params.soundMarkerThreshold = 4;
    receiver.gg = gg; receiver.inst = gg.init(params);
    receiver.protocol = 'ULTRASOUND';
    receiver.validateUltrasound = f => !!wire.parse(f);
    receiver.validateCombined = f => !!wire.parse(f)?.checked;
    for(const band of Object.keys(Modem.BANDS)) receiver._air(band);
    let clock=0;
    try {
      // Alternate W32 and C32 on the same receiver to catch accidental reuse of
      // the narrow W32 tone table. Also exercise both length extremes and bands.
      for(const [mode,n,band='LOW'] of [['C64',1],['C32',11],['W32',51],['C32',200],['C64',200],
            ['W64',51],['C32',1],['C64',134,'HIGH'],['C32',134,'HIGH'],['W32',51]]) {
        const b = n === 11 ? wire.receipt(bytes(4,r),bytes(4,r),7,true) : bytes(n,r);
        const y = sender._waveform(b,mode,band);
        if(gears.includes(mode)) assert.equal(y.length / fsIn, sender.airtime(n,mode));
        const audio = channel(y,fsIn,{seed:n,ppm:60,outFs:fsOut,lead:0.3,tail:0.35,noise:0.02});
        let count=0;
        receiver.onFrame = (got,name,info) => {
          count++;
          assert.equal(name,mode); assert.equal(info.band,band); assert.deepEqual(got,b);
          if(gears.includes(mode)) assert.ok(info.quality >= 0.95 && info.quality <= 1);
        };
        for(let off=0;off+1024<=audio.length;off+=1024) {
          receiver._onAudio(audio.subarray(off,off+1024),clock);
          clock+=1024;
        }
        assert.equal(count,1,mode+' '+n+' B at '+fsIn+' → '+fsOut+' Hz');
      }
    } finally { gg.free(receiver.inst); }
  }
}
function rooms() {
  for(const mode of gears) for(const name of ['near','desk','room']) {
    let delivered = 0;
    for(let j=0;j<trials;j++) {
      const seed = 3201+j, b = packet(seed), y = tx.encode(b,mode,0.5), r = rng(seed*117);
      const cfg = scene(name,seed,{outFs:seed%2?44100:48000,ppm:160*r()-80,lead:0.30+r()*0.39});
      const audio = channel(y,rate,cfg), rx = new Air(cfg.outFs,strong);
      let got = false;
      rx.onFrame = (frame,gear,info) => {
        assert.equal(got,false); assert.equal(gear,mode); assert.deepEqual(frame,b);
        assert.ok(info.quality >= 0 && info.quality <= 1);
        got = true;
      };
      play(rx,audio);
      if(got) delivered++;
    }
    const required = name==='room' ? (mode==='C32'?0.85:0.70) : 0.9;
    assert.ok(delivered>=Math.floor(trials*required),mode+' '+name+' '+delivered+'/'+trials);
    const size = packet(3201).length;
    console.log(mode, name, size+' B', tx.airtime(size,mode).toFixed(3)+' s', delivered+'/'+trials);
  }
}
mixedRate().then(() => {
  console.log('Modes, damage rejection, mixed 44.1/48 kHz and legacy interleaving passed');
  if(trials) rooms();
}).catch(e=>{console.error(e);process.exitCode=1;});
