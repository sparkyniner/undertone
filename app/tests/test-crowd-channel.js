// node tests/test-crowd-channel.js
'use strict';
const assert = require('node:assert/strict');
const {layout,decode} = require('./crowd-channel.js');

assert.throws(() => layout({n:-1,width:40,height:20}), RangeError);
assert.deepEqual(layout({n:1,width:7,height:4}), {positions:[[3.5,2]],links:[[]]});
const config = {n:500,width:30,height:20,seed:71};
const {positions,links} = layout(config);
assert.deepEqual(positions[0],[15,10]);
assert.equal(positions.length,500);
assert.equal(new Set(positions.map(p => p.join(','))).size,500);
assert.deepEqual(layout(config),{positions,links});
assert.notDeepEqual(layout({...config,seed:12}).positions,positions);
const louder = layout({...config,noise:5});
assert.deepEqual(louder.positions,positions);
let eligible = 0, sensed = 0, reverseUnequal = 0;
const incoming = positions.map(() => []);
for (let i = 0; i < positions.length; i++) {
  const [x,y] = positions[i];
  assert(x > 0 && x < config.width && y > 0 && y < config.height);
  const dest = new Map(links[i].map(edge => [edge.to,edge]));
  assert.equal(dest.size,links[i].length);
  for (const [j,e] of dest) {
    assert.notEqual(i,j);
    assert(Math.abs(e.delay-1000*Math.hypot(positions[j][0]-x,positions[j][1]-y)/343) < 1e-9);
    assert(e.power >= 10**(-6/10));
    assert.equal(e.sense,e.power >= 10**(3/10));
    assert.equal(e.eligible,e.power >= 10**(6/10));
    sensed += e.sense;
    if (e.eligible) { eligible++; incoming[j].push(i); }
    const reverse = links[j].find(l=>l.to===i);
    if (reverse) {
      assert.equal(e.delay,reverse.delay);
      if (e.power !== reverse.power) reverseUnequal++;
    }
  }
  for (const e of louder.links[i]) {
    const old = dest.get(e.to);
    assert(Math.abs(old.power/e.power-10**0.5)<1e-10);
    assert(!e.eligible || old.eligible);
  }
}
assert(reverseUnequal > 0 && eligible > 15*500 && eligible < 35*500 && sensed > eligible);
assert(louder.links.reduce((sum,row) => sum+row.filter(e => e.eligible).length,0) < eligible);
const hears = links.map(row=>new Set(row.filter(e=>e.sense).map(e=>e.to)));
assert(incoming.some(row=>row.some(a=>row.some(b=>a!==b && !hears[a].has(b) && !hears[b].has(a)))),
  'hidden terminals must exist in this layout');
const larger = layout({n:1000,width:42,height:28,seed:19});
assert.equal(larger.links.length,1000);
const avg = larger.links.reduce((sum,row)=>sum+row.filter(e=>e.eligible).length,0)/1000;
assert(Math.abs(avg-eligible/500)<4,'similar density should give similar local populations');

const rx = changes => decode({mode:'ULTRASOUND',duration:1500,power:30,random:0.5,...changes});
const jam = power => ({interference:power,peak:power,overlap:1});
assert.equal(rx().outcome,'ok');
assert.equal(rx({power:1}).outcome,'noise');
assert.equal(rx({power:1,...jam(30)}).outcome,'noise','already lost in isolation');
assert.equal(rx(jam(30)).outcome,'collision','equal power overlap');
assert.equal(rx(jam(4)).outcome,'ok','stronger signal captured');
assert.equal(rx(jam(4+4)).outcome,'collision','two weaker interferers add in power');
assert.equal(rx({interference:.30,peak:30,overlap:.01}).outcome,'ok','brief overlap');
assert.equal(rx({power:3,copies:1}).outcome,'noise');
assert.equal(rx({power:3,copies:2,duration:3000}).outcome,'ok');
assert.equal(rx({power:30,copies:4,duration:6000,...jam(30)}).outcome,'collision');
assert(rx({fast:true}).quality < rx().quality);
assert(rx({power:10,duration:5000}).quality < rx({power:10}).quality);
assert(rx({mode:'C96'}).quality < rx({mode:'C64'}).quality);
assert(rx({mode:'C64'}).quality < rx({mode:'C32'}).quality);
for (const mode of ['ULTRASOUND','C32','C64','C96']) {
  for (let k=0;k<100;k++) {
    let lost = false;
    for (const p of [0,.1,1,4,10,30,100]) {
      const r = rx({...jam(p),mode,random:k/100});
      assert(r.quality >= 0 && r.quality <= 1);
      if (lost) assert.notEqual(r.outcome,'ok','adding interference cannot recover a packet');
      lost = r.outcome !== 'ok';
    }
  }
}
assert.throws(()=>rx({power:-1}),RangeError);
assert.throws(()=>rx({random:undefined}),RangeError);
console.log('Crowd channel checks passed. Mean eligible neighbors for 500 and 1000 devices at similar density',
  (eligible/500).toFixed(1),avg.toFixed(1));
