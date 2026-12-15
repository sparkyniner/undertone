// node tests/test-motion.js "$PWD"
// Synthetic moving-path stress test, not measurements from a device.
const assert = require('node:assert/strict'), dir=process.argv[2]||process.cwd();
global.RS = require(dir+'/rs.js');
const Air = require(dir+'/air.js'), {channel,scene,rng}=require(dir+'/tests/channel.js');
function move(y,fs,speed) {
  const x = new Float32Array(y.length);
  for (let j=0;j<x.length;j++) {
    // Smooth acceleration and deceleration for 800 ms following the header.
    const t=j/fs-0.67;
    const distance=speed*(t<=0 ? 0 : t>0.8 ? 0.4 : t*0.5-0.8*Math.sin(2*Math.PI*t/0.8)/(4*Math.PI));
    const p=j-fs*distance/343, b=Math.floor(p), d=p-b;
    let v=0;
    for (let l=-7;l<=8;l++) {
      const q=d-l;
      v+=(y[b+l]||0)*(q===0?1:Math.sin(Math.PI*q)/(Math.PI*q))*(0.5+0.5*Math.cos(Math.PI*q/8));
    }
    x[j]=v;
  }
  return x;
}
for (const moving of [true,false]) {
  let received=0,recovered=0;
  for (let t=0;t<12;t++) {
    const seed=3290+t, src=t%2?44100:48000, fs=t%4>=2?48000:44100;
    const tx=new Air(src,17062.5), rx=new Air(fs,17062.5), r=rng(seed);
    const packet=Uint8Array.from({length:t%8>=4?28:80},()=>Math.floor(256*r()));
    const cfg=scene('near',seed,{outFs:fs,ppm:90*r()-45,lead:0.3,tail:0.15});
    const y=channel(tx.encode(packet,'C32',0.5),src,cfg);
    const x=moving ? move(y,fs,0.14+0.2*r()) : y;
    let count=0, retries=0;
    const recover=rx._recoverMovingC32;
    rx._recoverMovingC32=function(info) {
      retries++;
      return recover.call(this,info);
    };
    rx.onFrame=(b,m,info)=>{
      assert.equal(m,'C32');
      assert.deepEqual(b,packet);
      assert.equal(++count,1);
      received++;
      assert.equal(retries, info.recovered ? 1 : 0);
      if (info.recovered) {
        assert.equal(info.evm,Infinity);
        assert.equal(info.toneError,Infinity);
        assert.equal(info.quality,0);
        recovered++;
      }
    };
    for (let k=0;k<x.length;k+=1024) rx.feed(x.subarray(k,k+1024));
  }
  console.log(moving?'moving':'static',received+'/12 received, '+recovered+' recovered');
  assert.ok(received >= (moving?10:12));
  if (!moving) assert.equal(recovered,0);
}

// Truncation must still fail integrity checks, with no second attempt
// on another mode or when a long C32 frame has outgrown the ring.
for (const [mode,len,expected] of [['C32',28,1],['C64',28,0],['C32',200,0]]) {
  const rx = new Air(48000,17062.5), tx = new Air(48000,17062.5);
  const y = tx.encode(Uint8Array.from({length:len},(_,k)=>3+29*k),mode,0.5);
  y.fill(0,Math.round(y.length*0.62));
  let attempts=0;
  const recover=rx._recoverMovingC32;
  rx._recoverMovingC32=function(info) {
    attempts++;
    return recover.call(this,info);
  };
  rx.onFrame=()=>assert.fail('truncated frame delivered');
  const x=channel(y,48000,{noise:0.01,seed:7});
  for (let k=0;k<x.length;k+=1024) rx.feed(x.subarray(k,k+1024));
  assert.equal(rx.stats.failed,1);
  assert.equal(attempts,expected);
}
