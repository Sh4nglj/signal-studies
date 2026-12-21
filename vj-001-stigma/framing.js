'use strict';
function createFraming(host){
  const $=id=>document.getElementById(id),film=$('film'),map=$('map'),mc=map.getContext('2d');
  const gate=$('gate'),marquee=$('marquee'),workspace=$('workspace'),editor=$('editor');
  const sceneNames=['Fold','Colony','Carbon'],plates=[...document.querySelectorAll('.scene img')];
  const aspect=16/9,half=aspect/2,keys='qwer',clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const colors={mono:['#000000','#ffffff'],blue:['#10369f','#f7faff'],red:['#000000','#ff3026']};
  const fresh=()=>({view:null,opacity:1,matte:-1,blur:0,rough:0,shadow:'#000000',highlight:'#ffffff',invert:false});
  const defaults=fresh(),look=[fresh(),fresh(),fresh()];
  const current=()=>host.mode()===-1?defaults:look[host.mode()];
  const readView=()=>host.engine()?.pin();
  const stateKey='silver.frames.v1';
  const response=['drive','tear','type'];
  let shots=[null,null,null,null],selected=-1,changed=false,cycling=false,barStart=null,lastBeat=null;
  let crop=false,renderID=-1,renderLook=null,zoomAnchor=null,mapBox=null;
  const performing=()=>document.body.classList.contains('perform');
  const setPressed=(id,on)=>$(id).setAttribute('aria-pressed',String(!!on));
  const pcent=(el)=>el.style.setProperty('--p',(100*(+el.value-el.min)/(el.max-el.min))+'%');
  function level(id,value,text){
    const f=$(id);
    if(+f.value!==value)f.value=value;
    if($(id+'Val').textContent!==text){
      $(id+'Val').textContent=text;f.setAttribute('aria-valuetext',text)
    }
    pcent(f)
  }
  function zoomValue(z){
    level('zoom',Math.round(Math.log2(z)*100),z.toFixed(2)+'×')
  }
  function values(){
    const v=current();
    level('opacity',Math.round(100*v.opacity),Math.round(100*v.opacity)+'%');
    level('blur',v.blur,v.blur+' px');
    level('rough',Math.round(100*v.rough),Math.round(100*v.rough)+'%');
    $('matte').value=v.matte;
    $('palette').value=Object.keys(colors).find(k=>colors[k][0]===v.shadow&&colors[k][1]===v.highlight)||'custom';
    $('shadow').value=v.shadow;$('highlight').value=v.highlight;
    setPressed('invert',v.invert);
    setPressed('hold',v.view);
    zoomValue((v.view||readView())?.zoom||1);
    renderLook=v;renderID=host.scene()
  }
  function show(open){
    if(!open)cropping(false);
    $('edit').setAttribute('aria-expanded',String(open));
    workspace.classList.toggle('closed',!open);editor.hidden=!open;
    host.refresh();values()
  }
  $('edit').onclick=()=>show(editor.hidden);
  function cropping(on){
    if(on&&editor.hidden)show(true);
    crop=on;setPressed('crop',crop);film.classList.toggle('cropping',crop);
    marquee.hidden=true
  }
  $('crop').onclick=()=>cropping(!crop);
  function pick(id){
    selected=id;changed=false;actions()
  }
  function stopLoop(){
    if(cycling){cycling=false;barStart=null;setPressed('cycle',false)}
  }
  function touch(){
    stopLoop();
    if(selected>=0&&!changed){changed=true;actions()}
  }
  function manual(){
    touch();
    if(host.mode()<0){
      look[host.scene()]={...defaults};host.select(host.scene(),true)
    }
    else if(host.transition())host.select(host.mode(),true);
    return current()
  }
  function scene(id){
    stopLoop();pick(-1);cropping(false);
    host.select(id,false);values();host.refresh()
  }
  function setView(view){
    const v=manual();
    v.view=view;
    setPressed('hold',view);zoomValue(view?.zoom||readView()?.zoom||1);
    host.refresh()
  }
  function hold(){
    if(!host.engine())return;
    setView(current().view?null:readView())
  }
  $('hold').onclick=hold;
  $('home').onclick=()=>{
    cropping(false);touch();Object.assign(current(),fresh());
    host.engine()?.flush();values();host.refresh()
  };
  // A rigid camera transform about the material point grabbed on pointer-down.
  // The old and new pointer locations are in frame heights, independent of CSS scaling.
  function reframe(view,z,x=0,y=0,nextX=x,nextY=y){
    if(!view)return;
    z=clamp(z,2**-1.52,16);
    const k=z/view.zoom;
    const a=(view.sx-x)*k+nextX,b=(view.sy-y)*k+nextY;
    const c=Math.cos(view.roll),s=Math.sin(view.roll),cy=Math.cos(view.yaw);
    const u=clamp(view.u-(a*c+b*s)/(z*cy),-[.89,.52,.67][host.scene()],[.89,.52,.67][host.scene()]);
    const v=clamp(view.v-(-a*s+b*c)/z,-.51,.51);
    const tx=(view.u-u)*cy,ty=view.v-v;
    setView({...view,zoom:z,sx:z*(tx*c-ty*s),sy:z*(tx*s+ty*c)})
  }
  const zoom=$('zoom');
  zoom.onpointerdown=()=>{zoomAnchor=readView()};
  zoom.oninput=()=>reframe(zoomAnchor||readView(),2**(+zoom.value/100));
  zoom.onchange=zoom.onpointercancel=zoom.onlostpointercapture=()=>{zoomAnchor=null};
  function patch(valuesToSet){
    touch();Object.assign(current(),valuesToSet);values();host.refresh()
  }
  function changePalette(name){
    const [shadow,highlight]=colors[name];
    patch({shadow,highlight})
  }
  function cyclePalette(){
    const presets=Object.keys(colors),idx=presets.indexOf($('palette').value);
    changePalette(presets[(idx+1)%presets.length])
  }
  function invert(){patch({invert:!current().invert})}
  $('palette').onchange=()=>changePalette($('palette').value);
  $('invert').onclick=invert;
  for(const id of ['shadow','highlight'])$(id).oninput=()=>patch({[id]:$(id).value});
  for(const id of ['opacity','blur','rough','matte']){
    const adjust=()=>{
      patch({[id]:+$(id).value/((id==='opacity'||id==='rough')?100:1)})
    };
    $(id).oninput=adjust;if(id==='matte')$(id).onchange=adjust
  }
  for(const f of document.querySelectorAll('.adjust')){
    f.addEventListener('dblclick',e=>{
      if(e.target.tagName==='INPUT')return;
      const control=f.querySelector('input');
      if(control===zoom)setView(null);
      else{control.value=control.defaultValue;control.oninput()}
    })
  }
  function marker(id){
    if(!map.clientWidth||!plates[id].naturalWidth)return;
    const w=map.clientWidth*2,h=map.clientHeight*2,img=plates[id];
    if(map.width!==w||map.height!==h){map.width=w;map.height=h}
    mc.fillStyle='#0a0a0a';mc.fillRect(0,0,w,h);
    const sh=Math.min(h,w*img.naturalHeight/img.naturalWidth),sw=sh*img.naturalWidth/img.naturalHeight;
    const left=(w-sw)/2,top=(h-sh)/2;
    mapBox={sh,sw,left,top};
    mc.drawImage(img,left,top,sw,sh);
    mc.save();mc.beginPath();mc.rect(left,top,sw,sh);mc.clip();
    const view=readView();
    if(!view){mc.restore();return}
    const corners=[[-half,-.5],[half,-.5],[half,.5],[-half,.5]];
    const aperture=new Path2D();
    for(const [x,y] of corners){
      const p=host.engine().pin(x,y);aperture.lineTo(w*.5+p.u*sh,h*.5+p.v*sh)
    }
    aperture.closePath();
    const shade=new Path2D(aperture);shade.rect(0,0,w,h);
    mc.fillStyle='rgba(0,0,0,.59)';mc.fill(shade,'evenodd');
    mc.lineWidth=4;mc.strokeStyle='#1010109a';mc.stroke(aperture);
    mc.lineWidth=2;mc.strokeStyle='#ff8868';mc.stroke(aperture);
    const x=w*.5+view.u*sh,y=h*.5+view.v*sh;
    mc.beginPath();mc.moveTo(x-9,y);mc.lineTo(x+9,y);mc.moveTo(x,y-9);mc.lineTo(x,y+9);mc.stroke();
    mc.restore()
  }
  function mapPoint(e){
    const r=map.getBoundingClientRect();
    const {sw,sh}=mapBox;
    return {u:clamp(((e.clientX-r.left)/r.width-.5)*map.width/sh,-sw*.5/sh,sw*.5/sh),
            v:clamp(((e.clientY-r.top)/r.height-.5)*map.height/sh,-.5,.5)}
  }
  function point(e){
    const r=gate.getBoundingClientRect();
    return {x:clamp((e.clientX-r.left-r.width*.5)/r.height,-half,half),
            y:clamp((e.clientY-r.top-r.height*.5)/r.height,-.5,.5)}
  }
  const contacts=new Map();
  let gesture=null,swallow=0;
  function center(){
    const [a,b]=contacts.values();
    if(!b)return {...a,span:0};
    return {x:(a.x+b.x)*.5,y:(a.y+b.y)*.5,span:Math.max(.03,Math.hypot(b.x-a.x,b.y-a.y))}
  }
  function prepare(){
    const {x,y,span}=center();
    gesture={x,y,span,view:host.engine().pin(x,y),moved:false,box:crop&&contacts.size===1}
  }
  function box(g,p){
    const dx=p.x-g.x,dy=p.y-g.y,signX=dx>=0?1:-1,signY=dy>=0?1:-1;
    const h=Math.min(Math.max(Math.abs(dx)/aspect,Math.abs(dy)),.5-signY*g.y,(half-signX*g.x)/aspect);
    return {x:g.x+signX*h*half,y:g.y+signY*h*.5,h}
  }
  function move(e){
    if(!contacts.has(e.pointerId)||!gesture)return;
    contacts.set(e.pointerId,point(e));
    const g=gesture,p=center();
    if(!g.moved&&Math.hypot(p.x-g.x,p.y-g.y)<.006&&Math.abs(p.span-g.span)<.006)return;
    g.moved=true;swallow=performance.now()+320;
    if(g.box){
      const r=box(g,p);
      marquee.hidden=false;
      Object.assign(marquee.style,{left:100*(.5+r.x/aspect-r.h*.5)+'%',top:100*(.5+r.y-r.h*.5)+'%',width:r.h*100+'%',height:r.h*100+'%'})
    }else{
      const ratio=g.span&&p.span?p.span/g.span:1;
      reframe(g.view,g.view.zoom*ratio,g.x,g.y,p.x,p.y)
    }
  }
  film.addEventListener('pointerdown',e=>{
    if(performing()||!host.engine()||e.button!==0||contacts.size>=2)return;
    contacts.set(e.pointerId,point(e));film.setPointerCapture(e.pointerId);
    if(contacts.size===2)cropping(false);
    if(crop&&!current().view)setView(readView());
    if(!crop)film.classList.add('dragging');
    prepare()
  });
  film.addEventListener('pointermove',move);
  function end(e){
    if(!contacts.has(e.pointerId))return;
    if(e.type==='pointerup')move(e);
    if(gesture?.box){
      const r=box(gesture,point(e));
      if(e.type==='pointerup'&&r.h>.018){
        const v=host.engine().pin(r.x,r.y);
        reframe(v,v.zoom/r.h,r.x,r.y,0,0)
      }
      cropping(false)
    }
    if(gesture?.moved)swallow=performance.now()+320;
    contacts.delete(e.pointerId);
    if(contacts.size)prepare();
    else{gesture=null;film.classList.remove('dragging')}
  }
  for(const name of ['pointerup','pointercancel','lostpointercapture'])film.addEventListener(name,end);
  for(const target of [film,map]){
    target.addEventListener('wheel',e=>{
      if(performing()||!host.engine())return;
      e.preventDefault();
      const k=Math.exp(-clamp(e.deltaY*(e.deltaMode?18:1)*(e.ctrlKey?.009:.0024),-.65,.65));
      if(target===film){
        const {x,y}=point(e),v=host.engine().pin(x,y);
        reframe(v,v.zoom*k,x,y)
      }else if(mapBox){
        const v=readView();
        setView({...v,...mapPoint(e),sx:0,sy:0,zoom:clamp(v.zoom*k,2**-1.52,16)})
      }
    },{passive:false})
  }
  let mapDrag=null;
  function locate(e){
    if(mapDrag?.id!==e.pointerId)return;
    const {u,v}=mapPoint(e);
    setView({...mapDrag.view,u,v,sx:0,sy:0})
  }
  map.onpointerdown=e=>{
    if(!mapBox||!host.engine()||e.button!==0||mapDrag)return;
    map.setPointerCapture(e.pointerId);cropping(false);
    mapDrag={id:e.pointerId,view:readView()};locate(e)
  };
  map.onpointermove=locate;
  map.onlostpointercapture=map.onpointercancel=map.onpointerup=()=>{mapDrag=null};
  function keysDown(e){
    const k=e.key.toLowerCase();
    if(keys.includes(k)&&k.length===1){
      if(!e.repeat)recall(keys.indexOf(k));return true
    }
    if(k==='escape'&&crop){cropping(false);return true}
    if(k==='i'){if(!e.repeat)invert();return true}
    if(k==='c'){if(!e.repeat)cyclePalette();return true}
    if(k==='h'){if(!e.repeat)hold();return true}
    if(k==='d'&&!performing()){if(!e.repeat)show(editor.hidden);return true}
    if(k==='x'&&!performing()){if(!e.repeat)cropping(!crop);return true}
    if(['+','=','-','_'].includes(k)&&host.engine()){
      const view=readView();reframe(view,view.zoom*(['+','='].includes(k)?1.12:1/1.12));return true
    }
    if(e.target===film&&k.startsWith('arrow')&&host.engine()){
      const view=readView(),d=e.shiftKey?.08:.022;
      reframe(view,view.zoom,0,0,k==='arrowleft'?d:k==='arrowright'?-d:0,k==='arrowup'?d:k==='arrowdown'?-d:0);return true
    }
    return false
  }
  // Save camera coordinates and controls. Thumbnails are local previews, never the render source.
  function valid(s){
    const v=s?.view;
    return !!v&&Number.isInteger(s.id)&&s.id>=0&&s.id<=2&&
      [v.u,v.v,v.sx,v.sy,v.zoom,v.roll,v.yaw,s.opacity,s.blur,s.rough].every(Number.isFinite)&&
      v.zoom>=.34&&v.zoom<=16&&Math.abs(v.u)<4&&Math.abs(v.v)<4&&
      Math.abs(v.sx)<100&&Math.abs(v.sy)<100&&Math.abs(v.yaw)<1&&
      [s.shadow,s.highlight].every(c=>/^#[0-9a-f]{6}$/i.test(c))&&typeof s.invert==='boolean'&&
      s.opacity>=0&&s.opacity<=1&&s.blur>=0&&s.blur<=24&&s.rough>=0&&s.rough<=1&&
      [-2,-1,0,1,2].includes(s.matte)&&response.every(k=>Number.isFinite(s[k]))&&
      typeof s.image==='string'&&s.image.length<120000&&/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(s.image)
  }
  try{
    const bank=JSON.parse(localStorage.getItem(stateKey));
    if(Array.isArray(bank)&&bank.length===4)shots=bank.map(s=>s?{...fresh(),...s}:null).map(s=>valid(s)?s:null)
  }catch{}
  const slots=[...keys].map((key,i)=>{
    const b=document.createElement('button');b.type='button';
    b.onclick=()=>shots[i]?recall(i):save(i);
    $('slots').append(b);return b
  });
  function actions(){
    const used=selected>=0&&!!shots[selected];
    $('shotActions').hidden=!used;
    $('writeShot').disabled=!changed;
    $('exportShots').disabled=!shots.some(Boolean);
    $('cycle').disabled=shots.filter(Boolean).length<2;
    slots.forEach((btn,i)=>{
      btn.setAttribute('aria-pressed',i===selected);
      btn.classList.toggle('changed',i===selected&&changed)
    })
  }
  function thumbnails(){
    for(let i=0;i<slots.length;i++){
      const btn=slots[i],s=shots[i],key=keys[i].toUpperCase();
      btn.replaceChildren();
      const k=document.createElement('span');k.textContent=key;btn.append(k);
      if(s){
        const img=new Image();img.alt='';img.src=s.image;img.draggable=false;btn.append(img);
        btn.title='Recall '+sceneNames[s.id]+' · '+key
      }else{
        btn.append($('plusGlyph').content.cloneNode(true));btn.title='Save shot · '+key
      }
      btn.setAttribute('aria-label',btn.title)
    }
    actions()
  }
  function persist(msg){
    thumbnails();
    try{localStorage.setItem(stateKey,JSON.stringify(shots));host.note(msg,1300)}
    catch{host.note('Browser storage is unavailable. Shots will last until you close this tab.')}
  }
  function save(i){
    if(!host.engine()||i<0)return;
    if(host.blacked()){host.note('Exit blackout to save a shot.');return}
    stopLoop();cropping(false);
    host.paint();
    const id=host.scene(),v=manual();
    if(!v.view)setView(readView());
    host.paint();
    const c=document.createElement('canvas');c.width=192;c.height=108;
    c.getContext('2d').drawImage(film,0,0,c.width,c.height);
    shots[i]={id,...v,view:{...v.view},image:c.toDataURL('image/jpeg',.82)};
    for(const k of response)shots[i][k]=+$(k).value;
    pick(i);persist('Saved · '+keys[i].toUpperCase())
  }
  function recall(i,inLoop=false){
    const s=shots[i];
    if(!s)return;
    if(!inLoop)stopLoop();
    cropping(false);
    const {view,blur,opacity,matte,rough,id,shadow,highlight,invert}=s;
    look[id]={view:{...view},blur,opacity,matte,rough,shadow,highlight,invert};
    for(const k of response){$(k).value=s[k];host.fader($(k))}
    host.select(id,true);pick(i);host.engine()?.flush();
    values();host.refresh()
  }
  $('exportShots').onclick=()=>{
    const doc={version:1,shots,bars:+$('bars').value};
    const url=URL.createObjectURL(new Blob([JSON.stringify(doc)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='Shots.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),60000)
  };
  $('importShots').onclick=()=>$('bankFile').click();
  $('bankFile').onchange=async e=>{
    const f=e.target.files[0];e.target.value='';if(!f)return;
    try{
      if(f.size>1024*1024)throw Error();
      const set=JSON.parse(await f.text());
      if(set.version!==1||!Array.isArray(set.shots)||set.shots.length!==4||
         !set.shots.some(Boolean)||!set.shots.every(x=>x===null||valid(x))||
         ![1,2,4,8,16].includes(set.bars))throw Error();
      if(shots.some(Boolean)&&!window.confirm('Replace your current shots with the imported set?'))return;
      stopLoop();shots=set.shots;$('bars').value=set.bars;
      pick(-1);persist('Shots loaded');recall(shots.findIndex(Boolean));$('guide').close()
    }catch{window.alert('Choose a JSON file saved with Export shots.')}
  };
  $('writeShot').onclick=()=>save(selected);
  $('eraseShot').onclick=()=>{
    if(selected<0)return;
    stopLoop();shots[selected]=null;pick(-1);persist('Shot removed')
  };
  $('cycle').onclick=()=>{
    if(cycling){stopLoop();return}
    if(shots.filter(Boolean).length<2)return;
    recall(selected<0?shots.findIndex(Boolean):selected);
    cycling=true;barStart=null;lastBeat=null;setPressed('cycle',true);
    if(!host.playing())host.note('Press play to run the shot loop.',2300)
  };
  $('bars').onchange=()=>{barStart=null};
  function tick(beat,playing){
    if(!cycling||!playing)return;
    if(barStart===null||beat<lastBeat-.1||beat-lastBeat>8)barStart=beat;
    lastBeat=beat;
    const span=4*Number($('bars').value);
    if(beat-barStart>=span){
      barStart+=span;
      let n=selected;do{n=(n+1)%4}while(!shots[n]);
      recall(n,true)
    }
  }
  let lastNav=0;
  function redraw(ts,force){
    if(editor.hidden||performing())return;
    if(renderID!==host.scene()||renderLook!==current())values();
    if(!force&&ts-lastNav<.095)return;
    lastNav=ts;
    if(!zoomAnchor&&!gesture&&!current().view)zoomValue(readView().zoom);
    marker(host.scene())
  }
  window.addEventListener('pageshow',()=>requestAnimationFrame(()=>{values();host.refresh()}));
  thumbnails();values();
  return {current,scene,keysDown,tick,redraw,touch,blockDouble:()=>crop||performance.now()<swallow}
}
