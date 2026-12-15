// object.js — notes attached to everyday objects. Pure image processing + codec, no DOM, no ML.
//
// A phone looks at one object (a cup, a bottle, a box) standing in front of a fairly plain background,
// cuts it out of the picture and reduces it to an 18-byte fingerprint: silhouette shape + colour layout.
// A note = fingerprint + text, stored as a signed entry in the author's chain, so it travels through the
// sound layer like any post. Another phone that later looks at the same object computes its own
// fingerprint and ranks all notes it holds by similarity.
//
// The fingerprint only has to RANK candidates. Every note carries its text, so a person confirms the
// match; a confirmation is stored as one more view (fingerprint) of the same object, so recognition gets
// better the more often an object is confirmed, from other sides, in other light, by other cameras.

const OBJ = (() => {
  const RSC = typeof RS !== 'undefined' ? RS : require('./rs.js');   // Reed-Solomon (rs.js), for two-object notes
  const FP_LEN = 18, VERSION = 1, SLICES = 8, HBINS = 8;
  const T_NOTE = 3, T_VIEW = 4;                 // entry types (core.js: POST 0, REPLY 1, PROFILE 2)
  const WORK = 120;                             // working width in pixels

  // ---------- segmentation ----------
  // Downscale by box average to WORK pixels wide → Float32 r,g,b planes
  function shrink(img) {
    const s = Math.max(1, Math.floor(img.width / WORK)), W = Math.floor(img.width / s), H = Math.floor(img.height / s);
    const r = new Float32Array(W * H), g = new Float32Array(W * H), b = new Float32Array(W * H), d = img.data, n = s * s;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let sr = 0, sg = 0, sb = 0;
      for (let j = 0; j < s; j++) { let i = ((y * s + j) * img.width + x * s) * 4; for (let k = 0; k < s; k++, i += 4) { sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; } }
      const o = y * W + x; r[o] = sr / n; g[o] = sg / n; b[o] = sb / n;
    }
    return { W, H, r, g, b, scale: s };
  }
  // colour difference: brightness counts less than colour, so soft shadows do not become "object"
  const cdist = (r1, g1, b1, r2, g2, b2) => {
    const dl = (r1 + g1 + b1 - r2 - g2 - b2) / 3, d1 = (r1 - g1) - (r2 - g2), d2 = ((r1 + g1) / 2 - b1) - ((r2 + g2) / 2 - b2);
    return Math.sqrt(0.36 * dl * dl + d1 * d1 + d2 * d2);
  };
  function kmeans(pts, k) {
    const cs = []; for (let i = 0; i < k; i++) cs.push(pts[Math.floor((i + 0.5) * pts.length / k)].slice());
    for (let it = 0; it < 6; it++) {
      const sum = cs.map(() => [0, 0, 0, 0]);
      for (const p of pts) { let bi = 0, bd = 1e9; for (let i = 0; i < k; i++) { const d = cdist(p[0], p[1], p[2], cs[i][0], cs[i][1], cs[i][2]); if (d < bd) { bd = d; bi = i; } } const s = sum[bi]; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++; }
      sum.forEach((s, i) => { if (s[3]) cs[i] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; });
    }
    return cs;
  }

  // Returns { ok, reason } or { ok:true, W, H, mask, bbox:{x0,y0,x1,y1}, area, r,g,b, scale }.
  // Background model = what the outer ring of the picture looks like: (a) the ring's main colours and
  // (b) for every row, the colour at its left and right end (a table edge behind the object is a horizontal
  // line, so the row ends show what is behind the object in that row).
  function segment(img) {
    const S = shrink(img), { W, H, r, g, b } = S, t = Math.max(3, Math.round(Math.min(W, H) * 0.07));
    const ring = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x < t || y < t || x >= W - t || y >= H - t) { const o = y * W + x; ring.push([r[o], g[o], b[o]]); }
    const cs = kmeans(ring, 4);
    const rowEnd = [];
    for (let y = 0; y < H; y++) {
      const L = [0, 0, 0], R = [0, 0, 0]; let n = 0;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(H - 1, y + 2); yy++) for (let x = 0; x < t; x++) {
        const o = yy * W + x, p = yy * W + (W - 1 - x); L[0] += r[o]; L[1] += g[o]; L[2] += b[o]; R[0] += r[p]; R[1] += g[p]; R[2] += b[p]; n++;
      }
      rowEnd.push([L.map(v => v / n), R.map(v => v / n)]);
    }
    const toBg = (o, y) => {
      let d = 1e9; for (const c of cs) d = Math.min(d, cdist(r[o], g[o], b[o], c[0], c[1], c[2]));
      for (const c of rowEnd[y]) d = Math.min(d, cdist(r[o], g[o], b[o], c[0], c[1], c[2]));
      return d;
    };
    // how much the background itself varies → threshold
    const nz = []; for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) if (x < t || y < t || x >= W - t || y >= H - t) nz.push(toBg(y * W + x, y));
    nz.sort((a, c) => a - c);
    const thr = Math.max(18, 4 * nz[nz.length >> 1], 1.5 * nz[Math.floor(nz.length * 0.95)]);
    const raw = new Uint8Array(W * H);
    for (let y = t; y < H - t; y++) for (let x = t; x < W - t; x++) { const o = y * W + x; raw[o] = toBg(o, y) > thr ? 1 : 0; }
    // connected pieces, largest first
    const label = new Int32Array(W * H), stack = new Int32Array(W * H), comps = [];
    for (let s0 = 0; s0 < W * H; s0++) {
      if (!raw[s0] || label[s0]) continue;
      const c = { id: comps.length + 1, area: 0, x0: W, x1: 0, y0: H, y1: 0 }; let sp = 0; stack[sp++] = s0; label[s0] = c.id;
      while (sp) { const i = stack[--sp], x = i % W, y = (i / W) | 0; c.area++; if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
        for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < W * H && raw[j] && !label[j]) { label[j] = c.id; stack[sp++] = j; } }
      comps.push(c);
    }
    comps.sort((a, c) => c.area - a.area);
    const main = comps[0];
    if (!main || main.area < 0.015 * W * H) return { ok: false, reason: 'No object stands out. Put one thing in the middle, in front of a plain wall or table.' };
    // A band of the object that happens to match the background (a white label in front of a white wall) splits
    // it into pieces one above the other. Join such pieces and bridge the gap between them.
    const best = main.id, box = { x0: main.x0, x1: main.x1, y0: main.y0, y1: main.y1 };
    for (const c of comps.slice(1)) {
      if (c.area < 0.12 * main.area) break;
      const ov = Math.min(c.x1, box.x1) - Math.max(c.x0, box.x0), gap = Math.max(c.y0 - box.y1, box.y0 - c.y1);
      if (ov < 0.6 * Math.min(c.x1 - c.x0, box.x1 - box.x0) || gap < 0 || gap > 0.6 * (box.y1 - box.y0 + c.y1 - c.y0)) continue;
      const upper = c.y1 < box.y0 ? c : box, lower = upper === c ? box : c;
      const span = y => { let a = -1, z = -1; for (let x = 0; x < W; x++) { const l = label[y * W + x]; if (l === best || l === c.id) { if (a < 0) a = x; z = x; } } return [a, z]; };
      const [a0, z0] = span(upper.y1), [a1, z1] = span(lower.y0), n = lower.y0 - upper.y1;
      for (let y = upper.y1 + 1; y < lower.y0; y++) { const f = (y - upper.y1) / n, xa = Math.round(a0 + (a1 - a0) * f), xz = Math.round(z0 + (z1 - z0) * f); for (let x = xa; x <= xz; x++) label[y * W + x] = best; }
      for (let i = 0; i < W * H; i++) if (label[i] === c.id) label[i] = best;
      box.x0 = Math.min(box.x0, c.x0); box.x1 = Math.max(box.x1, c.x1); box.y0 = Math.min(box.y0, c.y0); box.y1 = Math.max(box.y1, c.y1);
    }
    // fill holes: everything not reachable from the picture edge through non-object pixels is object
    const out = new Uint8Array(W * H); let sp = 0;   // (stack is reused)
    const seed = i => { if (label[i] !== best && !out[i]) { out[i] = 1; stack[sp++] = i; } };
    for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); } for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
    while (sp) { const i = stack[--sp], x = i % W; if (x > 0) seed(i - 1); if (x < W - 1) seed(i + 1); if (i >= W) seed(i - W); if (i < W * (H - 1)) seed(i + W); }
    const mask = new Uint8Array(W * H); let area = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (let i = 0; i < W * H; i++) if (!out[i]) { mask[i] = 1; area++; const x = i % W, y = (i / W) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x0 <= t || y0 <= t || x1 >= W - t - 1 || y1 >= H - t - 1) return { ok: false, reason: 'The object reaches the edge of the picture. Move back until there is free space all around it.' };
    if (area > 0.6 * W * H) return { ok: false, reason: 'Too close. Move back a little.' };
    if (x1 - x0 < 8 || y1 - y0 < 8) return { ok: false, reason: 'Too small in the picture. Move closer.' };
    return { ok: true, W, H, mask, bbox: { x0, y0, x1, y1 }, area, r, g, b, scale: S.scale };
  }

  // ---------- fingerprint ----------
  // byte 0      height/width, log scale
  // bytes 1-4   silhouette: width of 8 horizontal slices relative to the widest, 4 bits each
  // bytes 5-12  colour of the same 8 slices: hue 4 bits, saturation 2 bits, lightness relative to the object 2 bits
  // bytes 13-16 hue histogram of the whole object, 8 bins, 4 bits each
  // byte 17     share of coloured (non-grey) pixels 4 bits, mean lightness 4 bits
  function hsv(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let h = 0;
    if (d > 1e-6) { h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; if (h < 0) h += 6; }
    return { h: h / 6, s: mx > 0 ? d / mx : 0, v: mx / 255 };
  }
  const q = (v, levels) => Math.max(0, Math.min(levels - 1, Math.round(v * (levels - 1))));
  function fingerprint(seg) {
    const { W, mask, bbox: { x0, y0, x1, y1 }, r, g, b } = seg, h = y1 - y0 + 1, w = x1 - x0 + 1;
    const fp = new Uint8Array(FP_LEN);
    fp[0] = q((Math.max(-2, Math.min(2, Math.log2(h / w))) + 2) / 4, 256);
    const widths = [], cols = [], hist = new Float32Array(HBINS); let chroma = 0, n = 0, light = 0;
    for (let s = 0; s < SLICES; s++) {
      const ya = y0 + Math.floor(s * h / SLICES), yb = Math.max(ya + 1, y0 + Math.floor((s + 1) * h / SLICES));
      let cnt = 0, sr = 0, sg = 0, sb = 0;
      for (let y = ya; y < yb; y++) for (let x = x0; x <= x1; x++) { const o = y * W + x; if (!mask[o]) continue;
        cnt++; sr += r[o]; sg += g[o]; sb += b[o];
        const c = hsv(r[o], g[o], b[o]); n++; light += c.v;
        if (c.s > 0.22 && c.v > 0.15) { chroma++; hist[Math.floor(c.h * HBINS) % HBINS] += c.s; }
      }
      widths.push(cnt / (yb - ya)); cols.push(cnt ? hsv(sr / cnt, sg / cnt, sb / cnt) : { h: 0, s: 0, v: 0 });
    }
    const wmax = Math.max(...widths) || 1, vmean = light / (n || 1), hmax = Math.max(...hist) || 1;
    for (let s = 0; s < SLICES; s++) {
      const nib = q(widths[s] / wmax, 16); fp[1 + (s >> 1)] |= s & 1 ? nib : nib << 4;
      const c = cols[s], sat = c.s < 0.15 ? 0 : c.s < 0.35 ? 1 : c.s < 0.6 ? 2 : 3, rel = c.v - vmean, lv = rel < -0.15 ? 0 : rel < 0 ? 1 : rel < 0.15 ? 2 : 3;
      fp[5 + s] = ((Math.round(c.h * 16) % 16) << 4) | (sat << 2) | lv;
    }
    for (let i = 0; i < HBINS; i++) { const nib = q(hist[i] / hmax, 16); fp[13 + (i >> 1)] |= i & 1 ? nib : nib << 4; }
    fp[17] = (q(chroma / (n || 1), 16) << 4) | q(vmean, 16);
    return fp;
  }
  function unpack(fp) {
    const nibs = (o, k) => { const a = []; for (let i = 0; i < k; i++) a.push(i & 1 ? fp[o + (i >> 1)] & 15 : fp[o + (i >> 1)] >> 4); return a; };
    return { aspect: fp[0] / 255 * 4 - 2, widths: nibs(1, SLICES).map(v => v / 15), bands: [...fp.slice(5, 13)].map(v => ({ hue: v >> 4, sat: (v >> 2) & 3, lv: v & 3 })),
      hist: nibs(13, HBINS), chroma: (fp[17] >> 4) / 15, light: (fp[17] & 15) / 15 };
  }
  // 0 = identical … 1 = nothing in common
  function distance(fa, fb) {
    const a = unpack(fa), b = unpack(fb), clip = v => Math.min(1, v);
    const dA = clip(Math.abs(a.aspect - b.aspect) / 0.7);
    let dP = 0; for (let i = 0; i < SLICES; i++) dP += Math.abs(a.widths[i] - b.widths[i]); dP = clip(dP / SLICES / 0.25);
    let num = 0, den = 0; for (let i = 0; i < HBINS; i++) {   // hue histogram, tolerant of a one-bin shift (white balance)
      const near = Math.min(Math.abs(a.hist[i] - b.hist[i]), Math.abs(a.hist[i] - b.hist[(i + 1) % HBINS]) + 6, Math.abs(a.hist[i] - b.hist[(i + HBINS - 1) % HBINS]) + 6);
      num += near; den += a.hist[i] + b.hist[i];
    }
    const dH = (den ? clip(num / den * 1.6) : 0) * clip(Math.max(a.chroma, b.chroma) * 3);
    let dB = 0; for (let i = 0; i < SLICES; i++) {
      const x = a.bands[i], y = b.bands[i];
      if (x.sat >= 1 && y.sat >= 1) { const dh = Math.min((x.hue - y.hue + 16) % 16, (y.hue - x.hue + 16) % 16); dB += clip(dh / 3) * 0.8 + Math.abs(x.lv - y.lv) / 3 * 0.2; }
      else if (x.sat >= 2 || y.sat >= 2) dB += 1;
      else dB += Math.abs(x.lv - y.lv) / 3 * 0.6 + Math.abs(x.sat - y.sat) * 0.2;
    }
    dB /= SLICES;
    const dC = Math.abs(a.chroma - b.chroma), dL = Math.abs(a.light - b.light);
    return 0.22 * dA + 0.2 * dP + 0.2 * dH + 0.26 * dB + 0.07 * dC + 0.05 * dL;
  }
  const similarity = (a, b) => 1 - distance(a, b);
  // the most typical of several fingerprints (one per camera frame): steadier than any single frame
  function medoid(list) {
    let best = list[0], bd = 1e9;
    for (const a of list) { let d = 0; for (const b of list) d += distance(a, b); if (d < bd) { bd = d; best = a; } }
    return best;
  }
  function read(img) { const seg = segment(img); return seg.ok ? { ok: true, seg, fp: fingerprint(seg), kv: keyVector(seg) } : seg; }

  // ---------- entries ----------
  // NOTE body: [version][fingerprint 18][utf-8 text]         VIEW body: [version][fingerprint 18][author short 4][seq 2]
  const enc = new TextEncoder(), dec = new TextDecoder();
  const MAX_TEXT = 600, MAX_PAIR_TEXT = 600;      // bytes of note text; entries may hold 1000 bytes in all
  function noteBody(fp, text) { const t = enc.encode(text), b = new Uint8Array(1 + FP_LEN + t.length); b[0] = VERSION; b.set(fp, 1); b.set(t, 1 + FP_LEN); return b; }
  function viewBody(fp, short, seq) { const b = new Uint8Array(1 + FP_LEN + 6); b[0] = VERSION; b.set(fp, 1); b.set(short.slice(0, 4), 1 + FP_LEN); b[FP_LEN + 5] = seq >> 8; b[FP_LEN + 6] = seq & 255; return b; }
  // ---------- two-object notes ----------
  // The text is encrypted. The key is rebuilt from how the two objects look, and nothing about either object is
  // stored readable, so the note cannot even be matched to an object without having both in front of the camera.
  //
  // How a key comes out of something as inexact as a camera view:
  //   1. Each object gives 8 coarse numbers (shape and colour layout), scaled so that 1.0 = one "step".
  //   2. Writing: each number is rounded to a step; how far it was from the step centre is stored (it says where
  //      inside a step the object sits, not which step). Reading: subtract that, round: the same step comes out
  //      as long as the view is within half a step of the original.
  //   3. The 16 steps hide a random 14-byte secret through a Reed-Solomon codeword (2 parity bytes), so one of
  //      the 16 may still come out wrong.
  //   4. The secret goes through PBKDF2 (many rounds, so every guess is slow) and opens the text.
  // Strength: only as much as two objects' looks can differ: an estimated few thousand combinations, each costing
  // about a second to try. It keeps out everyone who merely carries the note; it does not keep out someone who
  // writes a program to try combinations for an hour. Three or more objects, or a typed word, would be stronger.
  const NF = 8, PAR = 2, cost = { rounds: 4000000 };   // PAR parity bytes: 1 of the 16 numbers may come out wrong (2 let other pairs open in tests); rounds: ~1 s per guess on a laptop
  // The 8 numbers, measured on the cut-out itself (finer than the 18-byte fingerprint), each divided by its step:
  //   height/width · width of the top quarter · width of the bottom quarter (both relative to the widest part)
  //   colour of the body (lower three quarters) as a point on the colour wheel, x and y · the same for the top
  //   quarter (a cap, a lid, a rim) · how light the body is
  function keyVector(seg) {
    const { W, mask, bbox: { x0, y0, x1, y1 }, r, g, b } = seg, h = y1 - y0 + 1, w = x1 - x0 + 1, cutY = y0 + Math.round(h / 4), botY = y0 + Math.round(3 * h / 4);
    let wTop = 0, wBot = 0, wMax = 0; const acc = [[0, 0, 0, 0], [0, 0, 0, 0]];   // [x, y, v, n] for top and body
    for (let y = y0; y <= y1; y++) { let cnt = 0; const a = acc[y < cutY ? 0 : 1];
      for (let x = x0; x <= x1; x++) { const o = y * W + x; if (!mask[o]) continue; cnt++; const c = hsv(r[o], g[o], b[o]), ang = 2 * Math.PI * c.h, s = c.v > 0.12 ? c.s : 0; a[0] += s * Math.cos(ang); a[1] += s * Math.sin(ang); a[2] += c.v; a[3]++; }
      if (cnt > wMax) wMax = cnt; if (y < cutY) wTop += cnt / (cutY - y0); else if (y >= botY) wBot += cnt / (y1 - botY + 1); }
    const top = acc[0], body = acc[1], nt = top[3] || 1, nb = body[3] || 1;
    return [Math.log2(h / w) / 0.5, wTop / wMax / 0.4, wBot / wMax / 0.4, body[0] / nb / 0.45, body[1] / nb / 0.45, top[0] / nt / 0.45, top[1] / nt / 0.45, body[2] / nb / 0.5];
  }
  const meanVector = list => { const m = new Array(NF).fill(0); for (const f of list) f.forEach((v, i) => { m[i] += v / list.length; }); return m; };
  const subtle = () => (typeof crypto !== 'undefined' && crypto.subtle) || null;
  async function slowKey(secret, salt) {
    const k = await subtle().importKey('raw', secret, 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt, iterations: cost.rounds }, k, 256));
  }
  const NONCE0 = new Uint8Array(24);   // each note has its own random secret and salt, so a fixed nonce is safe
  // viewsA / viewsB: one or more key vectors of each object (several steady views centre the steps better)
  async function pairBody(viewsA, viewsB, text) {
    const f = meanVector(viewsA).concat(meanVector(viewsB)), salt = nacl.randomBytes(8), secret = nacl.randomBytes(2 * NF - PAR), cw = RSC.encode(secret, PAR);
    const b = new Uint8Array(1 + 8 + NF + 2 * NF), offs = f.map(v => Math.max(0, Math.min(15, Math.round((v - Math.round(v) + 0.5) * 16 - 0.5))));
    b[0] = 4; b.set(salt, 1);
    for (let i = 0; i < 2 * NF; i++) { b[9 + (i >> 1)] |= i & 1 ? offs[i] : offs[i] << 4; b[9 + NF + i] = cw[i] ^ ((Math.round(f[i] - ((offs[i] + 0.5) / 16 - 0.5)) + 128) & 255); }
    const box = nacl.secretbox(enc.encode(text), NONCE0, await slowKey(secret, salt)), out = new Uint8Array(b.length + box.length);
    out.set(b); out.set(box, b.length); return out;
  }
  // Text, or null if these are not the two objects (or the views are too far from the original ones).
  // viewsX / viewsY: key vectors of the two objects in front of the camera, a few views each; either order.
  // Every combination of views is tried, and a number that sits close to the edge of its step is tried on both
  // sides. This costs nothing: a wrong combination almost never forms a valid codeword, so the slow key
  // derivation only runs for the few that do.
  async function openPair(note, viewsX, viewsY) {
    const offs = Array.from({ length: 2 * NF }, (_, i) => ((i & 1 ? note.offs[i >> 1] & 15 : note.offs[i >> 1] >> 4) + 0.5) / 16 - 0.5);
    const secrets = new Map(), seenSteps = new Set();
    for (const [P, Q] of [[viewsX, viewsY], [viewsY, viewsX]]) for (const p of P.slice(0, 4)) for (const q of Q.slice(0, 4)) {
      const d = p.concat(q).map((v, i) => v - offs[i]), base = d.map(Math.round);
      const edge = d.map((v, i) => [Math.abs(Math.abs(v - base[i]) - 0.5), i, v > base[i] ? 1 : -1]).filter(e => e[0] < 0.15).sort((x, y) => x[0] - y[0]).slice(0, 3);
      for (let m = 0; m < 1 << edge.length; m++) {
        const st = base.slice(); edge.forEach((e, k) => { if (m >> k & 1) st[e[1]] += e[2]; });
        const key = st.join(','); if (seenSteps.has(key)) continue; seenSteps.add(key);
        const cw = new Uint8Array(2 * NF); for (let i = 0; i < 2 * NF; i++) cw[i] = note.helper[i] ^ ((st[i] + 128) & 255);
        const secret = RSC.decode(cw, PAR); if (secret) secrets.set(hex(secret), secret);
      }
    }
    let tries = 0;
    for (const secret of secrets.values()) { if (++tries > 8) break; const t = nacl.secretbox.open(note.box, NONCE0, await slowKey(secret, note.salt)); if (t) return dec.decode(t); }
    return null;
  }
  function parseNote(body) {
    if (body.length > FP_LEN && body[0] === VERSION) return { fp: body.slice(1, 1 + FP_LEN), text: dec.decode(body.slice(1 + FP_LEN)) };
    if (body.length > 9 + 3 * NF + 16 && body[0] === 4) return { pair: true, salt: body.slice(1, 9), offs: body.slice(9, 9 + NF), helper: body.slice(9 + NF, 9 + 3 * NF), box: body.slice(9 + 3 * NF) };
    return null;
  }
  function parseView(body) { return body.length === FP_LEN + 7 && body[0] === VERSION ? { fp: body.slice(1, 1 + FP_LEN), short: body.slice(1 + FP_LEN, 5 + FP_LEN), seq: body[FP_LEN + 5] << 8 | body[FP_LEN + 6] } : null; }
  const hex = u8 => Array.from(u8, v => v.toString(16).padStart(2, '0')).join('');
  // every object note in the store, each with all the views (fingerprints) anybody has added to it
  function collect(store) {
    const notes = new Map(), views = [];
    for (const c of store.chains.values()) for (const e of c.entries) {
      if (!e.body) continue;                      // withdrawn or expired: nothing to read
      if (e.type === T_NOTE) { const n = parseNote(e.body); if (n) notes.set(hex(c.short) + ':' + e.seq, n.pair ? { short: c.short, seq: e.seq, ts: e.ts, pair: true, salt: n.salt, offs: n.offs, helper: n.helper, box: n.box, fps: [] } : { short: c.short, seq: e.seq, ts: e.ts, text: n.text, fps: [n.fp] }); }
      else if (e.type === T_VIEW) { const v = parseView(e.body); if (v) views.push(v); }
    }
    for (const v of views) { const n = notes.get(hex(v.short) + ':' + v.seq); if (n && !n.pair && n.fps.length < 12) n.fps.push(v.fp); }
    return [...notes.values()];
  }
  // notes ordered by how well any of their views matches fp
  function rank(fp, notes) {
    return notes.filter(n => !n.pair).map(n => ({ note: n, sim: Math.max(...n.fps.map(f => similarity(fp, f))) })).sort((a, b) => b.sim - a.sim);
  }
  const MATCH = 0.80, MAYBE = 0.68;   // similarity levels: "this is it" / "could be"; tuned on synthetic pictures only

  return { FP_LEN, T_NOTE, T_VIEW, MAX_TEXT, MATCH, MAYBE, segment, fingerprint, read, distance, similarity, medoid, unpack,
    noteBody, pairBody, openPair, keyVector, meanVector, pairCost: cost, MAX_PAIR_TEXT, viewBody, parseNote, parseView, collect, rank };
})();
if (typeof module !== 'undefined') module.exports = OBJ;
