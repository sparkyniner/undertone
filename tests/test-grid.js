const fs=require('fs'),vm=require('vm'); const dir=process.argv[2];
global.localStorage={_m:{},getItem(k){return this._m[k]??null},setItem(k,v){this._m[k]=v},removeItem(k){delete this._m[k]}};
global.nacl=require(dir+'/lib/nacl-fast.min.js'); vm.runInThisContext(fs.readFileSync(dir+'/core.js','utf8')+';global.RN=RN;');
global.ARR=require(dir+'/arrange.js'); const GRID=require(dir+'/grid.js');
const W=640,H=480;
function synth({quad, cells, paper=230, bg=60, obj=40, noise=12, clutter=true, tilt=0}) {
  const data=new Uint8ClampedArray(W*H*4);
  const rnd=()=> (Math.random()-0.5)*2*noise;
  for (let i=0;i<W*H;i++){ const v=bg+rnd(); data[i*4]=v; data[i*4+1]=v+5; data[i*4+2]=v-5; data[i*4+3]=255; }
  if (clutter) { // a smaller bright thing elsewhere + bright strip at the border
    for (let y=5;y<60;y++) for (let x=560;x<630;x++){ const i=(y*W+x)*4; data[i]=data[i+1]=data[i+2]=paper; }
    for (let y=H-12;y<H;y++) for (let x=0;x<W;x++){ const i=(y*W+x)*4; data[i]=data[i+1]=data[i+2]=paper; }
  }
  // paper quad: fill by inverse test via homography sampling on a fine grid
  const Hm=GRID.homography(quad);
  for (let u=0;u<1;u+=1/700) for (let v=0;v<1;v+=1/500){ const p=Hm(u,v); const x=Math.round(p.x),y=Math.round(p.y); if(x<0||y<0||x>=W||y>=H) continue; const i=(y*W+x)*4; const val=paper+rnd(); data[i]=val; data[i+1]=val; data[i+2]=val-8; }
  // objects: discs in cells (grid: long side = COLS along u)
  for (let r=0;r<GRID.ROWS;r++) for (let c=0;c<GRID.COLS;c++) if (cells[r*GRID.COLS+c]) {
    const cu=(c+0.5)/GRID.COLS, cv=(r+0.5)/GRID.ROWS;
    for (let du=-0.5;du<=0.5;du+=0.01) for (let dv=-0.5;dv<=0.5;dv+=0.01) if (du*du+dv*dv<=0.09){ const p=Hm(cu+du/GRID.COLS, cv+dv/GRID.ROWS); const x=Math.round(p.x),y=Math.round(p.y); if(x<0||y<0||x>=W||y>=H) continue; const i=(y*W+x)*4; const val=obj+rnd(); data[i]=val; data[i+1]=val*0.8; data[i+2]=val*0.6; }
  }
  return {width:W,height:H,data};
}
const short=nacl.randomBytes(4), seq=17;
const plan=GRID.planWrite(short,seq); const target=plan.target;
console.log('target cells', Array.from(target).join(''), 'layout', JSON.stringify(plan.enc.layout));
const quads={ straight:[{x:120,y:80},{x:520,y:80},{x:520,y:380},{x:120,y:380}], persp:[{x:110,y:95},{x:545,y:120},{x:565,y:400},{x:90,y:370}], rotated180:[{x:565,y:400},{x:90,y:370},{x:110,y:95},{x:545,y:120}], small:[{x:220,y:160},{x:420,y:170},{x:425,y:300},{x:215,y:295}] };
// the same sheet turned in the frame, including 45° where no corner is "top-left"
const turned=(deg,w=300,h=200,k=0)=>{ const t=deg*Math.PI/180, c=Math.cos(t), s=Math.sin(t); return [[-w/2,-h/2-k],[w/2,-h/2+k],[w/2,h/2-k],[-w/2,h/2+k]].map(([x,y])=>({x:320+x*c-y*s, y:240+x*s+y*c})); };
for (const deg of [20,45,70,90,135]) quads['turn'+deg]=turned(deg);
quads.turn45persp=turned(45,300,200,18); quads.turn30persp=turned(-30,320,210,-15);
let pass=0,tot=0;
for (const [name,quad] of Object.entries(quads)) for (const inv of [false,true]) {
  const img=synth({quad, cells:target, paper: inv?45:230, obj: inv?220:40, bg: inv?200:60, clutter: !inv});
  const q=GRID.findQuad(img); tot++;
  if(!q){ console.log(name,inv?'(dark card)':'','NO QUAD'); continue; }
  const rc=GRID.readCells(img,q.quad); const r=GRID.readPointer(rc.cells);
  const ok=r.ok && ARR.matchesPrefix(short,r.prefix,r.prefixBits) && r.seq===seq;
  if(ok) pass++;
  console.log(name.padEnd(10), inv?'dark-card ':'paper     ', ok?'OK ':'FAIL', 'rect',q.rect.toFixed(2), 'cells',Array.from(r.oriented||rc.cells).join(''), ok?'':JSON.stringify(r.reason||r));
}
// disturbed: remove one object → must not decode as a valid pointer
const d=Uint8Array.from(target); const on=[...d.keys()].filter(i=>i>0&&d[i]); d[on[1]]=0;
const img=synth({quad:quads.persp, cells:d}); const q=GRID.findQuad(img); const r=GRID.readPointer(GRID.readCells(img,q.quad).cells);
console.log('disturbed decodes as valid?', r.ok, r.ok?'':('('+r.reason+')'));
// empty paper (no message)
const img2=synth({quad:quads.persp, cells:new Uint8Array(24)}); const q2=GRID.findQuad(img2); const r2=GRID.readPointer(GRID.readCells(img2,q2.quad).cells);
console.log('empty paper:', r2.ok?'FALSE POSITIVE':'no message ✓');
console.log('passed', pass+'/'+tot);
if (pass!==tot || r.ok || r2.ok) process.exitCode=1;
