// node tests/test-music-seal.js "$PWD"
// Verify text-only song transactions with disposable phones, no audio or network.
const assert = require('node:assert/strict'), fs = require('node:fs'), dir = process.argv[2] || process.cwd();
global.nacl = require(dir + '/lib/nacl-fast.min.js');
global.RN = new Function(fs.readFileSync(dir + '/core.js', 'utf8') + ';return RN')();
const Seal = require(dir + '/seal.js');
const { concat, enc, hex, unb64, sha } = RN;

function phone() {
  const storage = new Map(), { publicKey: pub, secretKey: sec } = nacl.sign.keyPair();
  const p = new Seal.Private({
    getItem(key) { return storage.get(key); },
    setItem(key, bytes) { assert.equal(key, 'rn.priv'); storage.set(key, bytes); }
  }, { pub, sec });
  p.updates = 0;
  p.onChange = () => p.updates++;
  return p;
}

const a = phone(), b = phone(), outsider = phone();
const cid = a.addContact(b.ident.pub, b.lasting.pub, 'B', '');
const aid = b.addContact(a.ident.pub, a.lasting.pub, 'A', '');
const tid = 'c:' + cid, incoming = 'c:' + aid;
const snapshot = p => JSON.stringify([p.s, p.updates, p.ls.getItem('rn.priv'), p.dh.size]);
function reject(p, blob) {
  const old = snapshot(p);
  assert.equal(p.openSong(blob), null);
  assert.equal(snapshot(p), old);
}
function failedCommit(p, draft) {
  const old = snapshot(p);
  assert.throws(draft.commit);
  assert.equal(snapshot(p), old);
}
const before = snapshot(a);
for (const target of ['c:ffffffff', 'g:zz', 'c:__proto__', 'nonsense']) {
  if (target !== tid) assert.throws(() => a.prepareSong(target, 'hello'));
}
for (const hours of [0, -1, 0.5, NaN, 31 * 24 + 1]) assert.throws(() => a.prepareSong(tid, 'hello', hours));
for (const text of ['', '  ', 'x'.repeat(Seal.MAX_TEXT + 1)]) assert.throws(() => a.prepareSong(tid, text));
a.prepareSong(tid, 'Cancelled');
assert.equal(snapshot(a), before);

const { gid, invites } = a.createGroup('Ensemble', [cid]), group = 'g:' + gid;
const keyUpdate = a.rotate(true)[0];
for (const data of [null, [], new Uint8Array(75), new Uint8Array(77), new Uint8Array(Seal.MAX_BLOB + 1),
  invites[0], keyUpdate, a._seal(cid, 99, enc.encode('invalid'), 24), a._seal(cid, Seal.K.MSG, Uint8Array.of(0xff), 24),
  a.write(tid, 'expired', -1), a.write(tid, 'far future', 800)]) reject(b, data);
assert.equal(b.open(invites[0]).gid, gid);
assert.equal(b.open(keyUpdate).kind, Seal.K.KEY);

function deliver(to, text, compress) {
  const g = to === group, before = snapshot(a), draft = a.prepareSong(to, text, 168, compress);
  assert.equal(snapshot(a), before);
  // Simulate a worker taking ownership of the sealed bytes.
  const blob = structuredClone(draft.blob, { transfer: [draft.blob.buffer] });
  assert.equal(blob.length, Seal.sizeForText(text, g, compress));
  assert.equal(Buffer.from(blob).includes(Buffer.from(text)), false);
  assert.equal(Seal.Blobs.check(blob), 'ok');
  const changed = blob.slice(); changed[changed.length - 1] ^= 1;
  reject(b, changed); reject(outsider, blob); reject(a, blob);
  const updates = a.updates, id = draft.commit();
  assert.equal(id, hex(Seal.blobId(blob)));
  assert.equal(draft.commit(), id);
  assert.equal(a.updates, updates + 1);
  assert.equal(a.seen(id), true);
  assert.equal(a.s.threads[to].find(x => x.id === id).song, true);
  const count = b.unreadTotal, msg = b.openSong(blob);
  assert.equal(msg.text, text);
  assert.equal(msg.id, id);
  assert.equal(g ? msg.author : msg.from, aid);
  if (g) { assert.equal(msg.group, gid); assert.equal(msg.ok, true); }
  assert.equal(b.s.threads[g ? group : incoming].find(x => x.id === id).song, true);
  assert.equal(b.unreadTotal, count + 1);
  reject(b, blob);
  assert.equal(b.open(blob), null);
  return blob;
}
deliver(tid, '🌧️ See you at eight', false);
deliver(tid, 'meet me at the cafe!', true);
deliver(group, 'A signed song', false);
const signed = deliver(group, 'A longer, signed group message. '.repeat(10), true);

// A group member knows the shared key but cannot sign for a different member.
const header = signed.slice(0, 36), nonce = sha(header).slice(0, 24);
const key = sha(concat(unb64(b.s.groups[gid].key), header.slice(4)));
const inner = nacl.secretbox.open(signed.slice(36), nonce, key);
assert.equal(inner[0], Seal.K.CGMSG);
inner[9] ^= 1;
const fresh = concat(header.slice(0, 4), nacl.randomBytes(32));
const forged = concat(fresh, nacl.secretbox(inner, sha(fresh).slice(0, 24), sha(concat(unb64(b.s.groups[gid].key), fresh.slice(4)))));
reject(b, forged);
assert.equal(b.open(forged).ok, false); // normal transport still warns about the bad signature

const expires = a.prepareSong(tid, 'soon', 1), savedNow = Date.now;
Date.now = () => savedNow() + 2 * 3600000;
try { failedCommit(a, expires); reject(b, expires.blob); } finally { Date.now = savedNow; }
const stale = a.prepareSong(group, 'too late');
a.leaveGroup(gid);
failedCommit(a, stale);
const removed = a.prepareSong(tid, 'recipient changed');
a.removeContact(cid);
failedCommit(a, removed);
a.addContact(b.ident.pub, b.lasting.pub, 'B', '');
failedCommit(a, removed);
(async () => {
  const secondTab = new Seal.Private(a.ls, a.ident);
  const local = a.prepareSong('self', 'hear this on my own device', 168, true);
  local.commit();
  assert.equal(a.openSong(local.blob).text, 'hear this on my own device');
  assert.equal(a.openSong(local.blob).self, true);
  assert.equal(b.openSong(local.blob), null);
  const pending = a.prepareSong(tid, 'pending'), incoming = b.prepareSong('c:' + aid, 'new');
  await a.setPass('8119');
  assert.ok(secondTab.refresh());
  assert.ok(secondTab.locked);
  assert.equal(await secondTab.unlock('8119'),true);
  const state = a.ls.getItem('rn.priv');
  secondTab.rotate();
  assert.equal(a.ls.getItem('rn.priv'),state);
  a.lock();
  assert.throws(() => a.prepareSong(tid, 'locked'));
  failedCommit(a, pending);
  reject(a, incoming.blob);
  assert.equal(await a.unlock('8119'), true);
  failedCommit(a, pending);
  assert.equal(a.openSong(incoming.blob).text, 'new');
  assert.ok(secondTab.refresh());
  assert.ok(secondTab.ready);
  assert.equal(secondTab.s.threads['c:'+cid].at(-1).text, 'new');
  assert.equal(a.ls.getItem('rn.priv').includes('"song"'), false);
  const erased = a.prepareSong(tid, 'erase');
  a.reset();
  failedCommit(a, erased);
  console.log('Song seals passed. Direct, group, compression, cancellation, replay, forgery, expiry, lock and reset checked.');
})().catch(e => { console.error(e); process.exitCode = 1; });
