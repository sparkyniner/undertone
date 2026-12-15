// stroke.js — a code people draw with a pen and a camera reads: marks along one line.
//
// THE CODE
//   Draw a straight line (the stem). Along it, draw marks. A mark is one of four kinds and carries 2 bits:
//     short   a short tick through the line                     00
//     up      a long stroke from the line upward                01
//     down    a long stroke from the line downward              10
//     across  a long stroke through the line, both ways         11
//   Four marks, then a clear gap (two and a half steps): one byte, highest bits first. A group with the wrong
//   number of marks is known to be unreadable; it cannot shift the groups after it.
//   The line starts with two "across" strokes and ends with one, each set apart by a gap. That gives the reading
//   direction: seen upside down the pair is at the other end, and the reader turns the line round.
//   Sizes:  8 groups = 5 data bytes + 3 check bytes (35 strokes)  ·  12 groups = 8 data bytes + 4 check bytes (51).
//   Check bytes are Reed-Solomon over GF(256). The reader accepts a line only if one check byte is left unspent:
//   8 groups: one misdrawn group, or up to two unreadable ones. 12 groups: one misdrawn plus one unreadable, or
//   up to three unreadable. Anything worse is refused, not guessed.
//
// THE READER (read)
//   grey → ink (darker than its surroundings, solid areas dropped) → the strongest straight lines (Hough) → for
//   each candidate: follow the stem, straighten it, remove it; what is left attached to it are the marks → how
//   far each reaches above and below gives its kind → gaps give the groups → the check bytes decide. A line that
//   is not a code (a paper edge, a ruled line, an underline) fails and the next one is tried.
const STROKE = (() => {
  const RSC = typeof RS !== 'undefined' ? RS : require('./rs.js');
  const SHORT = 0, UP = 1, DOWN = 2, ACROSS = 3;
  const SIZES = { 5: { data: 5, check: 3, groups: 8 }, 8: { data: 8, check: 4, groups: 12 } };       // by data bytes
  const BY_GROUPS = { 8: SIZES[5], 12: SIZES[8] };
  // Proportions, in units of the drawing. Marks 12 apart, 30 between groups, long strokes 30 from the line,
  // short ticks 8. Relative to the second start stroke: group g starts at 30 + 66·g; the end stroke is 30 past
  // the last mark.
  const U = { pitch: 12, gap: 30, long: 30, short: 8, pen: 2.4 };
  const GP = 3 * U.pitch + U.gap, HALF = 1.5 * U.pitch;

  // ---------- codec ----------
  function encode(data) { const s = SIZES[data.length]; if (!s) throw new Error('a code holds 5 or 8 bytes'); return RSC.encode(Uint8Array.from(data), s.check); }
  const kindsOf = b => [(b >> 6) & 3, (b >> 4) & 3, (b >> 2) & 3, b & 3];
  const byteOf = k => (k[0] << 6) | (k[1] << 4) | (k[2] << 2) | k[3];
  // groups: one byte per group, or -1 where the group could not be read
  function decodeGroups(gs) {
    const s = BY_GROUPS[gs.length]; if (!s) return null;
    const erased = [], cw = Uint8Array.from(gs.map((g, i) => g < 0 ? (erased.push(i), 0) : g));
    if (erased.length > s.check - 1) return null;
    let msg; try { msg = RSC.decode(cw, s.check, erased); } catch (_) { return null; }
    if (!msg) return null;
    const good = RSC.encode(msg, s.check), fixed = [];
    for (let i = 0; i < cw.length; i++) if (!erased.includes(i) && good[i] !== cw[i]) fixed.push(i);
    if (2 * fixed.length + erased.length > s.check - 1) return null;       // keep one check byte unspent
    return { data: Uint8Array.from(msg), cw: good, fixed, erased };
  }
  // what a code's bytes mean to a person: text if it is all printable, otherwise hex
  function describe(data) {
    const printable = Array.from(data).every(b => b >= 32 && b < 127);
    return printable ? { text: String.fromCharCode(...data).replace(/ +$/, '') } : { hex: Array.from(data, b => b.toString(16).padStart(2, '0')).join('') };
  }
  function fromText(t, size = 5) { const out = new Uint8Array(size).fill(32); for (let i = 0; i < Math.min(size, t.length); i++) out[i] = t.charCodeAt(i) & 127; return out; }

  // ---------- geometry ----------
  // The strokes of a code as polylines in drawing units (y grows downward), for a test's own rasteriser.
  // hand (optional): { rand: () => [0,1), level: 1 } — strokes are then placed, slanted, sized and bent as a hand
  // would; level scales how careless. o.mutate(marks) may change the list of marks before they are drawn.
  function layout(cw) {
    const marks = [{ x: 0, kind: ACROSS, group: -1 }, { x: U.pitch, kind: ACROSS, group: -1 }];
    for (let g = 0; g < cw.length; g++) { const k = kindsOf(cw[g]); for (let s = 0; s < 4; s++) marks.push({ x: U.pitch + U.gap + g * GP + s * U.pitch, kind: k[s], group: g, slot: s }); }
    marks.push({ x: U.pitch + U.gap + (cw.length - 1) * GP + 3 * U.pitch + U.gap, kind: ACROSS, group: -2 });
    return marks;
  }
  function geometry(cw, hand = null, o = {}) {
    const r = hand ? hand.rand : () => 0.5, lv = hand ? hand.level || 1 : 0, j = a => (r() * 2 - 1) * a * lv;
    let marks = layout(cw); if (o.mutate) marks = o.mutate(marks) || marks;
    const xEnd = Math.max(...marks.map(m => m.x)), x0 = -14, x1 = xEnd + 14, lines = [];
    const amp = j(2.5), ph = r() * 6.28, lam = 180 + r() * 260, bow = j(5), mid = (x0 + x1) / 2, half = (x1 - x0) / 2;
    const stemY = x => amp * Math.sin(ph + x / lam * 6.28) + bow * (((x - mid) / half) ** 2 - 0.4);
    const stem = []; for (let x = x0; x <= x1 + 0.01; x += 6) stem.push([x, stemY(x)]);
    lines.push({ pts: stem, w: U.pen * (1 + j(0.25)), stem: true });
    const shift = {};                                               // a whole group drawn a little early or late
    for (const m of marks) {
      if (!(m.group in shift)) shift[m.group] = m.group < 0 ? 0 : j(3);
      const xx = m.x + shift[m.group] + j(2), slant = j(0.24), len = () => U.long * (1 + j(0.25)), w = U.pen * (1 + j(0.3)), sy = stemY(xx);
      let a, b;                                                     // how far it reaches above and below the line
      if (m.kind === ACROSS) { a = len(); b = len(); }
      else if (m.kind === UP) { a = len(); b = lv ? (-2 + r() * 5) * lv : 0; }      // < 0: stops short of the line; > 0: overshoots
      else if (m.kind === DOWN) { b = len(); a = lv ? (-2 + r() * 5) * lv : 0; }
      else { a = U.short * (1 + j(0.3)); b = U.short * (1 + j(0.3)); }
      const top = [xx + Math.sin(slant) * a, sy - Math.cos(slant) * a], bot = [xx - Math.sin(slant) * b, sy + Math.cos(slant) * b], bend = j(1.5);
      if (m.kind === SHORT && o.dots) lines.push({ pts: [[xx - 0.5, sy], [xx + 0.5, sy]], w: 7.5 * (1 + j(0.2)) });      // a fat dot instead of a tick
      else lines.push({ pts: [top, [(top[0] + bot[0]) / 2 + bend, (top[1] + bot[1]) / 2], bot], w });
    }
    return { lines, marks, x0, x1, top: -U.long * 1.35, bottom: U.long * 1.35 };
  }

  // Draw a code on a canvas as a guide to copy. On a narrow canvas it wraps onto several rows: on paper the rows
  // are still ONE line. o: { ink, dim, colors: per-group colour, labels: per-group text }. Returns the height used.
  function guideLayout(G, width) {
    const rows = Math.max(1, Math.ceil(G / Math.max(2, Math.floor((width / 0.82 - 100) / GP)))), per = Math.ceil(G / rows);
    const s = Math.min(1.5, width / (100 + per * GP)), rowH = (2 * U.long + 44) * s;
    return { rows, per, s, rowH, height: Math.ceil(rows * rowH) };
  }
  function draw(ctx, cw, width, o = {}) {
    const ink = o.ink || '#111', dim = o.dim || '#888', G = cw.length, { rows, per, s, rowH, height } = guideLayout(G, width);
    ctx.lineCap = 'round'; ctx.font = Math.round(Math.max(11, 11 * s)) + 'px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center';
    const line = (x1, y1, x2, y2, w, col) => { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x1 * s, y1); ctx.lineTo(x2 * s, y2); ctx.stroke(); };
    for (let row = 0; row < rows; row++) {
      const y = row * rowH + (U.long + 8) * s, n = Math.min(per, G - row * per), first = row === 0, last = row === rows - 1, xg = 56, xe = xg + n * GP;
      line(8, y, last ? xe + 14 : xe - 14, y, 2 * s, dim);
      const m = (x, kind, col) => { const a = kind === SHORT ? U.short : kind === DOWN ? 0 : U.long, b = kind === SHORT ? U.short : kind === UP ? 0 : U.long; line(x, y - a * s, x, y + b * s, U.pen * s * 1.1, col); };
      ctx.fillStyle = dim;
      if (first) { m(14, ACROSS, dim); m(14 + U.pitch, ACROSS, dim); ctx.fillText('start', 20 * s, y + (U.long + 18) * s); } else ctx.fillText('…', 20 * s, y - 8 * s);
      for (let i = 0; i < n; i++) { const g = row * per + i, k = kindsOf(cw[g]), col = o.colors && o.colors[g] || ink;
        for (let q = 0; q < 4; q++) m(xg + i * GP + q * U.pitch, k[q], col);
        ctx.fillStyle = o.colors && o.colors[g] || dim; ctx.fillText(o.labels ? o.labels[g] : String(g + 1), (xg + i * GP + HALF) * s, y + (U.long + 18) * s); }
      ctx.fillStyle = dim;
      if (last) { m(xe, ACROSS, dim); ctx.fillText('end', xe * s, y + (U.long + 18) * s); } else ctx.fillText('…', (xe - 6) * s, y - 8 * s);
    }
    return height;
  }

  // ---------- reader ----------
  const median = a => { if (!a.length) return 0; const s = Array.from(a).sort((x, y) => x - y); return s[s.length >> 1]; };
  // img: ImageData-like { width, height, data (RGBA) } or { width, height, gray (Uint8Array) }.
  function toGray(img, maxDim) {
    const W = img.width, H = img.height, k = Math.max(1, Math.ceil(Math.max(W, H) / maxDim)), w = Math.floor(W / k), h = Math.floor(H / k), g = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0;
      for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) { const i = (y * k + dy) * W + x * k + dx; s += img.gray ? img.gray[i] : (img.data[i * 4] * 77 + img.data[i * 4 + 1] * 150 + img.data[i * 4 + 2] * 29) >> 8; }
      g[y * w + x] = s / (k * k); }
    return { w, h, g, k };
  }
  // ink = clearly darker than the average around it (lighter, for chalk on a dark surface); then anything thick in
  // both directions (a shadow, the band along a paper edge, a filled shape) is dropped: a pen line is thin one way
  function inkMask(g, w, h, invert) {
    const W1 = w + 1, I = new Float64Array(W1 * (h + 1));
    for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += g[y * w + x]; I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row; } }
    const r = Math.max(8, Math.round(Math.max(w, h) / 64)), m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) { const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) { const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
        const mean = (I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0]) / ((y1 - y0) * (x1 - x0)), v = g[y * w + x];
        if (invert ? (v > mean * 1.25 && v - mean > 12) : (v < mean * 0.8 && mean - v > 10)) m[y * w + x] = 1; } }
    const T = Math.max(8, Math.round(Math.max(w, h) / 80)), wide = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) { let e = x; while (e < w && m[y * w + e]) e++; if (e - x > T) for (let q = x; q < e; q++) wide[y * w + q] = 1; x = e; }
    let n = 0;
    for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) if (m[y * w + x]) { let e = y; while (e < h && m[e * w + x]) e++; if (e - y > T) for (let q = y; q < e; q++) if (wide[q * w + x]) wide[q * w + x] = 2; y = e; }
    for (let i = 0; i < m.length; i++) { if (wide[i] === 2) m[i] = 0; else if (m[i]) n++; }
    return { m, n };
  }
  // strongest straight lines among the ink: [{ theta, rho, votes }], rho = x·cos + y·sin
  function hough(m, w, h, K) {
    const pts = []; for (let i = 0; i < m.length; i++) if (m[i]) pts.push(i);
    if (pts.length < 60) return [];
    const stride = Math.max(1, Math.floor(pts.length / 9000)), NT = 180, D = Math.ceil(Math.hypot(w, h)), NR = D + 1, acc = new Uint16Array(NT * NR);
    const cs = new Float32Array(NT), sn = new Float32Array(NT); for (let t = 0; t < NT; t++) { cs[t] = Math.cos(t * Math.PI / NT); sn[t] = Math.sin(t * Math.PI / NT); }
    for (let p = 0; p < pts.length; p += stride) { const x = pts[p] % w, y = (pts[p] - x) / w; for (let t = 0; t < NT; t++) acc[t * NR + ((x * cs[t] + y * sn[t] + D) >> 1)]++; }
    const cand = []; for (let t = 0; t < NT; t++) for (let r = 1; r < NR - 1; r++) { const v = acc[t * NR + r]; if (v >= 14) cand.push([v + ((acc[t * NR + r - 1] + acc[t * NR + r + 1]) >> 1), t, r]); }
    cand.sort((a, b) => b[0] - a[0]);
    const out = [];
    for (const [s, t, r] of cand) {
      if (out.length >= K) break;
      const rho = r * 2 - D + 1, near = out.some(o => { let dt = Math.abs(o.t - t), dr = Math.abs(o.rho - rho); if (dt > NT / 2) { dt = NT - dt; dr = Math.abs(o.rho + rho); } return dt <= 4 && dr <= 16; });
      if (!near) out.push({ t, theta: t * Math.PI / NT, rho, votes: s * stride });
    }
    return out;
  }

  // marks: [{ u, up, dn }] in order along the line (pixels). Gives each a kind: which sides are long.
  function classify(marks) {
    const ex = []; for (const k of marks) { if (k.up > 0) ex.push(Math.log(k.up)); if (k.dn > 0) ex.push(Math.log(k.dn)); }
    let lo = Math.min(...ex), hi = Math.max(...ex);
    for (let it = 0; it < 10; it++) { const mid = (lo + hi) / 2; let sl = 0, nl = 0, sh = 0, nh = 0; for (const x of ex) { if (x < mid) { sl += x; nl++; } else { sh += x; nh++; } } if (nl) lo = sl / nl; if (nh) hi = sh / nh; }
    const thr = hi - lo > 0.64 ? Math.exp((lo + hi) / 2) : Math.exp(hi) * 0.5;     // two clear lengths, or only long ones
    for (const k of marks) { const a = k.up > thr, b = k.dn > thr; k.kind = a && b ? ACROSS : a ? UP : b ? DOWN : SHORT; }
  }
  // Marks → groups. Returns { tries: [{ groups: [byte | -1], members: [[mark, …]], reversed, by }] } or { fail: reason }.
  // Two ways, in this order. By count: a line with exactly the right number of marks is cut into fours, whatever
  // the spacing. By gaps: otherwise the gaps between groups place each cluster of marks on the grid of groups, so a
  // missing or extra mark spoils only its own group.
  function parse(marks0) {
    const n = marks0.length;
    if (n < 20) return { fail: 'only ' + n + ' marks on the line' };
    classify(marks0);
    const flip = [SHORT, DOWN, UP, ACROSS];
    const view = rev => rev ? marks0.slice().reverse().map(k => ({ u: -k.u, kind: flip[k.kind], src: k })) : marks0.map(k => ({ u: k.u, kind: k.kind, src: k }));
    const pack = (members, rev, by) => ({ groups: members.map(ms => ms.length === 4 ? byteOf(ms.map(k => k.kind)) : -1), members: members.map(ms => ms.map(k => k.src)), reversed: rev, by });
    const byGaps = (marks) => {
      const gaps = []; for (let i = 1; i < marks.length; i++) gaps.push(marks[i].u - marks[i - 1].u);
      // the usual distance between marks near gap i: the middle one of the nearby gaps that are plain steps inside
      // a group. Most gaps on the whole line are such steps, so their median says roughly how big one is; gaps
      // between groups, double steps (a missing mark) and half steps (a stray mark) fall outside and are set aside.
      const all = median(gaps), step = i => { const near = gaps.slice(Math.max(0, i - 7), i + 8).filter(g => g > 0.55 * all && g < 1.6 * all); return near.length >= 3 ? median(near) : all; };
      const cl = [[marks[0]]];
      for (let i = 1; i < marks.length; i++) { if (gaps[i - 1] > 1.75 * step(i - 1)) cl.push([]); cl[cl.length - 1].push(marks[i]); }
      const first = cl[0], last = cl[cl.length - 1], bar = c => c.every(k => k.kind === ACROSS);
      if (cl.length < 4 || first.length !== 2 || last.length !== 1 || !bar(first) || !bar(last)) return null;
      // pixels per drawing unit near a mark: from the usual step there
      const at = new Map(); marks.forEach((k, i) => at.set(k, i)); const scaleAt = k => step(Math.min(gaps.length - 1, at.get(k))) / U.pitch;
      // place every cluster on the grid of groups, measuring from the last group that was complete
      const members = []; let ancU = first[1].u, ancX = 0;
      const put = (g, ms) => { while (members.length < g) members.push([]); if (members.length === g) members.push(ms); else members[members.length - 1] = members[members.length - 1].concat(ms); };
      for (let c = 1; c < cl.length - 1; c++) {
        const ms = cl[c], k = ms.length, sc = scaleAt(ms[0]), x = u => ancX + (u - ancU) / sc;
        if (k >= 7) {                                                                  // a gap between groups was not left: split evenly
          const q = Math.round(k / 4), g0 = Math.max(members.length, Math.round((x(ms[0].u) - U.gap) / GP));
          for (let i = 0; i < q; i++) put(g0 + i, k === 4 * q ? ms.slice(i * 4, i * 4 + 4) : i ? [] : ms);
          if (k === 4 * q) { const l4 = ms.slice(-4); ancU = (l4[0].u + l4[3].u) / 2; ancX = U.gap + HALF + (g0 + q - 1) * GP; }
          continue;
        }
        const mid = (ms[0].u + ms[k - 1].u) / 2, g = Math.max(0, Math.round((x(mid) - U.gap - HALF) / GP));
        put(g, ms);
        if (k === 4 && g === members.length - 1) { ancU = mid; ancX = U.gap + HALF + g * GP; }
      }
      const G = Math.round((ancX + (last[0].u - ancU) / scaleAt(last[0]) - U.gap) / GP);     // where the end stroke says the groups stop
      while (members.length < G) members.push([]);
      return BY_GROUPS[members.length] ? members : { count: members.length };
    };
    const pairFirst = marks0[1].u - marks0[0].u < marks0[n - 1].u - marks0[n - 2].u, tries = []; let count = 0;
    if (n === 35 || n === 51) { const rev = !pairFirst, m = view(rev);
      if (m[0].kind === ACROSS && m[1].kind === ACROSS && m[n - 1].kind === ACROSS) { const members = []; for (let i = 2; i < n - 1; i += 4) members.push(m.slice(i, i + 4)); tries.push(pack(members, rev, 'count')); } }
    for (const rev of [!pairFirst, pairFirst]) { const r = byGaps(view(rev)); if (Array.isArray(r)) tries.push(pack(r, rev, 'gaps')); else if (r) count = r.count; }
    return tries.length ? { tries } : { fail: count ? count + ' groups found; a code has 8 or 12' : 'no start and end strokes: two long strokes at the start, one at the end' };
  }

  // Follow one candidate line and try to read it as a code.
  function tryLine(m, w, h, cand, o) {
    const c = Math.cos(cand.theta), s = Math.sin(cand.theta), rho = cand.rho;
    const at = (u, v) => { const x = Math.round((rho + v) * c - u * s), y = Math.round((rho + v) * s + u * c); return x >= 0 && y >= 0 && x < w && y < h ? m[y * w + x] : 0; };
    let uMin = Infinity, uMax = -Infinity;
    for (const [x, y] of [[0, 0], [w, 0], [0, h], [w, h]]) { const u = -x * s + y * c; uMin = Math.min(uMin, u); uMax = Math.max(uMax, u); }
    uMin = Math.floor(uMin); uMax = Math.ceil(uMax);
    const N = uMax - uMin + 1, cap = Math.max(6, Math.max(w, h) / 70), none = reason => ({ ok: false, stage: 'line', reason, nMarks: 0 });
    // 1. Where the Hough line runs through ink: the longest stretch gives a place to start and the line's thickness.
    const runAt = (u, v0, W) => { let hit = null; for (let d = 0; d <= W && hit === null; d++) { if (at(u, v0 + d)) hit = v0 + d; else if (d && at(u, v0 - d)) hit = v0 - d; }
      if (hit === null) return null; let a = hit, b = hit; while (hit - a < 40 && at(u, a - 1)) a--; while (b - hit < 40 && at(u, b + 1)) b++; return [a, b]; };
    const seedHit = new Uint8Array(N), seedRun = new Float32Array(N), seedMid = new Float32Array(N), lens = [];
    for (let i = 0; i < N; i++) { const r = runAt(uMin + i, 0, 8); if (r) { seedHit[i] = 1; seedRun[i] = r[1] - r[0] + 1; seedMid[i] = (r[0] + r[1]) / 2; if (seedRun[i] < 40) lens.push(seedRun[i]); } }
    let sa = 0, sb = -1; { let a = -1, gap = 0; for (let i = 0; i <= N; i++) { if (i < N && seedHit[i]) { if (a < 0) a = i; gap = 0; } else if (a >= 0 && (++gap > 14 || i === N)) { const b = i - gap; if (b - a > sb - sa) { sa = a; sb = b; } a = -1; gap = 0; } } }
    if (sb - sa < o.minLen / 3 || lens.length < 40) return none('no long thin line');
    lens.sort((a, b) => a - b); const thick = lens[Math.floor(lens.length * 0.35)], lim = Math.min(cap, Math.max(4, 1.8 * thick + 2));
    if (thick > cap) return none('no long thin line');
    // 2. Follow the stem both ways from the middle of that stretch. A hand-drawn line wanders: the next position is
    //    predicted from a straight fit to the last stretch of it, and only places where the ink is thin (the stem
    //    alone, not a mark crossing it) steer the prediction.
    let seed = -1; for (let d = 0; d < (sb - sa) / 2 && seed < 0; d++) for (const i of [((sa + sb) >> 1) + d, ((sa + sb) >> 1) - d]) if (seedHit[i] && seedRun[i] <= lim) { seed = i; break; }
    if (seed < 0) return none('no long thin line');
    const cen = new Float32Array(N).fill(NaN), est = new Float32Array(N).fill(NaN), runLen = new Float32Array(N), W = Math.max(4, Math.round(1.5 * thick) + 2);
    const walk = dir => { const hist = [[seed, seedMid[seed]]]; let gap = 0, last = seed;
      for (let i = seed + dir; i >= 0 && i < N; i += dir) {
        let v = hist[hist.length - 1][1];
        if (hist.length >= 10) { let sx = 0, sy = 0, sxx = 0, sxy = 0; const n = hist.length; for (const [x, y] of hist) { sx += x; sy += y; sxx += x * x; sxy += x * y; } const den = n * sxx - sx * sx, b = den ? (n * sxy - sx * sy) / den : 0; v = (sy - b * sx) / n + b * i; }
        est[i] = v; const r = runAt(uMin + i, Math.round(v), W);
        if (!r) { if (++gap > 14) break; continue; }
        gap = 0; last = i;
        if (r[1] - r[0] + 1 <= lim) { cen[i] = (r[0] + r[1]) / 2; runLen[i] = r[1] - r[0] + 1; hist.push([i, cen[i]]); if (hist.length > 36) hist.shift(); }
      }
      return last; };
    cen[seed] = est[seed] = seedMid[seed]; runLen[seed] = seedRun[seed];
    const ia = walk(-1), ib = walk(1);
    if (ib - ia < o.minLen) return none('no long thin line');
    const Lu = ib - ia + 1, t0 = Math.max(1, median(Array.from(runLen.subarray(ia, ib + 1)).filter(x => x > 0)));
    // the stem's centre at every step: a running median of the thin places, the prediction where there are none
    const vc = new Float32Array(Lu);
    for (let i = 0; i < Lu; i++) { const res = []; for (let k = Math.max(ia, ia + i - 9); k <= Math.min(ib, ia + i + 9); k++) if (!isNaN(cen[k])) res.push(cen[k]); vc[i] = res.length >= 3 ? median(res) : est[ia + i]; }
    // the straightened strip around the stem, with the stem itself removed
    const Hs = Math.min(220, Math.round(0.16 * Lu) + 10), SH = 2 * Hs + 1, S = new Uint8Array(Lu * SH), hb = Math.ceil(t0 / 2) + 1;
    for (let i = 0; i < Lu; i++) { const u = uMin + ia + i, v0 = Math.round(vc[i]); for (let d = -Hs; d <= Hs; d++) if (Math.abs(d) > hb && at(u, v0 + d)) S[(d + Hs) * Lu + i] = 1; }
    // what is attached to the stem: connected blobs that begin within a few pixels of it
    const lab = new Uint8Array(Lu * SH), roots = [], reach = Math.max(3, Math.round(1.5 * t0)), stack = [];
    for (const side of [-1, 1]) for (let near = hb + 1; near <= hb + 1 + reach; near++) for (let i = 0; i < Lu; i++) {
      const p0 = (side * near + Hs) * Lu + i; if (!S[p0] || lab[p0]) continue;
      const px = []; stack.push(p0); lab[p0] = 1;
      while (stack.length) { const p = stack.pop(), x = p % Lu, y = (p - x) / Lu; px.push(p);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= Lu || yy >= SH || (yy - Hs) * side <= 0) continue; const q = yy * Lu + xx; if (S[q] && !lab[q]) { lab[q] = 1; stack.push(q); } } }
      // where it meets the stem: runs of columns in its rows nearest the stem. One blob can be several marks that touch higher up.
      const cols = new Set(); for (const p of px) { const x = p % Lu; if (Math.abs((p - x) / Lu - Hs) <= near + 1) cols.add(x); }
      const xs = [...cols].sort((a, b) => a - b), runs = []; for (const x of xs) { const r = runs[runs.length - 1]; if (r && x - r[1] <= 2) r[1] = x; else runs.push([x, x]); }
      const good = runs.filter(r => r[1] - r[0] <= 6 * t0 + 6);                       // a very wide contact is another line, not a mark
      for (let k = 0; k < good.length; k++) {
        const lo = k ? (good[k - 1][1] + good[k][0]) / 2 : -Infinity, hi = k < good.length - 1 ? (good[k][1] + good[k + 1][0]) / 2 : Infinity; let ext = 0;
        for (const p of px) { const x = p % Lu; if (x < lo || x > hi) continue; const d = Math.abs((p - x) / Lu - Hs); if (d > ext) ext = d; }
        roots.push({ u: (good[k][0] + good[k][1]) / 2, side, ext });
      }
    }
    const minExt = hb + Math.max(2, 0.8 * t0);
    // along the line as followed here, 'up' (the reader's left hand side turned to the top) is the side where v grows
    const up = roots.filter(r => r.side > 0 && r.ext >= minExt).sort((a, b) => a.u - b.u), dn = roots.filter(r => r.side < 0 && r.ext >= minExt).sort((a, b) => a.u - b.u);
    // a root above and a root below at the same place are one mark
    const tol = Math.max(4, 2.2 * t0), marks = [], used = new Set();
    for (const a of up) { let best = -1, bd = tol + 1; dn.forEach((b, k) => { const d = Math.abs(b.u - a.u); if (!used.has(k) && d < bd) { bd = d; best = k; } });
      if (best >= 0) { used.add(best); marks.push({ u: (a.u + dn[best].u) / 2, up: a.ext, dn: dn[best].ext }); } else marks.push({ u: a.u, up: a.ext, dn: 0 }); }
    dn.forEach((b, k) => { if (!used.has(k)) marks.push({ u: b.u, up: 0, dn: b.ext }); });
    marks.sort((a, b) => a.u - b.u);
    const toImage = (i, d) => { const q = Math.max(0, Math.min(Lu - 1, Math.round(i))), u = uMin + ia + i, v = vc[q] + d; return [(rho + v) * c - u * s, (rho + v) * s + u * c]; };
    const info = { line: [toImage(0, 0), toImage(Lu - 1, 0)], nMarks: marks.length, votes: cand.votes };
    const p = parse(marks);
    info.marks = marks.map(k => ({ at: toImage(k.u, 0), top: toImage(k.u, k.up), bottom: toImage(k.u, -k.dn), kind: k.kind }));
    if (p.fail) return { ok: false, stage: 'marks', reason: p.fail, ...info };
    const shape = t => ({ raw: t.groups, reversed: t.reversed, by: t.by, spans: t.members.map(ms => ms.length ? [toImage(ms[0].u, 0), toImage(ms[ms.length - 1].u, 0)] : null) });
    for (const t of p.tries) { const d = decodeGroups(t.groups); if (d) return { ok: true, ...d, ...info, ...shape(t) }; }
    return { ok: false, stage: 'check', reason: 'the marks do not add up: more than the check strokes can repair', ...info, ...shape(p.tries[0]) };
  }

  // Read a code from a picture. Returns { ok: true, data, cw, fixed, erased, raw, line, marks, spans } with positions
  // in the picture's own pixels, or { ok: false, stage, reason } with the most promising line found, if any.
  // o: { maxDim: 1280, lines: 14, chalk: false (also look for light marks on a dark surface) }
  function read(img, o = {}) {
    const { w, h, g, k } = toGray(img, o.maxDim || 1280), opts = { minLen: Math.round(Math.max(w, h) * 0.3), ...o };
    const rank = r => r.ok ? 1e9 : (r.stage === 'check' ? 1e6 : 0) + (r.nMarks || 0);
    let best = { ok: false, stage: 'ink', reason: 'no line in view', nMarks: -1 };
    for (const invert of o.chalk ? [false, true] : [false]) {
      const { m, n } = inkMask(g, w, h, invert); if (n < 60) continue;
      for (const cand of hough(m, w, h, o.lines || 14)) { const r = tryLine(m, w, h, cand, opts); if (rank(r) > rank(best)) best = r; if (r.ok) break; }
      if (best.ok) break;
    }
    const sc = p => p && [p[0] * k + (k - 1) / 2, p[1] * k + (k - 1) / 2];
    if (best.line) best.line = best.line.map(sc);
    if (best.marks) best.marks = best.marks.map(q => ({ kind: q.kind, at: sc(q.at), top: sc(q.top), bottom: sc(q.bottom) }));
    if (best.spans) best.spans = best.spans.map(sp => sp && sp.map(sc));
    return best;
  }

  return { SHORT, UP, DOWN, ACROSS, SIZES, U, GP, encode, kindsOf, byteOf, decodeGroups, describe, fromText, layout, geometry, guideLayout, draw, read, parse, _parts: { toGray, inkMask, hough } };
})();
if (typeof module !== 'undefined') module.exports = STROKE;
