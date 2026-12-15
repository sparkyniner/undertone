// node tests/test-direct-offer.js "$PWD"
// Capability negotiation, half-duplex transfer and legacy gates in a virtual phone.
'use strict';
const assert=require('node:assert/strict');
process.argv[2] ||= require('node:path').resolve(__dirname,'..');
const {phone}=require('./test-delivery');
let seed=10;
async function station(){
  const queue=[],sent=[];
  const clock={now:0,later(fn,ms=0){queue.push({fn,at:clock.now+ms});}};
  const p=phone('offer',clock,++seed),m=p.modem,w=p.rn.wire;
  m.send=async(bytes,mode,band,fast,copies=1)=>{
    assert(!m.txBusy);
    m.txBusy=true;
    sent.push({mode,band,copies,frame:w.readBurst(bytes)||w.parse(bytes)});
    await new Promise(r=>clock.later(r,m.airtime(bytes.length,mode,fast,copies)*1000));
    m.txBusy=false;
  };
  m.busy=()=>false;
  await p.room.start();
  async function advance(ms){
    const until=clock.now+ms;
    while(queue.length){
      queue.sort((a,b)=>a.at-b.at);
      if(queue[0].at>until)break;
      const next=queue.shift();clock.now=next.at;next.fn();
      await new Promise(r=>setImmediate(r));
    }
    clock.now=until;
  }
  return {...p,sent,advance};
}
(async()=>{
  const first=await station(),{wire,hex}=first.rn;
  const peer=Uint8Array.of(8,15,22,30), k=hex(peer);
  const raw=wire.beacon(peer,[]), offer=wire.checked(raw,37,true), old=wire.checked(raw,37);
  assert(wire.parse(offer).c32 && wire.parse(offer).checked);
  assert.equal(wire.parse(offer).items.length,0);
  assert(!wire.parse(old).c32 && wire.parse(old).checked);
  const corrupt=offer.slice();corrupt[4]^=1;
  assert.equal(wire.parse(corrupt),null);
  const hear=(p,bytes=offer,info={},mode='ULTRASOUND')=>
    p.room._test.air(bytes,mode,{quality:.97,copies:1,...info});
  await first.advance(4200);
  assert(first.sent[0].frame.c32 && first.sent[0].mode==='ULTRASOUND');
  for (const condition of ['weak','old','plain','corrupt','copies','combined','timed','busy','off','long','maximum','zero','ring']){
    const p=await station();
    if (condition==='off') p.setting('bursts','off');
    if (condition==='long') p.range(2);
    if (condition==='maximum') p.range(4);
    if (condition==='busy') p.modem.jam.LOW.jammed=true;
    if (condition==='ring') p.ringtone();
    const bytes=({old,plain:raw,corrupt,zero:wire.checked(wire.beacon(new Uint8Array(4),[]),17,true)})[condition]||offer;
    const meta=({weak:{quality:.3},copies:{copies:2},combined:{combined:true},timed:{timed:true},ring:{band:'AUD'}})[condition];
    hear(p,bytes,meta,condition==='ring'?'RING':'ULTRASOUND');
    assert.equal(p.room._test.link.peers.size,0,condition);
    if(['off','long','maximum','ring'].includes(condition)) {
      await p.advance(6500);
      assert(p.sent.length);
      assert(p.sent.every(x=>!x.frame.c32 && x.mode===(condition==='ring'?'RING':'ULTRASOUND')));
    }
  }
  const p=await station();
  hear(p);
  const state=p.room._test.link.peers.get(k);
  assert(state.direct && !state.auto && !state.fast);
  assert.equal(p.room._test.link.get(k,state.until),null);
  p.post('A test');
  await p.advance(1050);
  assert.equal(p.sent.length,1);
  assert.equal(p.sent[0].frame.type,'BURST');
  assert.equal(p.sent[0].mode,'C32');
  assert.equal(hex(p.sent[0].frame.to),k);
  const other=await station();
  hear(other);other.post('Opening');hear(other,wire.checked(wire.beacon(Uint8Array.of(1,2,3,4),[]),28,true));
  await other.advance(6200);
  assert(other.sent.length && !other.sent.some(x=>x.mode==='C32'),'another peer invalidates a pending direct transfer');
  const startup=await station();
  startup.post('Hello');
  await startup.advance(5500);
  assert.equal(startup.sent.filter(x=>x.frame.type==='BEACON').length,1,'no redundant periodic announcement during playback');
  console.log('Direct beacon passed. Legacy, CRC, quality, expiry, contention, mode changes and prompt sends.');
})().catch(e=>{console.error(e);process.exitCode=1;});
