// node tests/test-c96.js "$PWD" [trials, default 8]
const assert = require('node:assert/strict');
const dir = process.argv[2], trials = +(process.argv[3] || 8);
global.RS = require(dir + '/rs.js');
const {wire,SEAL} = new Function(require('node:fs').readFileSync(dir+'/core.js','utf8')+';return RN')();
const Air = require(dir + '/air.js'), { channel, scene, rng } = require(dir + '/tests/channel.js');
const mode='C96', strong=17062.5, tx = new Air(48000,strong);
const data = seed => {
  const r = rng(31337*seed), x = Uint8Array.from({length:100},()=>Math.floor(256*r()));
  return wire.burst(x.slice(4,8), x.slice(8,12), 0, 1, wire.fragsOf(x.slice(0,4),SEAL,x));
};
assert.equal(data(3201).length,146);
assert.equal(Air.mode(mode).wave,64);
for(const other of Air.MODES.filter(m => m.wave && m.name!==mode)) {
  const d=other.code ^ Air.mode(mode).code;
  assert.ok((d >> 4) && (d & 15));
}
function play(rx, y) {
  for(let off=0;off<y.length;off+=1024) rx.feed(y.subarray(off,off+1024));
}
for (const hz of [44100,48000]) {
  const sender = new Air(hz,strong), rx = new Air(hz===44100 ? 48000 : 44100,strong);
  for(const [m,len] of [['C64',146],['C96',1],['C32',11],['C96',200],['C96',146]]) {
    const frame = Uint8Array.from({length:len},(_,i)=>(i*29+3)&255), y = sender.encode(frame,m,0.5);
    assert.equal(y.length/hz,sender.airtime(len,m));
    const got = [];
    rx.onFrame = (b,gear) => {assert.equal(m,gear);got.push(b);};
    play(rx,channel(y,hz,{outFs:rx.fs,ppm:60,noise:0.01,seed:7}));
    assert.deepEqual(got,[frame]);
  }
}
const damaged=tx.encode(data(3201),mode,0.5), dead=new Air(48000,strong);
damaged.fill(0,Math.floor(48000*0.83));
dead.onFrame=()=>assert.fail('damaged C96 frame delivered');
play(dead,channel(damaged,48000,{noise:0.01,seed:7}));
assert.equal(dead.stats.failed,1);
for(const env of ['near','desk','room']) {
  let ok=0;
  for(let seed=3201;seed<3201+trials;seed++){
    const frame = data(seed), y = tx.encode(frame,mode,0.5);
    const r = rng(seed*117), cfg = scene(env,seed,{outFs:seed%2?44100:48000,ppm:160*r()-80,lead:0.30+r()*0.39});
    const rx = new Air(cfg.outFs,strong);
    let got=false;
    rx.onFrame=(b,m,info)=>{assert.equal(m,mode); assert.deepEqual(b,frame); assert.ok(!got); got=true; ok++;};
    play(rx,channel(y,48000,cfg));
  }
  console.log(mode,tx.airtime(146,mode),env,ok+'/'+trials);
  if(env==='near') assert.ok(ok >= Math.floor(0.9*trials));
}
