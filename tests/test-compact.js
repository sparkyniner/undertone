// node tests/test-compact.js "$PWD"
// Exercise the wire format independently of the modem and negotiated rate.
'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(process.argv[2] || path.join(__dirname,'..'));
const nacl = require(path.join(root,'lib/nacl-fast.min.js'));
const storage = { getItem(){return null;}, setItem(){} };
const RN = new Function('nacl','localStorage',fs.readFileSync(path.join(root,'core.js'),'utf8')+';return RN')(nacl,storage);
const { wire, concat, SEAL, shortOf } = RN;
const fill = n => Uint8Array.from({length:n},(_,i)=>(i*17+127)%256);
const to = Uint8Array.of(0,0,0,7), token = fill(4), zero = new Uint8Array(4);
const pub = fill(32), author = wire.author(pub), id = shortOf(pub);
const encode = frames => wire.compactBurst(to,token,1,3,frames);
function roundTrip(frames,n) {
  assert.equal(wire.compactSize(frames),n);
  const bytes = encode(frames);
  assert.equal(bytes.length,n);
  assert.deepEqual(wire.readBurst(bytes),{type:'BURST',to,token,index:1,count:3,frames,compact:true});
  return bytes;
}
function reject(frames) {
  assert.equal(wire.compactSize(frames),Infinity);
  assert.throws(()=>encode(frames),/invalid compact burst/);
}
function corrupt(bytes,pos,value) {
  const bad=bytes.slice(); bad[pos]=value;
  assert.equal(wire.readBurst(bad),null,'invalid byte at '+pos);
}

// All possible payload lengths, including a full-sized final piece. A run
// may begin mid-entry, but only its true last piece can be shorter than 40.
for (let n=1;n<=178;n++) {
  const data = fill(n);
  roundTrip(wire.fragsOf(id,SEAL,data),22+n);
  roundTrip(wire.fragsOf(id,17,concat(fill(80),data)).slice(2),22+n);
  const signed = [author,...wire.fragsOf(id,3,data)];
  if (n<=146) roundTrip(signed,54+n); else reject(signed);
}
const pieces = wire.fragsOf(id,SEAL,fill(148));
roundTrip(wire.fragsOf(id,SEAL,fill(100)),122);
const sealed = roundTrip(pieces,170);
assert.throws(()=>wire.burst(to,token,1,3,pieces)); // Legacy form would be 205 bytes.
const first = roundTrip(pieces.slice(0,2),102);
const signed = roundTrip([author,...wire.fragsOf(id,4,fill(146))],200);
const full = roundTrip(wire.fragsOf(id,42,fill(178)),200);
for (const bytes of [first,sealed,signed,full]) {
  for (let n=0;n<bytes.length;n++) assert.equal(wire.readBurst(bytes.slice(0,n)),null);
  assert.equal(wire.readBurst(concat(bytes,fill(1))),null);
  assert.equal(wire.readBurst(bytes.slice().fill(0,2,6)),null);
  for(const [offset,value] of [[10,3],[11,0],[11,5],[12,0],[19,32],[20,0],[20,33],[21,0],[21,255]])
    corrupt(bytes,offset,value);
}
corrupt(sealed,20,3); // More pieces than declared.
corrupt(sealed,20,5); // Short piece before the declared end.
corrupt(first.slice(0,-1),21,79);
corrupt(signed,22,signed[22]^1);
corrupt(signed.slice().fill(255,17,18),18,254); // An author can never accompany a sealed blob.
corrupt(signed.slice().fill(5,20,21),19,1);    // Nor a continuation.
reject(wire.fragsOf(id,SEAL,fill(179)));
for (const args of [[zero,token,0,1],[fill(3),token,0,1],[fill(5),token,0,1],[to,fill(3),0,1],
    [to,token,-1,1],[to,token,0,0],[to,token,1,1],[to,token,0,5],[to,token,0.5,1],[to,token,0,1.5]]) {
  assert.throws(()=>wire.compactBurst(...args,pieces));
}
const [a,b,c,d] = pieces;
for (const frames of [null,[],[null],[author],[author,author],[author,a],[a,author],[a,c],[a,a],[b,a],[d,d],
    [a,b.slice(0,-1)],[a,b.slice().fill(3,9,10)],[a,b.slice().fill(1,7,8)],[a,b.slice().fill(9,2,3)],
    [wire.beacon(to,[])],[wire.spareOf(id,SEAL,fill(148),4)],[author,...wire.fragsOf(to,2,fill(80))],
    [author,wire.fragsOf(id,2,fill(80))[1]],[wire.checked(d,44)]]) reject(frames);
const legacy = wire.burst(zero,token,0,1,[a,b]);
assert.deepEqual(wire.readBurst(legacy),{type:'BURST',to:zero,token,index:0,count:1,frames:[a,b]});
assert.equal(wire.readBurst(wire.receipt(to,token,3,true,false)).mask,3);

// A recipient can mix compact originals, replays and the unchanged normal
// repair pieces. Reassemble and verify the real signed entry out of order.
const who=RN.loadIdentity(), key=shortOf(who.pub), store=new RN.Store();
const entry=store.append(who,RN.T.POST,fill(165)), original=wire.frags(key,entry);
const p=roundTrip([wire.author(who.pub),...original.slice(0,3)],174);
const q=roundTrip(original.slice(3,6),142);
const fragments = new Map();
let tail;
for (const raw of [...wire.readBurst(q).frames,...wire.readBurst(p).frames.slice(1),...wire.readBurst(q).frames,
                   wire.spare(key,entry,original.length)]) {
  const f=wire.parse(raw);
  fragments.set(f.idx,f.data);
  if (f.last) tail=f.last;
}
const decoded=RN.assemble(fragments,original.length,tail);
assert.deepEqual(decoded,RN.entryBytes(entry));
const receiver=new RN.Store();
receiver.chain(key,who.pub);
assert.equal(receiver.accept(key,RN.parseEntryBytes(decoded)),'ok');
console.log('Compact burst boundaries, strict parsing, legacy fallback, replays and signed repair passed.');
