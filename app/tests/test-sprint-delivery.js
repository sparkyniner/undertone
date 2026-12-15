// node tests/test-sprint-delivery.js [app-root]
// Deterministic packet-level tests. Confirm both real pairing codes before chat.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.BURSTS='1';
process.env.RING='0';
process.env.SAMPLES='0';
process.argv[2] = path.resolve(process.argv[2] || path.join(__dirname,'..'));
const {run,withCodec} = require('./test-delivery');
const cases = [
  {name:'clean',queue:true},
  {name:'missing group index',queue:true,loss:'index'},
  {name:'missing last packet',queue:true,loss:'last',probe:true},
  {name:'missing group receipt',queue:true,loss:'bitmap',probe:true},
  {name:'missing single',loss:'single'},
  {name:'missing single receipt',loss:'receipt'},
  {name:'high EVM',evm:0.20,regular:true},
  {name:'high tone error',toneError:0.25,regular:true}
];

async function exercise(c,duration,gg) {
  const texts = Array.from({length:c.queue?5:1},(_,i)=>'Meet at the gate #0'+(i+1));
  const sealed=[], packets=[], receipts=[];
  let confirmed=false, queued=false, dropped=false, opened=[];
  const result = await run({
    limit:120,quality:0.99,evm:c.evm??0.04,toneError:c.toneError??0.07,
    erase(f,mode) {
      if (dropped || !c.loss) return false;
      if (c.loss==='last') dropped = mode==='S96' && f.count===4 && f.index===3;
      if (c.loss==='bitmap') dropped = f.type==='RECEIPT' && f.mask===15;
      if (c.loss==='index') dropped = mode==='S96' && f.count===4 && f.index===1;
      if (c.loss==='single') dropped = mode==='S96' && f.count===1;
      if (c.loss==='receipt') dropped = f.type==='RECEIPT' && f.mask===1;
      return dropped;
    },
    pair(a,b,clock) {
      const {hex,shortOf,wire} = a.rn;
      const first=hex(shortOf(a.room.id.pub)), second=hex(shortOf(b.room.id.pub));
      function send(text) {
        sealed.push(Buffer.from(a.room.sendPrivate('c:'+second,text)));
      }
      for (const p of [a,b]) {
        const transmit=p.modem.send;
        p.modem.send=(bytes,mode,band,fast,copies,parallel)=>{
          if (sealed.length) for (const raw of parallel?[parallel,bytes]:[bytes]) {
            const f = mode==='S96' ? wire.readSprint(raw) : wire.readBurst(raw)||wire.parse(raw);
            if (f.type==='BURST') {
              // Compare the original encrypted bytes even if a retry changes encoding.
              const body=Buffer.concat(f.frames.map(frame=>wire.parse(frame).data));
              const owner=sealed.findIndex(x=>x.equals(body));
              packets.push({mode,owner,index:f.index,count:f.count,token:hex(f.token)});
            } else if (f.type==='RECEIPT') {
              receipts.push({mode,mask:f.mask,token:hex(f.token)});
            }
          }
          return transmit(bytes,mode,band,fast,copies,parallel);
        };
        p.room.pair.start();
      }
      return ()=>{
        if (!confirmed) {
          const x=a.room.pair.found()[0], y=b.room.pair.found()[0];
          if (!x || !y) return false;
          assert.equal(x.code,y.code);
          assert.equal(a.room.pair.confirm(x.k),second);
          assert.equal(b.room.pair.confirm(y.k),first);
          a.room.pair.stop(); b.room.pair.stop(); confirmed=true;
          clock.later(()=>send(texts[0]),2000);
        }
        const incoming=(b.room.priv.s.threads['c:'+first]||[]).filter(m=>m.dir==='in');
        opened=Array.from(incoming,m=>{
          assert(m.ok && m.author===first && texts.includes(m.text));
          return m.text;
        });
        assert.equal(new Set(opened).size,opened.length,c.name+' duplicate delivery');
        if (c.queue && !queued && opened.length) {
          queued=true;
          clock.later(()=>texts.slice(1).forEach(send),6000);
        }
        // A lost receipt can leave an already-open message awaiting retransmission.
        const need=c.queue ? (c.loss==='index'||c.loss==='bitmap' ? 3 : 2) : (c.loss==='receipt' ? 2 : 1);
        return opened.length===texts.length && receipts.length>=need;
      };
    }
  },1,duration,gg);
  assert(Number.isFinite(result.seconds),c.name+' stalled');
  assert.deepEqual(opened.slice().sort(),texts,c.name);
  if (!c.loss) assert.deepEqual(opened,texts,c.name+' order');
  assert.equal(dropped,!!c.loss,c.name+' loss injection');
  assert(receipts.every(r=>r.mode==='C32'),c.name+' receipt mode');
  assert.equal(packets[0].mode,c.regular?'C64':'S96',c.name+' first transmission');
  assert.equal(packets[0].count,1);
  const expectedOwners=c.queue?[0,1,2,3,4]:[0];
  if (c.loss) expectedOwners.push(c.probe?4:c.loss==='index'?2:0);
  assert.deepEqual(packets.map(p=>p.owner),expectedOwners,c.name+' ciphertexts');
  if (c.queue) {
    const group=packets.slice(1,5);
    assert.deepEqual(group.map(p=>p.index),[0,1,2,3],c.name);
    assert.deepEqual(group.map(p=>p.mode),Array(4).fill('S96'),c.name+' shared window modes');
    assert(group.every(p=>p.count===4 && p.token===receipts[1].token),c.name+' shared window token');
  }
  if (c.probe) {
    assert.deepEqual(packets.at(-1),{...packets[4],mode:'C32'},c.name+' retransmit last packet only');
    assert.equal(packets[4].token,receipts.at(-1).token);
  } else if (c.loss) {
    const retry=packets.at(-1);
    assert(['C64','C32'].includes(retry.mode) && retry.count===1,c.name+' regular fallback');
    assert.equal(retry.token,receipts.at(-1).token,c.name+' fallback receipt');
  }
  if (c.loss!=='single') assert.equal(packets[0].token,receipts[0].token,c.name);
  const masks = c.queue ? (c.loss==='bitmap'?[1,15,15]:c.loss==='index'?[1,13,1]:[1,15]) : (c.loss==='receipt'?[1,1]:[1]);
  assert.deepEqual(receipts.map(r=>r.mask),masks,c.name+' masks');
}
withCodec(async(duration,gg)=>{
  const selected=cases.filter(c=>!process.env.CASE || c.name.includes(process.env.CASE));
  assert(selected.length,'No matching delivery cases');
  for (const c of selected) await exercise(c,duration,gg);
  console.log('S96 delivery passed. '+selected.map(c=>c.name).join(', ')+'.');
}).catch(e=>{console.error(e);process.exitCode=1;});
