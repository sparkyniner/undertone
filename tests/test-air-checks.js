// Node: node tests/test-air-checks.js "$PWD"  — quick checks of air.js beyond plain delivery: nothing is delivered from noise or from damaged frames; lost audio blocks; two frames back to back
const dir=process.argv[2]; global.RS=require(dir+'/rs.js'); const Air=require(dir+'/air.js'); const {channel,scene,rng}=require(dir+'/tests/channel.js');
const r=rng(7), bytes=Uint8Array.from({length:60},()=>Math.floor(r()*256)), eq=(a,b)=>a&&a.length===b.length&&a.every((v,i)=>v===b[i]);
// 1. five minutes of noise + random tones in the band: no frame may come out
{ const rx=new Air(48000); let n=0; rx.onFrame=()=>n++; const blk=new Float32Array(1024); let ph=0,f=19200;
  for (let b=0;b<5*60*48000/1024;b++){ if(b%20===0) f=18900+r()*1500; for(let i=0;i<1024;i++){ ph+=2*Math.PI*f/48000; blk[i]=0.2*Math.sin(ph)+0.1*r.gauss(); } rx.feed(blk); }
  console.log('5 min of noise and wandering tones: frames delivered', n, '· false starts', rx.stats.detected); }
// 2. lost blocks of 1024 samples in the room condition
for (const mode of ['SILENT','FAST']) for (const drops of [1,2]) { const tx=new Air(48000), wf=tx.encode(bytes,mode,0.5); let ok=0,wrong=0; const N=16;
  for (let t=0;t<N;t++){ const y=channel(wf,48000,scene('desk',t+1,{drops,dropFill:true})), rx=new Air(48000); let got=null; rx.onFrame=f=>got=f; for(let o=0;o<y.length;o+=1024) rx.feed(y.subarray(o,Math.min(o+1024,y.length))); if(eq(got,bytes)) ok++; else if(got) wrong++; }
  console.log(mode, 'with', drops, 'lost block(s) of 21 ms, gap filled with silence:', ok+'/'+N, wrong?'WRONG '+wrong:''); }
// 3. two frames 150 ms apart, different modes
{ const tx=new Air(48000), a=tx.encode(bytes,'FAST',0.5), b2=Uint8Array.from(bytes).reverse(), b=tx.encode(b2,'SILENT',0.4), gap=7200, y=new Float32Array(24000+a.length+gap+b.length+24000);
  y.set(a,24000); y.set(b,24000+a.length+gap); for(let i=0;i<y.length;i++) y[i]+=0.01*r.gauss(); const rx=new Air(48000), got=[]; rx.onFrame=f=>got.push(f); for(let o=0;o<y.length;o+=1024) rx.feed(y.subarray(o,Math.min(o+1024,y.length)));
  console.log('two frames back to back:', got.length===2&&eq(got[0],bytes)&&eq(got[1],b2)?'both received':'FAILED '+got.length); }
// 4. carrier sense: busy during a frame, free in noise
{ const tx=new Air(48000), wf=tx.encode(bytes,'SILENT',0.05), y=new Float32Array(48000+wf.length+48000); for(let i=0;i<y.length;i++) y[i]=0.01*r.gauss(); for(let i=0;i<wf.length;i++) y[48000+i]+=wf[i];
  const rx=new Air(48000); let busyIn=0,nIn=0,busyOut=0,nOut=0; for(let o=0;o<y.length;o+=1024){ rx.feed(y.subarray(o,Math.min(o+1024,y.length))); const inside=o>48000+4800&&o<48000+wf.length-4800; if(inside){nIn++; if(rx.busy) busyIn++;} else if(o>12000&&(o<48000-2048||o>48000+wf.length+12000)){nOut++; if(rx.busy) busyOut++;} }
  console.log('carrier sense: busy during a quiet frame', busyIn+'/'+nIn, '· busy in noise only', busyOut+'/'+nOut); }

