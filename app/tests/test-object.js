// Node test: object fingerprints on synthetic pictures. Each object is drawn several times with a different
// size, position, brightness, white balance, noise and background; every picture must rank its own object first.
const assert = require('assert'); const dir = process.argv[2];
global.nacl = require(dir + '/lib/nacl-fast.min.js');
const OBJ = require(dir + '/object.js');
let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const W = 480, H = 640;
// an object = width profile (top→bottom, relative) + colour per height fraction + height/width
const objects = {
  'red cup':       { hw: 1.1, prof: [1, .98, .96, .93, .9, .87, .84, .8], col: t => [200, 40, 35] },
  'blue bottle':   { hw: 3.0, prof: [.35, .35, .5, .9, 1, 1, 1, 1], col: t => t < .12 ? [235, 235, 235] : [40, 70, 190] },
  'green bottle':  { hw: 3.0, prof: [.35, .35, .5, .9, 1, 1, 1, 1], col: t => t < .12 ? [220, 190, 60] : [40, 140, 60] },
  'yellow box':    { hw: 1.4, prof: [1, 1, 1, 1, 1, 1, 1, 1], col: t => [225, 195, 40] },
  'white mug':     { hw: 1.0, prof: [1, 1, 1, 1, 1, 1, .98, .95], col: t => [235, 232, 225], bgs: [1] },          // white on a white wall cannot be cut out: needs contrast
  'black flask':   { hw: 2.4, prof: [.5, .6, 1, 1, 1, 1, 1, 1], col: t => t < .2 ? [150, 150, 155] : [30, 30, 34], bgs: [0, 1] },
  'label bottle':  { hw: 2.6, prof: [.4, .45, .8, 1, 1, 1, 1, 1], col: t => t > .4 && t < .7 ? [230, 225, 215] : [150, 60, 30] },
  'orange can':    { hw: 1.8, prof: [.95, 1, 1, 1, 1, 1, 1, .95], col: t => [235, 120, 25] },
};
const backgrounds = [
  { wall: [205, 200, 190], table: [120, 85, 55], edge: .62 },     // light wall, wooden table
  { wall: [90, 100, 110], table: [95, 105, 115], edge: .5 },      // grey everywhere
  { wall: [225, 225, 220], table: [70, 75, 80], edge: .7 },       // white wall, dark desk
];
function render(o, v) {
  const d = new Uint8ClampedArray(W * H * 4), bg = backgrounds[v.bg];
  const objH = v.size * H, objW = objH / o.hw, cx = W * v.cx, top = H * v.cy - objH / 2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let c = y / H < bg.edge ? bg.wall : bg.table; const shade = 1 - 0.12 * (x / W);   // light falls off to the right
    let rgb = c.map(u => u * shade);
    const t = (y - top) / objH;
    if (t >= 0 && t < 1) { const p = t * 7, i = Math.floor(p), f = p - i, wrel = o.prof[i] * (1 - f) + o.prof[Math.min(7, i + 1)] * f;
      const dx = (x - cx) / (objW / 2 * wrel);
      if (Math.abs(dx) <= 1) rgb = o.col(t).map(u => u * (0.78 + 0.22 * Math.sqrt(1 - dx * dx)));   // rounded body: darker at the sides
    }
    const i = (y * W + x) * 4;
    for (let k = 0; k < 3; k++) d[i + k] = rgb[k] * v.gain * v.wb[k] + (rnd() - 0.5) * 2 * v.noise;
    d[i + 3] = 255;
  }
  return { width: W, height: H, data: d };
}
const variant = o => ({ bg: (o.bgs || [0, 1, 2])[Math.floor(rnd() * (o.bgs || [0, 1, 2]).length)], size: Math.min(0.3 + rnd() * 0.3, 0.7 * W * o.hw / H), cx: 0.42 + rnd() * 0.16, cy: 0.45 + rnd() * 0.1,
  gain: 0.75 + rnd() * 0.4, wb: [0.94 + rnd() * 0.12, 1, 0.94 + rnd() * 0.12], noise: 4 + rnd() * 10 });

const names = Object.keys(objects), ref = {};
for (const n of names) { const r = OBJ.read(render(objects[n], { bg: (objects[n].bgs || [0])[0], size: 0.45, cx: 0.5, cy: 0.5, gain: 1, wb: [1, 1, 1], noise: 6 })); assert(r.ok, n + ': ' + r.reason); ref[n] = r.fp; }
let right = 0, total = 0, misses = 0, minSame = 1, maxOther = 0, confident = 0, falseAccept = 0;
for (const n of names) for (let k = 0; k < 12; k++) {
  const r = OBJ.read(render(objects[n], variant(objects[n]))); total++;
  if (!r.ok) { misses++; continue; }
  const sims = names.map(m => [m, OBJ.similarity(r.fp, ref[m])]).sort((a, b) => b[1] - a[1]);
  const same = sims.find(s => s[0] === n)[1], other = sims.find(s => s[0] !== n)[1];
  if (sims[0][0] === n) right++; else console.log('  wrong:', n, '→', sims[0][0], same.toFixed(2), 'vs', other.toFixed(2));
  minSame = Math.min(minSame, same); maxOther = Math.max(maxOther, other);
  if (same >= OBJ.MATCH) confident++; if (other >= OBJ.MATCH) falseAccept++;
}
console.log('ranked first:', right + '/' + total, '· not segmented:', misses, '· lowest same-object similarity', minSame.toFixed(2), '· highest other-object similarity', maxOther.toFixed(2));
console.log('above MATCH (' + OBJ.MATCH + '): own object ' + confident + '/' + total + ', a different object ' + falseAccept + '/' + total);
(async () => {
// empty scene and cut-off object are refused
assert(!OBJ.read(render({ hw: 1, prof: [0, 0, 0, 0, 0, 0, 0, 0], col: t => [0, 0, 0] }, { bg: 0, size: 0.4, cx: .5, cy: .5, gain: 1, wb: [1, 1, 1], noise: 6 })).ok, 'empty scene must give no object');
assert(!OBJ.read(render(objects['blue bottle'], { bg: 0, size: 0.5, cx: .5, cy: .82, gain: 1, wb: [1, 1, 1], noise: 6 })).ok, 'object cut off by the frame must be refused');
// entry codec
const nb = OBJ.noteBody(ref['red cup'], 'key is under the mat'), pn = OBJ.parseNote(nb); assert.equal(pn.text, 'key is under the mat'); assert.deepEqual([...pn.fp], [...ref['red cup']]);
const vb = OBJ.viewBody(ref['red cup'], Uint8Array.of(1, 2, 3, 4), 513), pv = OBJ.parseView(vb); assert.equal(pv.seq, 513); assert.deepEqual([...pv.short], [1, 2, 3, 4]);
OBJ.pairCost.rounds = 20000;   // the real setting takes about a second per attempt; the test only checks the logic
// two-object notes: nothing readable is stored; the right two objects open it in either order; others do not
const kvOf = (n, v) => OBJ.read(render(objects[n], v || { bg: (objects[n].bgs || [0])[0], size: 0.45, cx: 0.5, cy: 0.5, gain: 1, wb: [1, 1, 1], noise: 6 })).kv;
const pb = await OBJ.pairBody([kvOf('red cup')], [kvOf('blue bottle')], 'meet at the old well'), pn2 = OBJ.parseNote(pb);
assert(pn2.pair && pn2.text === undefined && pn2.fp === undefined); assert(!Buffer.from(pb).includes(Buffer.from('old well')), 'text must not be stored readable');
assert.equal(await OBJ.openPair(pn2, [kvOf('blue bottle')], [kvOf('red cup')]), 'meet at the old well');
let opened = 0, tried = 0, wrongOpen = 0, wrongTried = 0; const t0 = Date.now();
for (const [a, b] of [['red cup', 'blue bottle'], ['green bottle', 'yellow box'], ['white mug', 'black flask'], ['label bottle', 'orange can'], ['red cup', 'orange can'], ['blue bottle', 'green bottle']]) {
  const note = OBJ.parseNote(await OBJ.pairBody([kvOf(a)], [kvOf(b)], 'x'));
  for (let k = 0; k < 6; k++) { tried++; const va = [0, 1, 2].map(() => kvOf(a, variant(objects[a]))), vb = [0, 1, 2].map(() => kvOf(b, variant(objects[b])));   // a reader: 3 views of each
    if (await OBJ.openPair(note, k & 1 ? vb : va, k & 1 ? va : vb) === 'x') opened++; }
  for (const x of names) for (const y of names) { if (x >= y || (x === a && y === b) || (x === b && y === a)) continue; wrongTried++; if (await OBJ.openPair(note, [kvOf(x)], [kvOf(y)]) !== null) wrongOpen++; }
}
console.log('two-object notes: the right two objects opened ' + opened + '/' + tried + ' · other pairs opened ' + wrongOpen + '/' + wrongTried + ' · ' + ((Date.now() - t0) / 1000).toFixed(0) + ' s');
assert(opened >= tried - 2, 'the right pair must open almost always'); assert.equal(wrongOpen, 0);
assert.equal(right, total - misses, 'every picture must rank its own object first'); assert.equal(misses, 0); assert.equal(falseAccept, 0);
console.log('object tests passed');
})().catch(e => { console.error(e); process.exit(1); });
