// node tests/test-delivery.js "$PWD" [trials]
// Exercise the actual browser queue, timers, retries, reassembly and verification in two
// independent app instances with virtual time, mock DOM, storage and acoustic channel.
// A frame occupies the channel for its measured ggwave duration. Overlap destroys both
// frames. The receiver senses a carrier after 150 ms and cannot listen during TX or the
// next 250 ms. Losses include control packets. This tests delivery, not microphone quality.
const fs = require('fs'), vm = require('vm'), assert = require('assert/strict');
const dir = process.argv[2], trials = Number(process.argv[3] || 20);
assert(Number.isInteger(trials) && trials > 0);
// Optional SAMPLES=1 replaces random erasures with actual ggwave waveforms,
// fixed reflections per direction, random noise and the app's decoder.
// BURSTS=1 exercises the adaptive v23 path. The original suite explicitly
// keeps the ggwave-only option to retain its retry and repeat assertions.
// RING=1 exercises the audible-only option, even with other saved transport
// settings. SAMPLES=1 runs the real mixer, room impulse response and receiver.
const ring = process.env.RING === '1';
const bursts = ring || process.env.BURSTS === '1';
const samples = process.env.SAMPLES === '1';
const { channel, scene } = require(dir + '/tests/channel.js');
const nacl = require(dir + '/lib/nacl-fast.min.js');
// Share the DSP code across trials. Per-sample calls through a VM proxy for
// Math are very expensive. Each phone still owns all its decoder state.
global.Air = require(dir + '/air.js');
global.RS = require(dir + '/rs.js');
global.JamWatch = require(dir + '/jam.js').JamWatch;
global.LongSync = require(dir + '/longsync.js');
global.WaveCombiner = require(dir + '/combine.js');
const Modem = vm.runInThisContext(fs.readFileSync(dir + '/modem.js', 'utf8') + ';Modem');
const scripts = ['core', 'seal', 'jam', 'mac', 'app'].map(name =>
  new vm.Script(fs.readFileSync(dir + '/' + name + '.js', 'utf8'), { filename: name + '.js' }));
const random = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
// Deterministic test-only entropy for throwaway identities and anonymous sessions.
// Keep it independent from simulated channel loss and each scheduler's random delays.
function bytes(seed) {
  const rnd = random(seed);
  return array => {
    for (let i = 0; i < array.length; i++) array[i] = Math.floor(256 * rnd());
    return array;
  };
}
const clockStart = 1800000000000;
const noop = () => {};

function phone(name, clock, seed) {
  const mem = new Map(), elements = new Map(), errors = [];
  const el = () => ({ style: {}, value: '', children: [], classList: { add: noop, toggle: noop },
    firstChild: { style: {} }, lastChild: {}, addEventListener: noop, prepend(row) {
      if (/tx failed|could not start/.test(row.textContent)) errors.push(row.textContent);
      if (process.env.TRACE) console.log(clock.now, name, row.textContent);
    } });
  function get(id) {
    if (!elements.has(id)) elements.set(id, el());
    return elements.get(id);
  }
  get('busy').value = '0.05'; get('ttl').value = '0';
  const ctx = vm.createContext({
    Modem, Uint8Array, Int8Array, Float32Array, Air: require(dir + '/air.js'), RS: require(dir + '/rs.js'), TextEncoder, TextDecoder, atob, btoa, nacl, crypto: { getRandomValues: bytes(seed * 17) }, console,
    Math: Object.assign(Object.create(Math), { random: random(seed) }),
    Date: class extends Date { static now() { return clockStart + clock.now; } toLocaleTimeString() { return ''; } },
    performance: { now: () => clock.now }, setTimeout: clock.later, setInterval(fn, ms) {
      const tick = () => { fn(); clock.later(tick, ms); }; clock.later(tick, ms);
    },
    document: { getElementById: get, createElement: el, querySelectorAll: () => [], body: el(), addEventListener: noop },
    localStorage: { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) },
    location: { hash: '' }, history: { replaceState: noop }, navigator: {},
    addEventListener: noop, scrollTo: noop, alert(msg) { throw Error(msg); },
    ggwave_factory: () => new Promise(noop) // The page's separate audio self-test is out of scope.
  });
  ctx.window = ctx;
  for (const script of scripts) script.runInContext(ctx);
  const room = ctx.ROOM, modem = room._test.modem;
  for (const [id, value] of [['band', 'LOW'], ['protocol', 'ULTRASOUND']]) {
    get(id).value = value; get(id).onchange({ target: get(id) });
  }
  modem.start = async () => { modem.ctx = { sampleRate: 48000 }; modem.started = true; };
  return { room, modem, name, errors, rn: vm.runInContext('RN', ctx),
    setting(id,value) { get(id).value = value; get(id).onchange({target:get(id)}); },
    ringtone() { get('ringtone').checked = true; get('ringtone').onchange(); },
    compress() { get('compress').checked = true; },
    range(n) { get('reach').value = String(n); get('reach').onchange({target:get('reach')}); },
    post(text) { get('compose').value = text; get('post').onclick(); } };
}

async function run(scenario, seed, duration, gg) {
  nacl.setPRNG(bytes(seed * 9389));
  const events = [], clock = { now: 0, later(fn, ms = 0) { events.push({ time: clock.now + ms, fn }); } };
  const a = phone('A', clock, seed * 729), b = phone('B', clock, seed * 1811);
  for (const p of [a,b]) {
    p.setting('bursts', !bursts || scenario.legacy === p.name ? 'off' : scenario.cap || 'auto');
    if (ring) {
      p.range(4); p.ringtone();
      assert.equal(p.modem.protocol, 'RING');
    }
    if (scenario.compress) p.compress();
    if (samples && bursts) for (const band of ['LOW','HIGH','AUD']) p.modem._air(band);
  }
  if (scenario.manual) for (const p of [a,b]) p.range(scenario.manual);
  assert.equal(a.room.settings.band, 'LOW'); assert.equal(b.room.settings.band, 'LOW');
  const { hex, shortOf, wire, dec } = a.rn;
  const rng = random(seed * 6737), counts = {}, damaged = new Set();
  let collisions = 0, dropped = 0, frames = 0, extras = 0, fastData = 0, repairData = 0;
  function connect(src, dst) {
    const m = src.modem;
    if (samples) {
      const p = gg.getDefaultParameters(); p.soundMarkerThreshold = 4;
      m.gg = gg; m.inst = gg.init(p);
    }
    const busy = () => !!dst.tx && clock.now - dst.tx.start >= 150 && clock.now >= (src.muted || 0);
    Object.defineProperties(m, { receiving: { get: busy }, reading: { get: busy } });
    m.busy = busy;
    m.send = (bytes, mode, band, fast = false, copies = 1, second = null) => new Promise(resolve => {
      if (ring) {
        assert.equal(mode,'RING','unexpected fallback');
        assert.equal(band,'AUD'); assert.equal(copies,1); assert(!fast && !second);
      }
      const coherent = ring ? !!wire.readBurst(bytes) : ['C32','C64','C96','S96'].includes(mode);
      let f = mode === 'S96' ? wire.readSprint(bytes) : coherent ? wire.readBurst(bytes) : wire.parse(bytes);
      if (!f && mode === 'C32' && scenario.pair) {
        // Pairing uses a checked control packet, not a fragment window.
        f = wire.parse(bytes);
        assert.ok(f?.checked && f.type === 'PAIR', 'invalid C32 pairing control frame');
      }
      if (ring && !coherent) assert.ok(f?.checked, 'unchecked audible control frame');
      if (coherent) {
        assert.ok(bursts && !scenario.legacy && !scenario.manual);
        assert.equal(copies, 1); assert.equal(fast, false);
        if (scenario.cap) assert.equal(mode, 'C32');
      }
      if ((!ring && ((!coherent && mode !== 'ULTRASOUND') || band !== 'LOW')) || !f || src.tx) throw new Error('invalid transmission');
      if (second) {
        assert.equal(mode, 'C64'); assert(second.length <= bytes.length);
        assert.equal(wire.readBurst(second).index, f.index-1);
        counts.dual = (counts.dual || 0) + 1;
      }
      const type = f.type;
      if (coherent && (f.type === 'BURST' || f.type === 'PAIR')) {
        counts[mode] = (counts[mode] || 0) + 1;
        if (f.count > 1) counts.window = true;
      }
      if (scenario.manual) assert.equal(copies, scenario.manual, 'manual range on ' + type);
      if (copies > 1) {
        assert.ok(!fast && f.checked && [2,4].includes(copies));
        extras += copies - 1;
      }
      if (fast) {
        assert(type==='FRAG' || type==='PARCEL', 'unexpected fast frame: '+type);
        fastData++;
      }
      if (scenario.loseFast && counts.WANT_FRAG && type === 'FRAG') {
        assert(!fast, 'a repair must go at the more robust speed');
        repairData++;
      }
      if (samples) m._resetInput();
      const tx = src.tx = { start: clock.now, deaf: dst.muted > clock.now };
      frames++; m.txBusy = true;
      if (dst.tx) dst.tx.collided = tx.collided = true;
      clock.later(() => {
        if (!tx.collided && !tx.deaf) dst.modem.onStart(mode);
      }, 150);
      clock.later(() => {
        src.tx = null; src.muted = clock.now + 250; m.txBusy = false;
        if (tx.collided || tx.deaf) collisions++;
        else {
          const number = counts[type] = (counts[type] || 0) + 1;
          if (scenario.erase && scenario.erase(f, mode, number)) {
            dropped++;
          } else if (samples) {
            const rx = dst.modem;
            const w = second ? m._dual(bytes,second) : m._waveform(bytes, mode, band, fast, copies);
            const room = scene(scenario.room, seed * 2 + (src === b ? 1 : 0));
            const noise = src === b ? scenario.reverseNoise ?? scenario.noise : scenario.noise;
            // Fix the external noise reference for the musical signal so adding
            // the lower notes cannot change the noise power of the test.
            const y = channel(w, 48000, { ...room, ...(ring ? {refRms:0.105} : {}), noise, lead: 0.15 + rng()*0.1,
              seed: seed * 1000 + frames, tail: 0.2, ppm: src === b ? 60 : -60 });
            const received = new Set();
            const callback = rx.onFrame;
            rx.onFrame = (data, mode, info) => {
              const key = info?.band || 'GG';
              assert(!received.has(key), 'duplicate packet');
              assert.deepEqual(data, key === 'HIGH' ? second : bytes);
              received.add(key);
              callback(data, mode, info);
            };
            for (let i = 0; i+1024 <= y.length; i+=1024) rx._onAudio(y.subarray(i,i+1024));
            rx.onFrame = callback; dropped += (second ? 2 : 1) - received.size;
          } else if (scenario.damage && (type === 'AUTHOR' || type === 'FRAG') && !damaged.has(type)) {
            assert(f.checked, 'expected checked ' + type + ' after beacon exchange');
            const corrupt = bytes.slice();
            corrupt[corrupt.length - 5] ^= 1; // Last payload byte. Leave the checksum unchanged.
            assert.equal(wire.parse(corrupt), null);
            damaged.add(type);
            dst.modem.onFrame(corrupt, mode, {});
          } else if (scenario.loseFast && fast && dropped < 2) {
            dropped++;
            dst.modem.onLost(mode, bytes.length, undefined, { fast });
          } else {
            // Random erasures are independent per physical copy. Explicit burst
            // outages erase the whole group. No assumed combining gain here.
            let erased = scenario.drop ? scenario.drop(type, number, counts) : true;
            if (!scenario.drop) for (let i = 0; i < copies; i++) {
              if (rng() < (scenario.loss || 0)) dropped++; else erased = false;
            }
            if (erased && scenario.drop) dropped += copies;
            if (!erased) dst.modem.onFrame(bytes.slice(), mode, {copies, fast, band:ring?'AUD':undefined,
              evm: scenario.evm, toneError: scenario.toneError, quality: bursts ? (scenario.quality ?? 0.99) : scenario.strong ? (fast ? 0.80 : 0.97) : undefined});
            if (second) {
              if (!scenario.loseHigh) dst.modem.onFrame(second.slice(),mode,{quality:0.99,band:'HIGH'});
              else dropped++;
            }
          }
        }
        resolve();
      }, ring || coherent || copies > 1 ? 1000*m.airtime(bytes.length, mode, fast, copies) : duration(bytes.length, fast));
    });
  }
  connect(a, b); connect(b, a);
  const checks = [];
  function offer(src, dst) {
    const author = hex(shortOf(src.room.id.pub)), text = (scenario.text || 'hello from ' + src.name).repeat(scenario.long ? 30 : 1);
    if (scenario.sealed) {
      const link = (x, y) => x.room.priv.addContact(y.room.id.pub, y.room.priv.lasting.pub, y.name, '');
      const recipient = link(src, dst); link(dst, src);
      src.room.sendPrivate('c:' + recipient, text);
      checks.push(() => {
        const thread = dst.room.priv.s.threads['c:' + author] || [];
        if (!thread.length) return false;
        assert.equal(thread.length, 1); assert.equal(thread[0].text, text); assert.equal(thread[0].dir, 'in');
        return true;
      });
    } else {
      src.post(text);
      checks.push(() => {
        const c = dst.room.store.chains.get(author);
        if (!c || !c.entries.length) return false;
        assert.equal(c.entries.length, 1); assert.equal(dec.decode(c.entries[0].body), text);
        assert.deepEqual(c.entries[0].sig, src.room.store.chains.get(author).entries[0].sig);
        return true;
      });
    }
  }
  if (!scenario.pair) {
    offer(a, b); if (scenario.both) offer(b, a);
  }
  await Promise.all([a.room.start(), b.room.start()]);
  if (typeof scenario.pair === 'function') {
    checks.push(scenario.pair(a, b, clock));
  } else if (scenario.pair) {
    a.room.pair.start(); b.room.pair.start();
    checks.push(() => {
      const x = a.room.pair.found()[0], y = b.room.pair.found()[0];
      if (!x || !y) return false;
      assert.equal(x.code, y.code);
      assert.equal(x.cid, hex(shortOf(b.room.id.pub)));
      assert.equal(y.cid, hex(shortOf(a.room.id.pub)));
      return true;
    });
  }
  let seconds = Infinity;
  while (events.length) {
    events.sort((x, y) => x.time - y.time);
    const { time, fn } = events.shift();
    if (time > scenario.limit * 1000) break;
    clock.now = time; fn();
    await new Promise(resolve => setImmediate(resolve)); // flush async pump() continuations
    if (checks.every(check => check()) && (!bursts ||
        (!a.room._test.link.pending && !b.room._test.link.pending &&
          !a.modem.txBusy && !b.modem.txBusy &&
          (!scenario.mustRepair || counts.FRAG)))) { seconds = time / 1000; break; }
  }
  assert.deepEqual([...a.errors, ...b.errors], []);
  if (scenario.damage) assert.equal(damaged.size, 2);
  if (scenario.strong) assert(fastData > 0, 'strong signal should negotiate faster data');
  if (scenario.loseFast) {
    assert.equal(dropped, 2);
    assert(repairData > 0, 'expected a normal-speed repair after losing two fast pieces');
  }
  if (bursts && scenario.verify) scenario.verify(counts, dropped, seed);
  if (samples) { gg.free(a.modem.inst); gg.free(b.modem.inst); }
  return { seconds, frames, extras, dropped, collisions, fastData, dual:counts.dual||0, s96:counts.S96||0, c96:counts.C96||0, c32:counts.C32||0, c64:counts.C64||0, receipts:counts.RECEIPT||0 };
}

async function withCodec(test) {
  const gg = await require(dir + '/lib/ggwave.js')({ print: noop, printErr: noop });
  const inst = gg.init(gg.getDefaultParameters()), durations = new Map();
  const duration = (n, fast) => {
    const key = n + '/' + fast;
    if (!durations.has(key)) {
      const protocol = fast ? gg.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FASTEST : gg.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FAST;
      const pcm = gg.encode(inst, new Uint8Array(n), protocol, 100);
      durations.set(key, pcm.byteLength / 4 / 48);
    }
    return durations.get(key);
  };
  try { return await test(duration, gg); }
  finally { gg.free(inst); }
}

// The pairing suite drives the same two app instances, simulated channel
// and codec without running this file's delivery cases on import.
if (require.main !== module) module.exports = { run, withCodec, phone };
else withCodec(async (duration, gg) => {
  const adaptive = samples ? [
    { name:'desk', room:'desk', noise:0.5, limit:160 },
    { name:'near dual', room:'near', noise:0.2, text:'a'.repeat(950), limit:240 },
    { name:'near 8PSK', room:'near', noise:0.2, text:'b'.repeat(705), limit:240 },
    { name:'long desk', room:'desk', noise:0.5, long:true, limit:240 },
    { name:'room', room:'room', noise:1, limit:180, sealed:true },
    { name:'weak room', room:'room', noise:2, limit:260 },
  ] : [
    { name:'signed post', verify(c) {assert(c.C32 && c.RECEIPT);}},
    { name:'private', sealed:true, text:'meet me at the cafe!', verify(c) {assert(c.C32 && c.RECEIPT);}},
    { name:'long private ggwave', sealed:true, long:true, legacy:'A', verify(c) {assert(c.FRAG && !c.C32);}},
    { name:'long private adaptive', sealed:true, long:true, verify(c) {assert(c.C32 && c.C64);}},
    { name:'long private compressed', sealed:true, compress:true, long:true, verify(c) {assert.equal(c.C32,1);assert(!c.C64);}},
    // The compact header fits four original fragments instead of three.
    // Keep the 560-byte regression and add a sixth packet for 8-PSK.
    { name:'compact five packets', text:'a'.repeat(560), verify(c) {assert(c.C32 && c.C64 && c.window);}},
    { name:'8PSK', text:'a'.repeat(705), verify(c) {assert(c.C32 && c.C64 && c.C96);}},
    { name:'large ggwave', text:'a'.repeat(950), legacy:'A', limit:240, verify(c) {assert(c.FRAG && !c.C32);}},
    { name:'dual', text:'a'.repeat(950), verify(c) {assert(c.dual && !c.FRAG);}},
    { name:'8PSK lost', text:'b'.repeat(705), erase:(f,m)=>m==='C96', verify(c,d) {assert(d===1 && c.C32>=2 && c.C96);}},
    { name:'dual lost high', text:'a'.repeat(950), loseHigh:true, verify(c,d) {assert(c.dual && d>0 && c.C32>=2 && !c.FRAG);}},
    { name:'larger transfer', long:true, verify(c) {assert(c.C32 && c.C64 && c.window);}},
    { name:'both directions', both:true, limit:320 },
    { name:'C32 cap', cap:'32', long:true, verify(c) {assert(c.C32 && !c.C64);}},
    { name:'C32 lost', erase:(f,m)=>m==='C32', mustRepair:true, verify(c) {assert(c.C32 && c.FRAG);}},
    { name:'lost receipt', erase:f=>f.type==='RECEIPT', mustRepair:true, verify(c) {assert(c.C32 && c.FRAG);}},
    { name:'selective retry', long:true, erase:(f,m,n)=>m==='C64' && n===2, verify(c,d) {assert(d===1 && c.C32>=2 && c.C64>=2 && !c.FRAG);}},
    { name:'legacy receiver',legacy:'B', verify(c) {assert(!c.BURST && c.FRAG);}},
    { name:'legacy sender',legacy:'A', verify(c) {assert(!c.BURST && c.FRAG);}},
    { name:'maximum range',manual:4, limit:300, verify(c) {assert(!c.BURST && c.FRAG);}},
  ];
  const ringtones = samples ? [
    {name:'desk',room:'desk',noise:.5,limit:90},
    {name:'room sealed',room:'room',noise:1,limit:120,sealed:true},
    {name:'long desk',room:'desk',noise:.5,limit:120,long:true},
    {name:'lost receipt',room:'desk',noise:.5,limit:150,erase:f=>f.type==='RECEIPT',mustRepair:true},
    {name:'pairing',pair:true,room:'desk',noise:.5,limit:120},
  ] : [
    {name:'post',verify(c){assert(c.RING && c.RECEIPT);}},
    {name:'sealed',sealed:true,verify(c){assert(c.RING && c.RECEIPT);}},
    {name:'long',long:true,verify(c){assert(c.window && c.RECEIPT);}},
    {name:'both directions',both:true,limit:320},
    {name:'lost receipt',erase:f=>f.type==='RECEIPT',mustRepair:true,verify(c){assert(c.FRAG);}},
    {name:'lost burst',erase:f=>f.type==='BURST',mustRepair:true,verify(c){assert(c.FRAG);}},
    {name:'pairing',pair:true,drop:(t,n)=>t==='PAIR' && n===1}
  ];
  for (const scenario of ring ? ringtones.map(s=>({limit:180,...s})) : bursts ? adaptive.map(s => ({limit:180,...s})) : samples ? [
    { name: 'desk +6 dB', room: 'desk', noise: 0.5, limit: 120 },
    { name: 'room 0 dB', room: 'room', noise: 1, limit: 180 },
    { name: 'room -6 dB', room: 'room', noise: 2, limit: 240 },
    { name: 'room -9 dB', room: 'room', noise: Math.sqrt(8), limit: 300 },
    { name: 'room -12 dB', room: 'room', noise: Math.sqrt(16), limit: 360 },
    { name: 'weak requests', room: 'room', noise: 0.5, reverseNoise: 4, limit: 360 },
    { name: 'weak replies', room: 'room', noise: 4, reverseNoise: 0.5, limit: 360 }
  ] : [
    { name: 'clean', loss: 0, limit: 120 },
    { name: 'burst', drop: (t, n) => (t === 'WANT' || t === 'AUTHOR') && n === 1 || t === 'FRAG' && n <= 2, limit: 240 },
    { name: '30% loss', loss: 0.30, limit: 180 },
    { name: '50% loss', loss: 0.50, limit: 300 },
    { name: 'both ways 30%', loss: 0.30, both: true, limit: 300 },
    { name: 'sealed 30%', loss: 0.30, sealed: true, limit: 180 },
    // A 360-byte body needs 12 pieces. Erase ten in a row plus the first three
    // subsequent repair requests (including a request for the whole entry).
    { name: 'long + lost repairs', long: true, limit: 360, drop(t, n, counts) {
      if (t === 'FRAG') return n <= 10;
      if (counts.FRAG >= 10 && (t === 'WANT_FRAG' || t === 'WANT')) {
        counts.repairs = (counts.repairs || 0) + 1;
        return counts.repairs <= 3;
      }
      return false;
    } },
    { name: 'corrupt key + piece', damage: true, limit: 240 },
    { name: 'pairing', pair: true, drop: (t, n) => t === 'PAIR' && n === 1, limit: 300 },
    { name: 'maximum range pairing', pair: true, manual: 4, limit: 300 },
    { name: 'maximum range post', manual: 4, limit: 240 },
    { name: 'long range sealed', sealed: true, manual: 2, limit: 240 },
    // Only these trials supply decoder quality. Keep all other trials comparable
    // with older versions that did not negotiate faster ggwave transfers.
    { name: 'clean strong', strong: true, limit: 120 },
    { name: 'strong then two fast losses', strong: true, loseFast: true, limit: 180 }
  ]) {
    if (process.env.CASE && !scenario.name.includes(process.env.CASE)) continue;
    const rows = [];
    for (let seed = 1; seed <= trials; seed++) rows.push(await run(scenario, seed, duration, gg));
    const times = rows.map(r => r.seconds).sort((x, y) => x - y), done = times.filter(Number.isFinite).length;
    const median = (times[Math.floor((trials - 1) / 2)] + times[Math.floor(trials / 2)]) / 2;
    const sum = key => rows.reduce((n, row) => n + row[key], 0);
    console.log(scenario.name + ': ' + done + '/' + trials + ' delivered within ' + scenario.limit + ' s, median ' +
      Math.round(median) + ' s, ' + sum('frames') + ' frames + ' + sum('extras') + ' extra copies, ' + sum('dropped') + ' dropped, ' + sum('collisions') + ' overlapped/muted' + (ring ? ', receipts '+sum('receipts') : bursts ? ', C32 ' + sum('c32') + ', C64 ' + sum('c64') + ', C96 ' + sum('c96') + ', dual ' + sum('dual') + ', receipts ' + sum('receipts') : samples ? ', ' + sum('fastData') + ' fast bursts' : ''));
    // Fixed drop patterns must always recover. Random loss can have a long tail:
    // only apply the completion-rate check when running at least the default sample.
    if (samples && (scenario.noise > 1 || scenario.reverseNoise > 1)) continue; // measure the weak end without assuming every room works
    if (!scenario.loss) assert.equal(done, trials, scenario.name);
    else if (trials >= 20) assert(done / trials >= (scenario.loss >= 0.5 ? 0.80 : 0.90), scenario.name);
  }
}).catch(e => { console.error(e); process.exitCode = 1; });
