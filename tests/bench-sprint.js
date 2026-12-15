#!/usr/bin/env node
// node tests/bench-sprint.js [app-root] [trials=30]
// Use this script for both releases. SAMPLES=1 ROOM=near or desk runs the
// waveform channel. CASE='9B same' selects one scenario for a quick check.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
process.argv[2] = path.resolve(process.argv[2] || path.join(__dirname,'..'));
process.argv[3] ||= '30';
process.env.BURSTS = '1';
assert(process.env.RING !== '1', 'This benchmark measures Ultrasound');
const {run, withCodec} = require('./test-delivery');
const count = Number(process.argv[3]), room = process.env.ROOM || 'desk';
assert(Number.isSafeInteger(count) && count > 0);
assert(['desk','near'].includes(room));
const cases = [];
for (const texts of [['hello Sam','on my way'],['meet me at the cafe!','see you at the cafe!']]) {
  const bytes = Buffer.byteLength(texts[0]);
  assert.equal(bytes,Buffer.byteLength(texts[1]));
  cases.push({name:bytes+'B same',texts}, {name:bytes+'B reply',texts,reply:true},
    {name:bytes+'B outage',texts,outage:true});
}

// Start the four-message queue on the same warm link as the second
// individual send. The timer stops only once every text has been opened.
cases.push({name:'4 x 20B queued',batch:true,texts:Array.from({length:5},(_,i)=>'Meet at the gate #0'+(i+1))});

async function trial(c, seed, duration, gg) {
  const taps = [], times = [], sent = [0,0], erased = [0,0];
  let paired = false, stage = 0;
  await run({
    // The packet model assumes good references. SAMPLES always computes
    // the actual measurements from each decoded frame.
    room, noise:room==='near' ? 0.20 : 0.33, evm:0.04, toneError:0.07, limit:90+2+180+6+180+5,
    erase(f,mode) {
      if (c.outage && mode==='S96') { erased[stage]++; return true; }
      return false;
    },
    pair(a,b,clock) {
      const {hex,shortOf} = a.rn;
      const phones = [a,b], peers = [b,a].map(p=>hex(shortOf(p.room.id.pub)));
      for (const p of phones) {
        const transmit = p.modem.send;
        p.modem.send = (bytes,mode,...rest)=>{
          if (mode==='S96') sent[stage]++;
          return transmit(bytes,mode,...rest);
        };
        p.room.pair.start();
      }
      function send(step) {
        stage = step;
        taps[step] = clock.now;
        const src = step && c.reply ? 1 : 0;
        const batch=step && c.batch ? c.texts.slice(1) : [c.texts[step]];
        for (const text of batch) phones[src].room.sendPrivate('c:'+peers[src],text);
      }
      return ()=>{
        if (!paired) {
          if (clock.now>90000) return true;
          const found = phones.map(p=>p.room.pair.found()[0]);
          if (!found.every(Boolean)) return false;
          assert.equal(found[0].code,found[1].code);
          for (const [i,p] of phones.entries()) {
            assert.equal(p.room.pair.confirm(found[i].k),peers[i]);
            p.room.pair.stop();
          }
          paired = true;
          clock.later(()=>send(0),2000);
        }
        if (taps[stage]==null) return false;
        const elapsed = (clock.now-taps[stage])/1000;
        if (elapsed>180) return true;
        const dest = stage && c.reply ? 0 : 1;
        const thread = phones[dest].room.priv.s.threads['c:'+peers[dest]] || [];
        const incoming = thread.filter(m=>m.dir==='in');
        const expected = stage && !c.reply ? c.texts.length : 1;
        if (incoming.length<expected) return false;
        assert.equal(incoming.length,expected);
        const texts = stage && !c.reply ? c.texts : [c.texts[stage]];
        assert(incoming.every(m=>m.ok && m.author===peers[dest]));
        assert.deepEqual(Array.from(incoming,m=>m.text).sort(),texts.slice().sort());
        if (times[stage]==null) {
          times[stage] = elapsed;
          if (stage===0) clock.later(()=>send(1),6000);
        }
        return stage===1;
      };
    }
  }, seed, duration, gg);
  return {taps,times,sent,erased};
}

withCodec(async (duration,gg)=>{
  const channel = process.env.SAMPLES==='1' ? room : 'packet';
  console.log('scenario,channel,step,trials,started,delivered,under1s,medianSeconds,p90Seconds,s96Trials,s96Frames,s96Erased');
  for (const c of cases) {
    if (process.env.CASE && !c.name.includes(process.env.CASE)) continue;
    const rows = [];
    for (let seed=1;seed<=count;seed++) rows.push(await trial(c,seed,duration,gg));
    for (const step of [0,1]) {
      // Missing taps and unfinished sends stay in both percentile denominators.
      const times = rows.map(r=>r.times[step]??Infinity).sort((a,b)=>a-b);
      const fmt = t=>Number.isFinite(t)?t.toFixed(3):'unreached';
      const median = (times[(count-1)>>1]+times[count>>1])/2;
      console.log([c.name,channel,step?'second':'first',count,rows.filter(r=>r.taps[step]!=null).length,
        times.filter(Number.isFinite).length,times.filter(t=>t<1).length,
        fmt(median),fmt(times[Math.ceil(count*0.9)-1]),rows.filter(r=>r.sent[step]>0).length,
        rows.reduce((n,r)=>n+r.sent[step],0),rows.reduce((n,r)=>n+r.erased[step],0)].join(','));
    }
  }
}).catch(e=>{console.error(e);process.exitCode=1;});
