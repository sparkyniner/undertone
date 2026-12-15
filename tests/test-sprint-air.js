// node tests/test-sprint-air.js "$PWD" [near trials per frame size, default 8]
const assert = require('node:assert/strict');
const dir = process.argv[2] || process.cwd(), trials = +(process.argv[3] || 8);
global.RS = require(dir+'/rs.js');
const Air = require(dir+'/air.js'), { CoherentPSK: PSK } = Air;
const { channel, scene, rng } = require(dir+'/tests/channel.js');
const f0 = 17062.5, mode = 'S96', gear = Air.mode(mode);
const payload = (len,r) => Uint8Array.from({length:len},()=>Math.floor(256*r()));
function play(rx,y,bytes,m) {
  const frames = [];
  rx.onFrame = (b,gear) => { assert.equal(gear,m); frames.push(b); };
  for (let i=0;i<y.length;i+=1024) rx.feed(y.subarray(i,i+1024));
  assert.deepEqual(frames, Array.isArray(bytes) ? bytes : (bytes ? [bytes] : []));
}
const tx = new Air(48000,f0);
for (const n of [1,83,86,107,110,200]) {
  assert.throws(()=>tx.airtime(n,mode), /S96 needs/);
  assert.throws(()=>tx.encode(new Uint8Array(n),mode), /S96 needs/);
}
for (const {len,symbols} of Air.sprint) {
  // Every transmitted bit has exactly one trellis position. A wrong mode
  // must fail CRC32 even when all transmitted bits are correct.
  const cap = symbols*56*3, p = PSK.order(cap,len,true);
  assert.equal(p.length,2*PSK.steps(len));
  assert.deepEqual(Array.from(p).filter(k=>k>=0).sort((a,b)=>a-b),Array.from({length:cap},(_,k)=>k));
  const bytes = payload(len,rng(13));
  const llr = Float32Array.from(PSK.codedBits(bytes,gear.code,cap,true),b=>b?-1:1);
  assert.deepEqual(PSK.viterbi(llr,len,gear.code,{},true),bytes);
  assert.equal(PSK.viterbi(llr,len,gear.code^1,{},true),null);
  for (const [start,end] of [[0.13,0.20],[0.39,1]]) {
    const y = tx.encode(bytes,mode,0.5);
    y.fill(0,Math.floor(start*tx.fs),Math.ceil(end*tx.fs));
    play(new Air(tx.fs,f0),channel(y,tx.fs,{seed:7,noise:0.01}),null);
  }
}
for (const hz of [44100,48000]) {
  const sender = new Air(hz,f0), rx = new Air(hz===44100?48000:44100,f0);
  assert.ok(Math.abs((gear.format.ta+gear.format.tg)*hz - (hz===44100?2352:2560))<1e-8);
  for (const [m,n] of [['C32',20],[mode,108],['W16',12],[mode,85],['W32',12],[mode,84],['C64',84],['W64',24],[mode,109],['C96',108]]) {
    const b = payload(n,rng(n)), y = sender.encode(b,m,0.5);
    if (m===mode) {
      assert.equal(y.length/hz,sender.airtime(n,m));
      assert.ok(y.length/hz < (n<=85?0.70:0.75));
    }
    play(rx,channel(y,hz,{outFs:rx.fs,ppm:60,noise:0.01,seed:7}),b,m);
  }
}
// Synthesize a continuous stream before resampling so that clock drift,
// echoes and receiver state persist across the 85 ms gaps.
for (const fs of [44100,48000]) {
  const sender = new Air(fs,f0), r = rng(4321);
  const frames = [85,109,84,108,85,109].map(n=>payload(n,r));
  const encoded = frames.map(b=>sender.encode(b,mode,0.5)), gap = Math.round(0.085*fs);
  const stream = new Float32Array(encoded.reduce((n,y)=>n+y.length+gap,0));
  let start=0;
  for (const y of encoded) { stream.set(y,start); start+=y.length+gap; }
  for (const outFs of [44100,48000]) {
    const cfg = scene('near',3201,{outFs,ppm:fs===outFs?-60:60});
    play(new Air(outFs,f0),channel(stream,fs,cfg),frames,mode);
  }
}
for (let seed=3201;seed<3201+trials;seed++) {
  const r=rng(seed*117), fs=seed%4>=2?44100:48000, sender=new Air(fs,f0);
  const cfg=scene('near',seed,{outFs:seed%2?44100:48000,ppm:160*r()-80,lead:0.21+r()*0.17,tail:0.2});
  for (const n of [108,84,109,85]) {
    const b=payload(n,r), y=sender.encode(b,mode,0.5);
    play(new Air(cfg.outFs,f0),channel(y,fs,{...cfg,seed:cfg.seed+n}),b,mode);
  }
}
console.log('S96 passed mixed legacy modes, CRC, damage rejection, airtime and '+(4*trials)+' simulated near frames');
