// node tests/test-storage-reset.cjs (requires playwright-core and Chrome)
// Disposable origins and browser profiles only. Never accepts a live site URL.
'use strict';
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const root=path.join(__dirname,'..');
const server=http.createServer((req,res)=>{
  const file=(new URL(req.url,'http://127.0.0.1')).pathname.slice(1)||'index.html';
  if (!/^(lib\/)?[a-z0-9_.-]+$/i.test(file) || !fs.existsSync(path.join(root,file))) {
    res.writeHead(404); res.end(); return;
  }
  res.setHeader('Content-Type',({'.js':'application/javascript','.html':'text/html','.json':'application/json'})[path.extname(file)]||'text/plain');
  res.setHeader('Cache-Control','no-store');
  res.end(fs.readFileSync(path.join(root,file)));
});
const ready = p=>p.waitForFunction(()=>window.ROOM && ROOM.tab && ROOM.priv && document.querySelector('#log').textContent.includes('self-test FAST'));
const snapshot = p=>p.evaluate(()=>Object.fromEntries(Object.entries(localStorage)));
async function run(browser,url,scope) {
  const ctx=await browser.newContext({viewport:{width:360,height:850},permissions:['microphone']});
  ctx.setDefaultTimeout(12000);
  const errors=[];
  ctx.on('page',page=>page.on('pageerror',e=>errors.push(String(e))));
  const p=await ctx.newPage();
  const privateOnly=scope==='private', posts=scope==='wipe', packets=scope==='clearPackets', all=scope==='eraseAll';
  const selector=privateOnly?'[data-m=erase]':'#'+scope;
  await p.goto(url+'#you'); await ready(p);
  await p.evaluate(async lock=>{
    const {store,id,priv,blobs}=ROOM;
    localStorage.setItem('qa-unrelated','keep');
    for (const [k,v] of Object.entries({compress:1,range:'[]',codes:'[]',trust:'{}',reach:2,rangeDev:'old'}))
      localStorage.setItem('rn.'+k,v);
    store.append(id,RN.T.POST,RN.enc.encode('public post'));
    const contact=priv.addContact(nacl.sign.keyPair().publicKey,nacl.box.keyPair().publicKey,'Tester','123 456');
    priv.createGroup('Group',[contact]);
    const live=priv.write('c:'+contact,'private text');
    blobs.add(live,true);
    for (let i=0;i<12;i++) blobs.add(priv.prepareSong('self','relay '+i).blob);
    if (lock) await priv.setPass('1234');
  },!posts&&!packets);
  const before=await snapshot(p);
  assert.equal(Object.keys(JSON.parse(before['rn.blobs'])).length,13);
  if (privateOnly) await p.click('nav [data-tab=messages]');
  const other=await ctx.newPage();
  await other.goto(url+'#you'); await ready(other);
  assert.match(await other.locator('#usage').innerText(),/13 sealed/);
  const music=await ctx.newPage();
  await music.goto(url+'music.html');
  // Simulate a suspended page where the storage handler can't run until a later pageshow.
  const old=await ctx.newPage();
  await old.addInitScript(()=>window.addEventListener('storage',e=>e.stopImmediatePropagation(),true));
  await old.goto(url+'#you'); await ready(old);
  await old.evaluate(async()=>{if (!ROOM.priv.ready) await ROOM.unlock('1234');});
  await p.click(privateOnly?'#securityInfo summary':'.storage summary');
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  p.once('dialog',d=>d.dismiss());
  await p.click(selector);
  assert.deepEqual(await snapshot(p),before,'cancelling must have no effect');
  for (const tab of [other,p]) {
    await tab.evaluate(()=>{
      const {txq,modem}=ROOM._test;
      txq.push({key:'FRAG:fake#65535',bytes:new Uint8Array([13])});
      modem.playing={stop(){sessionStorage.cancelled='yes';}};
      modem.stream={getTracks(){return [{stop(){sessionStorage.track='ended';}}];}};
      addEventListener('pagehide',()=>sessionStorage.queued=String(txq.length),{once:true});
    });
  }
  const reloaded=[p,other,music].map(t=>t.waitForEvent('load'));
  p.once('dialog',d=>d.accept());
  await p.click(selector);
  await Promise.all(reloaded);
  await Promise.all([ready(p),ready(other)]);
  const after=await snapshot(p);
  assert.equal(after['qa-unrelated'],'keep'); assert(after['rn.reset']);
  for (const k of ['rn.store2','rn.blobs','rn.priv','rn.id','rn.compress','rn.trust','rn.range','rn.codes','rn.rangeDev']) {
    const retained=!all && (k==='rn.store2'?!posts:k==='rn.blobs'?posts:k==='rn.priv'?(posts||packets):k==='rn.id'?scope!=='newid':true);
    if (retained) assert.equal(after[k],before[k],scope+' must retain '+k);
    else if (['rn.id','rn.priv'].includes(k)) assert(after[k]&&after[k]!==before[k],scope+' must replace '+k);
    else assert.equal(after[k],undefined,scope+' must remove '+k);
  }
  if (all) assert.deepEqual(Object.keys(after).filter(k=>k.startsWith('rn.')).sort(),['rn.id','rn.priv','rn.reset']);
  for (const tab of [p,other]) {
    const state=await tab.evaluate(()=>{
      const {store,blobs,priv,id}=ROOM;
      return {packets:blobs.size,posts:store.allEntries().length,locked:priv.locked,threads:Object.keys(priv.s.threads).length,
        contacts:Object.keys(priv.s.contacts).length,groups:Object.keys(priv.s.groups).length,queue:ROOM._test.txq.length,
        pub:RN.b64(id.pub),box:RN.b64(priv.lasting.pub),stopped:[sessionStorage.cancelled,sessionStorage.track,sessionStorage.queued]};
    });
    const keep=posts||packets;
    assert.deepEqual(state,{packets:posts?13:0,posts:posts||all?0:1,locked:false,threads:keep?2:0,
      contacts:keep?1:0,groups:keep?1:0,queue:0,pub:JSON.parse(after['rn.id']).pub,
      box:JSON.parse(after['rn.priv']).plain.keys[0].pub,stopped:['yes','ended','0']});
  }
  assert.equal(await music.locator('#recipient option').count(),(posts||packets)?3:1);
  const stale=await old.evaluate(()=>{
    const {priv,blobs,store}=ROOM;
    priv.save(); store.save(); blobs.save(); blobs.prune();
    return [blobs.size,blobs.add(priv.prepareSong('self','late').blob),!!priv.fullErr];
  });
  assert.deepEqual(stale,[13,'stale',true]);
  assert.deepEqual(await snapshot(old),after,'delayed saves must not resurrect old data');
  await Promise.all([old.waitForEvent('load'),old.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))]);
  await ready(old);
  assert.equal(await old.evaluate(()=>ROOM.blobs.size),posts?13:0);
  assert.deepEqual(await snapshot(old),after);
  assert.deepEqual(errors,[]);
  await ctx.close();
  console.log(scope,'passed including cancel, 13 sealed packets, music tab, active transfer, stale saves and restored tab');
}
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const url='http://127.0.0.1:'+server.address().port+'/';
  const browser=await chromium.launch({channel:'chrome',
    headless:true,args:['--mute-audio','--use-fake-device-for-media-stream','--disable-background-networking']});
  try { for (const scope of ['newid','private','clearPackets','wipe','eraseAll']) await run(browser,url,scope); }
  finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
