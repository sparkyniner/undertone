// Node test: the hand-drawn stroke code. Codes are drawn the way a hand would (shaky line, slanted strokes of
// uneven length and spacing), turned into a camera-like picture (angle, tilt, uneven light, blur, noise, paper
// with lines, table edges, shadows) and read back. Counted per scene: right / refused / WRONG. Wrong must be 0.
//   node tests/test-stroke.js "$PWD" [trials]        SCENES=ruled,any picks scenes · DUMP=dir writes failing pictures as .pgm
const assert = require('assert'), dir = process.argv[2] || process.cwd(), TRIALS = +(process.argv[3] || 24);
const S = require(dir + '/stroke.js');
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// ---- codec ----
{ const r = rng(1);
  for (const size of [5, 8]) for (let t = 0; t < 300; t++) {
    const data = Uint8Array.from({ length: size }, () => Math.floor(r() * 256)), cw = S.encode(data), G = cw.length, chk = G - size;
    assert(eq(S.decodeGroups(Array.from(cw)).data, data));
    const one = Array.from(cw); one[Math.floor(r() * G)] ^= 1 + Math.floor(r() * 255); assert(eq(S.decodeGroups(one).data, data), 'one wrong group');
    const er = Array.from(cw), idx = [...Array(G).keys()].sort(() => r() - 0.5).slice(0, chk - 1); for (const i of idx) er[i] = -1; assert(eq(S.decodeGroups(er).data, data), 'unreadable groups');
    const two = Array.from(cw), [a, b] = [...Array(G).keys()].sort(() => r() - 0.5); two[a] ^= 1 + Math.floor(r() * 255); two[b] ^= 1 + Math.floor(r() * 255);
    const d2 = S.decodeGroups(two); assert(size === 8 ? true : d2 === null, 'two wrong groups must be refused'); if (d2) assert(eq(d2.data, data) || size === 8);
    const full = Array.from(cw), ix = [...Array(G).keys()].sort(() => r() - 0.5).slice(0, chk); for (const i of ix) full[i] = -1; assert(S.decodeGroups(full) === null, 'no spare check byte: refuse');
  }
  assert.deepStrictEqual(S.describe(S.fromText('ROOM7')), { text: 'ROOM7' }); assert.strictEqual(S.describe(Uint8Array.of(1, 2, 3, 4, 255)).hex, '01020304ff');
  console.log('codec: ok (one wrong group corrected, two refused, unreadable groups filled in up to one less than the check strokes)');
}

// ---- pictures ----
// o: W,H, fill (share of the long side the code covers), rot, cx,cy (0..1), kx,ky (camera tilt), paper, ink (0..1 darkness),
//    light (gradient strength), blur (passes), noise, pen (stroke width factor), ruled {gap, dark}, squared {gap, dark}, table, shadow, chalk
function render(geo, r, o) {
  const W = o.W || 1280, H = o.H || 720, len = geo.x1 - geo.x0, rot = o.rot || 0, co = Math.cos(rot), si = Math.sin(rot);
  const sc = o.fill * Math.min(W / (Math.abs(co) * len + Math.abs(si) * 84), H / (Math.abs(si) * len + Math.abs(co) * 84)), mid = (geo.x0 + geo.x1) / 2;
  const cx = (o.cx ?? 0.5) * W, cy = (o.cy ?? 0.5) * H, kx = o.kx || 0, ky = o.ky || 0;
  const tf = ([x, y]) => { const px = (x - mid) * sc, py = y * sc, qx = cx + px * co - py * si, qy = cy + px * si + py * co, d = 1 + kx * (qx - W / 2) / W + ky * (qy - H / 2) / H; return [W / 2 + (qx - W / 2) / d, H / 2 + (qy - H / 2) / d]; };
  const ink = new Float32Array(W * H);
  const seg = (a, b, w, v = 1) => { const hw = w / 2, x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - hw - 1)), x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0]) + hw + 1)), y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - hw - 1)), y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1]) + hw + 1));
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1e-9;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { let t = ((x - a[0]) * dx + (y - a[1]) * dy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t; const d = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy), c = Math.min(1, Math.max(0, hw + 0.5 - d)) * v; if (c > ink[y * W + x]) ink[y * W + x] = c; } };
  const far = (p, q, w, v) => seg(tf(p), tf(q), w, v);
  if (o.ruled || o.squared) { const q = o.ruled || o.squared, g = q.gap, off = q.off ?? 0.5; const R = 2000;
    for (let k = -40; k <= 40; k++) { far([-R, (k + off) * g], [R, (k + off) * g], Math.max(1, 0.5 * sc), q.dark); if (o.squared) far([mid + (k + 0.3) * g, -R], [mid + (k + 0.3) * g, R], Math.max(1, 0.5 * sc), q.dark); } }
  for (const extra of o.extra || []) for (let i = 1; i < extra.pts.length; i++) far(extra.pts[i - 1], extra.pts[i], Math.max(1, extra.w * sc), 1);
  for (const ln of geo.lines) { const pts = ln.pts.map(tf), w = Math.max(1, ln.w * sc * (o.pen || 1)); if (pts.length === 2 && Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) < 3) seg(pts[0], pts[1], w); else for (let i = 1; i < pts.length; i++) seg(pts[i - 1], pts[i], w); }
  const paper = o.paper ?? 215, dark = o.ink ?? 0.8, gx = (r() * 2 - 1) * (o.light ?? 0.3), gy = (r() * 2 - 1) * (o.light ?? 0.3);
  let f = new Float32Array(W * H);
  const tb = o.table ? { x0: W * (0.04 + r() * 0.05), x1: W * (0.96 - r() * 0.05), y0: H * (0.05 + r() * 0.06), y1: H * (0.95 - r() * 0.06), v: o.table } : null;
  const sh = o.shadow ? { a: r() * Math.PI, c: (r() - 0.5) * 200, v: o.shadow } : null;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; let v = o.chalk ? 55 + ink[i] * 150 * dark : paper * (1 - ink[i] * dark);
    if (tb && (x < tb.x0 || x > tb.x1 || y < tb.y0 || y > tb.y1)) v = tb.v;
    if (sh && (x - W / 2) * Math.cos(sh.a) + (y - H / 2) * Math.sin(sh.a) > sh.c) v *= sh.v;
    f[i] = v * (1 + gx * (x / W - 0.5) + gy * (y / H - 0.5)); }
  for (let p = 0; p < (o.blur ?? 1); p++) { const g = Float32Array.from(f); for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; g[i] = (f[i] * 4 + (f[i - 1] + f[i + 1] + f[i - W] + f[i + W]) * 2 + f[i - W - 1] + f[i - W + 1] + f[i + W - 1] + f[i + W + 1]) / 16; } f = g; }
  const gray = new Uint8Array(W * H), ns = o.noise ?? 4;
  for (let i = 0; i < f.length; i++) { const n = (r() + r() + r() + r() - 2) * 1.73 * ns; gray[i] = Math.max(0, Math.min(255, Math.round(f[i] + n))); }
  return { width: W, height: H, gray };
}
function dump(img, name) { if (!process.env.DUMP) return; require('fs').writeFileSync(process.env.DUMP + '/' + name + '.pgm', Buffer.concat([Buffer.from(`P5\n${img.width} ${img.height}\n255\n`), Buffer.from(img.gray)])); }

const pick = (r, a, b) => a + r() * (b - a), near = r => (r() < 0.5 ? 0 : Math.PI) + pick(r, -0.35, 0.35);
const base = r => ({ fill: pick(r, 0.72, 0.95), rot: near(r), cx: pick(r, 0.48, 0.52), cy: pick(r, 0.45, 0.55), blur: 1 + (r() < 0.4), noise: pick(r, 2, 6), ink: pick(r, 0.6, 0.9), paper: pick(r, 170, 235) });
const kindSwap = (r) => marks => { const data = marks.filter(m => m.group >= 0), m = data[Math.floor(r() * data.length)]; m.kind = (m.kind + 1 + Math.floor(r() * 3)) % 4; };
const scenes = {
  neat:      { say: 'neat drawing, straight on', hand: 0, o: r => ({ fill: 0.9, rot: 0, blur: 1, noise: 3 }) },
  hand:      { say: 'hand-drawn, within 20° of level or upside down', o: base },
  hand12:    { say: 'hand-drawn, long size (12 groups)', size: 8, o: base },
  careless:  { say: 'careless hand (1.6× the wobble)', hand: 1.6, o: base },
  tilt:      { say: 'camera tilted (far end up to 25% smaller)', o: r => ({ ...base(r), kx: pick(r, -0.28, 0.28), ky: pick(r, -0.28, 0.28) }) },
  small:     { say: 'small in the frame (45–60% of the width)', o: r => ({ ...base(r), fill: pick(r, 0.45, 0.6) }) },
  any:       { say: 'any angle, 8 groups', o: r => ({ ...base(r), rot: r() * 6.283, cx: 0.5, cy: 0.5 }) },
  any12:     { say: 'any angle, 12 groups', size: 8, o: r => ({ ...base(r), rot: r() * 6.283, cx: 0.5, cy: 0.5 }) },
  ruled:     { say: 'ruled paper, grey lines', o: r => ({ ...base(r), ruled: { gap: pick(r, 26, 34), dark: pick(r, 0.15, 0.3), off: r() } }) },
  ruledOn:   { say: 'ruled paper, stem drawn on a ruled line', o: r => ({ ...base(r), ruled: { gap: pick(r, 26, 34), dark: pick(r, 0.15, 0.3), off: 0 } }) },
  squared:   { say: 'squared paper, grey lines', o: r => ({ ...base(r), squared: { gap: pick(r, 18, 24), dark: pick(r, 0.12, 0.25), off: r() } }) },
  table:     { say: 'sheet on a dark table, edges in view', o: r => ({ ...base(r), fill: pick(r, 0.6, 0.8), table: pick(r, 40, 90) }) },
  shadow:    { say: 'sharp shadow across the code', o: r => ({ ...base(r), shadow: pick(r, 0.55, 0.75) }) },
  marker:    { say: 'marker (pen 1.5× as wide)', o: r => ({ ...base(r), pen: 1.5 }) },
  fat:       { say: 'fat marker, strokes nearly touching (2× as wide)', o: r => ({ ...base(r), pen: 2 }) },
  pencil:    { say: 'pencil (faint: 35–45% darker than paper)', o: r => ({ ...base(r), ink: pick(r, 0.35, 0.45) }) },
  chalk:     { say: 'light marks on a dark surface', read: { chalk: true }, o: r => ({ ...base(r), chalk: true }) },
  dots:      { say: 'fat dots in place of short ticks', geo: { dots: true }, o: base },
  wrong1:    { say: 'one mark drawn as the wrong kind', mut: r => kindSwap(r), o: base, expect: 'fixed' },
  missing:   { say: 'one mark left out', mut: r => marks => { const d = marks.filter(m => m.group >= 0); marks.splice(marks.indexOf(d[Math.floor(r() * d.length)]), 1); }, o: base, expect: 'erased' },
  extra:     { say: 'one stray extra mark inside a group', mut: r => marks => { const d = marks.filter(m => m.group >= 0 && m.slot < 3), m = d[Math.floor(r() * d.length)]; marks.splice(marks.indexOf(m) + 1, 0, { x: m.x + 6, kind: Math.floor(r() * 4), group: m.group }); }, o: base, expect: 'erased' },
  wrong2:    { say: 'two groups drawn wrong: must be refused', mut: r => marks => { const g1 = Math.floor(r() * 4), g2 = 4 + Math.floor(r() * 4); for (const g of [g1, g2]) { const d = marks.filter(m => m.group === g), m = d[Math.floor(r() * 4)]; m.kind = (m.kind + 1 + Math.floor(r() * 3)) % 4; } }, o: base, refuse: true },
  random:    { say: 'a line of random marks, not a code: must be refused', notCode: true, o: base, refuse: true },
  blank:     { say: 'nothing drawn: ruled paper, table edge, an underlined word', none: true, o: r => ({ ...base(r), ruled: { gap: 30, dark: 0.25, off: r() }, table: 60, fill: 0.7 }), refuse: true },
};
const want = process.env.SCENES ? process.env.SCENES.split(',') : Object.keys(scenes);
let wrongAll = 0; const table = [];
for (const name of want) {
  const sc = scenes[name], r = rng(1000 + name.length * 77 + name.charCodeAt(0)), size = sc.size || 5; let right = 0, refused = 0, wrong = 0, ms = 0, repaired = 0; const why = {};
  for (let t = 0; t < TRIALS; t++) {
    const data = Uint8Array.from({ length: size }, () => Math.floor(r() * 256));
    let cw = S.encode(data); if (sc.notCode) cw = Uint8Array.from({ length: 8 }, () => Math.floor(r() * 256));
    const hand = sc.hand === 0 ? null : { rand: r, level: sc.hand || 1 };
    let geo = S.geometry(cw, hand, { ...(sc.geo || {}), mutate: sc.mut ? sc.mut(r) : null });
    const o = sc.o(r);
    if (sc.none) { geo = { lines: [], x0: 0, x1: 600 }; o.extra = [{ w: 2.4, pts: [[60, 12], [420, 14]] }, ...[...Array(9).keys()].map(i => ({ w: 2.2, pts: [[80 + i * 34, 8], [86 + i * 34 + pick(r, -6, 6), -20 - r() * 14], [96 + i * 34, 4]] }))]; }
    const img = render(geo, r, o), t0 = Date.now(), res = S.read(img, sc.read || {}); ms += Date.now() - t0;
    if (res.ok && !sc.notCode && !sc.none && eq(res.data, data)) { right++; if (res.fixed.length || res.erased.length) repaired++; }
    else if (res.ok) { wrong++; dump(img, name + '-' + t + '-WRONG'); }
    else { refused++; why[res.reason] = (why[res.reason] || 0) + 1; if (!sc.refuse) dump(img, name + '-' + t); }
  }
  wrongAll += wrong;
  table.push({ name, say: sc.say, right, refused, wrong, ms: Math.round(ms / TRIALS), repaired, refuse: !!sc.refuse, why });
  const top = Object.entries(why).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, v]) => v + '× ' + k).join(' · ');
  console.log(`${name.padEnd(9)} ${sc.say.padEnd(58)} right ${String(right).padStart(2)}/${TRIALS}  refused ${String(refused).padStart(2)}  WRONG ${wrong}  ${Math.round(ms / TRIALS)} ms${repaired ? '  (repaired ' + repaired + ')' : ''}${!sc.refuse && top ? '   ← ' + top : ''}`);
}
assert.strictEqual(wrongAll, 0, 'a picture was read as the wrong data');
if (!process.env.SCENES) {
  const need = { neat: 1, hand: 0.9, hand12: 0.85, tilt: 0.8, ruled: 0.8, table: 0.8, wrong1: 0.8, missing: 0.8 };
  for (const row of table) { if (row.refuse) assert.strictEqual(row.right, 0, row.name); else if (need[row.name]) assert(row.right >= need[row.name] * TRIALS, row.name + ' reads too rarely: ' + row.right + '/' + TRIALS); }
  console.log('stroke tests passed');
}
