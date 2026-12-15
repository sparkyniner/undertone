// node tests/test-parcel.js [app-root]
// SAMPLES=1 decodes actual acoustic waveforms in the near channel.
// CASE=clean restricts the run to successful first transfers in both directions.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
process.argv[2] = path.resolve(process.argv[2] || path.join(__dirname,'..'));
process.env.BURSTS='1';
process.env.RING='0';
const {run,withCodec,phone}=require('./test-delivery');
const cases=[
  {name:'clean B to A',reverse:true},
  {name:'clean A to B delayed',delay:15,short:true},
  {name:'missing parcel',reverse:true,loss:'PARCEL'},
  {name:'missing receipt',reverse:true,loss:'PARCEL_ACK'},
  {name:'manual x2',reverse:true,manual:2},
  {name:'manual x4',reverse:true,manual:4},
  {name:'idle background',idle:true}
];

// Real sealed messages unrelated to A and B. No local writes in A's queue.
function preload(a,b) {
  const offline={now:-3600000,later(){}};
  const c=phone('C',offline,2017).room, d=phone('D',offline,2087).room;
  const tid='c:'+c.priv.addContact(d.id.pub,d.priv.lasting.pub,'D','');
  for (let i=0;i<13;i++) {
    const blob=c.priv.write(tid,'Previous message '+String(i+1).padStart(2,'0'));
    assert.equal(a.room.blobs.add(blob),'ok');
  }
  assert.equal(a.room.blobs.size,13);
  assert.equal(b.room.blobs.size,0);
  return new Set(a.room.blobs.ids());
}

// A raw or corrupt parcel must not be mistaken for valid legacy traffic.
function checkWire(wire) {
  const address=Uint8Array.of(1,2,3,4), token=Uint8Array.of(5,6,7,8);
  for (const length of [0,76,100]) {
    const body=length?wire.parcel(address,token,new Uint8Array(length)):wire.parcelAck(address,token);
    assert.equal(wire.parse(body),null);
    const bytes=wire.checked(body,42);
    const packet=wire.parse(bytes);
    assert(packet?.checked);
    assert.equal(packet.type,length?'PARCEL':'PARCEL_ACK');
    assert.deepEqual(packet.token,token);
    assert.deepEqual(length?packet.to:packet.from,address);
    bytes[bytes.length-5]^=1;
    assert.equal(wire.parse(bytes),null);
  }
}

async function exercise(c,duration,gg) {
  const text=c.short?'on my way':'meet me at the cafe!';
  const keys=[],parcels=[],acks=[],fragments=[];
  let paired,tap,target,blob,opened,advertised,oldAt,erased=0,c32=0;
  const result=await run({
    room:'near',noise:0.2,manual:c.manual,limit:c.manual?960:420,
    erase(f,mode) {
      if (mode==='C32') { c32++; return true; }
      if (f.type===c.loss) { erased++; return true; }
      return false;
    },
    pair(a,b,clock) {
      const old=preload(a,b);
      const {wire,hex,shortOf,SEAL}=a.rn;
      checkWire(wire);
      const phones=[a,b],peers=[b,a].map(p=>hex(shortOf(p.room.id.pub)));
      const src=c.reverse?1:0, dest=1-src;
      for (const [i,p] of phones.entries()) {
        const receive=p.modem.onFrame;
        p.modem.onFrame=(bytes,mode,info)=>{
          const f=wire.parse(bytes);
          if (f?.type==='PAIR' && f.sign) keys[i]=mode;
          return receive(bytes,mode,info);
        };
        const transmit=p.modem.send;
        p.modem.send=(bytes,mode,band,fast,copies=1,parallel)=>{
          const f=wire.parse(bytes);
          if (paired!=null && f?.type==='BEACON' &&
              f.items.some(item=>item.next===SEAL && old.has(hex(item.short)))) {
            advertised??=(clock.now-paired)/1000;
          }
          if (f?.type==='PARCEL' || f?.type==='PARCEL_ACK') {
            assert.equal(mode,'ULTRASOUND');
            assert(f.checked);
            if (f.type==='PARCEL') {
              assert.equal(i,src);
              assert.deepEqual(f.blob,blob);
              parcels.push(f);
            } else {
              assert.equal(i,dest);
              assert(parcels.some(x=>hex(x.token)===hex(f.token) && hex(x.to)===hex(f.from)));
              acks.push(f);
            }
          }
          if (f?.type==='FRAG' && f.seq===SEAL && hex(f.short)===target) {
            assert.equal(i,src);
            assert.equal(mode,'ULTRASOUND');
            if (c.manual) assert.equal(copies,c.manual);
            fragments.push({f,fast});
          }
          return transmit(bytes,mode,band,fast,copies,parallel);
        };
        p.room.pair.start();
      }
      return ()=>{
        if (paired==null) {
          const found=phones.map(p=>p.room.pair.found()[0]);
          if (!found.every(Boolean)) return false;
          assert.deepEqual(keys,['ULTRASOUND','ULTRASOUND'],'both keys must arrive via ggwave');
          assert.equal(found[0].code,found[1].code);
          for (const [i,p] of phones.entries()) {
            assert.equal(p.room.pair.confirm(found[i].k),peers[i]);
            p.room.pair.stop();
          }
          paired=clock.now;
          if (!c.idle) clock.later(()=>{
            tap=clock.now;
            blob=phones[src].room.sendPrivate('c:'+peers[src],text);
            target=hex(shortOf(blob));
            assert(!old.has(target));
          },(c.delay||2)*1000);
        }
        if (b.room.blobs.ids().some(id=>old.has(id))) oldAt??=(clock.now-paired)/1000;
        if (c.idle) return oldAt!=null;
        const thread=phones[dest].room.priv.s.threads['c:'+peers[dest]]||[];
        const incoming=thread.filter(m=>m.dir==='in');
        if (!incoming.length) return false;
        assert.equal(incoming.length,1,'retry must not deliver the message twice');
        const m=incoming[0];
        assert(m.ok && m.author===peers[dest] && m.id===target && m.text===text);
        opened??=(clock.now-tap)/1000;
        // Observe the receiver through the end of the receipt wait, including
        // retries after a lost acknowledgement.
        return clock.now-tap>=1000*(opened+(c.loss?30:c.manual?0:5));
      };
    }
  },1,duration,gg);
  assert(Number.isFinite(result.seconds),c.name+' stalled');
  if (!c.manual) assert(c32>0,'expected erased C32 pairing attempts');
  if (c.idle) {
    assert(advertised>=44 && advertised<80,'first historical announcement at '+advertised+'s');
    assert(oldAt>advertised && oldAt<180,'historical delivery at '+oldAt+'s');
    assert.equal(parcels.length,0,'idle relaying should not use direct parcels');
  } else if (c.manual) {
    assert(fragments.length>0,'manual range must send repeated fragments');
    assert.equal(parcels.length,0);
  } else {
    assert(parcels.length>0,c.name+' never used a parcel');
    if (!c.loss) {
      assert.equal(parcels.length,1);
      assert.equal(acks.length,1);
      assert.equal(fragments.length,0);
      assert(opened<10,'current message delayed by old traffic: '+opened+'s');
    } else {
      assert(erased>0,'expected loss of '+c.loss);
      assert(fragments.length>0,'missing ordinary fallback after '+c.loss);
      assert(fragments.every(({f,fast})=>f.checked && !fast),'expected protected normal-speed fragments');
      if (c.loss==='PARCEL') assert.equal(acks.length,0);
    }
  }
  console.log(c.name+' passed in '+(c.idle?oldAt:opened).toFixed(2)+'s'+
    (c.idle?' (announced at '+advertised.toFixed(2)+'s)':''));
}

withCodec(async(duration,gg)=>{
  const selected=cases.filter(c=>!process.env.CASE || c.name.includes(process.env.CASE));
  assert(selected.length,'No matching tests');
  for (const c of selected) await exercise(c,duration,gg);
}).catch(e=>{console.error(e);process.exitCode=1;});
