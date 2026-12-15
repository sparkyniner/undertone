// Node test: private messages (seal.js). Contacts, sealed one-to-one messages, what a carrier or a stranger can
// read, groups, key rotation, passcode lock, the store of carried messages, and sending one in pieces.
//   node tests/test-seal.js "$PWD"
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const dir = process.argv[2];
const mem = () => ({ _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = v; }, removeItem(k) { delete this._m[k]; } });
global.localStorage = mem();
global.nacl = require(dir + '/lib/nacl-fast.min.js');
vm.runInThisContext(fs.readFileSync(dir + '/core.js', 'utf8') + ';global.RN = RN;');
const Seal = require(dir + '/seal.js');
const { hex, shortOf, wire, eq, enc } = RN;

const phone = name => { const ls = mem(), ident = nacl.sign.keyPair(); const id = { pub: ident.publicKey, sec: ident.secretKey };
  return { name, ls, id, p: new Seal.Private(ls, id), blobs: new Seal.Blobs(mem()), cid: hex(shortOf(id.pub)) }; };
const meet = (a, b) => {   // what pairing does: both learn the other's two keys and see the same check code
  const code = Seal.checkCode(a.id.pub, a.p.lasting.pub, b.id.pub, b.p.lasting.pub);
  assert.strictEqual(code, Seal.checkCode(b.id.pub, b.p.lasting.pub, a.id.pub, a.p.lasting.pub), 'both see the same code');
  a.p.addContact(b.id.pub, b.p.lasting.pub, b.name, code); b.p.addContact(a.id.pub, a.p.lasting.pub, a.name, code);
  return code;
};
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

// ----- one to one -----
const A = phone('Asha'), B = phone('Ben'), C = phone('Chen'), M = phone('Mallory');
const code = meet(A, B); meet(B, C);
ok(/^\d{3} \d{3}$/.test(code), 'check code is 6 digits');
const blob = A.p.write('c:' + B.cid, 'meet at the east door');
ok(blob.length === Seal.sizeFor(enc.encode('meet at the east door').length), 'size as predicted: ' + blob.length + ' B');
const got = B.p.open(blob);
ok(got && got.text === 'meet at the east door' && got.from === A.cid, 'recipient reads it and knows who sent it');
ok(B.p.open(blob) === null, 'opened once only');
ok(C.p.open(blob) === null, 'a contact of the recipient cannot read it');
ok(M.p.open(blob) === null, 'a stranger cannot read it');
ok(!blob.some((_, i) => i + 4 <= blob.length && (eq(blob.subarray(i, i + 4), shortOf(A.id.pub)) || eq(blob.subarray(i, i + 4), shortOf(B.id.pub)))), 'no sender or recipient id on the air');
ok(!Buffer.from(blob).toString('latin1').includes('east door'), 'no readable text on the air');
// a message from someone the recipient never met is not accepted even if it is addressed to the right key
const M2 = phone('Mallory2'); M2.p.addContact(B.id.pub, B.p.lasting.pub, 'Ben', '');
ok(B.p.open(M2.p.write('c:' + B.cid, 'hi')) === null, 'not opened unless the sender is a contact');
// tampering
const t = Uint8Array.from(A.p.write('c:' + B.cid, 'x')); t[50] ^= 1;
ok(B.p.open(t) === null, 'a changed byte is refused');
// padding
const s1 = A.p.write('c:' + B.cid, 'a').length, s2 = A.p.write('c:' + B.cid, 'abcdefghijklmnop').length;
ok(s1 === s2, 'short messages are the same size (' + s1 + ' B)');
ok(Seal.SIZES.every(s => s >= 24), 'sizes');
B.p.open(A.p.write('c:' + B.cid, 'a')); B.p.open(A.p.write('c:' + B.cid, 'abcdefghijklmnop'));
ok(B.p.s.threads['c:' + A.cid].length === 3 && B.p.unreadTotal === 3, 'thread and unread count');

// ----- key rotation -----
const keysBefore = B.p.s.keys.length;
const notes = B.p.rotate(true);
ok(B.p.s.keys.length === keysBefore + 1 && notes.length === 2, 'rotation makes a key and a note for each contact');
const late = A.p.write('c:' + B.cid, 'sent before A heard of the new key');
for (const nb of notes) { A.p.open(nb); C.p.open(nb); }
ok(A.p.contact(B.cid).recv === B.p.s.keys[B.p.s.keys.length - 1].pub, 'A now writes to the new key');
const fresh = A.p.write('c:' + B.cid, 'to the new key');
ok(B.p.open(fresh).text === 'to the new key', 'new key works');
ok(B.p.open(late).text.startsWith('sent before'), 'old key still opens for a while');

// ----- groups -----
meet(A, C);
const { gid, invites } = A.p.createGroup('Shelter team', [B.cid, C.cid]);
ok(invites.length === 2, 'one invitation per member');
for (const inv of invites) { B.p.open(inv); C.p.open(inv); }
ok(B.p.s.groups[gid] && C.p.s.groups[gid], 'members joined');
const gm = B.p.write('g:' + gid, 'water at noon');
const ga = A.p.open(gm), gc = C.p.open(gm);
ok(ga.text === 'water at noon' && ga.ok && ga.author === B.cid && gc.ok, 'members read it, signature checks out');
ok(M.p.open(gm) === null, 'outsider cannot read the group');
// a member forging another's name: sign with own key but claim C's id
const G = A.p.s.groups[gid]; const forge = (() => {
  const content = enc.encode('fake'), ts = Math.floor(Date.now() / 1000);
  const sig = nacl.sign.detached(RN.concat(enc.encode('rn-group'), RN.unhex(gid), RN.u32(ts), content), B.id.sec);
  const inner = RN.concat(new Uint8Array([Seal.K.GMSG]), RN.u32(ts), shortOf(C.id.pub), sig, RN.u16(content.length), content);
  const pad = new Uint8Array(96); pad.set(inner); const r = nacl.randomBytes(32), exp = RN.u32(Math.floor(Date.now() / 3600000) + 5);
  return RN.concat(exp, r, nacl.secretbox(pad, RN.sha(RN.concat(exp, r)).slice(0, 24), RN.sha(RN.concat(RN.unb64(G.key), r))));
})();
const fr = A.p.open(forge);
ok(fr && fr.ok === false, 'a member posing as another is caught');

// ----- carried messages -----
const box = new Seal.Blobs(mem());
ok(box.add(blob) === 'ok' && box.add(blob) === 'dup', 'stored once');
const exp = Uint8Array.from(blob); exp.set(RN.u32(10), 0);
ok(box.add(exp) === 'expired', 'expired ones are refused');
const far = Uint8Array.from(blob); far.set(RN.u32(Math.floor(Date.now() / 3600000) + 5000), 0);
ok(box.add(far) === 'bad', 'ones meant to live too long are refused');
for (let i = 0; i < 600; i++) box.add(A.p.write('c:' + B.cid, 'flood ' + i));
ok(box.size <= 500, 'store stays bounded: ' + box.size);
const mine = A.p.write('c:' + B.cid, 'mine'); box.add(mine, true); for (let i = 0; i < 300; i++) box.add(A.p.write('c:' + B.cid, 'more ' + i));
ok(box.has(hex(Seal.blobId(mine))), 'own messages are kept when the store is full');

// five weeks after the next key was made, the replaced receive key is deleted
B.p.rotate(true); const old = B.p.s.keys[1].pub;
const toOld = (() => { const a = phone('x'); a.p.addContact(B.id.pub, B.p.lasting.pub, 'Ben', ''); a.p.s.contacts[B.cid].recv = old; a.p.s.contacts[B.cid].recvAt = Math.floor(Date.now() / 1000); return a; })();
B.p.addContact(toOld.id.pub, toOld.p.lasting.pub, 'x', '');
const msgOld = toOld.p.write('c:' + B.cid, 'too late');
const realNow = Date.now; Date.now = () => realNow() + 40 * 86400000;
B.p.rotate(false);
ok(!B.p.s.keys.some(k => k.pub === old), 'replaced key deleted after five weeks');
ok(B.p.open(A.p.write('c:' + B.cid, 'A missed the new keys')).text === 'A missed the new keys', 'a contact with stale key news still gets through (lasting key)');
ok(B.p.open(msgOld) === null, 'a message to a deleted key cannot be read on this phone any more');
Date.now = realNow;

// ----- in pieces over the air -----
const id4 = Seal.blobId(blob), frames = wire.fragsOf(id4, RN.SEAL, blob);
const parsed = frames.map(f => wire.parse(f));
ok(parsed.every(f => f.type === 'FRAG' && f.seq === RN.SEAL && eq(f.short, id4)), 'pieces carry the id and the sealed marker');
const k = parsed[0].count, sp = wire.parse(wire.spareOf(id4, RN.SEAL, blob, k));
const parts = new Map(parsed.slice(1).map(f => [f.idx, f.data])); parts.set(sp.idx, sp.data);
const back = RN.assemble(parts, k, sp.last);
ok(back && eq(back, blob), 'rebuilt from pieces with one replaced by a spare');
const pc = wire.parse(wire.pairCommit(new Uint8Array(4), Seal.commitOf(A.id.pub, A.p.lasting.pub)));
const pr = wire.parse(wire.pairReveal(new Uint8Array(4), A.id.pub, A.p.lasting.pub));
ok(pc.type === 'PAIR' && pc.commit.length === 16 && eq(Seal.commitOf(pr.sign, pr.box), pc.commit), 'pairing frames');

// ----- passcode -----
(async () => {
  const P = phone('Pia'); meet(P, A); A.p.open(P.p.write('c:' + A.cid, 'before lock'));
  const forP = A.p.write('c:' + P.cid, 'while locked');
  await P.p.setPass('4821');
  const raw = P.ls.getItem('rn.priv');
  ok(!raw.includes('Asha') && !raw.includes(P.p.s.keys[0].sec), 'stored encrypted');
  P.p.lock();
  ok(P.p.locked && P.p.open(forP) === null, 'locked: nothing opens');
  ok(!(await P.p.unlock('0000')), 'wrong passcode refused');
  ok(await P.p.unlock('4821'), 'right passcode unlocks');
  ok(P.p.open(forP).text === 'while locked', 'opens after unlocking');
  const again = new Seal.Private(P.ls, P.id);
  ok(again.locked && await again.unlock('4821') && again.contact(A.cid), 'locked after a reload, unlocks with the passcode');
  P.p.removePass(); ok(JSON.parse(P.ls.getItem('rn.priv')).plain, 'passcode removed');
  console.log(n + ' checks passed\nall seal tests passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
