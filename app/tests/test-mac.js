// Node test: two phones on one half-duplex sound channel, old send rules vs mac.js.
// Phone B holds 5 entries (3 fragments each); phone A has none and asks for them, as app.js does: a WANT when it
// hears B's beacon, WANT_FRAG for missing fragments, a WANT again for gaps. A phone hears nothing while it sends
// (and 250 ms after); two frames on the air at once are both lost; frames also get lost at random.
// Airtimes are the AUTO ones from modem.js: requests and beacons SILENT, first sends FAST, repeats SILENT.
// 'spare' rules: as 'new', but a request says how many pieces are still needed and is answered with new spare
// pieces (any 3 of an entry's pieces give it back, core.js), more of them the more were lost; once losses are
// known, first sends carry spares too. Matters most when requests themselves get lost.
// Usage: node tests/test-mac.js <roomnet dir>
const dir = process.argv[2] || '.', Mac = require(dir + '/mac.js');
let seed = 1; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const AIR = { WANT: 2.9, WANT_FRAG: 2.9, BEACON: 3.5, FRAG: 4.2, FRAG_R: 7.6 };
const N = 5, F = 3, DT = 50;

function run(rules, loss) {
  const spare = rules === 'spare', P = F; let rate = 0;
  const nodes = ['A', 'B'].map(name => ({ name, q: [], tx: null, muteUntil: 0, pauseUntil: 0, waitFrom: 0, startAt: 0, pick: null,
    mac: new Mac(rnd), nextBeacon: rnd() * 20000, lastGapAsk: 0, sentAt: new Map() }));
  const [A, B] = nodes, air = [];
  const have = new Set(), partial = new Map();
  let t = 0, known = 0, framesB = 0, collided = 0, lostRandom = 0, deaf = 0;
  const head = () => { let h = 0; while (have.has(h)) h++; return h; };
  const enqueue = (n, item) => { if (!n.q.some(x => x.key === item.key)) { n.q.push(item); n.q.sort((a, b) => a.prio - b.prio); } };
  const other = n => (n === A ? B : A);
  const sends = new Map();
  const sendEntry = (seq, mask, robust, need = 0) => {
    const again = t - (B.sentAt.get(seq) || -1e9) < 180000; B.sentAt.set(seq, t);
    if (!spare) { for (let i = 0; i < F; i++) if (mask & 1 << i) enqueue(B, { key: 'FRAG:' + seq + '/' + i, prio: 5, robust: robust || again, msg: { type: 'FRAG', seq, idx: i } }); return; }
    const s = sends.get(seq) || { x: P, n: 0 }; sends.set(seq, s);
    if (need && s.n) { const lost = Math.min(0.9, Math.max(0, 1 - Math.max(0, P - need) / s.n)); rate = Math.min(2, Math.max(0, 0.5 * rate + 0.5 * (1.3 * lost / (1 - lost) + 0.1))); }
    const add = (idx, prio, rob) => { enqueue(B, { key: 'FRAG:' + seq + '/' + idx, prio, robust: rob, msg: { type: 'FRAG', seq, idx } }); s.n++; };
    if (!need) { for (let i = 0; i < P; i++) add(i, 5, again); for (let i = 0; i < Math.round(P * rate); i++) add(s.x++, 6, again); rate *= 0.97; }
    else for (let i = 0; i < need + Math.ceil(need * rate); i++) add(s.x++, 5, true);
  };
  const askWant = from => { const key = 'WANT:' + from; if (rules !== 'old' && A.mac.recently(t, key)) return; enqueue(A, { key, prio: 2, msg: { type: 'WANT', from } }); };

  function receive(n, f) {                                    // n got frame f intact
    const m = f.msg;
    if (n === A && m.type === 'BEACON') { known = N; if (head() < N) askWant(head()); }
    if (n === B && m.type === 'WANT') for (let s = m.from; s < Math.min(N, m.from + 3); s++) sendEntry(s, 7, false);
    if (n === B && m.type === 'WANT_FRAG') sendEntry(m.seq, m.mask, true, spare ? m.need : 0);
    if (n === A && m.type === 'FRAG' && !have.has(m.seq)) {
      const p = partial.get(m.seq) || { parts: new Set(), last: 0, asked: 0 }; partial.set(m.seq, p);
      p.parts.add(m.idx); p.last = t; if (p.parts.size >= P) { have.add(m.seq); partial.delete(m.seq); }
    }
  }
  function checkPartials() {
    if (rules !== 'old' && (A.mac.quietFor(t) < 6000 || A.mac.awaiting(t))) return;
    if (t - A.lastGapAsk > 20000) { A.lastGapAsk = t; const h = head(); if ([...have].some(s => s > h)) askWant(h); }
    if (rules !== 'old' && !partial.size && head() < known) askWant(head());   // answer finished, peer has more: ask for the next batch now
    for (const [seq, p] of partial) {
      const wait = rules !== 'old' ? 6000 : 12000, cap = rules !== 'old' ? 6 : 4;
      if (t - p.last < wait || p.asked >= cap) continue;
      let mask = 0; for (let i = 0; i < F; i++) if (!p.parts.has(i)) mask |= 1 << i;
      const key = 'WANT_FRAG:' + seq; if (rules !== 'old' && A.mac.recently(t, key, 20000)) continue;
      p.asked++; p.last = t; enqueue(A, { key, prio: 2, msg: { type: 'WANT_FRAG', seq, mask, need: P - p.parts.size } });
    }
  }
  // requests are rebuilt when they go out: a WANT queued during an answer must not ask again for what arrived since
  function refresh(item) {
    const m = item.msg;
    if (m.type === 'WANT') { const h = head(); if (h >= N) return false; if (h > m.from) { m.from = h; item.key = 'WANT:' + h; } }
    if (m.type === 'WANT_FRAG') { const p = partial.get(m.seq); if (!p) return false; m.mask = 0; for (let i = 0; i < F; i++) if (!p.parts.has(i)) m.mask |= 1 << i; m.need = P - p.parts.size; if (m.need <= 0) return false; }
    return true;
  }
  // what n senses of the other phone's signal right now (needs ~150 ms of it, and n must not be sending)
  const busy = n => !n.tx && t >= n.muteUntil && air.some(f => f.from !== n && t - f.start >= 150 && t < f.end);

  for (t = 0; t < 900000 && head() < N; t += DT) {
    for (const n of nodes) {
      if (t >= n.nextBeacon) { n.nextBeacon = t + 20000 + rnd() * 10000; enqueue(n, { key: 'BEACON', prio: 3, msg: { type: 'BEACON' } }); }
      if (busy(n)) n.mac.heard(t);
      if (n.tx && t >= n.tx.end) { n.mac.done(t, n.tx.key); n.tx = null; n.muteUntil = t + 250; n.pauseUntil = t + 300 + rnd() * 300; }
      if (n.tx || t < n.pauseUntil || !n.q.length) { n.waitFrom = t; continue; }
      let item = null;
      if (rules === 'old') { if (!busy(n) || t - n.waitFrom >= 8000) item = n.q[0]; }
      else {
        // the pick, then a short random delay and one more look at the air before starting
        if (!n.pick) { const p = n.mac.pick(t, n.q); if (p) { n.pick = p; n.startAt = t + (n.mac.holding(t) ? 0 : rnd() * 600); } }
        else if (t >= n.startAt) { if (t - n.mac.heardAt >= 300) item = n.pick; n.pick = null; }
      }
      if (!item) continue;
      n.q.splice(n.q.indexOf(item), 1);
      if (rules !== 'old' && !refresh(item)) continue;
      const type = item.msg.type, dur = 1000 * (type === 'FRAG' ? (item.robust ? AIR.FRAG_R : AIR.FRAG) : AIR[type]);
      const f = { from: n, key: item.key, msg: item.msg, start: t, end: t + dur, fast: type === 'FRAG' && !item.robust };
      for (const g of air) if (g.end > t) { g.collided = true; f.collided = true; }
      air.push(f); n.tx = f; if (n === B) framesB++;
    }
    // frames that ended this step
    for (let i = air.length - 1; i >= 0; i--) { const f = air[i]; if (f.end > t) continue; air.splice(i, 1);
      const r = other(f.from), rxDeaf = (r.tx && r.tx.start < f.end) || r.muteUntil > f.start || air.some(g => g.from === r && g.start < f.end);
      if (rxDeaf) { if (f.from === B) deaf++; continue; }
      r.mac.heard(t);
      if (f.collided) { if (f.from === B) collided++; continue; }
      if (rnd() < (f.from === A && loss.req !== undefined ? loss.req : f.fast ? loss.fast : loss.silent)) { if (f.from === B) lostRandom++; continue; }
      receive(r, f);
    }
    if (t % 500 === 0) checkPartials();
  }
  return { done: head() >= N, time: t / 1000, framesB, collided, deaf, lostRandom };
}

const median = a => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
let ok = true;
for (const [name, loss] of [['no random loss', { fast: 0, silent: 0 }], ['fast 30 % lost, silent 10 %', { fast: 0.3, silent: 0.1 }], ['fast 50 % lost, silent 20 %', { fast: 0.5, silent: 0.2 }],
                            ['fast 50 % lost, silent 20 %, and 40 % of requests lost', { fast: 0.5, silent: 0.2, req: 0.4 }]]) {
  console.log(name);
  const res = {};
  for (const rules of ['old', 'new', 'spare']) {
    const rs = []; for (let k = 0; k < 40; k++) { seed = 1000 + k; rs.push(run(rules, loss)); }
    const sum = key => rs.reduce((a, r) => a + r[key], 0);
    res[rules] = median(rs.map(r => r.time));
    console.log('  ' + rules + ' rules: all 5 entries in ' + rs.filter(r => r.done).length + '/40 runs · median ' + res[rules].toFixed(0) + ' s · phone frames sent ' + sum('framesB') +
      ', lost to collision ' + sum('collided') + ', receiver was sending ' + sum('deaf') + ', lost at random ' + sum('lostRandom'));
  }
  if (!(res.new < res.old)) ok = false;
  if (res.spare > 1.08 * res.new || (loss.req && !(res.spare < res.new))) ok = false;
}
if (!ok) { console.log('FAIL: new rules not faster than old, or spare pieces slower than asking for pieces by number'); process.exit(1); }
console.log('mac tests passed');
