// node tests/test-pair-storage.js "$PWD"
// Confirm contacts through ROOM.pair and force a failed write at the last step.
// This uses throwaway profiles. No browser storage or real audio is touched.
const assert = require('node:assert/strict');
process.env.BURSTS ??= '1';
const { run, withCodec } = require('./test-delivery.js');

withCodec(async (duration, gg) => {
  const result = await run({ limit: 240, room: 'desk', noise: .33, pair(a, b) {
    const A = a.room, B = b.room;
    const { b64, hex, shortOf } = a.rn;
    const cid = hex(shortOf(B.id.pub));
    let round = 0, rotated, recvAt;
    const start = () => { A.pair.start(); B.pair.start(); };
    start();
    return () => {
      if (round === 3) return true;
      const x = A.pair.found()[0], y = B.pair.found()[0];
      if (!x || !y) return false;
      assert.equal(x.cid, cid);
      assert.equal(x.code, y.code);
      const storage = A.priv.ls, before = storage.getItem('rn.priv');
      const previous = A.priv.contact(cid), originalWrite = storage.setItem;
      storage.setItem = () => { throw new Error('Quota exceeded'); };
      try {
        assert.equal(A.pair.confirm(x.k, 'Unsaved'), null);
        assert(A.pair.error && A.pair.on, 'show the error and let the user retry');
        assert(!A.pair.found()[0].added);
        assert.equal(A.priv.contact(cid), previous, 'no new in-memory contact on failed write');
        assert.equal(storage.getItem('rn.priv'), before, 'keep existing contacts intact');
      } finally { storage.setItem = originalWrite; }

      assert.equal(A.pair.confirm(x.k, round ? undefined : 'Test B'), cid);
      assert(!A.pair.error && A.pair.found()[0].added);
      assert.equal(B.pair.confirm(y.k, 'Test A'), y.cid);
      A.pair.stop(); B.pair.stop();
      assert(A.priv.refresh());
      const contact = A.priv.contact(cid);
      assert.equal(contact.name, 'Test B');
      assert.equal(contact.code, x.code);
      if (!round) {
        const [note] = B.priv.rotate(true);
        assert(A.priv.open(note));
        rotated = A.priv.contact(cid).recv;
        recvAt = A.priv.contact(cid).recvAt;
        assert(recvAt && rotated !== contact.box, 'rotation must change the receiving key');
        assert.equal(rotated, b64(B.priv.receive.pub));
      } else if (round === 1) {
        assert.equal(contact.recv, rotated, 'same contact keeps its rotated key');
        assert.equal(contact.recvAt, recvAt, 'same contact keeps key freshness');
        B.priv.reset(); // same posting identity, different private messaging keys
      } else {
        assert.equal(contact.recv, b64(B.priv.lasting.pub));
        assert.notEqual(contact.recv, rotated);
        assert.equal(contact.recvAt, undefined, 'a changed key cannot inherit old freshness');
      }
      if (++round === 3) return true;
      start();
      return false;
    };
  } }, 1, duration, gg);
  assert(Number.isFinite(result.seconds), 'pairing did not finish');
  console.log('Pairing storage tests passed (quota rollback, retry, reload, key rotation and reset)');
}).catch(e => { console.error(e); process.exitCode = 1; });
