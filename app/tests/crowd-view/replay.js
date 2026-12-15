(() => {
'use strict';
const $=id=>document.getElementById(id), all=(selector,root=document)=>Array.from(root.querySelectorAll(selector));
const payload=JSON.parse($('simulation').textContent), options=payload.scenarios.filter(s=>s.seed===payload.scenarios[0].seed), fmt=new Intl.NumberFormat('en-US'), f=n=>fmt.format(n);
const ratio=(num,den)=>den?(100*num/den).toFixed(1)+'%':'—';
const clamp=(x,min,max)=>Math.max(min,Math.min(max,x));
const rgb=(color,alpha)=>'rgba('+color+','+clamp(alpha,0,1)+')';
const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
const labels={BEACON:'Discovery',WANT:'Request',DATA:'Data',RECEIPT:'Receipt',REPAIR:'Repair'};
const panels=all('.panel').map((node,index)=>({
  node,index,canvas:node.querySelector('canvas'),number:node.querySelector('.pvalue b'),
  metrics:all('.stats strong',node),endRow:all('.endrow')[index],name:index?'Adaptive':'Standard'
}));

const select=$('scenario'), scrub=$('scrub'), play=$('play'), speed=$('speed');
let scenario,duration,postAt,runs,time=0,playing=false,handle=0,mark=0,focus=-1,focusPoint,axis,metric='reach';
$('alabel').textContent=payload.adaptiveLabel||'v23.8';
function para(container,text){const p=document.createElement('p');p.textContent=text;container.append(p);}
const methodology=payload.method||['Both replays use the Undertone app’s message queues and verification logic. A model estimates which sound packets reach each microphone, accounting for competing signals and environmental noise.'];
for(const txt of Array.isArray(methodology)?methodology:[methodology])para($('methodText'),txt);
function scenarioTitle(s){
  const count=f(s.n)+' devices';
  const normalized=s.title.replaceAll(',','');
  return normalized.includes(String(s.n))?s.title:count+' · '+s.title;
}
options.forEach((s,i)=>select.add(new Option(scenarioTitle(s),String(i))));
const seeds=[...new Set(payload.scenarios.map(s=>s.seed))];
let selectedSeed=seeds[0];
for(const [i,seed] of seeds.entries()) {
  const btn=document.createElement('button');
  btn.textContent=String(i+1);
  btn.title='Layout '+(i+1)+' · Seed '+seed;
  btn.setAttribute('aria-label',btn.title);
  btn.onclick=()=>{selectedSeed=seed;choose(Number(select.value),true);};
  $('layouts').insertBefore(btn,$('seed'));
}
function upper(arr,t,pick=x=>x) {
  let a=0,b=arr.length;
  while(a<b){const m=(a+b)>>>1;if(pick(arr[m])<=t)a=m+1;else b=m;}
  return a;
}
function median(times,n){
  if(!n)return null;
  return Math.max(0,(times[(n-1)>>1]+times[n>>1])/2-postAt);
}
function prepare(data) {
  const frames=[...data.frames].sort((a,b)=>a[0]-b[0]), completed=[...frames].sort((a,b)=>a[1]-b[1]);
  const attempts=[0],lost=[0],beacons=[0],delivered=data.delivered;
  const times=delivered.filter((t,i)=>i!==scenario.source&&t!==null&&t<=duration).sort((a,b)=>a-b);
  let longest=0;
  const byPhone=Array.from({length:scenario.n},()=>[]);
  for(const ev of frames){
    longest=Math.max(longest,ev[1]-ev[0]);
    byPhone[ev[2]].push(ev);
    beacons.push(beacons[beacons.length-1]+(ev[3]==='BEACON'?1:0));
  }
  for(const ev of completed){attempts.push(attempts[attempts.length-1]+ev[4]);lost.push(lost[lost.length-1]+ev[5]);}
  const starts=frames.map(ev=>ev[0]), ends=completed.map(ev=>ev[1]);
  return {frames,completed,times,delivered,byPhone,beacons,starts,ends,longest,at(t){
    const count=upper(starts,t), finished=upper(ends,t), reached=upper(times,t), delay=median(times,reached);
    return {count,reached,delay,beacons:beacons[count],attempts:attempts[finished],lost:lost[finished],active:count-finished};
  }};
}
function describeResults(){
  const [a,b]=runs.map(run=>run.at(duration)), max=scenario.n-1;
  $('runLength').textContent='After '+(duration%60===0?(duration/60)+' minutes':duration+' seconds');
  $('takeaway').textContent=a.reached===b.reached?
    'Both versions reached '+f(a.reached)+' of '+f(max)+' other devices.':
    'The adaptive version reached '+f(Math.abs(b.reached-a.reached))+' '+(b.reached>a.reached?'more':'fewer')+' '+(Math.abs(b.reached-a.reached)===1?'device':'devices')+' in this run.';
  panels.forEach(({endRow},i)=>{
    const record=i?b:a;
    endRow.querySelector('b').textContent=f(record.reached)+' of '+f(max);
    endRow.querySelector('em').textContent=ratio(record.reached,max);
  });
  const group=payload.scenarios.filter(s=>s.id===scenario.id);
  const coverage=version=>ratio(group.reduce((sum,s)=>sum+s[version].delivered.filter((t,i)=>i!==s.source&&t!==null).length,0),group.length*max);
  $('across').textContent=group.length>1?'Across all '+group.length+' layouts, the standard version reached '+coverage('reference')+' of recipients on average and the adaptive version reached '+coverage('adaptive')+'.':'';
  const va=a.attempts?100*a.lost/a.attempts:null,vb=b.attempts?100*b.lost/b.attempts:null;
  $('compare').textContent=va===null||vb===null?'No collision comparison is available for this run.':
    'Overlapping signals caused '+va.toFixed(1)+'% of reception attempts to fail in the standard run and '+vb.toFixed(1)+'% in the adaptive run.';
}
function choose(index,keepTime=false){
  pause();hidePhone();
  select.value=String(index);
  scenario=payload.scenarios.find(s=>s.id===options[index].id&&s.seed===selectedSeed);duration=scenario.duration;postAt=scenario.postAt??12;
  runs=[prepare(scenario.reference),prepare(scenario.adaptive)];
  const count=f(scenario.n-1),width=scenario.width,height=scenario.height;
  $('area').textContent=width+' × '+height+' m  ·  '+f(scenario.n)+' devices';
  $('description').textContent=scenario.description;
  $('seed').textContent='Seed '+scenario.seed;
  all('#layouts button').forEach((b,i)=>b.setAttribute('aria-pressed',String(seeds[i]===scenario.seed)));
  $('lead').textContent=scenario.writers>1?'Track the first of '+scenario.writers+' public posts, sent at '+clock(postAt)+', in both simulations.':'Compare how a public post sent at '+clock(postAt)+' travels through the same crowd.';
  $('scenarioSummary').textContent='The author posts at '+clock(postAt)+'. Both versions start with the same layout, author and noise settings. Each has '+count+' possible recipients.';
  $('end').textContent='/ '+clock(duration);
  scrub.max=String(duration);
  for(const p of panels){
    p.canvas.parentElement.style.aspectRatio=width+'/'+height;
    p.number.parentElement.title='Out of '+count+' possible recipients';
  }
  updateMetric();
  // Open on the same elapsed instant for all presets. It leaves both
  // history and current transmissions in view without selecting a winner.
  time=keepTime?Math.min(time,duration):Math.min(duration,Math.max(Math.min(postAt,duration),Math.round(duration*2/3)));
  describeResults();refresh();
}
function ctxFor(canvas){
  const {width:w,height:h}=canvas.getBoundingClientRect();
  const ratio=clamp(window.devicePixelRatio||1,1,2.5),px=Math.max(1,Math.round(w*ratio)),py=Math.max(1,Math.round(h*ratio));
  if(canvas.width!==px || canvas.height!==py){canvas.width=px;canvas.height=py;}
  const c=canvas.getContext('2d');
  c.setTransform(px/(w||1),0,0,py/(h||1),0,0);
  c.clearRect(0,0,w,h);
  return {c,w,h};
}
function circle(c,x,y,r,fill,border,width=1){
  c.beginPath();c.arc(x,y,r,0,2*Math.PI);
  if(fill){c.fillStyle=fill;c.fill();}
  if(border){c.lineWidth=width;c.strokeStyle=border;c.stroke();}
}
function line(c,x1,y1,x2,y2,col,width=1){
  c.strokeStyle=col;c.lineWidth=width;c.beginPath();c.moveTo(x1,y1);c.lineTo(x2,y2);c.stroke();
}
function project(w,h){
  const margin=w>400?9:7, sx=(w-2*margin)/scenario.width, sy=(h-2*margin)/scenario.height;
  return {sx,sy,margin,xy:([x,y])=>[margin+x*sx,margin+y*sy]};
}
function map(p,r,stats){
  const {c,w,h}=ctxFor(p.canvas);if(!w||!h)return;
  const {sx,sy,margin,xy}=project(w,h);
  const scale=clamp(Math.sqrt(w*h/scenario.n)*.126,1.07,2.35);
  const bounds={x0:margin,x1:w-margin,y0:margin,y1:h-margin};
  const {x0,x1,y0,y1}=bounds;
  c.strokeStyle='rgba(155,192,237,.12)';c.lineWidth=.7;c.strokeRect(x0,y0,x1-x0,y1-y0);
  for(let x=5;x<scenario.width;x+=5)line(c,x0+x*sx,y0,x0+x*sx,y1,'rgba(164,198,241,.085)',.7);
  for(let y=5;y<scenario.height;y+=5)line(c,x0,y0+y*sy,x1,y0+y*sy,'rgba(164,198,241,.085)',.7);
  for(let x=0;x<=scenario.width;x+=5)for(let y=0;y<=scenario.height;y+=5){
    const u=x0+x*sx,v=y0+y*sy,col='rgba(170,198,229,.32)';
    line(c,u-2,v,u+2,v,col);line(c,u,v-2,u,v+2,col);
  }
  const selected=focus>=0;
  // All coordinates are shared between panels. Only the communication
  // histories differ. A ring is a sending indicator, not a range estimate.
  const coords=scenario.positions.map(xy);
  const current=[];
  for(let j=upper(r.starts,time-r.longest-.001);j<stats.count;j++){
    const e=r.frames[j];if(e[1]<=time)continue;
    current.push(e);
    const [x,y]=coords[e[2]],phase=(time-e[0])/(e[1]-e[0]),rad=clamp(2.55*sx,17,49);
    const tint=e[3]==='BEACON'?'103,172,255':'133,202,255';
    const glow=c.createRadialGradient(x,y,0,x,y,rad);
    glow.addColorStop(0,rgb(tint,.26));glow.addColorStop(1,rgb(tint,0));
    c.fillStyle=glow;c.fillRect(x-rad,y-rad,rad*2,rad*2);
    for(let k=0;k<3;k++){
      const v=(phase*2+k/3)%1;
      circle(c,x,y,3+(rad-3)*v,null,rgb(tint,.68*(1-v)**1.1),1.05);
    }
  }
  c.fillStyle='#748daf';
  c.beginPath();
  for(let i=0;i<coords.length;i++){
    if(i===scenario.source||r.delivered[i]!==null&&r.delivered[i]<=time)continue;
    const [x,y]=coords[i];
    c.moveTo(x+scale,y);c.arc(x,y,scale,0,2*Math.PI);
  }
  c.fill();
  for(let i=0;i<coords.length;i++){
    const t=r.delivered[i];if(i===scenario.source||t===null||t>time)continue;
    const [x,y]=coords[i],s=Math.max(2.2,scale*1.64);
    circle(c,x,y,s+2,'#54f7be31');circle(c,x,y,s,'#6ef0c6');
    if(time-t<2.6)circle(c,x,y,s+10*(time-t),null,rgb('103,233,193',.7*(1-(time-t)/2.6)),1.4);
  }
  for(const e of current){
    const id=e[2],[x,y]=coords[id],done=r.delivered[id]!==null&&r.delivered[id]<=time;
    circle(c,x,y,scale+2.4,'#132c4c','#87bbff',1.2);circle(c,x,y,scale+.42,done?'#67e9c1':'#e4f4ff');
  }
  const [x,y]=coords[scenario.source];
  c.save();c.translate(x,y);c.rotate(Math.PI/4);
  const size=Math.max(7,scale*4.4);
  c.lineWidth=2;c.strokeStyle='#0f213b';c.strokeRect(-size/2,-size/2,size,size);
  c.fillStyle='#ffd078';c.fillRect(-size/2,-size/2,size,size);c.restore();
  if(selected){
    const [u,v]=coords[focus];circle(c,u,v,8,null,'white',1.35);
  }
}
function metrics(p,s){
  const [sent,loss,med]=p.metrics;
  p.number.textContent=f(s.reached);
  sent.textContent=f(s.count);
  sent.parentNode.title=f(s.beacons)+' discovery signals · '+f(s.active)+' signals currently on air';
  loss.textContent=ratio(s.lost,s.attempts);
  loss.parentNode.title=f(s.lost)+' collisions in '+f(s.attempts)+' reception attempts';
  med.textContent=s.delay===null?'—':s.delay.toFixed(1)+' s';
  med.parentNode.title='Time since the post was sent, across devices that received it';
}
function timeline(){
  const {c,w,h}=ctxFor($('activity'));if(!w||!h)return;
  const margin=7, len=w-2*margin, pos=margin+time/duration*len, b=Math.floor(h*.78);
  const count=Math.max(8,Math.floor(len/4)),values=[];
  for(let i=0;i<count;i++){
    const t=duration*(i+.5)/count;
    values.push(runs.reduce((s,r)=>s+upper(r.starts,t)-upper(r.ends,t),0));
  }
  const peak=Math.max(1,...values);
  for(let i=0;i<count;i++){
    const x=margin+(i+.5)*len/count,v=(h*.57)*values[i]/peak;
    c.fillStyle=x<pos?'#96b1ff':'#dce4f1';c.fillRect(x-1,b-v,2,v);
  }
  line(c,margin,b,w-margin,b,'#d1dbeb',2.5);
  line(c,margin,b,pos,b,'#2854e8',2.5);
  circle(c,pos,b,6,'#2854e8','#ffffff',1.5);
}
function updateMetric(){
  const peak=Math.max(...runs.map(r=>metric==='loss'?100:metric==='sent'?r.frames.length:r.times.length));
  let step=metric==='loss'?25:1;
  while(step*4<peak)step=(String(step)[0]==='2'?step*2.5:step*2);
  const max=step*Math.max(2,Math.ceil(peak/step));
  const what=metric==='loss'?'cumulative collision loss percentage':metric==='sent'?'total signals sent':'total devices reached';
  $('trend').setAttribute('aria-label','Comparison of '+what+' over time');
  axis={max,step,left:Math.ceil((metric==='loss'?4:f(max).length)*8+10)};
}
for(const btn of all('.metric button'))btn.onclick=()=>{
  metric=btn.dataset.metric;
  for(const b of all('.metric button'))b.setAttribute('aria-pressed',String(btn===b));
  updateMetric();trend();
};
function valueAt(r,t){
  const s=r.at(t);
  if(metric==='loss')return s.attempts?100*s.lost/s.attempts:null;
  return metric==='sent'?s.count:s.reached;
}
function trend(){
  const {c,w,h}=ctxFor($('trend'));if(!w||!h)return;
  const left=axis.left,right=w-16,top=12,bottom=h-25;
  const x=t=>left+(right-left)*t/duration,y=n=>bottom-(bottom-top)*n/axis.max;
  c.font='12px -apple-system, BlinkMacSystemFont, system-ui';c.fillStyle='#586984';
  c.textAlign='right'; c.textBaseline='middle';
  for(let i=0;i<=axis.max;i+=axis.step){
    line(c,left,y(i),right,y(i),'#dbe2ec');
    c.fillText(f(i)+(metric==='loss'?'%':''),left-9,y(i));
  }
  const ticks=w>520?6:3;
  c.textAlign='center';c.textBaseline='alphabetic';
  for(let i=0;i<=ticks;i++){const t=duration*i/ticks;c.fillText(clock(t),x(t),h-5);}
  const tx=x(postAt);
  c.setLineDash([3,3]);line(c,tx,top,tx,bottom,'#8595ad');c.setLineDash([]);
  if(metric!=='loss'){c.fillStyle='#5c6a83';c.textAlign='left';c.fillText('Posted',tx+6,top+4);}
  for(let i=0;i<2;i++){
    const r=runs[i],col=i?'#00856f':'#ad4d19';
    c.beginPath();
    if(metric==='loss'){
      let previous=null;
      for(let sec=0;sec<=Math.ceil(duration);sec++){
        const t=Math.min(duration,sec),v=valueAt(r,t);
        if(v===null)continue;
        if(previous===null)c.moveTo(x(t),y(v));else c.lineTo(x(t),y(v));
        previous=v;
      }
    }else{
      c.moveTo(left,bottom);
      let n=0;
      for(const t of (metric==='sent'?r.starts:r.times)){
        if(t>duration)break;
        c.lineTo(x(t),y(n++));c.lineTo(x(t),y(n));
      }
      c.lineTo(right,y(n));
    }
    c.lineWidth=2.25;c.strokeStyle=col;c.lineJoin='round';
    if(!i)c.setLineDash([5,2]);c.stroke();c.setLineDash([]);
  }
  c.fillStyle='#f4f6fa55';c.fillRect(x(time),top,right-x(time),bottom-top);
  line(c,x(time),top,x(time),bottom,'#536688',1.15);
  for(let i=0;i<2;i++){
    const v=valueAt(runs[i],time);if(v!==null)circle(c,x(time),y(v),3.8,i?'#00856f':'#ad4d19','#f4f6fa',1.2);
  }
}
function refresh(){
  const stats=runs.map(r=>r.at(time));
  for(const p of panels){map(p,runs[p.index],stats[p.index]);metrics(p,stats[p.index]);}
  $('time').textContent=clock(time);scrub.value=time;scrub.setAttribute('aria-valuetext',clock(time)+' elapsed');
  if(focus>=0)showTip();
  timeline();trend();
}
function hidePhone(){
  focus=-1;$('phoneTip').hidden=true;
}
function showTip(){
  const i=focus;if(i<0)return;
  const el=$('phoneTip');
  const parts=['<strong>Device '+f(i+1)+(i===scenario.source?' · Author':'')+'</strong>'];
  for(let j=0;j<2;j++){
    const r=runs[j],t=r.delivered[i], mine=r.byPhone[i],k=upper(mine,time,e=>e[0]),last=mine[k-1];
    const received=i===scenario.source?(time>=postAt?'Posted at '+clock(postAt):'Posting at '+clock(postAt)):
      t!==null&&t<=time?'Reached at '+clock(t):'Waiting';
    parts.push('<p>'+panels[j].name+'<b>'+received+'</b></p>');
    const sound=last&&last[1]>time?(labels[last[3]]||'Sending'):'Idle';
    parts.push('<p>'+f(k)+' signal'+(k===1?'':'s')+'<span>'+sound+'</span></p>');
  }
  el.innerHTML=parts.join('');el.hidden=false;
  const [x,y]=focusPoint;
  const left=x+el.offsetWidth+25<innerWidth?x+18:x-el.offsetWidth-18;
  el.style.left=clamp(left,8,innerWidth-el.offsetWidth-8)+'px';
  const top=y-el.offsetHeight-15>=8?y-el.offsetHeight-15:y+20;
  el.style.top=clamp(top,8,innerHeight-el.offsetHeight-8)+'px';
}
function inspect(canvas,ev){
  const bounds=canvas.getBoundingClientRect(), {xy}=project(bounds.width,bounds.height);
  const x=ev.clientX-bounds.left,y=ev.clientY-bounds.top;
  let candidate=-1,best=Infinity;
  for(let i=0;i<scenario.n;i++){
    const [u,v]=xy(scenario.positions[i]),d=(x-u)**2+(y-v)**2;
    if(d<best){best=d;candidate=i;}
  }
  focus=candidate;focusPoint=[ev.clientX,ev.clientY];refresh();
}
for(const {canvas} of panels){
  canvas.addEventListener('pointermove',e=>{if(e.pointerType!=='touch')inspect(canvas,e);});
  canvas.addEventListener('pointerleave',e=>{if(e.pointerType!=='touch'){ hidePhone();refresh(); }});
  canvas.addEventListener('pointerdown',e=>{if(e.pointerType==='touch')inspect(canvas,e);});
}
function clearTooltip(){if(focus>=0){hidePhone();refresh();}}
document.addEventListener('pointerdown',ev=>{if(!ev.target.closest('.plot'))clearTooltip();});
window.addEventListener('scroll',clearTooltip,{passive:true});
function pause(){
  playing=false;cancelAnimationFrame(handle);
  play.querySelector('use').setAttribute('href','#i-play');play.setAttribute('aria-label','Play');
}
function seek(t){time=clamp(t,0,duration);refresh();}
function tick(now){
  if(!playing)return;
  if(now-mark>=1000/32){
    const delta=Math.min(.3,(now-mark)/1000)*Number(speed.value);
    mark=now;seek(time+delta);
    if(time>=duration){pause();return;}
  }
  handle=requestAnimationFrame(tick);
}
function toggle(){
  if(playing)return pause();
  if(time>=duration)seek(0);
  playing=true;
  play.querySelector('use').setAttribute('href','#i-pause');play.setAttribute('aria-label','Pause');
  mark=performance.now();handle=requestAnimationFrame(tick);
}
play.onclick=toggle;
$('reset').onclick=()=>{pause();seek(0);};
select.onchange=()=>choose(Number(select.value));
scrub.oninput=()=>{pause();seek(Number(scrub.value));};
scrub.onpointermove=ev=>{
  if(ev.pointerType==='touch')return;
  const b=scrub.getBoundingClientRect(),tip=$('tipTime');
  const x=clamp(ev.clientX-b.left,0,b.width);
  tip.hidden=false;tip.textContent=clock(x/b.width*duration);
  tip.style.left=x+'px';
};
scrub.onpointerleave=()=>{$('tipTime').hidden=true;};
const graph=$('trend');
function scrubChart(ev){
  const b=graph.getBoundingClientRect(),left=axis.left;
  pause();seek(duration*(ev.clientX-b.left-left)/(b.width-left-16));
}
graph.onpointerdown=e=>{graph.setPointerCapture(e.pointerId);scrubChart(e);};
graph.onpointermove=e=>{if(graph.hasPointerCapture(e.pointerId))scrubChart(e);};
document.addEventListener('keydown',e=>{
  if(e.key==='Escape')clearTooltip();
  if(e.target.closest('input,select,button,summary,a')||e.altKey||e.ctrlKey||e.metaKey)return;
  if(e.code==='Space'){e.preventDefault();toggle();}
  if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();pause();seek(time+(e.key==='ArrowRight'?5:-5));}
});
document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
$('explain').onclick=()=>{ $('model').open=true; };
$('download').onclick=()=>{
  const out=['protocol,devices,seed,elapsed_s,post_at_s,reached,possible_recipients,median_delay_s,signals_started,discovery_started,active_signals,eligible_receptions,collision_losses,collision_loss_pct'];
  for(const {name,index} of panels)for(let t=0;t<=Math.ceil(duration);t++){
    const at=Math.min(t,duration),s=runs[index].at(at);
    out.push([name,scenario.n,scenario.seed,at,postAt,s.reached,scenario.n-1,s.delay===null?'':s.delay.toFixed(4),s.count,s.beacons,s.active,s.attempts,s.lost,s.attempts?(100*s.lost/s.attempts).toFixed(4):''].join(','));
  }
  const url=URL.createObjectURL(new Blob([out.join('\r\n')+'\r\n'],{type:'text/csv;charset=utf-8;'}));
  const a=document.createElement('a');a.href=url;
  a.download='undertone-'+scenario.id+'-'+scenario.seed+'.csv';
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
};
window.addEventListener('resize',()=>{hidePhone();refresh();});
choose(0);
})();
