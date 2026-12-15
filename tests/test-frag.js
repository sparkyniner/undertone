const fs = require('fs'), vm = require('vm'); const dir = process.argv[2];
global.localStorage = { _m: {}, getItem(k){ return this._m[k] ?? null }, setItem(k,v){ this._m[k]=v }, removeItem(k){ delete this._m[k] } };
global.performance = require('perf_hooks').performance;
global.nacl = require(dir + '/lib/nacl-fast.min.js'); global.RS = require(dir + '/rs.js'); global.Air = require(dir + '/air.js'); global.JamWatch = require(dir + '/jam.js').JamWatch;
global.ggwave_factory = require(dir + '/lib/ggwave.js');
vm.runInThisContext(fs.readFileSync(dir + '/core.js','utf8') + ';global.RN = RN;');
vm.runInThisContext(fs.readFileSync(dir + '/modem.js','utf8') + ';global.Modem = Modem;');
const { Store, wire, shortOf, T, enc, dec, hex, eq } = RN;
const A = RN.loadIdentity(); const sA = new Store(); const shortA = shortOf(A.pub);
const long = sA.append(A, T.POST, enc.encode('L'.repeat(200)));
const frags = wire.frags(shortA, long);
console.log('200-byte body →', frags.length, 'fragments, sizes', frags.map(f=>f.length).join(','));
// reassemble out of order on device B
localStorage._m = {}; const sB = new Store(); sB.chain(shortA, A.pub);
// out of order, with two of the entry's own pieces lost and two spare pieces arriving instead
const k = frags.length, sent = [...frags.slice(2), wire.spare(shortA, long, k + 3), wire.spare(shortA, long, k)].reverse();
const parts = new Map(); let tail = 0; for (const fr of sent) { const p = wire.parse(fr); console.assert(p.type==='FRAG' && p.count===k, 'frag parse'); parts.set(p.idx, p.data); if (p.last) tail = p.last; }
const e = RN.parseEntryBytes(RN.assemble(parts, k, tail)); console.assert(e && e.seq===0 && dec.decode(e.body)==='L'.repeat(200), 'reassembled');
console.assert(sB.accept(shortA, e)==='ok', 'accepted after reassembly');
const wf = wire.parse(wire.wantFrag(shortA, shortA, 5, 2)); if (!(wf.type==='WANT_FRAG' && wf.seq===5 && wf.need===2)) { console.log('FAILED wantfrag'); process.exit(1); }
(async () => {
  const gg = await ggwave_factory({print(){},printErr(){}});
  const m = new Modem(); m.gg = gg; const p = gg.getDefaultParameters(); p.sampleRateInp=48000; p.sampleRateOut=48000; p.soundMarkerThreshold=4; m.inst = gg.init(p);
  let all = true; for (const proto of ['SILENT','FAST','TURBO','ULTRASOUND']) { let ok=0; for (const f of frags) if (eq(m.loopback(f, proto)||new Uint8Array(), f)) ok++; all = all && ok === frags.length; console.log(proto, 'fragments loopback', ok+'/'+frags.length, 'airtime/frag ~'+m.airtime(frags[0].length, proto).toFixed(1)+'s'); }
  if (!all || !(e && dec.decode(e.body)==='L'.repeat(200))) { console.log('FAILED'); process.exit(1); }
  console.log('fragment tests passed');
})();
