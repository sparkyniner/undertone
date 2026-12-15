// node tests/test-progress.js — exercise feedback independently of the audio hardware.
const assert = require('node:assert/strict');
let now = 1000, started = true, queued = false;
const nodes = new Map();
function meter() {
  const node = () => ({ textContent: '', style: {} });
  const rail = { firstChild: node(), setAttribute(k,v) { this[k]=String(v); }, removeAttribute(k) { delete this[k]; } };
  return { dataset: {}, classList: { toggle() {} }, firstChild: {firstChild:node(),lastChild:node()}, lastChild:rail };
}
const room = { started:()=>started, queued:()=>queued };
require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../progress.js'),'utf8'), {
  ROOM:room, RN:{FRAG_DATA:45}, Date:{now:()=>now}, performance:{now:()=>now},
  document:{getElementById:id=>nodes.get(id)}, setTimeout(){}, clearTimeout(){}
});
const ui=room.progress;
const make = (key,n=1) => {
  const node=meter();
  nodes.set('tx-'+key,node);
  ui.track(key,n*45);
  return node;
};
const text = n => n.firstChild.firstChild.textContent;
const value = n => n.lastChild['aria-valuenow'];
const frag = (key,index) => ({key:'FRAG:'+key+'/'+index});
const a='1234abcd#65534', b='76543210#65534';
const audio = () => ({context:{currentTime:0},start:0,duration:2});
function play(parts, receipt=false, sound=audio()) {
  let end;
  const promise = new Promise(resolve=>{ end=resolve; });
  ui.observe(parts,receipt,sound,2,promise);
  return async()=>{ end(); await promise; };
}
async function main() {
  const pair=meter();
  for (const step of [1,2,3,4,1]) {
    ui.pair(pair,step,63);
    assert.equal(value(pair),String(step));
    assert.equal(pair.lastChild.firstChild.style.width,step*25+'%');
    assert.equal(pair.firstChild.lastChild.textContent,step<3?'1:03':step===3?'Your turn':'Done');
  }
  started=false;
  const first=make(a,2);
  assert.equal(text(first),'Turn on to send');
  started=true;ui.refresh();
  assert.equal(text(first),'Waiting for a device');
  queued=true;ui.refresh();
  assert.equal(text(first),'Queued');
  assert.equal(value(first),undefined);
  const sound=audio(), end=play([frag(a,0),frag(a,0)],false,sound);
  sound.context.currentTime=1;ui.refresh();
  assert.equal(value(first),'25');
  sound.context.state='suspended';now+=90000;ui.refresh();
  assert.equal(text(first),'Audio paused');
  assert.equal(value(first),'25');
  await end();
  assert.equal(text(first),'1 of 2 parts sent');
  await play([frag(a,0)])();
  assert.equal(text(first),'1 of 2 parts sent');
  const stop=audio();
  const cancelled=play([frag(a,1)],false,stop);
  stop.cancelled=true;await cancelled();
  assert.equal(text(first),'Send interrupted');
  await play([frag(a,2)])();
  assert.equal(text(first),'Sent by sound');
  assert.equal(value(first),'100');
  now+=6500;ui.refresh();assert.equal(first.hidden,true);

  // A single audio buffer can contain two owners. One missing receipt
  // bit must not delay the other, or count as a confirmation.
  const m1=make(a),m2=make(b);
  const both=[[frag(a,0)],[frag(b,0)]];
  await play(both.flat(),true)();
  assert.equal(text(m1),'Waiting for receipt');
  assert.equal(value(m1),undefined);
  ui.receipt(both,2);
  assert.equal(text(m1),'Retrying');
  assert.equal(text(m2),'Nearby device confirmed');
  await play(both[0],true)();
  ui.receipt([both[0]],1);
  assert.equal(text(m1),'Nearby device confirmed');

  const parcel=make(a,3), packet=[{parcel:{key:a}}];
  await play(packet,true)();
  ui.receipt([packet],0);
  assert.equal(text(parcel),'Retrying');
  await play([frag(a,0),frag(a,1),frag(a,2)])();
  assert.equal(text(parcel),'Sent by sound');
  const post=make('abcd1234#4',3);
  await play([{key:'BEACON'}])();
  assert.equal(text(post),'Queued');
  await play([{key:'SHARE:abcd1234@4'}])();
  assert.equal(text(post),'Sent by sound');
  console.log('Pairing, queued audio, playback clock, cancellation, parity, partial receipts, retry, parcel and public post passed');
}
main().catch(e=>{console.error(e);process.exitCode=1});
