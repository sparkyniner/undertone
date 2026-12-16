// A phone that gates quiet input to zero must still take its turn replying.
const assert = require('node:assert/strict');
global.RS = require('../rs.js');
const Air = require('../air.js');

for (const rate of [44100, 48000]) {
  const air = new Air(rate, 17062.5);
  const packet = Uint8Array.from({length: 28}, (_, i) => i + 1);
  const signal = air.encode(packet, 'C32', 0.05);
  const frames = [];
  air.onFrame = bytes => frames.push(bytes);
  air.feed(new Float32Array(rate));
  assert(!air.busy, 'quiet before first transmission');
  for (let round = 1; round <= 2; round++) {
    const middle = Math.floor(signal.length / 2);
    air.feed(signal.subarray(0, middle));
    assert(air.busy, 'must wait during a real signal');
    air.feed(signal.subarray(middle));
    air.feed(new Float32Array(rate * 1.5));
    assert.equal(frames.length, round);
    assert.deepEqual(frames[round - 1], packet);
    assert(!air.frameBusy, 'receiver completed the frame');
    assert(!air.busy, 'exact silence after a packet must allow a reply');
  }
  console.log('Gated microphone input passed at ' + rate + ' Hz');
}
