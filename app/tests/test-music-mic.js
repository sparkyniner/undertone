// node tests/test-music-mic.js "$PWD" — deterministic, no real devices.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const dir = require('node:path').resolve(process.argv[2] || process.cwd());
let watch, permission;
class Node {
  connect(target) { this.out=target; }
  disconnect() { this.out=null; }
}
class Context {
  constructor() { this.sampleRate=48000; this.audioWorklet={addModule:async()=>{}}; }
  resume() { return Promise.resolve(); }
  createMediaStreamSource() { return new Node(); }
  createGain() { return Object.assign(new Node(),{gain:{value:1}}); }
  createScriptProcessor() { return new Node(); }
  async close() { this.state='closed'; }
}
class Worklet extends Node {
  constructor() { super(); this.port={close() { this.closed=true; }}; }
}
const sandbox = {
  window:{AudioContext:Context}, AudioWorkletNode:Worklet, Float32Array, DOMException,
  navigator:{mediaDevices:{getUserMedia(opts) {
    assert.equal(opts.audio.echoCancellation,false);
    assert.equal(opts.audio.noiseSuppression,false);
    assert.equal(opts.audio.autoGainControl,false);
    assert.equal(opts.audio.sampleRate.ideal,48000);
    return permission();
  }}},
  setInterval:fn=>watch=fn, clearInterval:()=>watch=null
};
const MusicMic = vm.runInNewContext(fs.readFileSync(dir+'/music-mic.js','utf8')+';MusicMic',sandbox);
function stream() {
  const track={readyState:'live',stop(){this.readyState='ended';},getSettings(){return {noiseSuppression:true};}};
  return {track,getTracks:()=>[track],getAudioTracks:()=>[track]};
}

function convert(rate,freq,step) {
  const pcm=Float32Array.from({length:rate},(_,i)=>Math.sin(2*Math.PI*i*freq/rate));
  const output=new Float32Array(48000); let count=0;
  const feed=MusicMic.resample(rate,b=>{output.set(b,count); count+=b.length;});
  for (let i=0;i<pcm.length;i+=step) feed(pcm.subarray(i,i+step));
  assert.equal(count,output.length);
  return output;
}
const rms = x => Math.sqrt(x.subarray(128).reduce((s,v)=>s+v*v,0)/(x.length-128));
for (const rate of [32000,44100,96000]) {
  const result=convert(rate,7700,713);
  assert.deepEqual(result,convert(rate,7700,rate),'Input chunk boundaries changed the signal.');
  assert.ok(Math.abs(rms(result)-Math.SQRT1_2)<.01,'Music band level changed.');
}
assert.ok(rms(convert(96000,42000,1024))<.001,'A 42 kHz component aliased into the music band.');

(async()=>{
  const chunks=[],errors=[];
  const mic=new MusicMic(block=>chunks.push(structuredClone(block,{transfer:[block.buffer]})),e=>errors.push(e.message));
  const source=stream();
  permission=()=>source;
  await mic.start();
  const {node,sink,ctx}=mic.session;
  assert.equal(mic.settings.noiseSuppression,true);
  assert.equal(sink.gain.value,0);
  const emit=(start,value)=>node.port.onmessage({data:{buf:new Float32Array(1024).fill(value),start}});
  emit(0,1); emit(2048,2); emit(3072,3);
  assert.equal(chunks[0].length,4096);
  for (const [k,v] of [1,0,2,3].entries()) assert.ok(chunks[0].subarray(k*1024,(k+1)*1024).every(x=>x===v));
  watch(); emit(4096,0); watch();
  assert.equal(mic.session.node,node,'Silence is not a stalled worklet.');
  watch();
  assert.ok(node.port.closed);
  const legacy=mic.session.node;
  assert.ok(legacy.onaudioprocess);
  emit(5120,7); // stale block from the detached node must be ignored
  const play = t => legacy.onaudioprocess({playbackTime:t/48000,inputBuffer:{getChannelData:()=>new Float32Array(2048).fill(4)}});
  play(0); play(2176); play(4096); play(6272);
  assert.ok(chunks[1].subarray(1024).every(x=>x===4));
  assert.ok(chunks[2].every(x=>x===4),'Playback timestamp jitter added spurious silence.');
  play(10240); play(12288);
  assert.ok(chunks[3].subarray(1024,3072).every(x=>x===0),'A full missed callback must preserve time.');
  watch(); watch();
  assert.match(errors.pop(),/No microphone audio/);
  assert.equal(source.track.readyState,'ended');
  assert.equal(ctx.state,'closed');
  assert.equal(watch,null);

  let permit;
  permission=()=>new Promise(res=>permit=res);
  const pending=mic.start();
  await new Promise(setImmediate);
  await mic.stop();
  await assert.rejects(pending,{name:'AbortError'});
  const late=stream();
  permit(late);
  await new Promise(setImmediate);
  assert.equal(late.track.readyState,'ended');
  permission=()=>{throw Error('Denied');};
  await assert.rejects(mic.start(),/Denied/);
  assert.equal(mic.session,null);
  assert.deepEqual(errors,[]);
  console.log('Capture tests passed for sample timing, passband, alias rejection, dropout padding, fallback, cancellation and track release.');
})().catch(e=>{console.error(e); process.exitCode=1;});
