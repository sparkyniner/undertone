// Node: the speed ladder (Gear, mac.js), requests that carry a speed, packed frames, and packed pieces through
// each many-tone gear in memory.   node tests/test-gear.js "$PWD"
const dir = process.argv[2], assert = require('assert');
global.nacl = require(dir + '/lib/nacl-fast.min.js'); global.RS = require(dir + '/rs.js');
const mem = {}; global.localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
const RN = new Function(require('fs').readFileSync(dir + '/core.js', 'utf8') + '; return RN')();
const { Gear } = require(dir + '/mac.js'), Air = require(dir + '/air.js'), { wire } = RN;
const L = Gear.LADDER, at = g => L[g.want(t)]; let t = 1e6; const tick = () => (t += 1000);

// climbs one step after three frames in a row, from the room speed up to quick, then near
let g = new Gear(); assert.equal(at(g), 'CHIRP7');
for (let i = 0; i < 3; i++) g.ok('CHIRP7', tick()); assert.equal(at(g), 'CHIRP6');
// first frame at a new step lost: straight back, and twice as many good frames needed before the next try
g.lost('CHIRP6', tick()); assert.equal(at(g), 'CHIRP7');
for (let i = 0; i < 5; i++) g.ok('CHIRP7', tick()); assert.equal(at(g), 'CHIRP7');
g.ok('CHIRP7', tick()); assert.equal(at(g), 'CHIRP6');
// established at a step: one loss is tolerated, three of the last six are not
g.ok('CHIRP6', tick()); g.lost('CHIRP6', tick()); g.ok('CHIRP6', tick()); assert.equal(at(g), 'CHIRP6');
g.lost('CHIRP6', tick()); assert.equal(at(g), 'CHIRP6'); g.lost('CHIRP6', tick()); assert.equal(at(g), 'CHIRP7');
// all the way up
g = new Gear(); for (let i = 0; i < 3; i++) g.ok('CHIRP7', tick()); for (let i = 0; i < 3; i++) g.ok('CHIRP6', tick()); assert.equal(at(g), 'FAST');
// losses of speeds not on the ladder do not count, and the slowest step is never left downwards
g = new Gear(); g.lost('CHIRP9', tick()); g.lost('WAVE', tick()); g.lost('TURBO', tick()); g.lost('CHIRP8', tick()); assert.equal(at(g), 'CHIRP7');
for (let i = 0; i < 5; i++) g.lost('CHIRP7', tick()); assert.equal(at(g), 'CHIRP7');
// the automatic ladder: no many-tone speed (they can hiss) and no long sweep (they fail when a phone moves)
assert.ok(!L.some(m => ['TURBO', 'W16', 'W32', 'W64', 'CHIRP8', 'CHIRP9'].includes(m)));
// a minute without data: start again
g = new Gear(); for (let i = 0; i < 3; i++) g.ok('CHIRP7', tick()); assert.equal(at(g), 'CHIRP6'); t += 61000; assert.equal(at(g), 'CHIRP7');
console.log('ladder ok');

// requests carry the wanted step; old-style requests without it still parse
const a = Uint8Array.of(1, 2, 3, 4);
assert.equal(wire.parse(wire.want(a, [{ short: a, from: 3 }], 4)).gear, 4); assert.equal(wire.parse(wire.want(a, [{ short: a, from: 3 }])).gear, undefined);
const wf = wire.parse(wire.wantFrag(a, a, 7, 3, 2)); assert.equal(wf.gear, 2); assert.equal(wf.need, 3); assert.equal(wire.parse(wire.wantFrag(a, a, 7, 5)).gear, undefined);

// an entry of 1000 bytes: its pieces, three to a transmission, through every gear
const kp = nacl.sign.keyPair(), short = RN.shortOf(kp.publicKey), body = Uint8Array.from({ length: 1000 }, (_, i) => (i * 7) & 255);
const e = { seq: 0, prev: new Uint8Array(16), ts: 1, type: 0, ttl: 0, body }; e.sig = nacl.sign.detached(RN.signedBytes(kp.publicKey, e), kp.secretKey);
const frags = wire.frags(short, e); assert.ok(frags.length <= RN.MAX_FRAGS);
assert.equal(wire.unpack(frags[0]), null);
const air = new Air(48000);
// A false lock on quiet padding once displaced the first real chirp.
// Reproduce it independently of the random signing key and the other modes.
{
  const original = Math.random, p = wire.pack(frags.slice(0,3));
  try {
    Math.random = require(dir + '/tests/channel.js').rng(8);
    assert.deepStrictEqual(air.loopback(p,'W32'), p, 'quiet lead-in followed by W32');
  } finally { Math.random = original; }
}
for (const mode of ['W16', 'W32', 'W64']) {
  const parts = []; let secs = 0, n = 0;
  for (let i = 0; i < frags.length; i += 3) { const p = wire.pack(frags.slice(i, i + 3)); assert.ok(p.length <= 200); const got = air.loopback(p, mode); assert.ok(got, mode + ' loopback'); secs += air.airtime(p.length, mode); n++;
    for (const f of wire.unpack(got)) { const x = wire.parse(f); assert.equal(x.type, 'FRAG'); parts[x.idx] = x.data; } }
  const back = RN.parseEntryBytes(RN.concat(...parts)); assert.ok(back && back.body.every((v, i) => v === body[i]));
  const fast = frags.reduce((s, f) => s + air.airtime(f.length, 'FAST') + 0.45, 0), wave = secs + n * 0.45;
  console.log(mode + ': 1000-byte entry in ' + n + ' transmissions, ' + wave.toFixed(0) + ' s on air with pauses · FAST: ' + frags.length + ' transmissions, ' + fast.toFixed(0) + ' s · ' + (fast / wave).toFixed(1) + '× faster');
}
console.log('gear tests passed');
