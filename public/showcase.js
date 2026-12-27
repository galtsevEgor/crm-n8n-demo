/* Local interactive demo · n8n */
const entry=2,solo=entry>=0, ids=["dify","briefly","n8n","support","booking","crm","gtm","excel","schedule"];
const list=[
null,
null,
["CRM × n8n","#082628","#edfff1","Отправь заявку, восстанови связь и попробуй отправить ту же заявку ещё раз.",()=>pipeline()],
null,
null,
null,
null,
null,
null
];
'use strict';
const $=s=>document.querySelector(s);
const fmt=x=>x.toLocaleString('ru-RU');
const money=x=>x.toLocaleString('ru-RU',{minimumFractionDigits:2, maximumFractionDigits:2});
const arr=(n,f)=>Array.from({length:n},(_,i)=>f(i));
const svg=(body,w=64,h=44,extra='')=>`<svg viewBox="0 0 ${w} ${h}" aria-hidden="true" ${extra}>${body}</svg>`;
const line=(d,stroke='currentColor',w=2,extra='')=>`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
const shape=(d,fill='currentColor',extra='')=>`<path d="${d}" fill="${fill}" ${extra}/>`;
const disc=(x,y,r,f='currentColor')=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${f}"/>`;
const box=(x,y,w,h,r=0,f='currentColor')=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${f}"/>`;
function mark(i){
const paper='var(--paper)',ink='currentColor';
return svg([
  ['#5b83db','#f0a04f',ink].map((a,j)=>shape('M6 '+(24-j*8)+'l26 -12 26 12 -26 12Z',a)).join(''),
  arr(15,j=>{const h=[6,12,20,11,25,34,22,13,21,30,19,10,14,8,4][j];return box(3+j*4,22-h/2,2.9,h,1.4,j<9?ink:'#b4a0ef')}).join(''),
  line('M6 29h15q6 0 6-6v-5q0-6 6-6h22','#91e7d7',3)+disc(9,29,6,'#c6fa84')+disc(29,20,5,'#91e7d7')+box(46,6,13,13,3,'#ff9261'),
  '<g transform="rotate(-12 32 22)">'+shape('M9 8H55V17a5 5 0 0 0 0 10V36H9V27a5 5 0 0 0 0-10Z')+line('M41 10v24',paper,1.6,'stroke-dasharray="2 4"')+line('M19 19h13M19 25h7',paper,2)+'</g>',
  box(6,9,32,29,5)+line('M14 6v7m15-7v7','#368df2',4)+line('M14 20h15m-15 6h8',paper,2.3)+disc(45,24,13,'#378dff')+line('M45 16v8l5 3','white',2.5),
  arr(5,j=>box(6+j*11,36-[17,29,22,34,15][j],7,[17,29,22,34,15][j],1,j===3?'#fd653c':ink)).join(''),
  arr(11,j=>box(5+j*5,38-[4,7,9,14,8,22,31,16,25,10,16][j],3,[4,7,9,14,8,22,31,16,25,10,16][j],1,j<6?'#8a96b3':ink)).join('')+line('M33 4V39','#f2adfe',1.4),
  box(7,6,42,32,3)+line('M8 15h40M8 23h40M8 30h40M20 7v30M34 7v30',paper,1.6)+disc(48,27,11,'#bffd70')+line('M43 27l4 4 7-8',ink,2.4),
  '<g transform="rotate(9 33 21)">'+box(14,5,37,35,2,'#ec9a60')+'</g><g transform="rotate(-8 29 23)">'+box(11,4,36,36,2)+box(15,11,28,24,1,paper)+line('M21 17h16M21 22h16M21 27h10',ink,2)+'</g>'
][i]);
}
let project=0;
const states=Array.from({length:9},()=>({}));
let state=states[0];
const style=i=>'--paper:'+list[i][1]+';--ink:'+list[i][2];
const nav=$('nav'),stage=$('#demo');
const head=(title,info)=>`<div class="top"><span>${mark(project)}${title}</span><small>${info}</small></div>`;
const btn=(act,text,cls='',sel)=>`<button class="${cls}" data-act="${act}" ${typeof sel==='boolean'?'aria-pressed="'+sel+'"':''}>${text}</button>`;
const pick=(labs,idx,prefix='pick',cls='segment')=>`<div class="${cls}">${labs.map((x,i)=>btn(prefix+i,x,'',idx===i)).join('')}</div>`;
const say=text=>$('#announce').textContent=text;
if(!solo)nav.innerHTML=list.map((a,i)=>!a?'':`<button data-show="${i}" style="${style(i)}"><span>${a[0]}</span>${mark(i)}</button>`).join('');
function draw(index=project){
const focus=document.activeElement?.dataset.act;
if(project!==index)states[0].folding=false;
project=index;state=states[index];
Array.from(nav.children).forEach((b,i)=>b.setAttribute('aria-pressed',+b.dataset.show===index));
stage.style.setProperty('--paper',list[index][1]);stage.style.setProperty('--ink',list[index][2]);stage.className='p'+index;
stage.innerHTML=list[index][4]();
if(index===6)applyScore(state.t??80);
mountMotion();
$('#proposal').textContent=list[index][3];
if(focus) (stage.querySelector('button[data-act="'+focus+'"]')||stage.querySelector('button'))?.focus({preventScroll:true});
}
nav.onclick=e=>{const b=e.target.closest('button');if(b){draw(Number(b.dataset.show));say(list[project][0]);if(!solo && location.protocol==='file:')history.replaceState(null,'','#'+ids[project])}};
$('#reset').onclick=()=>{states[project]={};draw();say('Пример сброшен')};
const actions=[];
stage.onclick=e=>{
const b=e.target.closest('[data-act]');
if(!b)return;
const act=b.dataset.act;
if(project===0)state.folding=act==='fold';
if(act.startsWith('pick'))state.i=+act.slice(4);
else actions[project]?.(act);
draw();
say(stage.querySelector('[data-result]')?.innerText||b.innerText)
};

// One animation clock, shared by the active scene. Logical dimensions never depend on pixel density.
const painters={},PI=Math.PI,TAU=PI*2, clamp=(v,a=0,b=1)=>Math.min(b,Math.max(a,v));
const mix=(x,y,p)=>x+(y-x)*p;
const wave=(u)=>Math.sin(PI*clamp(u));
const ease=t=>1-(1-clamp(t))**3;
const noise=i=>{const n=Math.sin(i*223.173+17)*3456.212;return n-Math.floor(n)};
const area=(width,height,label,extra='')=>'<canvas width="'+width+'" height="'+height+'" data-w="'+width+'" data-h="'+height+'" class="art '+extra+'" role="img" aria-label="'+label+'"></canvas>';
const media=matchMedia('(prefers-reduced-motion: reduce)');
let paused=media.matches, visible=true, stop=()=>{},refresh=()=>{};
const pauseButton=$('#motion');
function resetTilt(){
 stage.style.removeProperty('--rx');stage.style.removeProperty('--ry');
}
function updateMotion(){
 if(paused)resetTilt();
 document.documentElement.classList.toggle('still',paused);
 pauseButton.textContent=paused?'Включить движение':'Пауза';
 refresh();
}
function pauseMotion(){paused=!paused;updateMotion()}
pauseButton.onclick=pauseMotion;
media.addEventListener('change',()=>{paused=media.matches;updateMotion()});
if(solo){document.body.classList.add('solo');nav.hidden=true}
document.addEventListener('visibilitychange',()=>refresh());
new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;refresh()}).observe(stage);
updateMotion();
function mountMotion(){
 stop();
 const canvas=stage.querySelector('.art'),paint=painters[project];
 resetTilt();
 let request=0,last=0,age=0,f=paused?1:0,hover=0,px=0,py=0,origin,hot=[],pointer=null;
 let c,w,h;
 if(canvas){
  c=canvas.getContext('2d');w=+canvas.dataset.w;h=+canvas.dataset.h;
 }
 const resize=()=>{
  if(!canvas)return;
  const rate=clamp(canvas.getBoundingClientRect().width/w*devicePixelRatio,1,2.5);
  const width=Math.round(w*rate),height=Math.round(h*rate);
  if(canvas.width===width&&canvas.height===height)return;
  canvas.width=width;canvas.height=height;
  c.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);
 };
 const render=now=>{
  request=0;
  if(!visible||document.hidden){last=0;return}
  if(last&&!paused){
    const dt=Math.min(70,now-last)/1000;
    age+=dt;f=clamp(f+dt/1.05);
  }
  last=now;
  if(c&&paint){
    c.clearRect(0,0,w,h);c.save();hot=[];
    c.lineJoin=c.lineCap='round';
    paint({c,w,h,t:age,f,x:px,y:py,hover,hot});
    c.restore();
  }
  if(!paused&&paint)request=requestAnimationFrame(render);
 };
 const wake=()=>{if(request)cancelAnimationFrame(request);last=0;render(performance.now())};
 refresh=wake;
 const update=()=>{resize();wake()};
 const pos=e=>{
  const r=(canvas||stage).getBoundingClientRect();
  return [(e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height]
 };
 const move=e=>{
   const [u,v]=pos(e);
   if(!paused&&e.pointerType==='mouse'){
    px=clamp(u)*2-1;py=clamp(v)*2-1;
    stage.style.setProperty('--rx',(-py*8).toFixed(2)+'deg');
    stage.style.setProperty('--ry',(px*12).toFixed(2)+'deg');
   }
   if(pointer===e.pointerId&&origin){
     if(Math.hypot(e.clientX-origin.x,e.clientY-origin.y)>7)origin.drag=true;
     if(origin.drag&&canvas.classList.contains('turn')){
       state.yaw=origin.yaw+(u-origin.u)*TAU;
       if(!request)request=requestAnimationFrame(render);
     }
   }
   hover=hot.findLastIndex(item=>c.isPointInPath(item[0],u*canvas.width,v*canvas.height))+1;
   if(canvas)canvas.style.cursor=hover?'pointer':'';
 };
 stage.onpointermove=move;
 stage.onpointerleave=()=>{if(!paused)px=py=0;hover=0;resetTilt()};
 if(canvas){
  canvas.onpointerdown=e=>{
   if(e.button!==0||!e.isPrimary)return;
   pointer=e.pointerId;
   origin={u:pos(e)[0],x:e.clientX,y:e.clientY,yaw:state.yaw||0};canvas.setPointerCapture(pointer);move(e);
  };
  canvas.onpointercancel=e=>{if(pointer===e.pointerId){pointer=null;origin=null}};
  canvas.onpointerup=e=>{
   if(pointer!==e.pointerId)return;
   move(e);pointer=null;
   if(!origin.drag&&hover){
     const action=hot[hover-1][1];
     stage.querySelector('button[data-act="'+action+'"]')?.click();
   }
   origin=null;
  };
 }
 const observer=new ResizeObserver(update);if(canvas)observer.observe(canvas);
 stop=()=>{observer.disconnect();cancelAnimationFrame(request)};
 update();
}
// Geometry for polygons, paths, circular lights and shaded surfaces.
function poly(points,close=true){
 const path=new Path2D();points.forEach(([x,y],i)=>i?path.lineTo(x,y):path.moveTo(x,y));if(close)path.closePath();return path
}
function face(c,points,color,edge,weight=1){
 const path=poly(points);
 c.fillStyle=color;c.fill(path);
 if(edge){c.strokeStyle=edge;c.lineWidth=weight;c.stroke(path)}
 return path
}
function stroke(c,points,color,weight=1){
 c.strokeStyle=color;c.lineWidth=weight;c.stroke(poly(points,false))
}
function glow(c,x,y,r,color){
 const g=c.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,color);g.addColorStop(1,color.slice(0,7)+'00');
 c.fillStyle=g;c.fillRect(x-r,y-r,r*2,r*2)
}
function circle(c,x,y,r,color){
 c.beginPath();c.arc(x,y,r,0,TAU);c.fillStyle=color;c.fill()
}
function tint(c,x,y,u,v,...colors){
 const g=c.createLinearGradient(x,y,u,v);
 colors.forEach((color,i)=>g.addColorStop(i/(colors.length-1),color));return g
}
function label(c,text,x,y,size,color,align='center'){
 c.font='bold '+size+'px "Golos Text", "Segoe UI", sans-serif';c.textAlign=align;c.fillStyle=color;c.fillText(text,x,y)
}

function pipeline(){
const n=state.n||0;
const failed=n===1, done=n>=2;
const nodes=[['Форма','Заявка 42'],['n8n',n?'Принято':'Ожидает'],['CRM',n?'1 сделка':'0 сделок'],['Telegram',failed?'Сбой 503':done?'Доставлено':'Отключён']];
const status=['В учебном примере Telegram недоступен. Проверь, сохранится ли сделка.','Сделка уже в CRM. Одно уведомление ждёт в очереди. Восстанови связь.','Менеджер получил одно сообщение. Повтори ту же заявку и проверь число сделок.','Повтор распознан по номеру заявки. В CRM одна сделка, у менеджера одно сообщение.'];
return `<div class="pad">${head('CRM × n8n','Заявка № 42')}<h2>${['А если Telegram недоступен?','Уведомление в очереди','Связь восстановлена','Дублей нет'][n]}</h2>
${area(760,240,'Заявка проходит через четыре узла. Статусы показаны под каждой станцией.')}
<div class="stations">${nodes.map(([name,value])=>'<div><b>'+name+'</b><small>'+value+'</small></div>').join('')}</div>
<div class="flowControl"><p data-result>${status[n]}</p>${btn('go',['Отправить заявку','Вернуть связь','Повторить заявку','Ещё раз'][n],'cta')}</div></div>`;
}
actions[2]=()=>state.n=((state.n||0)+1)%4;

painters[2]=({c,t,x,y,f})=>{
 const n=state.n||0,lit='#acffd7',dark='#183d3d',red='#ff9065';
 const px=j=>95+190*j+x*5,py=j=>116+Math.sin(j*PI/2)*18+y*6+j*2;
 for(let k=-4;k<=14;k++){
  stroke(c,[[k*79-280,0],[k*79+150,240]],'#8be8d515');
  stroke(c,[[k*79+150,0],[k*79-280,240]],'#8be8d515')
 }
 const slot=(j,z,r)=>{
   const a=px(j),b=py(j)+z;
   return [[a-r,b],[a,b-r*.53],[a+r,b],[a,b+r*.53]]
 };
 for(let j=0;j<3;j++){
   const a=px(j),b=py(j),d=px(j+1),e=py(j+1),active=j<2?n>0:n>=2;
   const path=[[a,b],[a+65,b+30],[d-65,e+30],[d,e]];
   stroke(c,path,'#052222',16);stroke(c,path,active?'#338572':'#245355',8);
   stroke(c,path,active?'#9ffbc6':'#65968d',1.5);
   if(j===2&&n<2){
    const u=a+95,v=(e+b)/2+30;
    glow(c,u,v,36,'#ff531177');
    for(const s of [-1,1])stroke(c,[[u-8,v+s*9],[u+8,v-s*9]],red,4);
    if(n)label(c,'503',u,v+30,15,red);
   }else if(active){
    const p=((t*1.25-j*.26)+2)%1,u=a+65+60*p,v=mix(b,e,p)+30;
    glow(c,u,v,30,'#6df4cbb3');circle(c,u,v,5,'#edfff0')
   }
 }
 for(let j=0;j<4;j++){
  const a=px(j),b=py(j),on=j===0||n&&(j<3||n>=2);
  const ink=on?lit:j===3?red:'#568682',pulse=.53+.47*Math.sin(2.1*t+j);
  const z=-13-7*pulse-(on?7:0);
  glow(c,a,b,96,on?'#50e5b84e':j===3?'#ff614232':'#17343766');
  for(const dz of [22,10,z]){
   const p=slot(j,dz,76),q=slot(j,dz+10,76);
   face(c,[p[0],p[3],q[3],q[0]],'#24665f',ink,.65);
   face(c,[p[3],p[2],q[2],q[3]],'#062527',ink,.65);
   face(c,p,dz===z?tint(c,a-56,b-36,a+55,b+25,on?'#d9ffbc':ink,ink,on?'#47d9b2':ink):dark,ink,1)
  }
  const v=b+z;
  c.save();c.translate(a,v);c.transform(1,.4,-.74,.47,0,-2);
  if(j===0){
    stroke(c,[[-23,-17],[23,-17],[23,17],[-23,17],[-23,-17],[0,5],[23,-17]],'#0a3935',4)
  }else if(j===1){
    for(const s of [-1,1]){stroke(c,[[-21,0],[0,0],[10,s*15],[22,s*15]],'#0a3935',4);circle(c,22,s*15,6,'#0a3935')}
    circle(c,-21,0,6,'#0a3935')
  }else if(j===2){
    for(let k=0;k<3;k++){c.fillStyle=dark;c.fillRect(-23+k*17,16,11,-15-7*k)}
  }else face(c,[[-30,-5],[29,-23],[15,22],[1,7],[16,-9],[-8,4]],dark);
  c.restore()
 }
 let pos=n===0?0:n===1?2*ease(f):n===2?2+ease(f):.95*wave(f);
 let from=Math.floor(pos),to=Math.min(from+1,3),p=pos-from;
 const a=px(pos),b=mix(py(from),py(to),p)-76-16*wave(p)+Math.sin(t*3)*3;
 glow(c,a,b,45,'#dcff88a8');
 face(c,[[a-17,b],[a,b-10],[a+17,b],[a,b+10]],'#fffeda');
 face(c,[[a-17,b],[a,b+10],[a,b+27],[a-17,b+17]],'#c0ff84');
 face(c,[[a,b+10],[a+17,b],[a+17,b+17],[a,b+27]],'#58c997');
};

draw(solo?entry:Math.max(0,ids.indexOf(location.hash.slice(1))));
