// node tests/test-density.js "$PWD"
// Unit tests for the optional crowd-aware timers, using virtual milliseconds.
const assert = require('node:assert/strict');
const Mac = require((process.argv[2] || require('node:path').resolve(__dirname,'..')) + '/mac.js');
const x = '10203040@0', y = '10203040@1', z = '90104040@65535';
let draws = 0;
const m = new Mac(() => { draws++; return 0.5; });
assert.equal(m.dense(0),false);
m.observe(0,'a','BEACON',[x,y]);
m.observe(1000,'b','BEACON',[x,y]);
m.observe(2000,'a','WANT',[x]);
m.observe(2100,'c','PAIR');
m.observe(2200,'d','PING');
for (const key of ['BEACON','FRAG:item/0','WANT:'+x,'WANT_FRAG:item']) assert.equal(m.jitter(2400,key),0);
assert.equal(m.skipBeacon(2400,[]),false);
assert.equal(m.skipBeacon(2400,[x,y]),false);
assert.equal(m.deferWant(2400,x),false);
assert.equal(draws,1,'sparse operation preserves random sequence');
m.observe(3000,'c','WANT',[z]);
assert(m.dense(3000));
assert.equal(m.jitter(3100,'PAIR:C'),0);
assert.equal(m.jitter(3100,'RECEIPT'),0);
assert(m.jitter(3100,'BEACON') > m.jitter(3100,'WANT:'+x));
assert(m.jitter(3100,'WANT:'+x) > m.jitter(3100,'FRAG:item/0'));
assert(m.skipBeacon(3100,[]));
assert(m.skipBeacon(3100,[x,y]));
assert(!m.skipBeacon(3100,[x,z]),'never hide new content');
m.observe(3200,'a','BEACON',[z]);
m.observe(3600,'a','BEACON',[z]);
assert(!m.skipBeacon(3600,[z]),'one sender is not redundant');
m.observe(3700,'c','BEACON',[z]);
assert(m.skipBeacon(3700,[z]));
assert(m.deferWant(3900,x) && m.deferWant(3900,z));
assert(!m.deferWant(3900,y),'different sequences are independent');
m.observe(10000,'b','WANT',[x]);
assert(!m.deferWant(10500,x),'a repeated request cannot extend the wait');
m.observe(11000,null,'FRAG',[z]);
assert(!m.skipBeacon(31000,[z]),'inventory evidence expires');
assert(m.dense(56000),'short pauses do not reset a crowded neighbourhood');
assert(!m.dense(100001),'peer IDs and neighbourhood evidence expire');
m.resetDensity();
assert(!m.dense(0));
for (const t of [0,1,2,125,350,800,820]) m.missed(t);
assert(!m.dense(820),'do not count two decoders as two packets');
m.missed(3000);
assert(m.dense(3000) && m.skipBeacon(3000,[]));
assert(!m.dense(25000));
m.resetDensity();
for (let i=0; i<12; i++) m.carrier(500*i);
assert(m.dense(6000),'busy without a decoded sender');
for (let i=6000; i<=77000; i+=500) {
  m.carrier(i);
  if ([6000,27000,52000].includes(i)) assert(m.skipBeacon(i,[]));
}
assert(!m.skipBeacon(77000,[]),'even an empty station occasionally retries');
assert(!m.dense(97000),'one long collision does not latch the mode');
for (let i=0; i<2000; i++) for (const type of ['BEACON','WANT','FRAG']) {
  m.observe(98000+i,String(i),type,[String(i)]);
}
for (const k of ['inventory','wants']) assert(m.traffic[k].size<=128);
assert(m.traffic.peers.size<=32);
assert(m.traffic.busy.length<=12 && m.traffic.misses.length<=3);
m.resetDensity();
assert(!m.dense(100001) && !m.deferWant(100001,'1999'));
console.log('Density tests passed. Sparse defaults, decay, jitter, hidden collisions, duplicate suppression, fresh data, fallback and memory limits.');
