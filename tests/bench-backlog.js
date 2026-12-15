#!/usr/bin/env node
// node tests/bench-backlog.js [app-root] [trials=30]
// Use this same script against ../../v35/undertone and . for paired seeds.
// LATE=1 repeats during idle background sync at 54, 70 and 100 seconds.
// CASE='ggwave B>A 2s' runs one scenario. Packet model, not microphone tests.
// txAfterTap counts send calls on either phone until open/timeout. Old data
// counts each data packet, including a second parallel packet. Repeats count
// exact copies of the same target part or whole parcel, including range copies.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
process.argv[2] = path.resolve(process.argv[2] || path.join(__dirname,'..'));
process.argv[3] ||= '30';
process.env.BURSTS = '1';
process.env.SAMPLES = '0';
process.env.RING = '0';
const {run,withCodec,phone} = require('./test-delivery');
const count = Number(process.argv[3]);
assert(Number.isSafeInteger(count) && count>0);
const cases=[];
const delayed=process.env.LATE==='1';
for (const channel of delayed?['ggwave']:['ggwave','ggwave-loss10','clear']) {
  for (const delay of delayed?[54,70,100]:[2,15]) for (const reverse of [true,false]) {
    cases.push({name:channel+' '+(reverse?'B>A':'A>B')+' '+delay+'s',
      slow:channel!=='clear',loss:channel==='ggwave-loss10'?0.10:0,delay,reverse});
  }
}

// Store actual ciphertext from two unrelated, disconnected synthetic identities.
// Do not invoke sendPrivate on A: these are carried blobs, not pending sends.
function preload(a,b,seed) {
  const offline={now:-3600000,later(){}};
  const c=phone('C',offline,seed*2017).room, d=phone('D',offline,seed*2087).room;
  const id=c.priv.addContact(d.id.pub,d.priv.lasting.pub,'D','');
  for (let i=0;i<13;i++) {
    const bytes=c.priv.write('c:'+id,'Previous message '+String(i+1).padStart(2,'0'));
    assert.equal(a.room.blobs.add(bytes),'ok');
  }
  assert.equal(a.room.blobs.size,13);
  assert.equal(b.room.blobs.size,0);
  return new Set(a.room.blobs.ids());
}

const payload='meet me at the cafe!';
async function trial(c,seed,duration,gg) {
  let paired,tap,opened,target,firstTx,tx=0,repeats=0,oldTx=0;
  const seen=new Set(),keys=[];
  await run({
    limit:300+c.delay+240+5,loss:c.loss,quality:.99,evm:.04,toneError:.07,
    // Allow discovery to try C32, then lose it at the receiver, even after
    // confirmation. Both devices retain the normal adaptive settings.
    erase(f,mode) { return c.slow && mode==='C32'; },
    pair(a,b,clock) {
      const old=preload(a,b,seed);
      const {hex,shortOf,wire,SEAL}=a.rn;
      const phones=[a,b], peers=[b,a].map(p=>hex(shortOf(p.room.id.pub)));
      const src=c.reverse?1:0, dest=1-src;
      for (const [i,p] of phones.entries()) {
        const receive=p.modem.onFrame;
        p.modem.onFrame=(bytes,mode,info)=>{
          if (paired==null) {
            const f=wire.parse(bytes);
            if (f?.type==='PAIR' && f.sign) keys[i]=mode;
          }
          return receive(bytes,mode,info);
        };
        const transmit=p.modem.send;
        p.modem.send=(bytes,mode,band,fast,copies=1,parallel)=>{
          if (tap!=null && opened==null && clock.now-tap<=240000) {
            tx++;
            for (const raw of parallel?[bytes,parallel]:[bytes]) {
              const packet=mode==='S96'?wire.readSprint(raw):wire.readBurst(raw)||wire.parse(raw);
              if (packet?.type==='PARCEL') {
                const id=hex(shortOf(packet.blob));
                if (old.has(id)) oldTx++;
                if (id===target) {
                  firstTx??=(clock.now-tap)/1000;
                  repeats+=copies-(seen.has('parcel')?0:1);
                  seen.add('parcel');
                }
                continue;
              }
              const frames=packet?.frames ? packet.frames.map(f=>wire.parse(f)) : [packet];
              if (frames.some(f=>f?.type==='FRAG' && f.seq===SEAL && old.has(hex(f.short)))) oldTx++;
              for (const f of frames) {
                if (f?.type!=='FRAG' || f.seq!==SEAL || hex(f.short)!==target) continue;
                firstTx??=(clock.now-tap)/1000;
                const part=f.idx+'/'+hex(f.data);
                repeats+=copies-(seen.has(part)?0:1);
                seen.add(part);
              }
            }
          }
          return transmit(bytes,mode,band,fast,copies,parallel);
        };
        p.room.pair.start();
      }
      return ()=>{
        if (paired==null) {
          if (clock.now>300000) return true;
          const found=phones.map(p=>p.room.pair.found()[0]);
          if (!found.every(Boolean)) return false;
          assert.equal(found[0].code,found[1].code);
          if (c.slow) assert.deepEqual(keys,['ULTRASOUND','ULTRASOUND']);
          for (const [i,p] of phones.entries()) {
            assert.equal(p.room.pair.confirm(found[i].k),peers[i]);
            p.room.pair.stop();
          }
          paired=clock.now;
          clock.later(()=>{
            tap=clock.now;
            const bytes=phones[src].room.sendPrivate('c:'+peers[src],payload);
            target=hex(shortOf(bytes));
            assert(!old.has(target));
          },c.delay*1000);
        }
        if (tap==null) return false;
        if (clock.now-tap>240000) return true;
        const thread=phones[dest].room.priv.s.threads['c:'+peers[dest]] || [];
        const incoming=thread.filter(m=>m.dir==='in');
        if (!incoming.length) return false;
        assert.equal(incoming.length,1);
        const m=incoming[0];
        assert(m.ok && m.author===peers[dest] && m.id===target && m.text===payload);
        assert(firstTx!=null);
        opened??=(clock.now-tap)/1000;
        return true;
      };
    }
  },seed,duration,gg);
  return {paired,tap,opened,firstTx,tx,oldTx,repeats,slow:keys.includes('ULTRASOUND')};
}

withCodec(async(duration,gg)=>{
  const selected=cases.filter(c=>!process.env.CASE || c.name.includes(process.env.CASE));
  assert(selected.length,'No matching scenario');
  console.log('scenario,trials,paired,ggwavePair,started,delivered,within10s,within30s,within60s,medianSeconds,p90Seconds,medianFirstTxSeconds,txAfterTap,oldDataPackets,repeatedTargetPieces');
  for (const c of selected) {
    const rows=[];
    for (let seed=1;seed<=count;seed++) rows.push(await trial(c,seed,duration,gg));
    // Keep pairing failures and timeouts in both percentile denominators.
    const sorted=k=>rows.map(r=>r[k]??Infinity).sort((a,b)=>a-b);
    const times=sorted('opened');
    const median=t=>(t[(count-1)>>1]+t[count>>1])/2;
    const fmt=t=>Number.isFinite(t)?t.toFixed(3):'unreached';
    const sum=k=>rows.reduce((n,r)=>n+r[k],0);
    const within=t=>times.filter(x=>x<=t).length;
    console.log([c.name,count,rows.filter(r=>r.paired!=null).length,rows.filter(r=>r.paired!=null&&r.slow).length,
      rows.filter(r=>r.tap!=null).length,times.filter(Number.isFinite).length,within(10),within(30),within(60),
      fmt(median(times)),fmt(times[Math.ceil(count*.9)-1]),fmt(median(sorted('firstTx'))),
      sum('tx'),sum('oldTx'),sum('repeats')].join(','));
  }
}).catch(e=>{console.error(e);process.exitCode=1;});
