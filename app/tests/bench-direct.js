// node tests/bench-direct.js "$PWD" 30 > runs.csv
// Run this same harness on both source folders, once per version. Only pass
// trusted local source. Synthetic identities and random seeds are test-only.
// CASE=reply selects labels containing 'reply'. SAMPLES=1 uses desk waveforms.
// Unless labelled otherwise each send starts immediately after both radios
// start. 'Open session' sends at +15 s. Paired cases complete the real pairing
// code first and allow 1 s before the first send. A reply follows reception by
// 4 s. 'Simultaneous' waits for both phones to have decrypted the other text.
// Measure from local send to first verified plaintext, excluding UI time.
// The packet channel uses synthetic high quality when a packet survives.
// 20% loss applies independently per physical copy. A different packet order
// can change which transmissions draw a loss even with a shared seed.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
process.argv[2] = path.resolve(process.argv[2] || path.resolve(__dirname, '..'));
process.argv[3] ||= '30';
process.env.BURSTS = '1';
assert(process.env.RING !== '1', 'This benchmark measures Ultrasound');
const {run, withCodec} = require('./test-delivery.js');
const count = +process.argv[3], samples = process.env.SAMPLES === '1';
const cases = [
  {name:'private'},
  {name:'public post', post:true},
  {name:'private in open session', delay:15000},
  {name:'post in open session', post:true, delay:15000},
  {name:'private after pairing', pairFirst:true},
  {name:'public post after pairing', pairFirst:true, post:true},
  {name:'private reply after pairing', pairFirst:true, reply:true},
  {name:'simultaneous private', both:true},
  {name:'simultaneous after pairing', both:true, pairFirst:true},
  {name:'long private after pairing', pairFirst:true, long:true},
  {name:'private without C32 reception', erase:(_,m)=>m==='C32'},
  {name:'private with bursts off', cap:'off'},
  {name:'private at long range', manual:2}
];
if (!samples) cases.push(
  {name:'private 20% loss', loss:0.2},
  {name:'post 20% loss', post:true, loss:0.2}
);
const limit = 180; // From sending. Setup and waiting for a prompt are separate.
const answer = 'see you at the cafe!';
async function trial(c, seed, duration, gg) {
  const body = 'meet me at the cafe!'.repeat(c.long?18:1);
  let sentAt, delivered;
  const setup = c.pairFirst ? (c.reply ? 280 : 95) : (c.delay || 0)/1000;
  await run({
    room:'desk', noise:0.33, cap:c.cap, loss:c.loss, manual:c.manual, erase:c.erase,
    limit:setup+limit+10,
    pair(a,b,clock) {
      // The harness invokes this callback once both modems have started.
      const {hex, shortOf, dec} = a.rn;
      const id = p => hex(shortOf(p.room.id.pub));
      const first = id(a), second = id(b);
      function send(sender, recipient, text) {
        sender.room.sendPrivate('c:'+id(recipient), text);
      }
      function arrived(receiver, author, text) {
        if (c.post) {
          const entry = receiver.room.store.chains.get(id(author))?.entries[0];
          if (!entry) return false;
          assert.equal(dec.decode(entry.body), text);
          assert.deepEqual(entry.sig, author.room.store.chains.get(id(author)).entries[0].sig);
        } else {
          const thread = receiver.room.priv.s.threads['c:'+id(author)] || [];
          const messages = thread.filter(m=>m.dir==='in');
          if (!messages.length) return false;
          assert.equal(messages.length,1);
          assert.equal(messages[0].text,text);
        }
        return true;
      }
      function begin() {
        sentAt = clock.now;
        if (c.reply) return send(b,a,answer);
        if (c.post) return a.post(body);
        send(a,b,body);
        if (c.both) send(b,a,answer);
      }
      let paired = false, replyScheduled = false;
      if (c.pairFirst) {
        a.room.pair.start();
        b.room.pair.start();
      } else {
        if (!c.post) for (const [x,y] of [[a,b],[b,a]]) {
          assert.equal(x.room.priv.addContact(y.room.id.pub,y.room.priv.lasting.pub,y.name,''),id(y));
        }
        if (c.delay) clock.later(begin, c.delay);
        else begin();
      }
      return () => {
        if (c.pairFirst && !paired) {
          const x=a.room.pair.found()[0], y=b.room.pair.found()[0];
          if (!x || !y) return false;
          assert.equal(x.code,y.code);
          assert.equal(a.room.pair.confirm(x.k),second);
          assert.equal(b.room.pair.confirm(y.k),first);
          a.room.pair.stop(); b.room.pair.stop();
          paired = true;
          // One second after both simulated contacts confirm, begin a chat.
          clock.later(c.reply ? ()=>send(a,b,body) : begin, 1000);
        }
        if (c.reply && !replyScheduled && arrived(b,a,body)) {
          replyScheduled = true;
          clock.later(begin, 4000);
        }
        if (sentAt == null) return false;
        if (clock.now-sentAt > limit*1000) return true;
        if (!c.reply && !arrived(b,a,body)) return false;
        if ((c.reply || c.both) && !arrived(a,b,answer)) return false;
        // Record verified text becoming available exactly once. The harness
        // may continue running while a receipt or repair is still on air.
        delivered ??= (clock.now-sentAt)/1000;
        return true;
      };
    }
  }, seed, duration, gg);
  return {sentAt, delivered};
}
withCodec(async (duration,gg)=>{
  console.log('scenario,channel,trials,started,delivered,within10s,within30s,medianSeconds,p90Seconds');
  for (const c of cases) {
    if (process.env.CASE && !c.name.includes(process.env.CASE)) continue;
    const rows=[];
    for (let seed=1;seed<=count;seed++) rows.push(await trial(c,seed,duration,gg));
    const times=rows.map(r=>r.delivered??Infinity).sort((a,b)=>a-b);
    // Keep failures in the denominator and percentiles, including setup
    // failures. A percentile outside the observation window is censored.
    const fmt=t=>isFinite(t)?t.toFixed(2):'unreached';
    const median=(times[(count-1)>>1]+times[count>>1])/2;
    console.log([c.name,samples?'desk':'packet',count,rows.filter(r=>r.sentAt!=null).length,
      times.filter(Number.isFinite).length,times.filter(t=>t<=10).length,times.filter(t=>t<=30).length,
      fmt(median),fmt(times[Math.ceil(.9*count)-1])].join(','));
  }
}).catch(e=>{console.error(e);process.exitCode=1;});
