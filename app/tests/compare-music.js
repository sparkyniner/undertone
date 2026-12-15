// Paired synthetic room comparison, no microphone, no network and no distance claims.
// PREVIOUS=/path/to/older/roomnet node tests/compare-music.js track.f32 ...
// Input is raw 48 kHz mono Float32 little-endian. Use the same names across runs.
// SEEDS=11,17,29 LEN=76 PROFILES=near,mid,far,stress control the matrix.
// NEGATIVE=1 skips encoding. RAW=1 skips the simulated room.
// COMPAT=1 tries old tracks in the current decoder.
'use strict';
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const HZ=48000;
const opts = (name,def) => (process.env[name]||def).split(',');
const tracks=process.argv.slice(2), seeds=opts('SEEDS','11,17,29').map(Number);
const LEN=+(process.env.LEN||76), negative=process.env.NEGATIVE==='1';
const scenarios={
  // Nominal direct+reflected signal/noise ratio referenced to a peak-normalized unmarked recording.
  // Voice-shaped background and microphone hiss remain fixed for each song and seed. Only the path changes.
  // snr in dB, cutoff in Hz, direct/reverberant energy ratio in dB, decay time in seconds.
  near:{snr:31, lp:8200,drr:13,rt:.23},
  mid: {snr:22, lp:6500,drr:5, rt:.38},
  far: {snr:15, lp:4900,drr:-1,rt:.53},
  stress:{snr:10,lp:4100,drr:-4,rt:.65}
};
const profiles=process.env.RAW==='1'?['raw']:opts('PROFILES','near,mid,far');
if (!tracks.length) throw Error('Supply one or more 48 kHz mono Float32 PCM paths.');
const codecs=(process.env.PREVIOUS ? ['old','current'] : ['current']).map(key=>{
  const current=require('../music.js');
  const tx=key==='old' ? require(path.resolve(process.env.PREVIOUS,'music.js')) : current;
  return {key,tx,rx:process.env.COMPAT==='1'?current:tx};
});
const start=performance.now();
const rms=x=>{let q=0;for(let i=0;i<x.length;i++)q+=x[i]*x[i];return Math.sqrt(q/x.length)};
const peak=x=>{let p=0;for(let i=0;i<x.length;i++)p=Math.max(p,Math.abs(x[i]));return p};
function random(seed) {
  let x=(Math.imul(seed,0x9e3779b9)^0xa763991b)>>>0;
  return ()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return (x>>>0)/4294967296};
}
function payload(name,seed,len) {
  // Test ciphertext substitutes. Deterministic high-entropy bytes shared by both versions.
  const out=Buffer.alloc(len);
  for(let i=0;i<len;i+=32)crypto.createHash('sha256').update([name,seed,len,i].join('|')).digest().copy(out,i);
  return new Uint8Array(out);
}
function filter(x,cutoff,high=false) {
  const w=2*Math.PI*cutoff/HZ,c=Math.cos(w),a=Math.sin(w)/Math.SQRT2;
  const b0=(1+(high?c:-c))/(2*(1+a)), b1=high?-2*b0:2*b0;
  const a1=-2*c/(1+a),a2=(1-a)/(1+a);
  let u=0,v=0;
  for(let i=0;i<x.length;i++) {
    const z=b0*x[i]+u;
    u=b1*x[i]-a1*z+v;v=b0*x[i]-a2*z;x[i]=z;
  }
  return x;
}
function background(count,seed) {
  const r=random(913+seed), out=new Float32Array(count);
  for(let i=0;i<count;i++)out[i]=r()+r()+r()-1.5;
  filter(filter(out,185,true),1300);
  const scale=1/rms(out);
  let envelope=.45, slope=0;
  for(let i=0;i<count;i++) {
    if(!(i%4096))slope=(.15+1.25*r()-envelope)/4096;
    envelope+=slope;
    out[i]=scale*out[i]*envelope + .53*(r()+r()+r()-1.5);
  }
  const norm=.001/rms(out);for(let i=0;i<count;i++)out[i]*=norm;
  return out;
}
function room(original,noise,seed,scene) {
  const p=scenarios[scene]; if(!p)throw Error('Unknown scenario '+scene);
  const r=random(seed), ppm=(r()<.5?-1:1)*(20+100*r()), offset=Math.floor((.21+.65*r())*HZ);
  const hp=250+200*r(), lp=p.lp*(.9+.2*r()), micGain=.35+1.2*r();
  // Early signed reflections + stochastic sparse exponential tail.
  const taps=[];let echoPower=0;
  for(let k=0;k<54;k++) {
    const t=k<6?.0008+.017*r():.008+p.rt*.48*((k-6+r())/48);
    const v=(r()<.5?1:-1)*(.4+.6*r())*Math.exp(-6.908*t/p.rt)*(k<6?1:.55);
    taps.push([Math.floor(t*HZ),v]);echoPower+=v*v;
  }
  const ratio=10**(-p.drr/10), direct=1/Math.sqrt(1+ratio), tail=direct*Math.sqrt(ratio/echoPower);
  const response=x=>filter(filter(x,hp,true),lp);
  const reference=rms(response(original.slice()))/Math.max(1,peak(original));
  // Keep absolute gain and additive noise identical between encoders. A hotter waveform
  // may lose link budget if Roomnet's WAV exporter must attenuate the whole recording.
  const gain=.001*10**(p.snr/20)/reference;
  return x=>{
    response(x);
    const wet=new Float32Array(x.length+Math.ceil(HZ*p.rt*.55));
    for(let i=0;i<x.length;i++)wet[i]=x[i]*direct;
    for(const [delay,a] of taps) {
      const v=a*tail;
      for(let i=0;i<x.length;i++)wet[i+delay]+=x[i]*v;
    }
    const mixed=noise.slice(), rate=1+ppm*1e-6;
    for(let i=0;i<mixed.length;i++) {
      const t=(i-offset)*rate,j=Math.floor(t),f=t-j;
      const s=j<0||j+1>=wet.length?0:gain*((1-f)*wet[j]+f*wet[j+1]);
      mixed[i]=Math.round(Math.max(-1,Math.min(1,micGain*(mixed[i]+s)))*32767)/32768;
    }
    return {mixed,offset:offset/HZ};
  };
}
function encode(tx,source,bytes){
  const pcm=source.slice(), meta=negative?{}:tx.encode([pcm],bytes.slice());
  const scale=32767/Math.max(1,peak(pcm));
  for(let i=0;i<pcm.length;i++)pcm[i]=Math.round(pcm[i]*scale)/32768;
  return {pcm,meta};
}
function evaluate(rx,mixed,offset,meta,bytes) {
  const hits=[], reader=new rx.Reader(ev=>hits.push(ev));
  let got, t=0;
  for(let i=0;i<mixed.length;i+=4096) {
    got=reader.push(mixed.subarray(i,i+4096));
    if(got){t=(i+4096)/HZ-offset;break;}
  }
  if (got && (negative||!Buffer.from(got).equals(bytes))) throw Error('Unexpected message or corruption');
  return {ok:!!got, sync:!!hits.length, hits:hits.length, t:t.toFixed(2)};
}
const stats={};
for(const {key} of codecs)stats[key]=Object.fromEntries([...profiles,'total'].map(s=>[s,{n:0,sync:0,ok:0,time:[]}]));
for(const file of tracks) {
  const name=path.basename(file,path.extname(file));
  const buffer=fs.readFileSync(file);
  const source=new Float32Array(buffer.buffer,buffer.byteOffset,buffer.byteLength/4);
  for(const seed of seeds) {
    const bytes=payload(name,seed,LEN), noise=background(source.length+2*HZ,seed);
    const signals=codecs.map(({tx})=>encode(tx,source,bytes));
    for(const kind of profiles) {
      const channel=kind==='raw' ? pcm=>({mixed:pcm,offset:0}) : room(source,noise,seed,kind);
      const row=[];
      for(let k=0;k<codecs.length;k++) {
        const {key,rx}=codecs[k], {pcm,meta}=signals[k], {mixed,offset}=channel(pcm.slice());
        const r=evaluate(rx,mixed,offset,meta,bytes);
        row.push(key+' '+(r.ok?'OK '+r.t+'s':r.sync?'sync-only':'miss')+' ('+r.hits+')');
        for(const group of [kind,'total']) {
          const st=stats[key][group];st.n++;st.ok+=+r.ok;st.sync+=+r.sync;if(r.ok)st.time.push(+r.t);
        }
      }
      console.log([name,seed,kind,...row].join('\t'));
    }
  }
}
for(const key in stats)for(const [kind,s] of Object.entries(stats[key])){
  s.time.sort((a,b)=>a-b);
  console.log('SUMMARY',key,kind,'sync',s.sync+'/'+s.n,'recovered',s.ok+'/'+s.n,'median-success-s',s.time.length?((s.time[(s.time.length-1)>>1]+s.time[s.time.length>>1])/2).toFixed(2):'-');
}
console.log('Wall seconds',((performance.now()-start)/1000).toFixed(1));
