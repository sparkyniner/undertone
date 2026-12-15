// node tests/test-sprint-wire.js "$PWD"
'use strict';
const assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs');
const root = path.resolve(process.argv[2] || path.join(__dirname,'..'));
const nacl = global.nacl = require(path.join(root,'lib/nacl-fast.min.js'));
const RN = global.RN = new Function(fs.readFileSync(path.join(root,'core.js'),'utf8')+';return RN')();
const Seal = require(path.join(root,'seal.js'));
const {wire,concat,shortOf,SEAL} = RN;
const to = Uint8Array.of(0,0,3,7), token = Uint8Array.of(64,2,7,1), zero = new Uint8Array(4);
function device() {
  const k = nacl.sign.keyPair(), id = {pub:k.publicKey,sec:k.secretKey};
  const priv = new Seal.Private({getItem(){return null;},setItem(){}},id);
  return {id,priv,cid:RN.hex(shortOf(id.pub))};
}
const a=device(), b=device(), relay=device();
for (const [p,q] of [[a,b],[b,a]]) p.priv.addContact(q.id.pub,q.priv.lasting.pub,'Test','');
const encode = frames=>wire.sprintBurst(to,token,frames);
const reject = frames=>assert.throws(()=>encode(frames),/invalid sprint/);
const originals = blob=>wire.fragsOf(Seal.blobId(blob),SEAL,blob);
const join = frames=>concat(...frames.map(f=>wire.parse(f).data));
for (const n of [1,17,18,41,42]) {
  const text='x'.repeat(n), blob=a.priv.write('c:'+b.cid,text);
  const frames=originals(blob);
  assert.deepEqual(shortOf(blob),Seal.blobId(blob));
  if (n>41) { reject(frames); continue; }
  const bytes=encode(frames), decoded=wire.readSprint(bytes);
  assert.equal(bytes.length,n<=17 ? 84 : 108);
  assert.deepEqual(bytes,concat(to,token,blob));
  assert.deepEqual(decoded,{type:'BURST',to,token,index:0,count:1,frames,compact:true,sprint:true});
  assert.deepEqual(wire.sprintBurst(to,token,frames,0,1),bytes);
  const validDescriptors=new Set();
  for (let count=2;count<=4;count++) {
    for (let index=0;index<count;index++) {
      const grouped=wire.sprintBurst(to,token,frames,index,count);
      const descriptor=0xa0 + (count-1)*4 + index;
      validDescriptors.add(descriptor);
      assert.equal(grouped.length,n<=17 ? 85 : 109);
      assert.deepEqual(grouped,concat(to,token,Uint8Array.of(descriptor),blob));
      assert.deepEqual(wire.readSprint(grouped),{...decoded,index,count});
      assert.equal(wire.readSprint(grouped.slice().fill(0,0,4)),null);
      assert.equal(wire.readBurst(grouped),null);
    }
  }
  for (let d=0;d<256;d++) {
    if (!validDescriptors.has(d))
      assert.equal(wire.readSprint(concat(to,token,Uint8Array.of(d),blob)),null);
  }
  for (const [index,count] of [[0,0],[0,-1],[0,5],[0,2.1],[0,null],[0,'2'],[0,NaN],
       [1,1],[2,2],[3,3],[4,4],[-1,2],[0.5,4],['1',4],[null,4],[NaN,3]]) {
    assert.throws(()=>wire.sprintBurst(to,token,frames,index,count),/invalid sprint/);
  }
  assert.equal(wire.readBurst(bytes),null);
  assert.equal(wire.readSprint(bytes.slice().fill(0,0,4)),null);
  assert.deepEqual(wire.readSprint(wire.sprintBurst(to,zero,frames)).token,zero);
  const recovered=join(decoded.frames);
  assert.deepEqual(recovered,blob);
  assert.equal(relay.priv.open(recovered),null);
  // S96's physical CRC covers size and payload. At the wire layer a
  // same-size bit flip has no separate checksum. Seal must still reject it.
  const damaged=bytes.slice();damaged[damaged.length-1]^=1;
  assert.equal(b.priv.open(join(wire.readSprint(damaged).frames)),null);
  assert.equal(b.priv.open(recovered).text,text);
  assert.equal(b.priv.open(recovered),null);
  const fallback=wire.compactBurst(to,token,0,1,decoded.frames);
  assert.deepEqual(wire.readBurst(fallback).frames,frames);
  for (const invalid of [null,[],[frames[0]],frames.slice(1),[...frames].reverse(),
      [frames[0],frames[0]],new Array(2),[frames[0],null],[wire.author(a.id.pub),...frames],
      wire.fragsOf(Seal.blobId(blob),12,blob),wire.fragsOf(zero,SEAL,blob),
      [...frames.slice(0,-1),wire.spareOf(Seal.blobId(blob),SEAL,blob,frames.length)]]) reject(invalid);
  for (const pos of [0,1,2,6,8,9,10]) {
    const bad=frames.map(f=>f.slice());bad[0][pos]^=1;
    reject(bad);
  }
  for (const [addr,tok] of [[zero,token],[to.slice(1),token],[concat(to,to),token],[to,token.slice(1)],
      [to,concat(token,token)],[Array.from(to),token],[to,null]])
    assert.throws(()=>wire.sprintBurst(addr,tok,frames));
}
for (let n=0;n<208;n++) {
  if (n===84 || n===108) continue;
  assert.equal(wire.readSprint(new Uint8Array(n).fill(1)),null);
}
for (const bad of [null,undefined,new Uint16Array(84),Array(84).fill(1)]) assert.equal(wire.readSprint(bad),null);
for (const n of [75,77,99,101]) {
  const frames=originals(new Uint8Array(n).fill(0xa4));
  reject(frames);
  assert.throws(()=>wire.sprintBurst(to,token,frames,0,2),/invalid sprint/);
}
console.log('S96 wire passed. Single and shared receipts, both sizes, exact sealed payloads, relay privacy, fallback, duplicates and malformed frames.');
