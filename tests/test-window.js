// node tests/test-window.js "$PWD"
// Deterministic packet tests for queued encrypted messages and bitmap recovery.
// The virtual channel provides 0.99 quality and controllable HIGH-band loss.
'use strict';
const assert=require('node:assert/strict');
process.env.BURSTS='1';
process.env.RING='0';
process.env.SAMPLES='0';
process.argv[2] ||= require('node:path').resolve(__dirname,'..');
const {run,withCodec}=require('./test-delivery');
const texts=Array.from({length:5},(_,i)=>'Meet at the gate #0'+(i+1));
async function exercise(test,duration,gg){
  const capped=test==='C32 receipt loss', loseHigh=test==='HIGH loss';
  const loseReceipt=test==='receipt loss'||capped;
  const packets=[],acks=[],sealed=[],unexpected=[];
  let paired=false,sent=false,dropped=false,opened=[];
  const result=await run({
    limit:120,cap:capped?'32':undefined,loseHigh,
    erase(f){
      if (loseReceipt && !dropped && f.type==='RECEIPT' && f.mask===15) {
        dropped=true;
        return true;
      }
      return false;
    },
    pair(a,b,clock){
      const {wire,hex,shortOf}=a.rn;
      const first=hex(shortOf(a.room.id.pub)), second=hex(shortOf(b.room.id.pub));
      for(const p of [a,b]){
        const transmit=p.modem.send;
        p.modem.send=(bytes,mode,band,fast,copies,parallel)=>{
          // Quiet carries the lower packet index in a dual transmission.
          if(sent) for(const raw of parallel?[parallel,bytes]:[bytes]){
            const f=wire.readBurst(raw)||wire.parse(raw);
            if(f?.type==='BURST'){
              const body=Buffer.concat(f.frames.map(part=>wire.parse(part).data));
              const owner=sealed.findIndex(x=>x.equals(body));
              packets.push({f,owner,mode,band:raw===parallel?'HIGH':band,raw:Buffer.from(raw)});
            } else if(f?.type==='RECEIPT') acks.push({f,mode});
            else unexpected.push(f?.type);
          }
          return transmit(bytes,mode,band,fast,copies,parallel);
        };
        p.room.pair.start();
      }
      return ()=>{
        if (!paired){
          const x=a.room.pair.found()[0], y=b.room.pair.found()[0];
          if(!x||!y)return false;
          assert.equal(x.code,y.code);
          assert.equal(a.room.pair.confirm(x.k),second);
          assert.equal(b.room.pair.confirm(y.k),first);
          a.room.pair.stop(); b.room.pair.stop();
          paired=true;
          clock.later(()=>{
            sent=true;
            for(const text of texts) sealed.push(Buffer.from(a.room.sendPrivate('c:'+second,text)));
          },1000);
        }
        const incoming=(b.room.priv.s.threads['c:'+first]||[]).filter(m=>m.dir==='in');
        opened=Array.from(incoming,m=>{
          assert(m.author===first && m.ok && texts.includes(m.text));
          return m.text;
        });
        assert.equal(new Set(opened).size,opened.length,'duplicate delivery');
        return opened.length===5 && acks.length>=(loseReceipt||loseHigh?3:2);
      };
    }
  },1,duration,gg);
  assert(Number.isFinite(result.seconds),test+' stalled');
  assert.deepEqual(opened.slice().sort(),texts);
  if(!loseHigh) assert.deepEqual(opened,texts,'simultaneous packets should display in order');
  assert.deepEqual(unexpected,[],test+' should not fall back to individual fragments');
  assert(packets.every(p=>p.f.compact && p.owner>=0));
  assert(acks.every(a=>a.mode==='C32'));
  assert.deepEqual(packets.slice(0,5).map(p=>p.owner),[0,1,2,3,4]);
  assert.deepEqual(packets.slice(0,5).map(p=>p.f.index),[0,0,1,2,3]);
  assert.equal(packets[0].f.count,1);
  for(const p of packets.slice(1,5)){
    assert.equal(p.f.count,4);
    assert.deepEqual(p.f.token,acks[1].f.token);
    assert.equal(p.mode,capped?'C32':'C64');
  }
  assert.deepEqual(acks.map(a=>a.f.mask),loseHigh?[1,10,1,1]:loseReceipt?[1,15,15]:[1,15]);
  assert.equal(dropped,loseReceipt);
  const retries=packets.slice(5);
  assert(retries.every(p=>p.mode==='C32' && p.band==='LOW'));
  if(loseReceipt){
    assert.equal(retries.length,1);
    assert.deepEqual(retries[0].raw,packets[4].raw,'repeat only the last index with the same token');
    assert.deepEqual(acks[2].f.token,acks[1].f.token,'the cached bitmap must match the original window');
  } else if(loseHigh){
    const missing=packets.slice(1,5).filter(p=>p.band==='HIGH').map(p=>p.owner);
    assert.deepEqual(missing,[1,3]);
    assert.deepEqual(retries.map(p=>p.owner),missing,'only missed ciphertexts may be repeated');
  } else assert.equal(retries.length,0);
}
withCodec(async(duration,gg)=>{
  for(const test of ['clean','receipt loss','HIGH loss','C32 receipt loss']) await exercise(test,duration,gg);
  console.log('Queued windows passed. Ordered ciphertexts, exactly-once delivery, cached receipts and selective HIGH-band recovery.');
}).catch(e=>{console.error(e);process.exitCode=1;});
