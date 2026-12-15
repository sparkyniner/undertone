// node tests/test-compression.js "$PWD"
// Seal, carry and open actual blobs. All keys and storage are disposable.
const assert = require('node:assert/strict'), fs = require('node:fs'), dir = process.argv[2];
global.nacl = require(dir + '/lib/nacl-fast.min.js');
global.RN = new Function(fs.readFileSync(dir + '/core.js', 'utf8') + '; return RN')();
const Seal = require(dir + '/seal.js');
const { hex, shortOf, enc, unb64, sha, concat } = RN;
const storage = () => ({ getItem() { return null; }, setItem() {} });
function phone() {
  const { publicKey: pub, secretKey: sec } = nacl.sign.keyPair();
  return new Seal.Private(storage(), { pub, sec });
}
const a = phone(), b = phone(), outsider = phone();
const cid = a.addContact(b.ident.pub, b.lasting.pub, 'B', '');
const aid = b.addContact(a.ident.pub, a.lasting.pub, 'A', '');
const tid = 'c:' + cid;
const { gid, invites } = a.createGroup('test', [cid]);
assert.equal(b.open(invites[0]).gid, gid);
const group = 'g:' + gid;
const text = 'meet me at the cafe!';
assert.equal(Seal.sizeForText(text), 100);
assert.equal(Seal.sizeForText(text, false, true), 76);
assert.equal(a.write(tid, text).length, 100);
assert.equal(a.write(tid, text, 24, false).length, 100);
assert.equal(a.write(tid, text, 24, 'true').length, 100); // explicit opt-in only
const relay = new Seal.Blobs(storage());
function deliver(to, msg, shouldShrink) {
  const g = to === group, legacy = Seal.sizeFor(enc.encode(msg).length, g);
  const blob = a.write(to, msg, 24, true);
  assert.equal(blob.length, Seal.sizeForText(msg, g, true));
  assert.ok(blob.length <= legacy);
  if (shouldShrink !== undefined) assert.equal(blob.length < legacy, shouldShrink);
  assert.equal(relay.add(blob), 'ok');
  const copy = blob.slice(); copy[copy.length - 1] ^= 1;
  assert.equal(b.open(copy), null);
  assert.equal(outsider.open(blob), null);
  const result = b.open(relay.get(hex(Seal.blobId(blob))));
  assert.equal(result.text, msg);
  assert.equal(result.kind, g ? Seal.K.GMSG : Seal.K.MSG);
  assert.equal(g ? result.author : result.from, aid);
  if (g) assert.equal(result.ok, true);
  assert.equal(b.open(blob), null);
  return blob;
}
deliver(tid, text, true);
deliver(tid, 'a'.repeat(17), false); // already smallest padding tier
deliver(tid, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', false);
deliver(tid, 'I will see you after lunch at the usual place.', true);
for (const to of [tid, group]) {
  const max = to === group ? Seal.MAX_GTEXT : Seal.MAX_TEXT;
  deliver(to, 'Z'.repeat(max), true);
  assert.equal(Seal.sizeForText('Z'.repeat(max + 1), to === group, true), 0);
  assert.throws(() => a.write(to, 'Z'.repeat(max + 1), 24, true), /too long/);
  deliver(to, ' etaoinshrdlucmfwypvbgkjqxz.'.repeat(9), true);
  deliver(to, 'जल जल जल 🌧️ \u0000é e\u0301'.repeat(8), true);
  deliver(to, '🌵🐛'.repeat(100), true);
}
// A group member with the shared key still cannot forge a sender signature.
const sealed = deliver(group, 'Hello Roomnet! '.repeat(8), true);
const header = sealed.slice(0, 36), r = header.slice(4);
const nonce = sha(header).slice(0, 24), key = sha(concat(unb64(b.s.groups[gid].key), r));
const inner = nacl.secretbox.open(sealed.slice(36), nonce, key);
assert.equal(inner[0], Seal.K.CGMSG);
const signature = inner.slice(9, 73);
const signed = concat(enc.encode('rn-group'), RN.unhex(gid), inner.slice(1, 5), enc.encode('Hello Roomnet! '.repeat(8)));
assert.ok(nacl.sign.detached.verify(signed, signature, a.ident.pub));
inner[9] ^= 1;
const newHeader = concat(header.slice(0, 4), nacl.randomBytes(32));
const changed = nacl.secretbox(inner, sha(newHeader).slice(0, 24), sha(concat(unb64(b.s.groups[gid].key), newHeader.slice(4))));
assert.equal(b.open(concat(newHeader, changed)).ok, false);

// Even a known contact sending authenticated malformed compressed content
// cannot expand past the cap, loop, or append arbitrary output to a thread.
const unread = b.unreadTotal, count = b.s.opened.length;
function bits(...fields) {
  const str = fields.map(([x,n]) => x.toString(2).padStart(n,'0')).join('');
  return Uint8Array.from((str + '0'.repeat((8 - str.length % 8) % 8)).match(/.{8}/g), s => parseInt(s, 2));
}
const ref = (distance, length) => [[15,4], [distance,10], [length,10]];
for (const encoded of [
  new Uint8Array(), Uint8Array.of(0), bits([1023,10]), bits([50,10],[14,4]),
  bits([50,10], ...ref(1,50)), bits([50,10], [0,4], ...ref(0,49)),
  bits([50,10], [0,4], ...ref(1,50)), bits([50,10], [0,4], ...ref(1,0)),
  bits([50,10], [0,4], ...ref(1,49), [1,1]), bits([50,10], [0,4], ...ref(1,49), [0,8]),
  bits([50,10], [14,4], [255,8], ...ref(1,49)) // invalid UTF-8
]) assert.equal(b.open(a._seal(cid, Seal.K.CMSG, encoded, 24)), null);
assert.equal(b.s.opened.length, count);
assert.equal(b.unreadTotal, unread);
console.log('Compression checks passed for direct and signed group messages, size tiers, relay, integrity and malformed streams.');
