// light.js — the fast link: one screen shows a quick series of black-and-white codes, another device's camera
// reads them. No radio, no pairing, one direction at a time; any number of cameras can read the same screen.
// About 150 bytes of data per code, 8–12 codes a second: roughly a hundred times the sound link.
//
// One code: a square of G×G cells. The outer BORDER cells on every side are white, so on a dark page the code is
// one bright square: that is what the reader looks for. Inside, D×D cells; three corners of it carry a white 3×3
// mark and the top-left a black one (which way is up); the rest are data bits, row by row, 1 = white.
// The bytes of a code are one Reed-Solomon codeword (PARITY check bytes), XORed with a fixed noise pattern so
// that black and white stay balanced whatever the data is.
//   codeword = [session 2][blocks K 2][number 3][crc16 2][data BLOCK] + PARITY
// Number < K: the code carries block "number" as it is. Number ≥ K: the XOR of several blocks, chosen by a
// random generator seeded with the number (a fountain code): a reader that missed some codes does not have to
// wait for exactly those to come round again, almost any further code helps.
const LIGHT = (() => {
  const RSC = typeof RS !== 'undefined' ? RS : require('./rs.js');
  const G = 44, BORDER = 2, D = G - 2 * BORDER, MARK = 3;
  const NBYTES = Math.floor((D * D - 4 * MARK * MARK) / 8);       // 195
  const PARITY = 36, HEAD = 9, BLOCK = NBYTES - PARITY - HEAD;     // 150 data bytes per code

  // ---------- small helpers ----------
  const crc16 = (b, n = b.length) => { let c = 0xFFFF; for (let i = 0; i < n; i++) { c ^= b[i] << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF; } return c; };
  const rng = seed => { let s = (seed ^ 0x9E3779B9) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
  const NOISE = (() => { const r = rng(0xC0DE), a = new Uint8Array(NBYTES); for (let i = 0; i < NBYTES; i++) a[i] = Math.floor(r() * 256); return a; })();
  // data cells in reading order (row by row, skipping the corner marks)
  const inMark = (r, c) => (r < MARK || r >= D - MARK) && (c < MARK || c >= D - MARK);
  const CELLS = (() => { const a = []; for (let r = 0; r < D; r++) for (let c = 0; c < D; c++) if (!inMark(r, c)) a.push(r * D + c); return a; })();

  // ---------- writing a code ----------
  // 150-byte block + header → G×G cells (1 = white)
  function encodeCells(session, K, number, data) {
    const msg = new Uint8Array(HEAD + BLOCK);
    msg[0] = session >> 8; msg[1] = session & 255; msg[2] = K >> 8; msg[3] = K & 255; msg[4] = (number >> 16) & 255; msg[5] = (number >> 8) & 255; msg[6] = number & 255;
    msg.set(data.subarray(0, BLOCK), HEAD);
    const c = crc16(msg.subarray(HEAD)) ^ crc16(msg.subarray(0, 7)); msg[7] = c >> 8; msg[8] = c & 255;
    const cw = RSC.encode(msg, PARITY), cells = new Uint8Array(G * G).fill(1);
    const set = (r, c, v) => { cells[(r + BORDER) * G + c + BORDER] = v; };
    for (let r = 0; r < MARK; r++) for (let c2 = 0; c2 < MARK; c2++) set(r, c2, 0);            // top-left mark black; the other three stay white
    for (let i = 0; i < NBYTES * 8; i++) set((CELLS[i] / D) | 0, CELLS[i] % D, ((cw[i >> 3] ^ NOISE[i >> 3]) >> (7 - (i & 7))) & 1);
    for (let i = NBYTES * 8; i < CELLS.length; i++) set((CELLS[i] / D) | 0, CELLS[i] % D, i & 1);
    return cells;
  }
  function draw(ctx, cells, x0, y0, px) {
    ctx.fillStyle = '#fff'; ctx.fillRect(x0, y0, G * px, G * px); ctx.fillStyle = '#000';
    for (let r = 0; r < G; r++) for (let c = 0; c < G; c++) if (!cells[r * G + c]) ctx.fillRect(x0 + c * px, y0 + r * px, px, px);
  }

  // ---------- fountain code ----------
  // which blocks a code with this number combines (number ≥ K)
  function degreeTable(K) {
    // robust soliton distribution, c = 0.05, delta = 0.5
    const R = Math.max(1, 0.05 * Math.log(K / 0.5) * Math.sqrt(K)), spike = Math.max(1, Math.min(K, Math.round(K / R))), p = new Float64Array(K + 1); let sum = 0;
    for (let d = 1; d <= K; d++) { p[d] = (d === 1 ? 1 / K : 1 / (d * (d - 1))) + (d < spike ? R / (d * K) : d === spike ? R * Math.log(R / 0.5) / K : 0); if (p[d] < 0) p[d] = 0; sum += p[d]; }
    const cdf = new Float64Array(K + 1); let acc = 0; for (let d = 1; d <= K; d++) { acc += p[d] / sum; cdf[d] = acc; }
    return cdf;
  }
  const tables = new Map();
  function blocksOf(session, K, number) {
    if (number < K) return [number];
    if (!tables.has(K)) tables.set(K, degreeTable(K));
    const cdf = tables.get(K), r = rng(((session << 16) ^ (number * 2654435761)) >>> 0), u = r();
    let d = 1; while (d < K && cdf[d] < u) d++;
    const set = new Set(); while (set.size < d) set.add(Math.floor(r() * K));
    return [...set];
  }
  // Sender: bytes → an endless series of codes. First every block once, then combinations.
  class Sender {
    constructor(bytes, session = Math.floor(Math.random() * 65536)) {
      const framed = new Uint8Array(4 + bytes.length); framed[0] = bytes.length >>> 24; framed[1] = (bytes.length >> 16) & 255; framed[2] = (bytes.length >> 8) & 255; framed[3] = bytes.length & 255; framed.set(bytes, 4);
      this.K = Math.max(1, Math.ceil(framed.length / BLOCK)); this.session = session; this.n = 0;
      if (this.K > 65535) throw new Error('too much for one transfer');
      this.blocks = []; for (let i = 0; i < this.K; i++) { const b = new Uint8Array(BLOCK); b.set(framed.subarray(i * BLOCK, (i + 1) * BLOCK)); this.blocks.push(b); }
    }
    payload(number) { const out = new Uint8Array(BLOCK); for (const i of blocksOf(this.session, this.K, number)) { const b = this.blocks[i]; for (let j = 0; j < BLOCK; j++) out[j] ^= b[j]; } return out; }
    // every third code after the first pass repeats a plain block, the rest are combinations
    next() { const number = this.n++; if (number >= 0xFFFFFF) this.n = this.K; return { number, cells: encodeCells(this.session, this.K, number, this.payload(number)) }; }
  }
  // Reader side: collects codes of one session until every block is known
  class Collector {
    constructor() { this.session = null; this.K = 0; this.known = []; this.have = 0; this.waiting = []; this.seen = new Set(); this.done = null; }
    // msg = decoded code { session, K, number, data }. Returns true if it was new.
    add(m) {
      if (this.session !== m.session || this.K !== m.K) { if (this.done) return false; this.session = m.session; this.K = m.K; this.known = new Array(m.K).fill(null); this.have = 0; this.waiting = []; this.seen = new Set(); }
      if (this.done || this.seen.has(m.number)) return false;
      this.seen.add(m.number);
      const idx = new Set(blocksOf(m.session, m.K, m.number)), data = m.data.slice();
      for (const i of [...idx]) if (this.known[i]) { const b = this.known[i]; for (let j = 0; j < BLOCK; j++) data[j] ^= b[j]; idx.delete(i); }
      if (!idx.size) return true;
      const queue = [{ idx, data }];
      while (queue.length) {
        const p = queue.pop();
        if (p.idx.size > 1) { this.waiting.push(p); continue; }
        if (!p.idx.size) continue;
        const i = [...p.idx][0]; if (this.known[i]) continue;
        this.known[i] = p.data; this.have++;
        for (let w = this.waiting.length - 1; w >= 0; w--) { const q = this.waiting[w]; if (!q.idx.has(i)) continue;
          for (let j = 0; j < BLOCK; j++) q.data[j] ^= p.data[j]; q.idx.delete(i);
          if (q.idx.size <= 1) { this.waiting.splice(w, 1); queue.push(q); } }
      }
      if (this.have === this.K) {
        const all = new Uint8Array(this.K * BLOCK); this.known.forEach((b, i) => all.set(b, i * BLOCK));
        const len = ((all[0] << 24) | (all[1] << 16) | (all[2] << 8) | all[3]) >>> 0;
        this.done = len <= all.length - 4 ? all.slice(4, 4 + len) : new Uint8Array();
      }
      return true;
    }
    get progress() { return this.K ? this.have / this.K : 0; }
  }

  // ---------- reading a code from a picture ----------
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  function hull(pts) {
    pts = pts.slice().sort((p, q) => p.x - q.x || p.y - q.y); if (pts.length < 3) return pts;
    const lo = [], up = [];
    for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    lo.pop(); up.pop(); return lo.concat(up);
  }
  const area = poly => { let s = 0; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a.x * b.y - b.x * a.y; } return Math.abs(s) / 2; };
  function maxQuad(hl) {
    if (hl.length > 72) { const t = []; for (let i = 0; i < 72; i++) t.push(hl[Math.floor(i * hl.length / 72)]); hl = t; }
    const n = hl.length; let best = null, bestA = 0;
    for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
      const a = hl[i], b = hl[j]; let h1 = 0, k1 = -1, h2 = 0, k2 = -1;
      for (let k = i + 1; k < j; k++) { const h = Math.abs(cross(a, b, hl[k])); if (h > h1) { h1 = h; k1 = k; } }
      for (let k = j + 1; k < n + i; k++) { const h = Math.abs(cross(a, b, hl[k % n])); if (h > h2) { h2 = h; k2 = k % n; } }
      if (k1 >= 0 && k2 >= 0 && h1 + h2 > bestA) { bestA = h1 + h2; best = [a, hl[k1], b, hl[k2]]; }
    }
    if (!best) return null;
    let sgn = 0; for (let i = 0; i < 4; i++) { const a = best[i], b = best[(i + 1) % 4]; sgn += a.x * b.y - b.x * a.y; }
    if (sgn < 0) best.reverse();
    return best;
  }
  function fitLine(pts) {
    const n = pts.length; let mx = 0, my = 0; for (const p of pts) { mx += p.x; my += p.y; } mx /= n; my /= n;
    let sxx = 0, syy = 0, sxy = 0; for (const p of pts) { sxx += (p.x - mx) ** 2; syy += (p.y - my) ** 2; sxy += (p.x - mx) * (p.y - my); }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    return { p: { x: mx, y: my }, d: { x: Math.cos(ang), y: Math.sin(ang) } };
  }
  function robustLine(pts) {
    let l = null;
    for (let pass = 0; pass < 3 && pts.length >= 5; pass++) {
      l = fitLine(pts);
      const res = pts.map(p => Math.abs((p.x - l.p.x) * l.d.y - (p.y - l.p.y) * l.d.x)), cut = Math.max(0.7, 2.5 * res.slice().sort((x, y) => x - y)[res.length >> 1]);
      const kept = pts.filter((p, i) => res[i] <= cut); if (kept.length === pts.length) break; pts = kept;
    }
    return l;
  }
  function intersect(l1, l2) {
    const den = l1.d.x * l2.d.y - l1.d.y * l2.d.x; if (Math.abs(den) < 1e-9) return null;
    const t = ((l2.p.x - l1.p.x) * l2.d.y - (l2.p.y - l1.p.y) * l2.d.x) / den;
    return { x: l1.p.x + t * l1.d.x, y: l1.p.y + t * l1.d.y };
  }
  function homography(p) {   // unit square (0,0),(1,0),(1,1),(0,1) → quad
    const [p0, p1, p2, p3] = p;
    const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
    const den = dx1 * dy2 - dx2 * dy1, g = (dx3 * dy2 - dx2 * dy3) / den, h = (dx1 * dy3 - dx3 * dy1) / den;
    const a = p1.x - p0.x + g * p1.x, b = p3.x - p0.x + h * p3.x, c = p0.x, d = p1.y - p0.y + g * p1.y, e = p3.y - p0.y + h * p3.y, f = p0.y;
    return (u, v) => { const w = g * u + h * v + 1; return { x: (a * u + b * v + c) / w, y: (d * u + e * v + f) / w }; };
  }

  // candidate squares in a picture: bright, four-sided, not cut off by the picture's edge. Largest first.
  function findSquares(gf, W, H) {
    const s = Math.max(1, Math.round(W / 320)), w = Math.floor(W / s), h = Math.floor(H / s), g = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0; for (let dy = 0; dy < s; dy++) { const o = (y * s + dy) * W + x * s; for (let dx = 0; dx < s; dx++) a += gf[o + dx]; } g[y * w + x] = a / (s * s); }
    const hist = new Uint32Array(256); for (const v of g) hist[v]++;
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = g.length - wB; if (!wF) break; sumB += t * hist[t]; const v = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2; if (v > best) { best = v; thr = t; } }
    // If nothing four-sided shows up, look again with a higher threshold: lighter things touching the screen
    // (a hand, a bezel, a table edge) then fall away from it.
    let p97 = 255, acc = 0; while (p97 > 0 && (acc += hist[p97]) < 0.03 * g.length) p97--;
    for (const t of [thr, (thr + p97) / 2, (thr + 3 * p97) / 4]) { const found = squaresAt(g, w, h, s, t); if (found.length) return found; }
    return [];
  }
  function squaresAt(g, w, h, s, thr) {
    // bright regions; remember which dark pixels belong to the surroundings (reached from the picture's edge)
    const N = w * h, outside = new Uint8Array(N), q = new Int32Array(N); let qn = 0;
    const seed = i => { if (g[i] <= thr && !outside[i]) { outside[i] = 1; q[qn++] = i; } };
    for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); } for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (qn) { const i = q[--qn], x = i % w; if (x > 0) seed(i - 1); if (x < w - 1) seed(i + 1); if (i >= w) seed(i - w); if (i < N - w) seed(i + w); }
    const label = new Uint8Array(N), stack = new Int32Array(N), out = [];
    for (let st = 0; st < N; st++) {
      if (g[st] <= thr || label[st]) continue;
      let sp = 0, n = 0, frame = 0; const edge = []; stack[sp++] = st; label[st] = 1;
      while (sp) {
        const i = stack[--sp], x = i % w, y = (i / w) | 0; n++; let onEdge = false;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) { frame++; onEdge = true; }
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) { if (j < 0 || j >= N) continue; if (g[j] <= thr) { if (outside[j]) onEdge = true; } else if (!label[j]) { label[j] = 1; stack[sp++] = j; } }
        if (onEdge) edge.push({ x, y });
      }
      if (n < 0.02 * N || frame > 4) continue;
      const hl = hull(edge), quad = hl.length >= 4 ? maxQuad(hl) : null; if (!quad) continue;
      const qa = area(quad); if (qa < 0.85 * area(hl)) continue;                       // not four-sided
      const len = quad.map((p, i) => Math.hypot(quad[(i + 1) % 4].x - p.x, quad[(i + 1) % 4].y - p.y));
      if (Math.max(...len) > 2.2 * Math.min(...len)) continue;                           // far from square
      out.push({ quad: quad.map(p => ({ x: (p.x + 0.5) * s, y: (p.y + 0.5) * s })), size: qa * s * s, s });
    }
    return out.sort((a, b) => b.size - a.size);
  }
  // exact sides at full resolution: walk along each side and find where bright turns dark
  function refine(gf, W, H, quad, s) {
    const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4, cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4;
    const at = (x, y) => { x = Math.round(x); y = Math.round(y); return x < 0 || y < 0 || x >= W || y >= H ? 0 : gf[y * W + x]; };
    const reach = Math.ceil(1.5 * s) + 3;
    const lines = quad.map((a, k) => {
      const b = quad[(k + 1) % 4], L = Math.hypot(b.x - a.x, b.y - a.y); let nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L;
      if ((cx - a.x) * nx + (cy - a.y) * ny > 0) { nx = -nx; ny = -ny; }             // normal points outward
      const pts = [];
      for (let i = 0; i < 28; i++) {
        const t = 0.06 + 0.88 * i / 27, px = a.x + t * (b.x - a.x), py = a.y + t * (b.y - a.y);
        let bestD = 0, bestG = 0;
        for (let d = -reach; d <= reach; d++) { const gr = at(px + (d - 1) * nx, py + (d - 1) * ny) - at(px + (d + 1) * nx, py + (d + 1) * ny); if (gr > bestG) { bestG = gr; bestD = d; } }
        if (bestG < 24) continue;
        const g0 = at(px + (bestD - 2) * nx, py + (bestD - 2) * ny) - at(px + bestD * nx, py + bestD * ny), g2 = at(px + bestD * nx, py + bestD * ny) - at(px + (bestD + 2) * nx, py + (bestD + 2) * ny);
        const den = g0 - 2 * bestG + g2, sub = den < -1e-6 ? Math.max(-1, Math.min(1, 0.5 * (g0 - g2) / den)) : 0;
        pts.push({ x: px + (bestD + sub) * nx, y: py + (bestD + sub) * ny });
      }
      return pts.length >= 8 ? robustLine(pts) : null;
    });
    return quad.map((c, k) => { const l1 = lines[(k + 3) % 4], l2 = lines[k], p = l1 && l2 ? intersect(l1, l2) : null; return p && Math.hypot(p.x - c.x, p.y - c.y) < 4 * s + 8 ? p : c; });
  }
  // read the cells of one square and try to decode. Returns the message or null.
  function readSquare(gf, W, H, quad) {
    const map = homography(quad), v = new Float32Array(D * D);
    const at = (x, y) => { x = Math.round(x); y = Math.round(y); return x < 0 || y < 0 || x >= W || y >= H ? 0 : gf[y * W + x]; };
    for (let r = 0; r < D; r++) for (let c = 0; c < D; c++) {
      const u = (c + BORDER + 0.5) / G, w = (r + BORDER + 0.5) / G, o = 0.22 / G; let a = 0;
      for (const [du, dv] of [[0, 0], [-o, -o], [o, -o], [-o, o], [o, o]]) { const p = map(u + du, w + dv); a += at(p.x, p.y); }
      v[r * D + c] = a / 5;
    }
    // black/white threshold: the middle between dark and bright cells, adjusted to the brightness around each cell
    const sorted = Float32Array.from(v).sort(), lo = sorted[Math.floor(0.08 * v.length)], hi = sorted[Math.floor(0.92 * v.length)], mid = (lo + hi) / 2, range = hi - lo;
    if (range < 30) return null;
    const integ = new Float64Array((D + 1) * (D + 1));
    for (let r = 0; r < D; r++) { let row = 0; for (let c = 0; c < D; c++) { row += v[r * D + c]; integ[(r + 1) * (D + 1) + c + 1] = integ[r * (D + 1) + c + 1] + row; } }
    const conf = new Float32Array(D * D), R = 5;
    for (let r = 0; r < D; r++) for (let c = 0; c < D; c++) {
      const r0 = Math.max(0, r - R), r1 = Math.min(D, r + R + 1), c0 = Math.max(0, c - R), c1 = Math.min(D, c + R + 1);
      const local = (integ[r1 * (D + 1) + c1] - integ[r0 * (D + 1) + c1] - integ[r1 * (D + 1) + c0] + integ[r0 * (D + 1) + c0]) / ((r1 - r0) * (c1 - c0));
      conf[r * D + c] = v[r * D + c] - Math.max(mid - 0.2 * range, Math.min(mid + 0.2 * range, 0.5 * local + 0.5 * mid));
    }
    // which way is up: the corner with the black mark. Then the same reading order as the writer; also mirrored.
    const corner = (rr, cc) => { let a = 0; for (let r = 0; r < MARK; r++) for (let c = 0; c < MARK; c++) a += conf[(rr ? D - 1 - r : r) * D + (cc ? D - 1 - c : c)]; return a; };
    const cs = [corner(0, 0), corner(0, 1), corner(1, 1), corner(1, 0)]; let rot = 0; for (let i = 1; i < 4; i++) if (cs[i] < cs[rot]) rot = i;
    if (cs[rot] > 0 || cs.filter(x => x > 0).length < 3) return null;
    for (const mirror of [false, true]) {
      const pos = (r, c) => { if (mirror) { const t = r; r = c; c = t; } for (let k = 0; k < rot; k++) { const t = r; r = c; c = D - 1 - t; } return r * D + c; };
      const cw = new Uint8Array(NBYTES), weak = new Float32Array(NBYTES).fill(1e9);
      for (let i = 0; i < NBYTES * 8; i++) { const x = conf[pos((CELLS[i] / D) | 0, CELLS[i] % D)]; if (x > 0) cw[i >> 3] |= 1 << (7 - (i & 7)); if (Math.abs(x) < weak[i >> 3]) weak[i >> 3] = Math.abs(x); }
      for (let i = 0; i < NBYTES; i++) cw[i] ^= NOISE[i];
      const order = Array.from(weak.keys()).sort((a, b) => weak[a] - weak[b]);
      for (const ne of [0, 12, 24, 34]) {
        const msg = RSC.decode(cw, PARITY, order.slice(0, ne)); if (!msg) continue;
        const c = crc16(msg.subarray(HEAD)) ^ crc16(msg.subarray(0, 7));
        if (((msg[7] << 8) | msg[8]) !== c) continue;
        const K = (msg[2] << 8) | msg[3]; if (!K) continue;
        return { session: (msg[0] << 8) | msg[1], K, number: (msg[4] << 16) | (msg[5] << 8) | msg[6], data: msg.slice(HEAD) };
      }
    }
    return null;
  }
  // img: ImageData. Returns { ok, msg, quad } — quad is given whenever a square was seen, decoded or not.
  function read(img) {
    const W = img.width, H = img.height, d = img.data, gf = new Uint8Array(W * H);
    for (let i = 0, j = 0; i < gf.length; i++, j += 4) gf[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    const squares = findSquares(gf, W, H); let quad = null;
    for (const sq of squares.slice(0, 2)) {
      const q = refine(gf, W, H, sq.quad, sq.s); quad = quad || q;
      const msg = readSquare(gf, W, H, q) || readSquare(gf, W, H, sq.quad);
      if (msg) return { ok: true, msg, quad: q };
    }
    return { ok: false, quad };
  }

  return { G, BLOCK, encodeCells, draw, Sender, Collector, read, blocksOf };
})();
if (typeof module !== 'undefined') module.exports = LIGHT;
