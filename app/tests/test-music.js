// node tests/test-music.js "$PWD" [optional-48k-mono.f32 ...]
// No speaker, microphone, network, or external test files required.
'use strict';
const assert = require('node:assert/strict');
const dir = require('node:path').resolve(process.argv[2] || process.cwd());
const Song = require(dir + '/music.js');
const {channel, scene, rng} = require(dir + '/tests/channel.js');
const fs = Song.fs;
const samples = n => Math.round(Song.seconds(n)*fs);
const bytes = n => {
  const r = rng(123+n);
  return Uint8Array.from({length:n}, () => 256*r());
};

// Broadband material with a changing envelope, bass and low harmonics.
// Explicit seeds make room tests independent of test order.
function source(length, seed) {
  const r = rng(seed), x = new Float32Array(length);
  let lag = 0;
  for (let i=0;i<length;i++) {
    const t = i/fs;
    lag = .85*lag + .15*(2*r()-1);
    x[i] = (.8+.2*Math.sin(12*t))*(.16*Math.cos(2*Math.PI*220*t)+.13*Math.cos(2*Math.PI*880*t)+.88*lag);
  }
  return x;
}

// The only decoder input is a stream of irregularly sized mono PCM blocks.
// It sees neither the source, packet size, time offset, nor copy count.
function receive(x, onSync) {
  const reader = new Song.Reader(onSync), sizes = [1,193,4096,1023,8099,257];
  for (let i=0,j=0;i<x.length;j++) {
    const n = sizes[j%sizes.length], got = reader.push(x.subarray(i,i+n));
    if (got) return got;
    i += n;
  }
  return null;
}

assert.equal(fs,48000);
assert.deepEqual(Song.lengths,[76,100,148,244,436,820,1076]);
for (const n of Song.lengths) {
  const msg = bytes(n), x = source(samples(n),41+n);
  const info = Song.encode([x],msg);
  assert.equal(info.copies,1);
  assert.equal(info.duration,Song.seconds(n));
  // Include an arbitrary leading offset, volume change and 16-bit quantization.
  const delay = n*13+5, out = new Float32Array(delay+x.length);
  for (let i=0;i<x.length;i++) out[i+delay] = Math.round(x[i]*13000)/32768;
  let acquired = false;
  const got = receive(out, s => { if (Math.abs(s.at-info.start-delay/fs)<.1) acquired = true; });
  assert.deepEqual(got,msg,'Blind recovery failed for '+n+' bytes');
  assert.ok(acquired);
}
console.log('All seven encrypted message sizes recovered from offset, quantized PCM.');

const msg = bytes(76), span = samples(msg.length);
{
  const raw = source(span,41);
  assert.equal(receive(raw),null);
  assert.throws(() => Song.encode([raw.subarray(1)],msg),/longer|short/i);
  assert.throws(() => Song.encode([raw],bytes(75)),/size|length/i);
  const quiet = new Float32Array(span);
  try { Song.encode([quiet],msg); } catch (e) { assert.match(e.message,/silent|quiet|sound|music|energy/i); }
  assert.ok(quiet.every(x=>x===0),'A silent track must stay silent');
  assert.equal(receive(quiet),null);
  Song.encode([raw],msg);
  assert.equal(receive(raw.subarray(0,span/2)),null);
  for (const rate of [48000,44100]) {
    const config = scene('desk',3,{noise:.03,ppm:75,outFs:rate,lead:.34271});
    let y = channel(raw,fs,config);
    if (rate!==fs) y = channel(y,rate,{outFs:fs,lead:0,tail:0});
    assert.deepEqual(receive(y),msg,'Echo, noise and sample clock mismatch at '+rate);
  }
}
console.log('Short and unsupported inputs rejected. Silence and unmarked audio produced no message. Both simulated sample rates passed.');

{
  const left = source(span+4*fs,104), right = source(left.length,208);
  left.fill(0,0,2*fs); right.fill(0,0,2*fs);
  const l = left.slice(), r = right.slice();
  const info = Song.encode([left,right],msg);
  assert.ok(info.start>=1.8,'Skip the silent introduction');
  const a = Math.round(info.start*fs), b = a+span;
  for (const [x,before] of [[left,l],[right,r]]) {
    assert.deepEqual(x.subarray(0,a),before.subarray(0,a));
    assert.deepEqual(x.subarray(b),before.subarray(b));
    assert.ok(x.some((v,i)=>v!==before[i]));
    assert.ok(x.every(Number.isFinite));
  }
  assert.ok(left.some((v,i)=>v!==right[i]),'Stereo was collapsed');
  assert.deepEqual(receive(Song.monoOf([left,right])),msg);
}
console.log('Stereo channels preserved. Downmix recovered the message after a silent intro.');

{
  const x = source(3*span,41);
  assert.equal(Song.encode([x],msg).copies,3);
  // Erase complementary stretches of two copies, preserving their headers.
  // Both are individually unreadable. A third intact copy permits late joins.
  const mid = Math.floor(.58*span);
  x.fill(0,mid,span);
  x.fill(0,span+Math.floor(.16*span),span+mid);
  assert.equal(receive(x.subarray(0,span)),null);
  assert.equal(receive(x.subarray(span,2*span)),null);
  const missed=[];
  const reader=new Song.Reader(undefined,info=>missed.push(info.copies));
  assert.deepEqual(reader.push(x.subarray(0,2*span)),msg);
  assert.deepEqual(missed,[1]);
  assert.deepEqual(receive(x.subarray(2*span-379)),msg);
}
console.log('Two damaged copies recovered together. Late reader recovered the final copy.');

// Each parity pattern works independently. A late join is possible on
// a longer song, even when listening starts after the first three copies.
{
  const x=source(5*span,50);
  const info=Song.encode([x],msg);
  assert.equal(info.copies,5);
  for (const k of [1,3,4]) assert.deepEqual(receive(x.subarray(k*span,(k+1)*span)),msg);
  const y=source(span*2,43);
  y.fill(0,0,3*fs);
  const delayed=Song.encode([y],msg);
  assert.ok(delayed.start>2.9);
  assert.deepEqual(receive(y),msg);
}
console.log('Both parity patterns work alone, including late joins and a silent intro.');

// With no space for a full second copy, the end of the track can still
// supply extra parity. Destroy half the data after the first sync word.
{
  const r=rng(84), x=Float32Array.from({length:fs*18},()=>r()*.35-.175);
  const payload=Uint8Array.from({length:76},()=>r()*256);
  const info=Song.encode([x],payload);
  assert.equal(info.copies,1);
  assert.ok(info.repair>6 && info.repair<7);
  x.fill(0,Math.floor(.29*span),Math.floor(.79*span));
  assert.equal(receive(x.subarray(0,span)),null);
  const starts=[];
  assert.deepEqual(receive(x,event=>starts.push(event.repair)),payload);
  assert.deepEqual(starts,[false,true]);
}
console.log('Extra parity on a short track recovered a damaged packet.');

for (const file of process.argv.slice(3)) {
  const data = require('node:fs').readFileSync(file);
  assert.equal(data.length%4,0,'Expected raw mono Float32 PCM at 48 kHz');
  const x = new Float32Array(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength));
  assert.equal(receive(x),null,'Source already carries a message');
  const info = Song.encode([x],msg);
  assert.deepEqual(receive(x),msg,'Message did not survive in '+file);
  console.log(file,'recovered',msg.length,'bytes with',info.copies,'copies encoded');
}
