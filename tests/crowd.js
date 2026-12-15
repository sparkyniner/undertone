// Headless crowd runner. Read trusted local Undertone source only. No microphone,
// sockets or real profiles. Uses real app queues, timing, frame parsers, stores,
// signing and verification, with a virtual Web Audio channel and a mock DOM.
'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { layout, decode } = require('./crowd-channel');
const nacl = require('../lib/nacl-fast.min.js');
const noop = () => {};
const epoch = 1800000000000;
function mix(x) {
  x = Math.imul(x ^ (x>>>16), 0x7feb352d);
  x = Math.imul(x ^ (x>>>15), 0x846ca68b);
  return (x ^ x>>>16) >>> 0;
}
function random(seed) { let n=seed; return () => mix(n+=0x9e3779b9) / 4294967296; }
function randomness(seed) { const rand=random(seed); return a => {for(let i=0;i<a.length;i++)a[i]=rand()*256;return a;}; }

// Stable min-heap. Timer handlers finish their promise continuations before
// a later timer runs. Channel bookkeeping itself has no async continuations.
class Clock {
  now=0; heap=[]; serial=0;
  later=(fn,ms=0,task=true)=>{
    const h=this.heap, e={at:this.now+ms, order:this.serial++,fn,task};
    let i=h.length;
    while(i>0){
      const p=(i-1)>>1;
      if (h[p].at<=e.at) break;
      h[i]=h[p]; i=p;
    }
    h[i]=e;
  }
  every=(fn,ms)=>{const f=()=>{fn();this.later(f,ms);};this.later(f,ms);};
  before(a,b){return a.at<b.at || a.at===b.at && a.order<b.order;}
  async run(limit) {
    const h=this.heap;
    while(h.length && h[0].at<=limit){
      const e=h[0], last=h.pop();
      if(h.length){
        let i=0;
        for(;;){
          let c=i*2+1;
          if(c>=h.length)break;
          if(c+1<h.length && this.before(h[c+1],h[c])) c++;
          if(this.before(last,h[c]))break;
          h[i]=h[c]; i=c;
        }
        h[i]=last;
      }
      this.now=e.at; e.fn();
      if(e.task) { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }
    }
  }
}

function compile(dir) {
  const load=n=>fs.readFileSync(path.join(dir,n+'.js'),'utf8');
  const Air=require(path.join(dir,'air.js')),RS=require(path.join(dir,'rs.js'));
  const {JamWatch,Bands}=require(path.join(dir,'jam.js'));
  const Modem=new Function('Air','RS','JamWatch','LongSync',load('modem')+'\nreturn Modem;')(Air,RS,JamWatch,require(path.join(dir,'longsync.js')));
  const open=new Function('nacl','Date','Math','crypto','window','document','navigator','location','history','localStorage','performance','setTimeout','setInterval','alert','Modem','Bands','ggwave_factory',
    load('core')+'\n'+load('seal')+'\n'+load('mac')+'\n'+load('app')+'\nreturn {room:window.ROOM, RN};');
  return { Modem, Bands, open };
}
function phone(env, i, seed, clock, errors) {
  const randomBytes=randomness(seed^0x21daab21);
  const math=Object.assign(Object.create(Math),{random:random(seed)});
  const window={addEventListener:noop,scrollTo:noop};
  const mem=new Map(),dom=new Map();
  const storage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
  const element=()=>({classList:{add:noop,toggle:noop,remove:noop},children:[],value:'',style:{},firstChild:{style:{}},lastChild:{},addEventListener:noop,prepend(row){
    if (/tx failed|could not start|interrupted ·/.test(row.textContent)) errors.push(row.textContent);
    if(process.env.TRACE && i<+process.env.TRACE)console.error(Math.round(clock.now),i,row.textContent);
  }});
  const get=id=>{ if(!dom.has(id))dom.set(id,element());return dom.get(id); };
  get('busy').value='0.05';get('ttl').value='0';
  const doc={getElementById:get,createElement:element,querySelectorAll:()=>[],addEventListener:noop,body:element()};
  const fail=msg=>{throw Error(msg);};
  const {room,RN}=env.open(nacl,env.Date,math,{getRandomValues:randomBytes},window,doc,{}, {hash:'#messages'},{replaceState:noop},
    storage,{now:()=>clock.now},clock.later,clock.every,fail,env.Modem,env.Bands,()=>new Promise(noop));
  const m=room._test.modem;
  const p={i,room,m,RN,active:new Set(),txCount:0,mute:0,busy:0,post(str){get('compose').value=str;get('post').onclick();}};
  m.start=async()=>{m.ctx={sampleRate:48000};m.started=true;};
  const busy=()=>p.busy>0;
  m.busy=busy;
  Object.defineProperties(m,{receiving:{get:busy},reading:{get:busy}});
  return p;
}
const round=t=>Math.round(t)/1000;
const focal='Meet by the blue tent.';
const classify=f=>f.type==='BEACON'?'BEACON':f.type==='WANT'?'WANT':f.type.startsWith('WANT_')?'REPAIR':f.type==='RECEIPT'?'RECEIPT':'DATA';
async function simulate(dir,config,field=layout(config)) {
  const {n,seed,duration=180,writers=1,postAt=12}=config;
  assert(n>=2&&Number.isInteger(n)&&duration>postAt&&writers<=n);
  const clock=new Clock(), env=compile(path.resolve(dir));
  env.Date=class extends Date {
    constructor(...args){super(...(args.length?args:[epoch+clock.now]));}
    static now(){return Math.floor(epoch+clock.now);}
    toLocaleTimeString(){return '';}
  };
  // Only synthetic identities in this isolated test process.
  nacl.setPRNG(randomness(seed^0x39fa));
  const frames=[],delivered=Array(n).fill(null),errors=[],airtime=new Map();
  const totals={ok:0,collision:0,noise:0,deaf:0};
  const phones=Array.from({length:n},(_,i)=>phone(env,i,mix(seed+i*62417),clock,errors));
  const {hex,shortOf,wire,dec}=phones[0].RN;
  const source=hex(shortOf(phones[0].room.id.pub));
  const at=()=>round(clock.now);
  const start=Date.now();
  function receiveStart(p,link,tx){
    const now=clock.now, state={power:link.power,eligible:link.eligible,sensed:false,
      muted:p.m.txBusy||now<p.mute,sum:0,peak:0,overlap:0,other:0,changed:now};
    for(const a of p.active){
      if(a.eligible) change(a,link.power,now);
      if(state.eligible)state.other+=a.power;
    }
    state.peak=state.other;
    p.active.add(state);
    if(link.sense)clock.later(()=>{
      if(!p.m.txBusy&&clock.now>=p.mute){
        if(++p.busy===1) p.m.onStart(tx.mode);
        state.sensed=true;
      }
    },150,false);
    clock.later(()=>{
      const end=clock.now;
      p.active.delete(state);
      if(state.sensed) p.busy--;
      for(const a of p.active)if(a.eligible)change(a,-link.power,end);
      if(!state.eligible || end>duration*1000)return;
      const {mode,bytes,band,fast,copies,ms,frame}=tx;
      frame[4]++;
      if(state.muted){totals.deaf++;return;}
      change(state,0,end);
      const {outcome,quality}=decode({power:link.power,mode,fast,copies,duration:ms,
        interference:state.sum/ms,peak:state.peak,overlap:state.overlap/ms,
        random:mix(tx.coin^Math.imul(p.i+1,0x4827f)) / 4294967296});
      totals[outcome]++;
      const meta={quality,band,fast,copies};
      if(outcome==='collision')frame[5]++;
      if(outcome==='ok'){
        p.m.onFrame(bytes,mode,meta);
        if(delivered[p.i]===null){
          const entry=p.room.store.chains.get(source)?.entries[0];
          if(entry && dec.decode(entry.body)===focal) delivered[p.i]=at();
        }
      }else if(state.sensed) p.m.onLost(mode,bytes.length,band,meta);
    },tx.ms,link.eligible);
  }
  function change(a,power,now){
    const dt=now-a.changed;
    a.sum+=dt*a.other;
    if(a.other>1e-8) a.overlap+=dt;
    a.changed=now;
    a.other=Math.max(0,a.other+power);
    a.peak=Math.max(a.other,a.peak);
  }
  const modemForTime=new env.Modem();
  for(const p of phones) {
    const {m,i}=p;
    m.send=(bytes,mode,band,fast=false,copies=1,second=null)=>new Promise(resolve=>{
      // All scenarios use short, single-packet posts. Never silently
      // drop a parallel data band if a future scenario changes that.
      assert(!second,'parallel frames need a two-band channel model');
      assert(m.started&&!m.txBusy);
      const k=[bytes.length,mode,fast,copies].join('/');
      if(!airtime.has(k))airtime.set(k,1000*modemForTime.airtime(bytes.length,mode,fast,copies));
      const ms=airtime.get(k), packet=wire.readBurst(bytes)||wire.parse(bytes);
      assert(packet && Number.isFinite(ms) && ms>150);
      const frame=[at(),round(clock.now+ms),i,classify(packet),0,0];
      const coin=mix(seed^Math.imul(i+1,0xb57f)^Math.imul(++p.txCount,0x5931ab7));
      const tx={bytes,mode,fast,band,copies,frame,ms,coin};
      frames.push(frame);
      for(const a of p.active) a.muted=true;
      m.txBusy=true;
      for(const link of field.links[i]) {
        const dst=phones[link.to];
        clock.later(()=>{ if(dst.m.started)receiveStart(dst,link,tx); },link.delay,false);
      }
      clock.later(()=>{m.txBusy=false;p.mute=clock.now+250;resolve();},ms);
    });
    const delay=random(mix(seed+i*23+751))()*(config.spread??6000);
    clock.later(()=>{p.room.start().catch(e=>errors.push(String(e)));},delay);
  }
  clock.later(()=>{phones[0].post(focal);delivered[0]=0;},postAt*1000);
  for(let i=1;i<writers;i++)clock.later(()=>phones[i].post('Other crowd post '+i),1000*(postAt+i*4));
  await clock.run(duration*1000);
  assert.deepEqual(errors.slice(0,4),[]);
  assert(phones.every(p=>p.m.started) && delivered[0]===0);
  assert.equal(frames.reduce((s,f)=>s+f[4],0),Object.values(totals).reduce((a,b)=>a+b,0));
  if(process.env.PROFILE) console.error('events',clock.serial,'ms',Date.now()-start, 'rss',process.memoryUsage().rss>>20);
  return {frames,delivered,totals};
}
function summary(out,config) {
  const t=out.delivered.slice(1).filter(x=>x!==null).map(x=>x-config.postAt).sort((a,b)=>a-b);
  const {collision,deaf,noise,ok}=out.totals;
  const attempts=collision+deaf+noise+ok;
  const sent=out.frames.length,beacons=out.frames.filter(x=>x[3]==='BEACON').length;
  const active=out.frames.reduce((s,x)=>s+Math.min(config.duration,x[1])-x[0],0);
  const med=t.length? (t[(t.length-1)>>1]+t[t.length>>1])/2:null;
  return {delivered:t.length,of:out.delivered.length-1,medianSec:med===null?null:+med.toFixed(2),attempts,collision,deaf,noise,ok,collisionPct:attempts?+(100*collision/attempts).toFixed(2):null,sent,beacons,airtimeSec:+active.toFixed(2),loadPct:+(100*active/config.n/config.duration).toFixed(2)};
}
const cases=[
  ['gathering','500 devices','One public post in a 30 × 20 m space.',500,30,20,0,1],
  ['plaza','1,000 devices','Twice the devices in a larger 42 × 28 m space.',1000,42,28,0,1],
  ['packed','Tight crowd','1,000 devices in the original 30 × 20 m space.',1000,30,20,0,1],
  ['noise','More noise','500 devices with 5 dB more in-band noise.',500,30,20,5,1],
  ['writers','Multiple posts','500 devices and five authors. Delivery tracks only the first post.',500,30,20,0,5],
];
function scenario(id,seed=125,duration=180) {
  const preset=cases.find(x=>x[0]===id);
  if(!preset) throw Error('Choose '+cases.map(x=>x[0]).join(', '));
  const [,title,description,n,width,height,noise,writers]=preset;
  return {id,title,description,n,width,height,noise,writers,seed,duration,source:0,postAt:12};
}
module.exports={simulate,summary,scenario,cases,Clock};
if (require.main===module) (async()=>{
  const [dir=path.resolve(__dirname,'..'),id='gathering',seed=125,seconds=180,file]=process.argv.slice(2);
  const config=scenario(id,+seed,+seconds), field=layout(config);
  const result=await simulate(dir,config,field);
  console.log(JSON.stringify({id,seed:+seed,...summary(result,config)}));
  if(file)fs.writeFileSync(file,JSON.stringify({...config,positions:field.positions,...result}));
})().catch(err=>{console.error(err);process.exitCode=1;});
