// node tests/test-pair-guards.js "$PWD"
// Test malformed and out-of-order contact frames with no microphone or live data.
const assert = require('node:assert/strict');
const {phone} = require('./test-delivery.js');
const events = [], clock = { now:0, later(fn,ms = 0) { events.push({fn,at:clock.now+ms}); } };
async function advance(ms) {
  const until = clock.now + ms;
  for (;;) {
    events.sort((a,b)=>a.at-b.at);
    if (!events.length || events[0].at > until) break;
    const e = events.shift();
    clock.now = e.at; e.fn();
    await new Promise(resolve => setImmediate(resolve));
  }
  clock.now = until;
}
(async () => {
  const a = phone('A',clock,36), b = phone('B',clock,29);
  const {room:A,modem:m,rn} = a, {wire,hex,sha,enc,concat} = rn;
  const out = [], peer = Uint8Array.of(9,7,3,1), other = Uint8Array.of(2,3,4,5);
  const sign = b.room.id.pub, box = b.room.priv.lasting.pub;
  const commit = (s,k) => sha(concat(enc.encode('rn-commit'),s,k)).slice(0,16);
  const hash = commit(sign,box), hash2 = commit(sign,A.priv.lasting.pub);
  const rx = bytes => A._test.air(wire.checked(bytes),'C32',{band:'LOW'});
  m.send = async bytes => { const f = wire.parse(bytes); if (f?.type === 'PAIR') out.push(f); };
  let allow;
  m.start = () => new Promise(ok => { allow = () => {m.ctx={sampleRate:48000};m.started=true;ok();}; });
  const start = A.pair.start();
  A.pair.stop(); allow(); await start; await advance(2000);
  assert.equal(out.length,0,'cancel while asking for permission');
  // A second attempt may proceed after a late permission response.
  await A.pair.start(); await advance(2000);
  assert(out[0].commit && out[0].checked && !out[0].to);
  const local = out[0].from;
  const reveal = wire.pairKeys(peer,local,sign,box,false);
  const hello = wire.pairHello(peer,hash,local);
  for (const frame of [hello,reveal,wire.pairKeys(peer,local,sign,box,true)]) {
    const sealed = wire.checked(frame);
    sealed[7] ^= 1;
    assert.equal(wire.parse(sealed),null);
    assert.equal(wire.parse(frame.slice(0,-1)),null);
  }
  rx(reveal); // no commitment
  A._test.air(hello,'ULTRASOUND',{}); // unchecked v2
  rx(wire.pairHello(peer,hash,other)); // addressed elsewhere
  rx(wire.pairHello(peer,commit(A.id.pub,A.priv.lasting.pub),local)); // self
  rx(reveal);
  await advance(1200);
  assert(!out.some(f=>f.sign),'no reply to another session or an unchecked frame');
  assert.equal(A.pair.found().length,0);
  rx(hello);
  rx(wire.pairHello(peer,hash2,local)); // cannot replace earlier commitment
  const wrong = box.slice(); wrong[5] ^= 3;
  rx(wire.pairKeys(peer,local,sign,wrong,true));
  rx(wire.pairKeys(other,local,sign,box,true));
  assert.equal(A.pair.confirm(hex(peer)),null);
  await advance(1000);
  assert(out.some(f=>f.sign && rn.eq(f.to,peer)));
  assert.equal(A.pair.found().length,0,'mismatched keys refused');
  rx(wire.pairKeys(peer,local,sign,box,true));
  assert.equal(A.pair.found().length,1);
  assert.equal(Object.keys(A.priv.s.contacts).length,0);
  A.pair.reject(hex(peer));
  assert(!A.pair.on && A.pair.error);
  assert.equal(A.pair.confirm(hex(peer)),null);
  const count = out.length;
  await advance(10000);
  assert.equal(out.length,count,'no repeat after rejecting a code');
  await A.pair.start();
  await advance(301000);
  assert(!A.pair.on && /timed out/.test(A.pair.error));
  assert.equal(Object.keys(A.priv.s.contacts).length,0);
  console.log('Pairing checks passed for cancellation, corrupt and out-of-order frames, wrong addresses, self, swapped keys, rejection and timeout');
})().catch(e=>{ console.error(e);process.exitCode=1; });
