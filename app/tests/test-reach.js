// node tests/test-reach.js "$PWD"
const { Reach } = require(process.argv[2] + '/mac.js');
const assert = require('node:assert/strict');
const r = new Reach(), ask = 'WANT:00010203@0', piece = 'FRAG:00010203#0/0';
const beacon = {type:'BEACON', checked:true};
for (const [i,n] of [1,2,4,1].entries()) {
  assert.equal(r.choose(i, 'BEACON'), n);
  r.sent(i, 'BEACON', n);
}
r.heard(500, {quality:0.95}, beacon);
assert.equal(r.choose(501, 'BEACON'),1);
r.lost(600, {fast:true});
assert.equal(r.code(601),0);
r.lost(610);
assert.equal(r.code(611),0);
r.lost(620);
assert.equal(r.code(621),Reach.DOUBLE);
r.lost(640,{copies:2});
assert.equal(r.code(641),Reach.FOUR);
r.heard(650, {copies:4, combined:true, used:3}, beacon);
assert.equal(r.choose(651,ask),4);
r.heard(660, {copies:4, combined:true, used:2}, {type:'WANT', checked:true, gear:0x90|Reach.FOUR});
assert.equal(r.code(661),Reach.DOUBLE);
assert.equal(r.choose(661,piece),4);
r.heard(670, {quality:0.96}, beacon);
assert.equal(r.code(671),0);
assert.equal(r.choose(671,piece),4);
r.heard(680, {}, {type:'WANT', checked:false, gear:1});
assert.equal(r.choose(681,piece),4);
for (const n of [1,2,4]) assert.equal(r.choose(681,piece,n),n);
assert.equal(r.choose(181000,piece),1);
r.reset();
for (const [i,n] of [1,2,4,4].entries()) {
  const now = i*20000;
  assert.equal(r.choose(now,ask),n);
  assert.equal(r.reply(now,ask),n);
  r.sent(now,ask,n);
  r.heard(now+1000,{quality:0.8},{type:'AUTHOR'});
  assert.equal(r.reply(now+1001,ask+'1'),1);
}
r.heard(70000, {quality:0.95}, {type:'FRAG'});
assert.equal(r.choose(70001,ask),1);
assert.equal(r.reply(70001,ask),1);
r.heard(71000, {copies:2,timed:true,quality:0.91}, beacon);
assert.equal(r.code(71001),Reach.DOUBLE);
r.heard(72000, {quality:0.7}, beacon);
r.heard(73000, {quality:0.7}, beacon);
assert.equal(r.code(73001),0);
console.log('Discovery, checked feedback in both directions, retry and step-down passed');

// One peer repeatedly pulls the same four sealed envelopes. Only its
// requested entries should use four copies when the return path is clean.
r.reset();
const backlog = [0,1,2,3].map(i=>({short:Uint8Array.of(0,1,2,i),from:65534}));
const want = {type:'WANT',checked:true,gear:Reach.FOUR,reqs:backlog};
r.heard(1000,{quality:.96,copies:4},want);
const stored = 'FRAG:00010203#65534/0';
for (let i=0;i<4;i++) assert.equal(r.choose(1001,'FRAG:0001020'+i+'#65534/1'),4);
for (const key of [piece,'BEACON','PAIR:C','FRAG:11111111#65534/0']) assert.equal(r.choose(1001,key),1);
r.heard(1002,{quality:.97},{type:'WANT_FRAG',checked:true,gear:Reach.DOUBLE,short:backlog[3].short,seq:65534});
assert.equal(r.choose(1003,stored),2);
assert.equal(r.choose(1003,stored,4),4);
assert.equal(r.choose(1003,'FRAG:00010202#65534/1'),4);
assert.equal(r.choose(181003,stored),1);
r.heard(200000,{combined:true,used:3,copies:4},want);
assert.equal(r.choose(200001,piece),4);
r.reset();
assert.equal(r.choose(200002,stored),1);
console.log('Old pulls, scoped repairs, expiry and weak-link protection passed');
