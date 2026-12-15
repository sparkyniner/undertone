// node tests/test-crowd-burst.js "$PWD"
// Exercise the production queues, signed store and C32 codec on isolated
// browser profiles. Virtual microphones receive only test-generated frames.
'use strict';
const assert = require('node:assert/strict');
const {phone,run,withCodec} = require('./test-delivery');
const nacl = require(process.argv[2]+'/lib/nacl-fast.min.js');
const zero = new Uint8Array(4);
const text = 'Meet at the blue tent'.padEnd(28,'.'); // fits exactly in 200 bytes
let serial = 0;
async function device(peers = 6, configure = () => {}) {
  const events = [], sent = [], clock = {now:0, later(fn,ms=0) { events.push({fn,at:clock.now+ms}); }};
  const p = phone('test-'+(++serial),clock,serial*119);
  const {rn:{wire},modem:m} = p;
  configure(p);
  m.send = async (bytes,mode,band,fast=false,copies=1,second=null) => {
    assert(!m.txBusy && !second);
    const burst = wire.readBurst(bytes);
    const share = burst?.type === 'BURST' && burst.to.every(x=>!x);
    if (share) {
      assert.equal(mode,'C32'); assert.equal(band,'LOW');
      assert.equal(burst.count,1); assert.equal(burst.index,0);
      assert(!fast && copies === 1 && bytes.length <= 200);
    }
    sent.push({bytes,mode,burst,share});
    m.txBusy = true;
    await new Promise(resolve => clock.later(resolve,1000*m.airtime(bytes.length,mode,fast,copies)));
    m.txBusy = false;
  };
  await p.room.start();
  p.advance = async ms => {
    const end = clock.now+ms;
    for (;;) {
      events.sort((a,b)=>a.at-b.at);
      if (!events.length || events[0].at > end) break;
      const e = events.shift();
      clock.now = e.at; e.fn();
      await new Promise(resolve => setImmediate(resolve));
    }
    clock.now = end;
    assert.deepEqual(p.errors,[]);
  };
  p.recv = (bytes,mode='C32') => p.room._test.air(bytes,mode,{band:mode==='RING'?'AUD':'LOW',quality:0.99});
  p.out = () => sent.filter(e=>e.share);
  p.sent = sent;
  p.nearby = n => {
    for(let i=1;i<=n;i++) p.recv(wire.checked(wire.beacon(Uint8Array.of(i,9,8,7),[])),m.protocol==='RING'?'RING':'ULTRASOUND');
  };
  p.nearby(peers);
  return p;
}
(async () => {
  const a=await device();
  const {wire,eq,shortOf,hex,dec,enc,signedBytes,T,TIER} = a.rn;
  const pub = a.room.id.pub, short = shortOf(pub);
  const entry = p => p.room.store.chains.get(hex(short))?.entries[0];
  a.post(text); await a.advance(13000);
  const packet = a.out()[0];
  assert(packet,'a nearby crowd should enable a complete signed post burst');
  assert.equal(packet.bytes.length,200);
  assert.deepEqual(packet.burst.to,zero);
  assert.deepEqual(packet.burst.frames[0],wire.author(pub));
  const audio = a.modem.loopback(packet.bytes,'C32','LOW');
  assert.deepEqual(audio,packet.bytes,'real C32 waveform should round-trip');
  const b=await device(), c=await device();
  b.recv(audio);
  assert.equal(dec.decode(entry(b).body),text);
  assert(nacl.sign.detached.verify(signedBytes(pub,entry(b)),entry(b).sig,pub));
  assert.equal(entry(c),undefined,'third phone has no direct path');
  await b.advance(13000);
  assert.equal(b.out().length,1,'one relay transmission');
  assert(!b.sent.some(e=>e.burst?.type==='RECEIPT'),'broadcast has no ACK');
  const relay=b.out()[0];
  assert.equal(relay.burst.frames.length,packet.burst.frames.length);
  assert(relay.burst.frames.every((f,i)=>eq(f,packet.burst.frames[i])),'forward the signed bytes unchanged');
  a.recv(relay.bytes); await a.advance(32000);
  assert.equal(a.out().length,1,'hearing an exact relay cancels a pending source retry');
  c.recv(relay.bytes);
  assert.equal(dec.decode(entry(c).body),text);
  assert(eq(entry(c).hash,entry(a).hash));
  // Different transmitter, same verified content. Cancel a redundant relay.
  c.recv(packet.bytes); await c.advance(18000);
  assert.equal(c.room.store.head(short),1);
  assert.equal(c.out().length,0,'exact duplicate suppresses pending relay');

  const bad = packet.bytes.slice();
  bad[bad.length-1] ^= 1; // same structure, signature no longer valid
  assert(wire.readBurst(bad));
  const reject=await device();
  reject.recv(bad); await reject.advance(15000);
  assert.equal(reject.room.store.head(short),0);
  assert.equal(reject.out().length,0,'invalid signature cannot trigger relaying');
  reject.recv(audio);
  assert.equal(dec.decode(entry(reject).body),text,'a later valid copy can repair a bad one');
  const different=await device();
  different.recv(audio); different.recv(bad); await different.advance(13000);
  assert.equal(different.out().length,1,'a changed copy cannot suppress the valid relay');

  const muted=await device();
  muted.recv(audio); muted.room.store.setTrust(short,TIER.MUTED);
  await muted.advance(18000);
  assert.equal(muted.out().length,0,'muting before relay cancels it');
  const author=await device(), profile=await device(), id=author.room.id;
  const e=author.room.store.append(id,T.PROFILE,enc.encode('Sample'));
  const frame=wire.burst(zero,Uint8Array.of(1,2,3,4),0,1,[wire.author(id.pub),...wire.frags(shortOf(id.pub),e)]);
  profile.recv(frame); await profile.advance(18000);
  assert.equal(profile.out().length,0,'other signed entry types cannot trigger SHARE');

  for (const [label,peers,configure,body] of [
    ['sparse',1],['two peers',2],['oversized',6,undefined,text+'x'],
    ['UTF-8 byte limit',6,undefined,'🌍'.repeat(8)],
    ['long',6,p=>p.range(2)],['maximum',6,p=>p.range(4)],
    ['bursts off',6,p=>p.setting('bursts','off')],
    ['busy LOW band',6,p=>{p.modem.jam.LOW.jammed=true;}],
    ['ringtone',6,p=>p.ringtone()]
  ]) {
    const p=await device(peers,configure);
    p.post(body || text); await p.advance(18000);
    assert.equal(p.room.store.head(shortOf(p.room.id.pub)),1,label+' should retain a normal signed post');
    assert.equal(p.out().length,0,'ineligible SHARE for '+label);
    assert(p.sent.length,label+' should still send via the existing transport');
    if(label==='ringtone') assert(p.sent.every(f=>f.mode==='RING'));
  }
  const late=await device(0);
  late.post(text); late.nearby(6); await late.advance(13000);
  assert.equal(late.out().length,1,'a just-posted message adapts to a newly detected crowd');
  const switched=await device();
  switched.recv(audio); switched.range(4); await switched.advance(18000);
  assert.equal(switched.out().length,0,'recheck transport on a pending relay');
  const sealed=await device();
  const cid=sealed.room.priv.addContact(pub,a.room.priv.lasting.pub,'Test','');
  sealed.room.sendPrivate('c:'+cid,'Private test',168);
  await sealed.advance(15000);
  assert(sealed.room.blobs.size > 0);
  assert.equal(sealed.out().length,0,'private traffic stays on the existing transport');

  await withCodec(async (duration,gg)=>{
    const result=await run({limit:180,room:'desk',noise:.33},1,duration,gg);
    assert(Number.isFinite(result.seconds),'ordinary two-phone exchange still works');
  });
  console.log('Crowd burst passed. C32 loopback, two hops, signatures, exact duplicates, mode changes, public eligibility and ordinary exchange.');
})().catch(e=>{console.error(e);process.exitCode=1;});
