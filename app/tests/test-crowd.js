// Run in a standalone Node process. The simulator uses deterministic test keys.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {scenario,simulate,summary}=require('./crowd');
const root=path.resolve(__dirname,'..');
(async()=>{
  const config={...scenario('gathering',125,75),n:25,width:6,height:6};
  const a=await simulate(root,config);
  assert.deepEqual(a,await simulate(root,config),'repeating a seed must reproduce all events');
  const other=await simulate(root,{...config,seed:126});
  assert.notDeepEqual(a.frames,other.frames);
  const s=summary(a,config);
  assert(s.delivered>0 && s.delivered<=s.of && s.collision>0 && s.beacons<s.sent);
  assert.equal(a.frames.reduce((n,f)=>n+f[5],0),s.collision);
  assert.equal(a.frames.reduce((n,f)=>n+f[4],0),s.attempts);
  assert(a.delivered.slice(1).every(t=>t===null || (t>config.postAt && t<=config.duration)));
  const last=Array(config.n).fill(-1);
  for(const [from,to,sender] of a.frames) {
    assert(from>=last[sender] && to>from);
    last[sender]=to;
  }
  console.log('Crowd reproduction, reach, timing and reception totals passed',s.delivered,'of',s.of);
})().catch(e=>{console.error(e);process.exitCode=1;});
