// Node test: chains, signatures, the wire format, withdrawal and expiry, trust tiers and carry limits, bundles.
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const dir = process.argv[2];
const mem = () => ({ _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = v; }, removeItem(k) { delete this._m[k]; } });
global.localStorage = mem();
global.nacl = require(dir + '/lib/nacl-fast.min.js');
vm.runInThisContext(fs.readFileSync(dir + '/core.js', 'utf8') + ';global.RN = RN;');
const { Store, wire, shortOf, T, TIER, enc, dec, hex, eq } = RN;
const over = e => RN.parseEntryBytes(RN.entryBytes(e));       // what arrives on another phone
const device = () => { global.localStorage = mem(); const id = RN.loadIdentity(), store = new Store(); store.me = shortOf(id.pub); return { id, store, short: shortOf(id.pub), ls: global.localStorage }; };
const use = d => { global.localStorage = d.ls; return d; };

// ----- two phones -----
const A = device();
const a0 = A.store.append(A.id, T.POST, enc.encode('hello from A')), a1 = A.store.append(A.id, T.POST, enc.encode('second'));
const B = device();
const bf = wire.parse(wire.beacon(A.short, A.store.frontier()));
assert(bf.type === 'BEACON' && bf.items[0].next === 2, 'beacon');
assert.equal(B.store.accept(A.short, over(a1)), 'pending', 'no key yet');
B.store.chain(A.short, wire.parse(wire.author(A.id.pub)).pub); B.store.drainPending(B.store.chains.get(hex(A.short)));
assert.equal(B.store.gap(A.short).from, 0);
assert.equal(B.store.accept(A.short, over(a0)), 'ok');
assert.equal(B.store.head(A.short), 2, 'both entries, the pending one drained');
assert.equal(dec.decode(B.store.chains.get(hex(A.short)).entries[1].body), 'second');
const forged = over(a0); forged.body[0] ^= 1; forged.seq = 2;
assert.equal(B.store.accept(A.short, forged), 'bad', 'changed text is rejected');
assert.equal(new Store().head(A.short), 2, 'persisted');

// ----- long entries and fragments -----
use(A);
const long = A.store.append(A.id, T.POST, enc.encode('L'.repeat(1000)));
const frags = wire.frags(A.short, long);
assert(frags.length <= RN.MAX_FRAGS && frags.every(f => f.length <= 50), 'fragments: ' + frags.length);
const parts = new Map(); let tail = 0; for (const f of frags.slice().reverse()) { const p = wire.parse(f); assert(p.type === 'FRAG' && p.count === frags.length); parts.set(p.idx, p.data); if (p.last) tail = p.last; }
use(B); assert.equal(B.store.accept(A.short, RN.parseEntryBytes(RN.assemble(parts, frags.length, tail))), 'ok', 'reassembled out of order');
{ // the first piece lost, a spare piece in its place
  const ps = new Map(parts); ps.delete(0); const sp = wire.parse(wire.spare(A.short, long, frags.length + 7)); assert(sp.spare && sp.data.length === RN.FRAG_DATA); ps.set(sp.idx, sp.data);
  assert(RN.eq(RN.assemble(ps, frags.length, sp.last), RN.entryBytes(long)), 'rebuilt from a spare piece'); }
const wf = wire.parse(wire.wantFrag(A.short, A.short, 5, 9)); assert(wf.seq === 5 && wf.need === 9, 'request for more pieces');
assert.throws(() => A.store.append(A.id, T.POST, new Uint8Array(RN.MAX_BODY + 1)), 'too long');

// Checked ggwave frames preserve the original contents. No one-bit error
// should be accepted, including changes to the mode tag, seed and checksum.
{
  const frames = [
    wire.beacon(A.short, []), wire.beacon(A.short, A.store.frontier()),
    wire.want(B.short, [{short: A.short, from: 0}], 0x50),
    wire.wantFrag(B.short, A.short, 0, 1, 0x90), wire.wantAuthor(B.short, A.short),
    wire.author(A.id.pub), frags[0], frags.at(-1), wire.spare(A.short, long, frags.length)
  ];
  for (const plain of frames) {
    const checked = wire.checked(plain, 0x52);
    assert.deepStrictEqual(wire.parse(checked), { ...wire.parse(plain), checked: true });
    assert(checked.length <= RN.MAX_FRAME);
    if (plain[1] === RN.F.BEACON) assert(eq(checked.subarray(0, plain.length), plain));
    else assert(!eq(checked, wire.checked(plain, 0x53)));
    for (let bit = 0; bit < 8 * checked.length; bit++) {
      const broken = checked.slice(); broken[bit >> 3] ^= 1 << (bit % 8);
      assert.equal(wire.parse(broken), null, 'undetected bit ' + bit + ' in frame ' + plain[1]);
    }
  }
  assert.throws(() => wire.checked(wire.beacon(A.short, Array(22).fill({short: A.short, next: 2}))));
  assert.equal(wire.parse(wire.author(A.id.pub).slice(0,-1)), null);
}

// ----- withdrawing a post -----
use(A);
const secret = A.store.append(A.id, T.POST, enc.encode('I should not have said this'));
use(B); assert.equal(B.store.accept(A.short, over(secret)), 'ok');
use(A); const ret = A.store.append(A.id, T.RETRACT, RN.u16(secret.seq));
const mineNow = A.store.chains.get(hex(A.short)).entries[secret.seq];
assert.equal(mineNow.body, null, 'text gone on the author\'s phone'); assert.equal(A.store.stub(A.short, mineNow), 'withdrawn');
assert(!A.ls.getItem(RN.STORE_KEY).includes(Buffer.from('I should not have said this').toString('base64')), 'text gone from storage');
use(B); assert.equal(B.store.accept(A.short, over(ret)), 'ok');
assert.equal(B.store.chains.get(hex(A.short)).entries[secret.seq].body, null, 'text gone on a phone that had it');
// a phone that never had the text gets the stub and can still verify everything after it
const C = device(); C.store.chain(A.short, A.id.pub);
use(A); const chainA = A.store.chains.get(hex(A.short)).entries.map(over);
use(C); for (const e of chainA) assert.equal(C.store.accept(A.short, e), 'ok', 'chain with a removed text verifies, #' + e.seq);
assert.equal(C.store.chains.get(hex(A.short)).entries[secret.seq].body, null);
// nobody else can withdraw A's post
use(B); const fake = B.store.append(B.id, T.RETRACT, RN.u16(0));
assert(B.store.chains.get(hex(A.short)).entries[0].body, 'another author\'s RETRACT does nothing to A');
// a phone that kept the text cannot push it back onto a phone that knows it was withdrawn
const kept = over(secret); assert.equal(B.store.accept(A.short, kept), 'dup'); assert.equal(B.store.chains.get(hex(A.short)).entries[secret.seq].body, null);
// a stub received without a reason is filled in when the text turns up
const D = device(); D.store.chain(A.short, A.id.pub);
const stub0 = over(a0); stub0.body = null;
assert.equal(D.store.accept(A.short, stub0), 'ok'); assert.equal(D.store.stub(A.short, D.store.chains.get(hex(A.short)).entries[0]), 'missing');
assert.equal(D.store.accept(A.short, over(a0)), 'ok', 'text filled in'); assert.equal(dec.decode(D.store.chains.get(hex(A.short)).entries[0].body), 'hello from A');

// ----- expiry -----
use(A);
const brief = A.store.append(A.id, T.POST, enc.encode('water at the school until 4'), 2);     // 2 hours
assert.equal(over(brief).ttl, 2);
use(B); assert.equal(B.store.accept(A.short, over(brief)), 'ok');
const eb = B.store.chains.get(hex(A.short)).entries[brief.seq]; assert(eb.body);
const realNow = Date.now; Date.now = () => realNow() + 3 * 3600 * 1000;
assert.equal(B.store.sweep(), 1, 'one text expired'); assert.equal(eb.body, null); assert.equal(B.store.stub(A.short, eb), 'expired');
assert.equal(B.store.accept(A.short, over(brief)), 'dup', 'expired text is not taken back');
Date.now = realNow;

// ----- trust tiers and carry limits -----
use(B);
assert.equal(B.store.tier(B.short), TIER.ME); assert.equal(B.store.tier(A.short), TIER.UNKNOWN);
const S = device();                                        // someone posting a lot
const many = []; for (let i = 0; i < RN.LIMIT[0] + 5; i++) many.push(over(S.store.append(S.id, T.POST, enc.encode('spam ' + i))));
use(B); B.store.chain(S.short, S.id.pub);
const got = many.map(e => B.store.accept(S.short, e));
assert.equal(got.filter(r => r === 'ok').length, RN.LIMIT[0], 'unknown author: only the first ' + RN.LIMIT[0] + ' are carried');
assert.equal(got[got.length - 1], 'full');
B.store.setTrust(S.short, 1); assert.equal(B.store.tier(S.short), TIER.TRUSTED);
assert.equal(B.store.accept(S.short, many[RN.LIMIT[0]]), 'ok', 'trusted: carried further');
B.store.setTrust(S.short, -1); assert.equal(B.store.tier(S.short), TIER.MUTED);
assert(!B.store.frontier().some(f => eq(f.short, S.short)), 'muted authors are not passed on');
assert.equal(B.store.accept(S.short, many[RN.LIMIT[0] + 1]), 'full');
B.store.setTrust(S.short, 0);
// vouching: B trusts A, A vouches for S → S is "vouched" on B
B.store.setTrust(A.short, 1);
use(A); const vouch = A.store.append(A.id, T.VOUCH, S.id.pub);
use(B); assert.equal(B.store.accept(A.short, over(vouch)), 'ok');
assert.equal(B.store.tier(S.short), TIER.VOUCHED); assert.deepEqual(B.store.vouchers(S.short), [hex(A.short)]);
// flags
use(A); const flag = A.store.append(A.id, T.FLAG, RN.concat(S.short, RN.u16(3)));
use(B); B.store.accept(A.short, over(flag)); assert.deepEqual(B.store.flags(S.short, 3), [hex(A.short)]); assert.deepEqual(B.store.flags(S.short, 4), []);

// ----- bundles -----
use(A); A.store.chain(S.short, S.id.pub); for (const e of many.slice(0, 10)) A.store.accept(S.short, e);
const bytes = RN.bundle(A.store);
const E = device(); const res = RN.unbundle(E.store, bytes);
assert.equal(E.store.head(A.short), A.store.head(A.short)); assert.equal(E.store.head(S.short), 10); assert.equal(res.other, 0);
assert.equal(RN.unbundle(E.store, bytes).ok, 0, 'second time: nothing new');
const cut = bytes.slice(0, bytes.length - 30); const G = device(); RN.unbundle(G.store, cut); assert(G.store.head(A.short) >= 1, 'a cut bundle still gives what was complete');
console.log('bundle of ' + (A.store.head(A.short) + 10) + ' entries: ' + bytes.length + ' bytes');
console.log('all core tests passed');
