// node tests/test-pair.js "$PWD" [trials]
// Time from the second tap on Add contact to two matching, confirmed contacts.
// LIMIT=90 sets the pairing budget in seconds. REPORT=1 measures older releases
// without failing on timeouts. CASE=... filters cases. SAMPLES=1 uses waveforms
// through the desk channel instead of packet erasures. RING=1 selects ringtone.
const assert = require('node:assert/strict');
process.env.BURSTS ??= '1';
const { run, withCodec } = require('./test-delivery.js');
const trials = +process.argv[3] || 20;
const limit = +(process.env.LIMIT || 90);
assert(Number.isFinite(limit) && limit > 0);
const samples = process.env.SAMPLES === '1', report = process.env.REPORT === '1';
const adaptive = process.env.RING !== '1' && process.env.BURSTS === '1';

const cases = [
  { name: 'simultaneous', exchange: true },
  { name: 'second opens 4 s later', stagger: 4 },
  { name: 'second opens 8 s later', stagger: 8 },
  { name: 'pending post, second opens 8 s later', stagger: 8, pending: true },
  { name: 'first commitment lost', lose: 'commit' },
  { name: 'first reveal lost', lose: 'sign' },
  { name: 'close first immediately', early: true },
  { name: 'close first immediately, 4 s later', early: true, stagger: 4 }
];
if (adaptive) cases.push({ name: 'all C32 lost', fallback: true });
if (!samples) cases.push({ name: '20% loss', loss: .2 });

async function trial(c, seed, duration, gg) {
  const delay = c.stagger || 0;
  let paired = Infinity, erased = 0, normal = 0;
  const result = await run({
    room: 'desk', noise: .33, loss: c.loss,
    limit: delay + limit + (c.exchange ? 240 : 0),
    erase(frame, mode) {
      if (frame.type !== 'PAIR') return false;
      if (mode === 'ULTRASOUND') normal++;
      if ((c.fallback && mode === 'C32') || (c.lose && !erased && frame[c.lose])) {
        erased++;
        return true;
      }
      return false;
    },
    pair(a, b, clock) {
      const { hex, shortOf, b64 } = a.rn;
      const peers = [a, b].map(({ room }, i) => {
        const other = i ? a.room : b.room;
        return { room, other, cid: hex(shortOf(other.id.pub)), confirmed: false };
      });
      if (c.pending) a.post('Post waiting to be delivered');
      a.room.pair.start();
      if (delay) clock.later(() => b.room.pair.start(), 1000 * delay);
      else b.room.pair.start();
      let code, sent = 0;
      return () => {
        if (!Number.isFinite(paired)) {
          const elapsed = clock.now / 1000 - delay;
          if (elapsed > limit) return false;
          const found = peers.map(p => p.room.pair.found()[0]);
          for (const [i, p] of peers.entries()) {
            if (p.confirmed) continue;
            assert.equal(p.room.priv.contact(p.cid), undefined, 'never add automatically');
            const f = found[i];
            if (!f) continue;
            assert.equal(f.cid, p.cid);
            assert.match(f.code, /^\d{3} \d{3}$/);
            code ??= f.code;
            assert.equal(f.code, code, 'screens disagree');
            // A deliberately impatient user may press Done as soon as one code
            // appears. This is a regression test, never advice to skip comparison.
            if (!c.early && !found.every(Boolean)) continue;
            assert.equal(p.room.pair.confirm(f.k), p.cid);
            p.room.pair.stop();
            assert(p.room.priv.refresh(), 'reload contacts from simulated local storage');
            const saved = p.room.priv.contact(p.cid);
            assert.equal(saved.code, code);
            assert.equal(saved.sign, b64(p.other.id.pub));
            assert.equal(saved.box, b64(p.other.priv.lasting.pub));
            p.confirmed = true;
          }
          if (!peers.every(p => p.confirmed)) return false;
          paired = elapsed;
        }
        if (!c.exchange) return true;
        // Send a real message each way using the contacts just established.
        // Keep this separate from the reported pairing time.
        for (const [i, p] of peers.entries()) {
          const text = 'Test message ' + i;
          if (sent === i) {
            p.room.sendPrivate('c:' + p.cid, text);
            sent++;
          }
          const thread = p.other.priv.s.threads['c:' + peers[1-i].cid] || [];
          const received = thread.filter(m => m.dir === 'in');
          if (!received.length) return false;
          assert.equal(received.length, 1);
          assert.equal(received[0].text, text);
        }
        return true;
      };
    }
  }, seed, duration, gg);
  if (Number.isFinite(paired)) {
    assert(Number.isFinite(result.seconds), 'paired devices failed to exchange private messages');
    if (c.lose) assert.equal(erased, 1);
    // Count attempts at the transmitter. Collisions can lose every C32
    // frame before the erasure hook at the receiving end.
    if (c.fallback && !report) assert(result.c32 && normal, 'must recover on ggwave after C32 loss');
  }
  return paired;
}

withCodec(async (duration, gg) => {
  for (const c of cases) {
    if (process.env.CASE && !c.name.includes(process.env.CASE)) continue;
    const t = [];
    for (let s = 1; s <= trials; s++) t.push(await trial(c, s, duration, gg));
    t.sort((a, b) => a - b);
    const done = t.filter(Number.isFinite).length;
    const percentile = q => t[Math.ceil(q * trials) - 1].toFixed(1);
    console.log(c.name + ': ' + done + '/' + trials + ' within ' + limit + ' s, ' +
      t.filter(n => n <= 30).length + ' by 30 s, median ' + percentile(.5) + ' s, p90 ' + percentile(.9) + ' s');
    if (!report && (!c.loss || trials >= 20)) {
      assert(done >= trials * (c.loss ? .90 : 1), c.name);
    }
  }
}).catch(e => { console.error(e); process.exitCode = 1; });
