// node build.cjs path/to/simulator-data.json output.html
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const [input,output] = process.argv.slice(2);
if(!input || !output)throw Error('Please pass a simulation JSON file and output HTML file.');
const payload = JSON.parse(fs.readFileSync(input,'utf8'));
assert.ok(Array.isArray(payload.scenarios) && payload.scenarios.length);
let total=0;
for (const scenario of payload.scenarios) {
  const {n,source,positions,duration,width,height}=scenario;
  assert(Number.isInteger(n) && n>=2 && Number.isInteger(source) && source>=0 && source<n);
  assert(positions.length===n && width>0 && height>0 && duration>0);
  for (const point of positions) assert(Number.isFinite(point[0]) && Number.isFinite(point[1]));
  for (const run of [scenario.reference, scenario.adaptive]) {
    assert(run.delivered.length===n);
    assert(run.delivered.every(t=>t===null || (Number.isFinite(t)&&t>=0)));
    for (const [a,b,s,t,tries,lost] of run.frames) {
      assert(Number.isFinite(a) && Number.isFinite(b) && b>=a && Number.isInteger(s) && s>=0 && s<n);
      assert(typeof t==='string' && Number.isInteger(tries) && Number.isInteger(lost) && tries>=lost && lost>=0);
    }
    total+=run.frames.length;
  }
}
const file=n=>fs.readFileSync(path.join(__dirname,n),'utf8');
const json=JSON.stringify(payload).replaceAll('<','\\u003c');
const html=file('replay.html').replace('/*STYLE*/',()=>file('styles.css')).replace('/*CODE*/',()=>file('replay.js')).replace('/*SIMULATION*/',()=>json);
fs.writeFileSync(output,html);
console.log('Saved',output, 'with',payload.scenarios.length,'paired replays and',total,'transmissions.');
