// node tests/compare-crowd.js directory-of-runs dashboard.html results.csv 125 126 127 128
// See TESTING.md for commands to generate version-matched inputs.
'use strict';
const {cases,summary}=require('./crowd');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
const [dir,html,csv,...seeds]=process.argv.slice(2);
assert(seeds.length && seeds.every(s=>/^\d+$/.test(s)) && new Set(seeds).size===seeds.length);
const scenarios=[], rows=[];
function read(tag,id,seed,version){
  const {frames,delivered,totals,...config}=JSON.parse(fs.readFileSync(path.join(dir,tag+'-'+id+'-'+seed+'.json'),'utf8'));
  assert.equal(config.seed,Number(seed)); assert.equal(config.id,id);
  const run={frames,delivered,totals},stats=summary(run,config);
  assert.equal(stats.attempts,frames.reduce((n,f)=>n+f[4],0));
  assert.equal(stats.collision,frames.reduce((n,f)=>n+f[5],0));
  const {n,width,height,noise,writers,duration,postAt}=config;
  rows.push({id,seed,version,n,width,height,extraNoiseDb:noise,writers,duration,postAt,...stats});
  return {config,run};
}
for(const seed of seeds)for(const [id] of cases){
  const a=read('ref',id,seed,'v23.7'),b=read('final',id,seed,'v23.8');
  assert.deepEqual(a.config,b.config,'Both runs must use identical locations and settings');
  scenarios.push({...a.config,reference:a.run,adaptive:b.run});
}
const payload={scenarios,adaptiveLabel:'v23.8',method:[
  'Each phone runs Undertone’s queues, timers, signing and verification code. The model estimates which packets a microphone could decode from the combined power of overlapping signals.',
  'Each layout changes the locations, start times and signal paths for both versions together. All authors have empty histories. In the five-author test the four other writers are grouped near one corner.',
  'The model assumes a nominal signal 6 dB above background at three metres and holds the possible links fixed when packets repeat. The extra-noise test adds 5 dB in the frequency band the phones use.'
]};
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'undertone-compare-'));
try {
  const json=path.join(temp,'paired.json');
  fs.writeFileSync(json,JSON.stringify(payload));
  execFileSync(process.execPath,[path.join(__dirname,'crowd-view','build.cjs'),json,html],{stdio:'inherit'});
  fs.writeFileSync(csv,[Object.keys(rows[0]),...rows.map(r=>Object.values(r))].map(r=>r.join(',')).join('\n')+'\n');
}finally{fs.rmSync(temp,{recursive:true,force:true});}
