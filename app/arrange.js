// arrange.js — pure logic for storing a pointer in a scene.
// A scene is a list of distinct objects left→right; each may also carry an orientation bit
// (upright / lying). Capacity = floor(log2(n!)) + k bits, k = number of orientable objects.
// Payload layout: [author-prefix a bits][seq s bits][checksum c bits]. Needs ≥ 8 bits.
// Depends on RN (core.js) for hashing.

const ARR = (() => {
  const fact = n => { let r = 1n; for (let i = 2n; i <= BigInt(n); i++) r *= i; return r; };
  const log2floor = f => { let b = 0; while (f > 1n) { f >>= 1n; b++; } return b; };
  const capacityBits = (n, k = 0) => log2floor(fact(n)) + k;

  // integer <-> permutation of 0..n-1 (Lehmer code)
  const toPerm = (v, n) => {
    v = BigInt(v); const items = [...Array(n).keys()], out = [];
    for (let i = n; i >= 1; i--) { const f = fact(i - 1); const idx = Number(v / f); v %= f; out.push(items.splice(idx, 1)[0]); }
    return out;
  };
  const fromPerm = perm => {
    const n = perm.length, items = [...Array(n).keys()]; let v = 0n;
    for (let i = 0; i < n; i++) { const idx = items.indexOf(perm[i]); v += BigInt(idx) * fact(n - 1 - i); items.splice(idx, 1); }
    return v;
  };

  const layout = C => {
    if (C < 8) return null;
    const c = C >= 28 ? 8 : C >= 16 ? 5 : 4, D = C - c;
    const s = Math.min(10, Math.max(2, Math.floor(D / 3))), a = D - s;
    return { C, c, D, a, s };
  };
  const checksum = (data, D, c) => {
    const h = RN.sha(RN.enc.encode(data.toString() + '/' + D));
    let v = 0; for (let i = 0; i < c; i++) v = (v << 1) | ((h[i >> 3] >> (7 - (i & 7))) & 1);
    return v;
  };
  const prefixOf = (short, bits) => Number(BigInt('0x' + RN.hex(short)) >> BigInt(32 - bits));
  const matchesPrefix = (short, prefix, bits) => prefixOf(short, bits) === prefix;

  const encodePointer = (C, short, seq) => {
    const L = layout(C); if (!L) return null;
    const prefix = prefixOf(short, L.a), sq = Math.min(seq, (1 << L.s) - 1);
    const data = (BigInt(prefix) << BigInt(L.s)) | BigInt(sq);
    return { value: (data << BigInt(L.c)) | BigInt(checksum(data, L.D, L.c)), layout: L, prefix, seq: sq };
  };
  const decodePointer = (C, value) => {
    const L = layout(C); if (!L) return { ok: false, reason: 'not enough capacity: add an object, or use elongated ones' };
    const v = BigInt(value);
    if (v >= (1n << BigInt(L.C))) return { ok: false, reason: 'no message in this arrangement' };
    const cs = Number(v & ((1n << BigInt(L.c)) - 1n)), data = v >> BigInt(L.c);
    if (cs !== checksum(data, L.D, L.c)) return { ok: false, reason: 'no message here (or the scene was disturbed)' };
    return { ok: true, prefix: Number(data >> BigInt(L.s)), prefixBits: L.a, seq: Number(data & ((1n << BigInt(L.s)) - 1n)), layout: L };
  };

  // ---- scenes ----
  // items: [{ id, flip }] in observed left→right order; flip = 0 upright, 1 lying, null = not orientable.
  const sortedIds = items => items.map(i => i.id).sort();
  const sceneValue = items => {
    const s = sortedIds(items), perm = items.map(i => s.indexOf(i.id));
    const orient = [...items].sort((a, b) => a.id < b.id ? -1 : 1).filter(i => i.flip !== null);
    let v = fromPerm(perm);
    for (const o of orient) v = (v << 1n) | BigInt(o.flip);
    return { v, n: items.length, k: orient.length, sorted: s };
  };
  const readScene = items => {
    if (items.length < 2) return { n: items.length, k: 0, C: 0, ok: false, reason: 'need more distinct objects' };
    const { v, n, k } = sceneValue(items), C = capacityBits(n, k);
    return { n, k, C, ...decodePointer(C, v) };
  };
  // target arrangement that stores the pointer: [{ id, flip }] left→right
  const planWrite = (items, short, seq) => {
    const n = items.length, orientable = [...items].sort((a, b) => a.id < b.id ? -1 : 1).filter(i => i.flip !== null);
    const k = orientable.length, C = capacityBits(n, k), enc = encodePointer(C, short, seq);
    if (!enc) return null;
    const s = sortedIds(items);
    const permV = enc.value >> BigInt(k), bits = Number(enc.value & ((1n << BigInt(k)) - 1n));
    const perm = toPerm(permV, n);
    const flipOf = {}; orientable.forEach((o, i) => flipOf[o.id] = (bits >> (k - 1 - i)) & 1);
    const target = perm.map(i => ({ id: s[i], flip: flipOf[s[i]] ?? null }));
    return { target, moves: movesBetween(items, target), enc, C };
  };
  const movesBetween = (current, target) => {
    const cur = current.map(i => i.id), moves = [];
    for (let i = 0; i < target.length; i++) {
      if (cur[i] === target[i].id) continue;
      const j = cur.indexOf(target[i].id);
      cur.splice(j, 1); cur.splice(i, 0, target[i].id);
      moves.push({ kind: 'move', what: target[i].id, to: i, rightOf: cur[i - 1] || null });
    }
    for (const t of target) {
      const c = current.find(i => i.id === t.id);
      if (t.flip !== null && c && c.flip !== t.flip) moves.push({ kind: t.flip ? 'lay' : 'stand', what: t.id });
    }
    return moves;
  };
  const sameArrangement = (items, target) => items.length === target.length && items.every((it, i) => it.id === target[i].id && (target[i].flip === null || it.flip === target[i].flip));

  return { fact, capacityBits, toPerm, fromPerm, layout, encodePointer, decodePointer, matchesPrefix, prefixOf,
           sortedIds, sceneValue, readScene, planWrite, movesBetween, sameArrangement };
})();
if (typeof module !== 'undefined') module.exports = ARR;
