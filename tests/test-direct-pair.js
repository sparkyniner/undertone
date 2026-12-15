// node tests/test-direct-pair.js "$PWD"
// Exercise the first private exchange after real, two-sided contact confirmation.
// The delivery harness uses independent app instances and a virtual acoustic link.
'use strict';
const assert = require('node:assert/strict');
process.env.BURSTS = '1';
process.env.RING = '0';
process.argv[2] ||= require('node:path').resolve(__dirname, '..');
const {run, withCodec} = require('./test-delivery');
// The 42-byte reply used to need two bursts. Both texts should now fit in one each.
const messages = ['Meet under the clock at seven.'.padEnd(41, '!'), 'On my way.'.padEnd(42, '!')];

async function check(test, duration, gg) {
  const sent = [], payloads = [], peerIds = [];
  let verified = false, injected = 0, answered = false;
  const limited = test === 'C32 cap' || test === 'weak';
  const clean = test === 'exchange' || limited;
  const loss = test.endsWith('loss'), fallback = test.startsWith('double');
  const eraseType = test.includes('receipt') ? 'RECEIPT' : 'BURST';
  const blocked = test === 'disabled' || test === 'long range';
  const result = await run({
    room:'desk', noise:.25, limit:180,
    erase(f) {
      if (test === 'stale' && !verified && f.type !== 'PAIR') return true;
      if (verified && loss && f.type === eraseType && injected < (fallback ? 2 : 1)) {
        injected++;
        return true;
      }
      return false;
    },
    pair(a, b, clock) {
      const {wire,hex,shortOf} = a.rn;
      const phones = [a,b], rooms = [a.room,b.room];
      const contacts = rooms.map((_,i) => hex(shortOf(rooms[1-i].id.pub)));
      const links = rooms.map(r => r._test.link);
      const incoming = i => (rooms[i].priv.s.threads['c:'+contacts[i]] || []).filter(m=>m.dir==='in');
      const send = i => { payloads[i] = rooms[i].sendPrivate('c:'+contacts[i],messages[i]); };
      let foundAt, sentAt;
      for (const [i,p] of phones.entries()) {
        // Only one device is capped. The other must honor its setting too.
        if (test === 'C32 cap' && i === 0) p.setting('bursts','32');
        if (test === 'weak') {
          // Simulate marginal but readable pairing packets. Leave all later
          // link measurements, physical payloads and integrity checks intact.
          const receive = p.modem.onFrame;
          p.modem.onFrame = (bytes,mode,info) => receive(bytes,mode,
            !verified && mode==='C32' ? {...info,quality:.95} : info);
        }
        const transmit = p.modem.send;
        p.modem.send = (bytes,mode,band,fast,copies,second) => {
          if (verified) {
            const f = wire.readBurst(bytes)||wire.parse(bytes);
            const parts = f.frames && f.frames.map(piece=>wire.parse(piece));
            sent.push({i,mode,band,copies,at:clock.now,bytes:bytes.slice(),f,parts});
          }
          return transmit(bytes,mode,band,fast,copies,second);
        };
        p.room.pair.start();
      }
      return () => {
        if (!verified) {
          const pair = rooms.map(r=>r.pair.found()[0]);
          if (!pair.every(Boolean)) return false;
          assert.equal(pair[0].code,pair[1].code);
          foundAt ??= clock.now;
          for (const [i,p] of pair.entries()) {
            assert.equal(p.cid,contacts[i]);
            assert(!links[i].peers.has(p.k),'unconfirmed exchange cannot authorize a direct burst');
          }
          if (test === 'stale' && clock.now-foundAt < 61000) return false;
          for (const [i,p] of pair.entries()) {
            const room = rooms[i];
            peerIds[i] = p.k;
            if (test === 'cancel') {
              room.pair.stop();
              assert.equal(room.pair.confirm(p.k),null);
              assert(!room.priv.contact(p.cid));
              assert(!links[i].peers.has(p.k));
              continue;
            }
            assert.equal(room.pair.confirm(p.k),contacts[i]);
            room.pair.stop();
            const link = links[i].peers.get(p.k);
            if (test === 'stale') assert(!link,'old keys must not establish a fresh turn');
            else {
              assert(link?.compact,'a fresh, confirmed exchange should negotiate compact packets');
              if (limited) assert(!(link.auto && link.fast),test+' must retain C32');
              else assert(link.auto && link.fast,'a clear adaptive exchange permits C64');
              assert.notEqual(p.k,contacts[i],'a rotating peer address is required');
            }
          }
          verified = true;
          if (test === 'stale' || test === 'cancel') return true;
          if (test === 'disabled') phones.forEach(p=>p.setting('bursts','off'));
          if (test === 'long range') phones.forEach(p=>p.range(2));
          if (blocked) links.forEach((link,i)=>assert(!link.peers.has(peerIds[i])));
          sentAt = clock.now;
          send(0);
        }
        if (test === 'cancel' || test === 'stale') return true;
        if (loss && eraseType==='BURST' && injected && !answered && links[0].pending) {
          // Neither a wrong rotating address nor a damaged token confirms the lost burst.
          const p = links[0].pending, f = sent[0].f;
          const flip = b => { const x=b.slice(); x[0]^=1; return x; };
          for (const [id,t] of [[flip(f.to),f.token],[f.to,flip(f.token)]]) {
            a.room._test.air(wire.receipt(id,t,1,false,false),'C32',{band:'LOW',quality:1});
            assert.equal(links[0].pending,p);
          }
          answered = true;
        }
        if (!incoming(1).length) return false;
        assert.equal(incoming(1).length,1,'retries must not duplicate the message');
        assert.equal(incoming(1)[0].text,messages[0]);
        if (clean) {
          if (!payloads[1]) send(1);
          if (!incoming(0).length) return false;
          assert.equal(incoming(0).length,1);
          assert.equal(incoming(0)[0].text,messages[1]);
          assert(sent[0].at-sentAt < 1000,'first direct turn should start within one second');
          return true;
        }
        if (fallback) return sent.some(x=>x.f.type==='FRAG') && !a.room._test.txq.some(x=>x.key.startsWith('FRAG:'));
        if (loss) return sent.some(x=>x.f.type==='BURST' && x.mode==='C32') &&
          sent.filter(x=>x.f.type==='RECEIPT').length === (eraseType==='RECEIPT' ? 2 : 1);
        return true;
      };
    }
  }, 1, duration, gg);
  assert(verified && Number.isFinite(result.seconds),test+' stalled');
  if (clean) {
    assert.deepEqual(sent.map(x=>x.f.type),['BURST','RECEIPT','BURST','RECEIPT']);
    assert.equal(result.receipts,2);
    for (const i of [0,1]) {
      const data = sent[i*2], ack = sent[i*2+1];
      assert.equal(data.i,i); assert.equal(ack.i,1-i);
      assert.equal(data.f.count,1);
      assert(data.f.compact);
      assert.equal(data.bytes.length,22+payloads[i].length);
      assert.equal(data.mode,limited?'C32':'C64');
      assert.equal(ack.mode,'C32');
      assert.equal(ack.bytes.length,11);
      assert.equal(Buffer.from(data.f.to).toString('hex'),peerIds[i]);
      assert.deepEqual(ack.f.from,data.f.to);
      assert.deepEqual(ack.f.token,data.f.token);
      assert.equal(ack.f.mask,1);
      for (const tx of [data,ack]) {
        assert.equal(tx.band,'LOW');
        assert(!Buffer.from(tx.bytes).includes(messages[i]));
      }
      // Reconstruct only the encrypted envelope carried by ordinary FRAG frames.
      const fragments = data.parts.map((x,j)=>{
        assert.equal(x.type,'FRAG'); assert.equal(x.idx,j);
        return x.data;
      });
      assert.deepEqual(Buffer.concat(fragments), Buffer.from(payloads[i]));
      assert(!Buffer.from(payloads[i]).includes(messages[i]));
    }
  }
  if (loss) {
    assert.equal(injected,fallback?2:1);
    if (eraseType==='BURST') assert(answered);
    const bursts = sent.filter(x=>x.f.type==='BURST');
    assert.deepEqual(bursts.map(x=>x.mode),['C64','C32'],test);
    assert(bursts.every(x=>x.f.compact && x.i===0 && x.band==='LOW'));
    assert.deepEqual(bursts[0].f.frames,bursts[1].f.frames,'retry must carry the same sealed pieces');
    assert.notDeepEqual(bursts[0].f.token,bursts[1].f.token,'a stale receipt cannot confirm a retry');
    const receipts = sent.filter(x=>x.f.type==='RECEIPT');
    assert(receipts.every(x=>x.mode==='C32' && x.bytes.length===11));
    const repairs = sent.filter(x=>x.f.type==='FRAG');
    if (fallback) {
      assert(repairs.length && repairs.every(x=>x.mode==='ULTRASOUND' && x.f.checked),
        'a verified modern peer must receive checksum-protected ggwave repairs');
    } else {
      assert.equal(repairs.length,0,'successful C32 recovery needs no further repairs');
      assert.deepEqual(receipts.at(-1).f.token,bursts[1].f.token);
    }
  }
  if (blocked) {
    assert(sent.some(x=>x.f.type==='FRAG'));
    assert(sent.every(x=>x.mode==='ULTRASOUND'));
    if (test === 'long range') assert(sent.every(x=>x.copies===2));
  }
}
withCodec(async (duration, gg) => {
  const tests = ['exchange','weak','C32 cap','data loss','receipt loss',
    'double data loss','double receipt loss','disabled','long range','cancel','stale'];
  for (const name of tests) await check(name,duration,gg);
  console.log('Direct pairing passed. Compact C64/C32, matching receipts, one- and two-step recovery, settings, cancel and expiry.');
}).catch(e=>{console.error(e);process.exitCode=1;});
