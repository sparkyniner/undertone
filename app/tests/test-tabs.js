// Node test: two tabs of one browser = two Store objects over one localStorage, each with its own memory.
// Neither may lose the other's entries, and one author's chain must never get two entries with the same seq.
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const dir = process.argv[2];
global.localStorage = { _m: {}, getItem(k){ return this._m[k] ?? null }, setItem(k,v){ this._m[k]=v }, removeItem(k){ delete this._m[k] } };
global.nacl = require(dir + '/lib/nacl-fast.min.js');
vm.runInThisContext(fs.readFileSync(dir + '/core.js','utf8') + ';global.RN = RN;');
const { Store, wire, shortOf, T, enc, dec, hex } = RN;

// a second device, C, whose entries arrive over the air
const C = RN.loadIdentity(), sC = new Store(), shortC = shortOf(C.pub);
const c0 = sC.append(C, T.POST, enc.encode('from C #0')), c1 = sC.append(C, T.POST, enc.encode('from C #1'));

// this device: one identity, two tabs
localStorage._m = {};
const me = RN.loadIdentity(), mine = shortOf(me.pub);
const tab1 = new Store(), tab2 = new Store();

tab1.append(me, T.POST, enc.encode('tab1 #0'));                       // tab2's memory is now stale
tab2.chain(shortC, C.pub); assert.equal(tab2.accept(shortC, RN.parseEntryBytes(RN.entryBytes(c0))), 'ok');   // tab2 saves
let fresh = new Store();
assert.equal(fresh.head(mine), 1, 'stale tab must not erase the other tab\'s post');
assert.equal(fresh.head(shortC), 1, 'received entry stored');

const e = tab2.append(me, T.POST, enc.encode('tab2 #1'));             // tab2 never saw tab1's #0 through an event
assert.equal(e.seq, 1, 'own chain continues instead of forking: seq ' + e.seq);
tab1.append(me, T.POST, enc.encode('tab1 #2'));
assert.equal(tab1.head(mine), 3);
fresh = new Store();
assert.deepEqual(fresh.chains.get(hex(mine)).entries.map(x => dec.decode(x.body)), ['tab1 #0', 'tab2 #1', 'tab1 #2']);

// what the storage event does: merge the other tab's snapshot, report how much was new
assert.equal(tab1.accept(shortC, RN.parseEntryBytes(RN.entryBytes(c1))), 'ok');
let changed = 0; tab2.onChange = () => changed++;
assert.equal(tab2.merge(localStorage.getItem(RN.STORE_KEY)), 2, 'tab2 gains tab1 #2 and C #1');
assert.equal(tab2.head(shortC), 2); assert.equal(tab2.head(mine), 3);
assert.equal(tab2.merge(localStorage.getItem(RN.STORE_KEY)), 0, 'merging twice adds nothing');

// a tampered snapshot adds nothing
const j = JSON.parse(localStorage.getItem(RN.STORE_KEY)); const k = hex(shortC);
const body = Buffer.from(j[k].entries[1].body, 'base64'); body[0] ^= 1; j[k].entries[1].body = body.toString('base64');
localStorage._m = {}; const tab3 = new Store();
assert.equal(tab3.merge(JSON.stringify(j)), 4, 'valid entries only');   // 3 own + C #0; forged C #1 rejected
assert.equal(tab3.head(shortC), 1, 'forged entry rejected');
assert.equal(tab3.merge('not json'), 0);
console.log('tab sync tests passed');
