// node tests/bench-stream.js "$PWD" 30 > stream.csv
// Run this same file on both trusted source trees. CASE=queue filters scenarios.
// SAMPLES=1 uses physical encoder/decoder samples through the modeled desk room.
// Only the packet simulation additionally tests outages. It assumes excellent
// surviving signals and erases 10% of post-send transmission opportunities,
// including acknowledgments. A dropout covers all copies and both bands of
// the affected send. Matching seeds do not imply identical packet sequences.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {createHash} = require('node:crypto');
process.argv[2] = path.resolve(process.argv[2] || path.join(__dirname,'..'));
process.argv[3] ||= '30';
process.env.BURSTS = '1';
assert(process.env.RING !== '1','Use Ultrasound for this benchmark');
const {run,withCodec} = require('./test-delivery');
const trials = Number(process.argv[3]), samples = process.env.SAMPLES === '1';
const setupSeconds = 90, limitSeconds = 240;
const short = Array.from({length:6},(_,i)=>'Meet at the gate #0'+(i+1));
const large = Array.from({length:22},(_,i)=>createHash('sha256').update('stream '+i)
  .digest('base64url')).join('').slice(0,900);
assert.equal(Buffer.byteLength(large),900);
assert(short.every(t=>Buffer.byteLength(t)===20));
const scenarios = [
  {name:'initial private', texts:[short[0]], initial:true},
  {name:'queued private', texts:short.slice(0,5)},
  {name:'long private', texts:[large]},
  {name:'alternating private', texts:short, alternating:true}
];

async function trial(c,loss,seed,duration,gg) {
  let start,first,done,openedBytes=0,opened=0,paired=false;
  let rng=seed*1607;
  await run({
    room:'desk',noise:0.33,limit:setupSeconds+limitSeconds+5,
    erase() {
      if (!loss || start==null) return false;
      rng=(Math.imul(1664525,rng)+1013904223)>>>0;
      return rng / 4294967296 < loss;
    },
    pair(a,b,clock) {
      const {hex,shortOf}=a.rn;
      const phones=[a,b];
      // peer[i] is the ID of the other contact as known to phone i.
      const peer=[b,a].map(p=>hex(shortOf(p.room.id.pub)));
      const pending=new Map();
      function send(i) {
        const src=c.alternating?i%2:0, text=c.texts[i];
        pending.set(text,{src,i});
        phones[src].room.sendPrivate('c:'+peer[src],text);
      }
      function begin() {
        start=clock.now;
        if (c.alternating) send(0);
        else c.texts.forEach((_,i)=>send(i));
      }
      if (c.initial) {
        // A saved contact, freshly opened app, no recent peer session.
        for (let i=0;i<2;i++) {
          const other=phones[1-i].room;
          assert.equal(phones[i].room.priv.addContact(other.id.pub,other.priv.lasting.pub,'Test',''),peer[i]);
        }
        begin();
      } else for (const p of phones) p.room.pair.start();

      return ()=>{
        if (!c.initial && !paired) {
          if (clock.now>setupSeconds*1000) return true;
          const pair=phones.map(p=>p.room.pair.found()[0]);
          if (!pair[0] || !pair[1]) return false;
          assert.equal(pair[0].code,pair[1].code);
          for (let i=0;i<2;i++) {
            assert.equal(phones[i].room.pair.confirm(pair[i].k),peer[i]);
            phones[i].room.pair.stop();
          }
          paired=true;
          clock.later(begin,1000);
        }
        if (start==null) return false;
        const elapsed=(clock.now-start)/1000;
        if (elapsed>limitSeconds) return true;
        for (let i=0;i<2;i++) {
          const seen=new Set();
          for (const m of phones[i].room.priv.s.threads['c:'+peer[i]] || []) {
            if (m.dir!=='in') continue;
            const expected=pending.get(m.text);
            assert(expected && expected.src===1-i && m.ok && m.author===peer[i],
                   'Undeclared or incorrectly authenticated text');
            assert(!seen.has(m.text),'Duplicate incoming plaintext');
            seen.add(m.text);
            if (expected.received) continue;
            expected.received=true;
            first ??= elapsed;
            opened++;
            openedBytes+=Buffer.byteLength(m.text);
            if (c.alternating && opened<c.texts.length) {
              // Include user think time in the conversation duration.
              const next=expected.i+1;
              clock.later(()=>send(next),700);
            }
          }
        }
        if (opened===c.texts.length) done ??= elapsed;
        return done!=null;
      };
    }
  },seed,duration,gg);
  return {started:start!=null,first,done,opened,openedBytes};
}

withCodec(async(duration,gg)=>{
  console.log('scenario,channel,lossPct,trials,started,completed,messagesExpected,messagesOpened,bytesPerTrial,medianFirstOpenSec,medianCompleteSec,p90CompleteSec,aggregatePlaintextBytesPerSec');
  for (const loss of samples?[0]:[0,0.10]) for (const c of scenarios) {
    if (process.env.CASE && !c.name.includes(process.env.CASE)) continue;
    const rows=[];
    for (let i=1;i<=trials;i++) rows.push(await trial(c,loss,i,duration,gg));
    const ordered=k=>rows.map(r=>r[k]??Infinity).sort((a,b)=>a-b);
    const first=ordered('first'), done=ordered('done');
    const median=xs=>(xs[(trials-1)>>1]+xs[trials>>1])/2;
    const fmt=x=>Number.isFinite(x)?x.toFixed(2):'unreached';
    // Include unfinished runs at the deadline, giving partial credit only
    // for plaintext actually opened. Pairing time and final ACK are excluded.
    const sum=fn=>rows.reduce((s,r)=>s+fn(r),0);
    const goodput=sum(r=>r.openedBytes)/sum(r=>r.done??limitSeconds);
    console.log([c.name,samples?'desk':'packet',loss*100,trials,sum(r=>+r.started),
      done.filter(Number.isFinite).length,trials*c.texts.length,sum(r=>r.opened),
      Buffer.byteLength(c.texts.join('')),fmt(median(first)),fmt(median(done)),
      fmt(done[Math.ceil(0.9*trials)-1]),fmt(goodput)].join(','));
  }
}).catch(e=>{console.error(e);process.exitCode=1;});
