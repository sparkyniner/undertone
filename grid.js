// grid.js — pure vision + codec for the "rectangle grid" memory. No DOM, no ML.
// Finds the largest plain rectangle (paper, tile, tray, book…) in an RGBA image, undoes the perspective,
// splits it into ROWS×COLS cells and reports which cells contain anything.
// The cell pattern stores a pointer. Cell (0,0) must be occupied and the opposite corner empty: that fixes
// the orientation (a rectangle looks the same rotated 180°). The other 22 cells are data.

const GRID = (() => {
  const ROWS = 4, COLS = 6, DATA_CELLS = ROWS * COLS - 2;

  // ---------- small geometry ----------
  // Heckbert: unit square (0,0),(1,0),(1,1),(0,1) → quad p0..p3
  function homography(p) {
    const [p0, p1, p2, p3] = p;
    const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x;
    const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
    let a, b, c, d, e, f, g, h;
    if (Math.abs(dx3) < 1e-9 && Math.abs(dy3) < 1e-9) { a = p1.x - p0.x; b = p2.x - p1.x; c = p0.x; d = p1.y - p0.y; e = p2.y - p1.y; f = p0.y; g = 0; h = 0; }
    else {
      const den = dx1 * dy2 - dx2 * dy1;
      g = (dx3 * dy2 - dx2 * dy3) / den; h = (dx1 * dy3 - dx3 * dy1) / den;
      a = p1.x - p0.x + g * p1.x; b = p3.x - p0.x + h * p3.x; c = p0.x;
      d = p1.y - p0.y + g * p1.y; e = p3.y - p0.y + h * p3.y; f = p0.y;
    }
    return (u, v) => { const w = g * u + h * v + 1; return { x: (a * u + b * v + c) / w, y: (d * u + e * v + f) / w }; };
  }
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  function hull(pts) {   // monotone chain
    pts = pts.slice().sort((p, q) => p.x - q.x || p.y - q.y);
    if (pts.length < 3) return pts;
    const lo = [], up = [];
    for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    lo.pop(); up.pop(); return lo.concat(up);
  }
  const polyArea = poly => { let s = 0; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a.x * b.y - b.x * a.y; } return Math.abs(s) / 2; };
  function fitLine(pts) {   // total least squares → {p, d}
    const n = pts.length; let mx = 0, my = 0; for (const p of pts) { mx += p.x; my += p.y; } mx /= n; my /= n;
    let sxx = 0, syy = 0, sxy = 0; for (const p of pts) { sxx += (p.x - mx) ** 2; syy += (p.y - my) ** 2; sxy += (p.x - mx) * (p.y - my); }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    return { p: { x: mx, y: my }, d: { x: Math.cos(ang), y: Math.sin(ang) } };
  }
  function intersect(l1, l2) {
    const den = l1.d.x * l2.d.y - l1.d.y * l2.d.x; if (Math.abs(den) < 1e-9) return null;
    const t = ((l2.p.x - l1.p.x) * l2.d.y - (l2.p.y - l1.p.y) * l2.d.x) / den;
    return { x: l1.p.x + t * l1.d.x, y: l1.p.y + t * l1.d.y };
  }
  const distToSeg = (p, a, b) => { const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1; let t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2; t = Math.max(0, Math.min(1, t)); return Math.hypot(p.x - (a.x + t * (b.x - a.x)), p.y - (a.y + t * (b.y - a.y))); };

  // The four hull vertices that span the largest quadrilateral, clockwise on screen, starting nearest the
  // top-left. Unlike "extreme points along the image diagonals" this does not care how the sheet is turned.
  function maxQuad(hl) {
    if (hl.length > 96) { const t = []; for (let i = 0; i < 96; i++) t.push(hl[Math.floor(i * hl.length / 96)]); hl = t; }
    const n = hl.length; let best = null, bestA = 0;
    for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {     // i–j is a diagonal; take the farthest vertex on each side
      const a = hl[i], b = hl[j]; let h1 = 0, k1 = -1, h2 = 0, k2 = -1;
      for (let k = i + 1; k < j; k++) { const h = Math.abs(cross(a, b, hl[k])); if (h > h1) { h1 = h; k1 = k; } }
      for (let k = j + 1; k < n + i; k++) { const h = Math.abs(cross(a, b, hl[k % n])); if (h > h2) { h2 = h; k2 = k % n; } }
      if (k1 >= 0 && k2 >= 0 && h1 + h2 > bestA) { bestA = h1 + h2; best = [a, hl[k1], b, hl[k2]]; }
    }
    if (!best) return null;
    let sgn = 0; for (let i = 0; i < 4; i++) { const a = best[i], b = best[(i + 1) % 4]; sgn += a.x * b.y - b.x * a.y; }
    if (sgn < 0) best.reverse();
    let s = 0; for (let i = 1; i < 4; i++) if (best[i].x + best[i].y < best[s].x + best[s].y) s = i;
    return [0, 1, 2, 3].map(i => best[(s + i) % 4]);
  }

  // ---------- rectangle finding ----------
  function gray(img, scale) {
    const W = Math.floor(img.width / scale), H = Math.floor(img.height / scale), g = new Uint8Array(W * H), d = img.data, sw = img.width;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = ((y * scale) * sw + x * scale) * 4; g[y * W + x] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8; }
    return { W, H, g };
  }
  function otsu(g) {
    const h = new Uint32Array(256); for (const v of g) h[v]++;
    const n = g.length; let sum = 0; for (let i = 0; i < 256; i++) sum += i * h[i];
    let sumB = 0, wB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) { wB += h[t]; if (!wB) continue; const wF = n - wB; if (!wF) break; sumB += t * h[t]; const mB = sumB / wB, mF = (sum - sumB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; thr = t; } }
    return thr;
  }
  // connected components of mask with at least minArea pixels: [{area, boundary, frame}]
  // frame = how many of its pixels lie on the image frame (the table/floor does, a sheet in view does not)
  // boundary = only the outer outline: pixels next to the surroundings, not next to holes (objects on the sheet)
  function blobs(mask, W, H, minArea) {
    const outside = new Uint8Array(W * H), q = new Int32Array(W * H); let qn = 0;
    const seed = i => { if (!mask[i] && !outside[i]) { outside[i] = 1; q[qn++] = i; } };
    for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); }
    for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
    while (qn) { const i = q[--qn], x = i % W; if (x > 0) seed(i - 1); if (x < W - 1) seed(i + 1); if (i >= W) seed(i - W); if (i < W * (H - 1)) seed(i + W); }
    const label = new Int32Array(W * H); const out = []; let cur = 0;
    const stack = new Int32Array(W * H);
    for (let s = 0; s < W * H; s++) {
      if (!mask[s] || label[s]) continue;
      cur++; let sp = 0, area = 0, frame = 0; stack[sp++] = s; label[s] = cur;
      const boundary = [];
      while (sp) {
        const i = stack[--sp]; area++;
        const x = i % W, y = (i / W) | 0; let edge = x === 0 || y === 0 || x === W - 1 || y === H - 1;
        if (edge) frame++;
        const nb = [i - 1, i + 1, i - W, i + W];
        for (let k = 0; k < 4; k++) {
          const j = nb[k]; if (j < 0 || j >= W * H) continue;
          if ((k < 2) && ((j / W) | 0) !== y) continue;
          if (!mask[j]) { if (outside[j]) edge = true; continue; }
          if (!label[j]) { label[j] = cur; stack[sp++] = j; }
        }
        if (edge) boundary.push({ x, y });
      }
      if (area >= minArea) out.push({ area, boundary, frame });
    }
    return out;
  }
  function findQuad(img) {
    const scale = Math.max(1, Math.round(img.width / 320));
    const { W, H, g } = gray(img, scale), thr = otsu(g);
    let best = null;
    for (const bright of [true, false]) {
      const mask = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) mask[i] = bright ? g[i] > thr : g[i] <= thr;
     for (const blob of blobs(mask, W, H, 0.04 * W * H)) {
      if (blob.frame > 0.15 * (W + H)) continue;                  // runs along the image frame: background, not the sheet
      const hl = hull(blob.boundary); if (hl.length < 4) continue;
      const rect = blob.area / polyArea(hl);                      // 1 = convex, no bites taken out
      if (rect < 0.75) continue;
      // initial corners: largest quadrilateral inside the hull
      const corners = maxQuad(hl); if (!corners) continue;
      // refine: assign boundary points to the nearest side, fit a line per side while discarding points that
      // do not lie on it (an object covering a corner), intersect neighbouring lines; repeat from the better corners
      const diag = Math.max(Math.hypot(corners[2].x - corners[0].x, corners[2].y - corners[0].y), Math.hypot(corners[3].x - corners[1].x, corners[3].y - corners[1].y));
      let refined = corners;
      for (let iter = 0; iter < 3; iter++) {
        const sides = [[], [], [], []], tol = diag * (iter ? 0.02 : 0.04);
        for (const p of blob.boundary) {
          let bi = 0, bd = 1e9;
          for (let k = 0; k < 4; k++) { const d = distToSeg(p, refined[k], refined[(k + 1) % 4]); if (d < bd) { bd = d; bi = k; } }
          if (bd > tol) continue;
          const a = refined[bi], b = refined[(bi + 1) % 4];
          if (Math.hypot(p.x - a.x, p.y - a.y) < diag * 0.08 || Math.hypot(p.x - b.x, p.y - b.y) < diag * 0.08) continue;   // skip corner zones
          sides[bi].push(p);
        }
        const lines = sides.map(pts => {
          let l = null;
          for (let pass = 0; pass < 3 && pts.length >= 6; pass++) {
            l = fitLine(pts);
            const res = pts.map(p => Math.abs((p.x - l.p.x) * l.d.y - (p.y - l.p.y) * l.d.x)), cut = Math.max(1.2, 2.5 * res.slice().sort((x, y) => x - y)[res.length >> 1]);
            const kept = pts.filter((p, i) => res[i] <= cut); if (kept.length === pts.length) break; pts = kept;
          }
          return l;
        });
        refined = refined.map((c, k) => { const l1 = lines[(k + 3) % 4], l2 = lines[k]; const q = l1 && l2 ? intersect(l1, l2) : null; return q && Math.hypot(q.x - corners[k].x, q.y - corners[k].y) < diag * 0.25 ? q : c; });
      }
      const quad = refined.map(p => ({ x: p.x * scale, y: p.y * scale }));
      const score = rect * rect * Math.sqrt(blob.area);          // shape matters more than size
      if (!best || score > best.score) best = { quad, bright, score, rect, areaFrac: blob.area / (W * H) };
     }
    }
    return best;
  }

  // ---------- cell reading ----------
  // returns { quad, cells: Uint8Array(ROWS*COLS) in grid order (row-major, long side = COLS), conf }
  function readCells(img, quad) {
    // order corners so that p0→p1 is a long side
    const len = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    let q = quad.slice();
    if (len(q[0], q[1]) + len(q[2], q[3]) < len(q[1], q[2]) + len(q[3], q[0])) q = [q[1], q[2], q[3], q[0]];
    const Hm = homography(q), d = img.data, W = img.width;
    const px = (x, y) => { const i = ((Math.round(y) * W) + Math.round(x)) * 4; return [d[i], d[i + 1], d[i + 2]]; };
    // paper colour: median of samples taken just inside each cell's border, where objects rarely sit.
    // (Taking it from the cell centres fails once more than about half the cells are occupied.)
    const K = 6, samples = [], cellStats = [];
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) for (let k = 0; k < 16; k++) {
      const t = (k % 4 + 0.5) / 4, side = k >> 2, m = 0.08;
      const du = side === 0 ? t : side === 1 ? 1 - m : side === 2 ? t : m, dv = side === 0 ? m : side === 1 ? t : side === 2 ? 1 - m : t;
      const p = Hm((c + du) / COLS, (r + dv) / ROWS); if (p.x < 0 || p.y < 0 || p.x >= img.width - 1 || p.y >= img.height - 1) continue;
      samples.push(px(p.x, p.y));
    }
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const vals = [];
      for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) {
        const u = (c + 0.2 + 0.6 * (i + 0.5) / K) / COLS, v = (r + 0.2 + 0.6 * (j + 0.5) / K) / ROWS;
        const p = Hm(u, v); if (p.x < 0 || p.y < 0 || p.x >= img.width - 1 || p.y >= img.height - 1) continue;
        vals.push(px(p.x, p.y));
      }
      cellStats.push(vals);
    }
    const med = ch => { const a = samples.map(s => s[ch]).sort((x, y) => x - y); return a[a.length >> 1]; };
    const paper = [med(0), med(1), med(2)];
    // noise level of the paper: median absolute deviation
    const devs = samples.map(s => Math.hypot(s[0] - paper[0], s[1] - paper[1], s[2] - paper[2])).sort((a, b) => a - b);
    const mad = devs[devs.length >> 1], thr = Math.max(28, 4 * mad);
    const cells = new Uint8Array(ROWS * COLS), frac = new Float32Array(ROWS * COLS);
    cellStats.forEach((vals, i) => {
      if (!vals.length) { cells[i] = 0; return; }
      let far = 0; for (const s of vals) if (Math.hypot(s[0] - paper[0], s[1] - paper[1], s[2] - paper[2]) > thr) far++;
      frac[i] = far / vals.length; cells[i] = frac[i] > 0.25 ? 1 : 0;
    });
    return { quad: q, cells, frac, paper, thr };
  }

  // ---------- orientation + codec ----------
  const idx = (r, c) => r * COLS + c;
  const rot180 = cells => Uint8Array.from(cells).reverse();
  // find the rotation with marker cell (0,0)=1 and (ROWS-1,COLS-1)=0; returns oriented cells or null
  function orient(cells) {
    for (const cand of [cells, rot180(cells)]) if (cand[idx(0, 0)] === 1 && cand[idx(ROWS - 1, COLS - 1)] === 0) return cand;
    return null;
  }
  const dataBits = cells => { let v = 0n; for (let i = 1; i < ROWS * COLS - 1; i++) v = (v << 1n) | BigInt(cells[i]); return v; };
  const cellsFromBits = v => { const cells = new Uint8Array(ROWS * COLS); cells[0] = 1; v = BigInt(v); for (let i = ROWS * COLS - 2; i >= 1; i--) { cells[i] = Number(v & 1n); v >>= 1n; } return cells; };

  function readPointer(cells) {
    const o = orient(cells);
    if (!o) return { ok: false, reason: 'no orientation mark: one corner cell must be occupied and the opposite corner empty' };
    return { oriented: o, ...ARR.decodePointer(DATA_CELLS, dataBits(o)) };
  }
  function planWrite(short, seq) {
    const enc = ARR.encodePointer(DATA_CELLS, short, seq);
    return { target: cellsFromBits(enc.value), enc };
  }
  // compare current (any rotation) to target: returns { rotated current, diff cells }
  function diff(cells, target) {
    const cands = [cells, rot180(cells)];
    let best = null;
    for (const c of cands) { let n = 0; for (let i = 0; i < c.length; i++) if (c[i] !== target[i]) n++; if (!best || n < best.n) best = { cur: c, n }; }
    return best;
  }

  return { ROWS, COLS, DATA_CELLS, homography, findQuad, readCells, orient, readPointer, planWrite, diff, dataBits, cellsFromBits, idx };
})();
if (typeof module !== 'undefined') module.exports = GRID;
