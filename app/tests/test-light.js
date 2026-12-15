// Node test: the screen-to-camera link on synthetic camera pictures, and the fountain code.
// A code is drawn into a 1280×720 "photo" at a random size, place, rotation and tilt, on a dark surrounding with
// some clutter, with grey black and white levels, a brightness slope (glare), blur and noise.
// Usage: node tests/test-light.js <roomnet dir> [trials]
const dir = process.argv[2] || '.', assert = require('assert');
global.RS = require(dir + '/rs.js'); const LIGHT = require(dir + '/light.js');
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const W = 1280, H = 720, G = LIGHT.G;

function matrix(q) {       // unit square → quad, as a 3×3
  const [p0, p1, p2, p3] = q, dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
  const den = dx1 * dy2 - dx2 * dy1, g = (dx3 * dy2 - dx2 * dy3) / den, h = (dx1 * dy3 - dx3 * dy1) / den;
  return [p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x, p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y, g, h, 1];
}
function inverse(m) {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}
function photo(cellsTop, o, cellsBottom) {
  const side = o.side, ang = o.angle, c = Math.cos(ang), s = Math.sin(ang), k = o.tilt;
  const quad = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => { const z = 1 + k * (x * o.tx + y * o.ty); return { x: o.cx + (x * c - y * s) * side / 2 / z, y: o.cy + (x * s + y * c) * side / 2 / z }; });
  const inv = inverse(matrix(quad)), g = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let a = 0;
    for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
      const X = x + dx, Y = y + dy, w = inv[6] * X + inv[7] * Y + inv[8], u = (inv[0] * X + inv[1] * Y + inv[2]) / w, v = (inv[3] * X + inv[4] * Y + inv[5]) / w;
      if (u >= 0 && u < 1 && v >= 0 && v < 1) { const cells = cellsBottom && Y > o.cy ? cellsBottom : cellsTop; a += cells[Math.floor(v * G) * G + Math.floor(u * G)] ? o.white : o.black; }
      else a += o.bg + (o.clutter && ((X >> 6) + (Y >> 6)) % 7 === 0 ? 70 : 0);       // a few lighter patches around
    }
    g[y * W + x] = a / 4;
  }
  for (let pass = 0; pass < o.blur; pass++) { const t = Float32Array.from(g); for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { let a = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) a += t[(y + dy) * W + x + dx]; g[y * W + x] = a / 9; } }
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { const x = i % W, v = g[i] * (1 + o.glare * (x / W - 0.5)) + (rnd() + rnd() + rnd() - 1.5) * 2 * o.noise; data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v; data[i * 4 + 3] = 255; }
  return { width: W, height: H, data };
}
const block = () => { const b = new Uint8Array(LIGHT.BLOCK); for (let i = 0; i < b.length; i++) b[i] = Math.floor(rnd() * 256); return b; };
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
// the whole code stays inside the photo: its turn is limited when it is large
const scene = (side, blur) => {
  let angle, ext; do { angle = rnd() * 2 * Math.PI; ext = side * (Math.abs(Math.cos(angle)) + Math.abs(Math.sin(angle))) * 1.12; } while (ext > H - 16);
  return { side, blur, angle, tilt: 0.12 * rnd(), tx: rnd() - 0.5, ty: rnd() - 0.5, cx: W / 2 + (rnd() - 0.5) * (W - ext - 16), cy: H / 2 + (rnd() - 0.5) * (H - ext - 16),
    white: 190 + rnd() * 60, black: 15 + rnd() * 45, bg: 10 + rnd() * 40, glare: 0.5 * rnd(), noise: 3 + rnd() * 6, clutter: rnd() < 0.5 };
};

const trials = +process.argv[3] || 12; let wrong = 0;
console.log('code side in the photo (px) → cell size · decoded, by blur passes 0 / 1 / 2');
for (const side of [260, 340, 440, 560]) {
  const row = [];
  for (const blur of [0, 1, 2]) {
    let ok = 0;
    for (let t = 0; t < trials; t++) {
      const data = block(), number = Math.floor(rnd() * 5000), cells = LIGHT.encodeCells(0xBEEF, 5000, number, data);
      const r = LIGHT.read(photo(cells, scene(side, blur)));
      if (r.ok) { if (r.msg.session === 0xBEEF && r.msg.number === number && same(r.msg.data, data)) ok++; else wrong++; }
    }
    row.push(ok + '/' + trials);
  }
  console.log('  ' + side + ' px → ' + (side / G).toFixed(1) + ' px/cell · ' + row.join(' · '));
  if (side >= 340) assert(row.slice(0, 2).every(x => +x.split('/')[0] >= trials - 1), 'must decode at ' + side + ' px');
}
// a picture taken while the screen was changing (top half one code, bottom half the next) must not give data
let mixed = 0;
for (let t = 0; t < trials; t++) { const a = LIGHT.encodeCells(1, 100, 3, block()), b = LIGHT.encodeCells(1, 100, 4, block()); const o = scene(440, 1); o.angle = 0; if (LIGHT.read(photo(a, o, b)).ok) mixed++; }
// no code in view; a plain bright square
const blank = LIGHT.read(photo(new Uint8Array(G * G).fill(1), scene(440, 1)));
console.log('half-changed screens decoded: ' + mixed + '/' + trials + ' · plain white square decoded: ' + blank.ok + ' · wrong data: ' + wrong);
assert.equal(wrong, 0); assert.equal(mixed, 0); assert.equal(blank.ok, false);

// ----- fountain code: how many codes a reader needs when some are missed -----
console.log('codes needed to get everything, as a multiple of the number of blocks (median of 20 runs)');
for (const K of [20, 200, 1500]) {
  const bytes = new Uint8Array(K * LIGHT.BLOCK - 4 - 17); for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + K) & 255;
  const row = [];
  for (const loss of [0, 0.2, 0.5]) {
    const runs = [];
    for (let k = 0; k < 20; k++) {
      const tx = new LIGHT.Sender(bytes, k + 1), rx = new LIGHT.Collector(); let shown = 0;
      while (!rx.done && shown < 40 * K) { const n = tx.n++; shown++; if (rnd() < loss) continue; rx.add({ session: tx.session, K: tx.K, number: n, data: tx.payload(n) }); }
      assert(rx.done && same(rx.done, bytes), 'fountain decode K=' + K + ' loss=' + loss);
      runs.push(shown / K);
    }
    row.push('miss ' + loss * 100 + ' %: ×' + runs.sort((a, b) => a - b)[10].toFixed(2));
  }
  console.log('  ' + K + ' blocks (' + (K * LIGHT.BLOCK / 1024).toFixed(0) + ' KB) · ' + row.join(' · '));
}
console.log('light tests passed');
