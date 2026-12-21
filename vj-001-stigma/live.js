'use strict';
(()=>{
const $=id=>document.getElementById(id), $all=q=>[...document.querySelectorAll(q)];
const audio=$('audio'),film=$('film'),ctx=film.getContext('2d',{alpha:false}),stage=$('stage');
const wc=$('wave'),wctx=wc.getContext('2d'),scenes=$all('.scene');
const now=()=>performance.now()*.001;
let toastTimer=0;
function note(msg,ms=3400){
  clearTimeout(toastTimer);$('toast').textContent=msg;$('toast').hidden=false;
  toastTimer=setTimeout(()=>$('toast').hidden=true,ms)
}
const pad=x=>String(x|0).padStart(2,'0');
const clock=v=>!Number.isFinite(v)?'–:––':(v>=3600?Math.floor(v/3600)+':'+pad(v/60%60):Math.floor(v/60))+':'+pad(v%60);
const imageRead=src=>new Promise((resolve,reject)=>{
  const img=new Image();img.onload=()=>{
    try{
      const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;const canvas=c.getContext('2d');
      canvas.drawImage(img,0,0);const data=canvas.getImageData(0,0,c.width,c.height).data;
      const m=new Uint8Array(c.width*c.height);
      for(let i=0;i<m.length;i++)m[i]=data[i*4+1];
      resolve(m)
    }catch(err){reject(err)}
  };img.onerror=reject;img.src=src
});
let engine=null,screenData=null,projector=null,copy=null;
let isDemo=true,fileURL=null,sourceID=0,live=null,liveSince=0,starting=false;
let ac,player,analyser,fft,monitor,bus,micSource,recDest,take,recordAt=0;
let follower=new Follower(),features={low:0,mid:0,air:0,hit:0};
let hasPlayed=false,lastTime=-1,viewTime=0,then=now(),lastPaint=-1;
let mode=-1,transition=null,visible=1,magnified=false,held=false,black=false,dirty=true,scaling='',lastUi=0;
let tempo=128,anchor=0,anchorBeat=0,tempoMode='demo',measured=null,taps=[],userVol=.64;
let waveform=ASSET.wave,samples=[],lastWavePos=-1;
let captureChunks=[],recStream=null,recClock=0;
const isRunning=()=>!!live||(!audio.paused&&!audio.ended);
const seconds=()=>live?now()-liveSince:(audio.currentTime||0);
const getBeat=time=>anchorBeat+(time-anchor)*tempo/60;
const fitTempo=x=>Math.min(220,Math.max(55,Math.round(x*10)/10));
function timebase(bpm,t=0,b=0,modeName='auto'){
  tempo=fitTempo(bpm);anchor=t;anchorBeat=b;tempoMode=modeName;
  $('bpm').value=tempo;$('bpm').style.width=(String(tempo).length>3?'49px':'31px');
  $('sync').classList.toggle('manual',modeName==='tap');
  $('sync').title=modeName==='tap'?'Manual tempo. Click to resume detection.':modeName==='follow'?'Following the kick. Use Tap to set the tempo.':modeName==='demo'?'Original tempo':'Detected tempo. Use Tap to adjust.';
  dirty=true
}
function restoreGrid(){
  taps=[];
  if(isDemo&&!live)timebase(128,0,0,'demo');
  else if(measured&&!live)timebase(measured.bpm,0,-measured.phase,'grid');
  else timebase(follower.rate()||128,0,0,'follow')
}
function applyTap(){
  const v=now();if(taps.length&&v-taps[taps.length-1]>1.15)taps=[];
  if(!taps.length||v-taps[taps.length-1]>.24)taps.push(v);
  if(taps.length>7)taps.shift();
  const dur=taps[taps.length-1]-taps[0];
  const bpm=taps.length<2?tempo:Math.round(60*(taps.length-1)/dur);
  const t=seconds();timebase(bpm,t,isRunning()?Math.round(getBeat(t)):0,'tap');
  $('beatLED').style.opacity=1;$('tap').animate?.([{background:'#ddd',color:'#111'},{background:'#111',color:'#eee'}],{duration:155});
}
function audioInit(){
  if(!ac){
    ac=new (window.AudioContext||window.webkitAudioContext)({latencyHint:'interactive'});
    analyser=ac.createAnalyser();analyser.fftSize=2048;analyser.smoothingTimeConstant=.02;
    fft=new Float32Array(analyser.frequencyBinCount);
    bus=ac.createGain();monitor=ac.createGain();monitor.gain.value=+$('gain').value/100;
    player=ac.createMediaElementSource(audio);
    player.connect(bus);bus.connect(analyser);
    player.connect(monitor);monitor.connect(ac.destination);
    if(ac.createMediaStreamDestination){recDest=ac.createMediaStreamDestination();bus.connect(recDest)}
  }
  if(ac.state!=='running')ac.resume().catch(()=>{});
}
function updateButton(){
  const active=isRunning();
  $('playUse').setAttribute('href',live?'#i-stop':active?'#i-pause':'#i-play');
  $('play').setAttribute('aria-label',live?'Stop input':active?'Pause':'Play');
  $('play').title=live?'Stop live input':'Play / pause · Space';$('mic').setAttribute('aria-pressed',!!live);
  $('soundControls').hidden=!!live;$('devices').hidden=!live;$('seek').disabled=!!live;
  if(live){
    $('track').textContent='Input';$('track').title='';
    $('total').textContent='LIVE'
  }else{
    $('track').textContent=isDemo?'Incision':audio.dataset.name;$('track').title=$('track').textContent;
    $('total').textContent=clock(audio.duration|| (isDemo?60:NaN))
  }
  dirty=true;lastWavePos=-1
}
async function begin(){
  try{
    audioInit();
    await audio.play();hasPlayed=true;updateButton()
  }catch(e){if(e.name!=='AbortError')note('Could not play this track. Try MP3 or WAV.')}
}
function toggle(){
  if(live){disconnect();return}
  if(!audio.paused)audio.pause();else begin()
}
function clearSignal(){
  lastTime=-1;follower=new Follower();features={hit:0,low:0,mid:0,air:0};engine?.flush();dirty=true
}
function setFile(file){
  if(starting)return;
  if(file&&!file.type.startsWith('audio/')&&!/\.(mp3|aif|aiff|wav|aac|m4a|flac|ogg|opus|webm|mp4)$/i.test(file.name)){note('Choose an audio file your browser can play.');return}
  if(take?.state==='recording')stopRec();
  if(live)disconnect();
  audio.pause();const id=++sourceID;
  if(fileURL)URL.revokeObjectURL(fileURL);
  fileURL=file?URL.createObjectURL(file):null;
  isDemo=!file;measured=null;hasPlayed=false;
  audio.dataset.name=file?file.name.replace(/\.[^.]+$/,''):'Incision';
  audio.src=fileURL||ASSET.audio;waveform=file?null:ASSET.wave;samples=[];
  clearSignal();restoreGrid();updateButton();
  audio.load();begin();
  if(file&&file.size<=44*1024*1024){
    const analyse=()=>{
      if(id!==sourceID||!audio.duration||audio.duration>960)return;
      trackAnalysis(file,id).catch(()=>{})
    };
    if(audio.readyState>=1)analyse();else audio.addEventListener('loadedmetadata',analyse,{once:true})
  }
}
async function trackAnalysis(file,id){
  const decoded=await new (window.OfflineAudioContext||window.webkitOfflineAudioContext)(1,1,12000).decodeAudioData(await file.arrayBuffer());
  if(id!==sourceID)return;
  const a=decoded.getChannelData(0),n=720,peaks=[];let high=0;
  for(let i=0;i<n;i++){
    let p=0;
    for(let k=Math.floor(a.length*i/n);k<a.length*(i+1)/n;k+=3)p=Math.max(p,Math.abs(a[k]));
    peaks.push(p);high=Math.max(high,p)
  }
  waveform=peaks.map(p=>Math.pow(p/Math.max(.001,high),.68));lastWavePos=-1;
  const v=findGrid(a,decoded.sampleRate);
  if(v){
    measured=v;
    if(!live&&tempoMode!=='tap')timebase(v.bpm,0,-v.phase,'grid')
  }
}
function disconnect(){
  if(!live)return;
  if(take?.state==='recording')stopRec();
  micSource?.disconnect();live.getTracks().forEach(track=>track.stop());live=null;micSource=null;
  samples=[];clearSignal();restoreGrid();updateButton();hasPlayed=audio.currentTime>0
}
async function openLive(device){
  if(starting)return;
  if(!navigator.mediaDevices?.getUserMedia){
    note('Live input needs microphone access through HTTPS or localhost.',4800);return
  }
  starting=true;$('mic').disabled=true;
  try{
    audioInit();
    const constraints={echoCancellation:false,noiseSuppression:false,autoGainControl:false};
    if(device)constraints.deviceId={exact:device};
    const stream=await navigator.mediaDevices.getUserMedia({audio:constraints,video:false});
    if(take?.state==='recording')stopRec();
    audio.pause();disconnect();
    live=stream;liveSince=now();micSource=ac.createMediaStreamSource(live);micSource.connect(bus);
    live.getAudioTracks()[0].addEventListener('ended',()=>{if(live===stream){disconnect();note('Audio input disconnected.')}});
    samples=[];clearSignal();restoreGrid();updateButton();lastWavePos=-1;
    const devices=await navigator.mediaDevices.enumerateDevices().catch(()=>[]);
    const input=$('inputList');input.replaceChildren();
    for(const dev of devices.filter(x=>x.kind==='audioinput')){
      input.append(new Option(dev.label||'Audio input '+(input.length+1),dev.deviceId))
    }
    if(live===stream){
      if(!input.length)input.append(new Option('Default',''));
      const current=stream.getAudioTracks()[0].getSettings?.().deviceId;
      if(current)input.value=current;if(input.selectedIndex<0)input.selectedIndex=0;

    }
  }catch(e){
    const messages={NotAllowedError:'Allow microphone access in your browser to use live input.',NotFoundError:'Check your microphone or audio interface.',NotReadableError:'Audio device unavailable. Check the system input settings.'};
    note(messages[e.name]||'Could not connect. Try another input or import a track.',6300)
  }finally{starting=false;$('mic').disabled=false}
}
function addSample(){
  samples.push(Math.min(1,features.low*.64+features.air*.27+features.mid*.34));if(samples.length>390)samples.shift()
}
function waveformDraw(pos){
  const W=wc.clientWidth,H=wc.clientHeight;
  if(!W||!H)return;
  let xLive=live||waveform===null;
  if(!xLive&&lastWavePos===Math.floor(pos*W*2))return;
  lastWavePos=Math.floor(pos*W*2);
  const d=Math.min(2,window.devicePixelRatio||1);
  if(wc.width!==Math.round(W*d)||wc.height!==Math.round(H*d)){wc.width=Math.round(W*d);wc.height=Math.round(H*d);wctx.scale(d,d)}
  wctx.clearRect(0,0,W,H);
  const bar=W<300?2:3,n=Math.floor(W/bar);
  for(let j=0;j<n;j++){
    let v=xLive?(samples[samples.length-n+j]||.03):waveform[Math.floor(waveform.length*j/n)]||0;
    const x=j*bar,h=Math.max(1,Math.round((H-6)*v));
    wctx.fillStyle=xLive?'#cfceca':x<pos*W?'#e9e8e5':'#717170';
    wctx.fillRect(x,(H-h)*.5,bar-1,h)
  }
  if(!live){wctx.fillStyle='#f47555';wctx.fillRect(Math.max(0,Math.min(W-2,Math.round(W*pos))),0,2,H)}
}
function selectScene(n,instant=false){
  if(n===mode&&!instant)return;
  transition=instant||visible===n?null:{prev:visible,oldClose:magnified,oldView:desk.current().view,start:now()};
  mode=n;
  if(instant){visible=n;scaling=''}
  scenes.forEach(s=>s.setAttribute('aria-pressed',+s.dataset.part===mode));dirty=true
}
function choose(b,ts){
  let q=mode<0?cue(b):{prev:mode,part:mode,mix:1,close:false};
  if(transition){
    const elapsed=ts-transition.start;
    if(elapsed<.66){q={...q,prev:transition.prev,oldClose:transition.oldClose,oldView:transition.oldView,mix:smooth(elapsed/.66)}}
    else transition=null
  }
  magnified=!!q.close;
  if(visible!==q.part||!scaling||dirty){
    visible=q.part;
    scenes.forEach(s=>s.classList.toggle('live',mode<0&&+s.dataset.part===visible));
    scaling=visible===1?'colony':'detail';stage.className=scaling
  }
  return q
}
function resizeOutput(w){
  if(!engine)return;
  film.width=w;film.height=w*9/16;engine.size(w,w*9/16);screenData=null;dirty=true
}
function output(){
  if(projector&&!projector.closed){projector.close();projector=null;copy=null;$('output').setAttribute('aria-pressed','false');return}
  projector=window.open('','visual_projector','popup,width=1100,height=619');
  if(!projector){note('Allow pop-ups for the projector, or press F for fullscreen.');return}
  const d=projector.document;d.title='Output';
  d.body.style.cssText='margin:0;background:#000;cursor:none;overflow:hidden';
  d.body.replaceChildren();const c=d.createElement('canvas');c.width=film.width;c.height=film.height;
  c.style.cssText='width:100vw;height:100vh;object-fit:contain;display:block';
  d.body.append(c);
  c.ondblclick=()=>{if(d.fullscreenElement)d.exitFullscreen?.();else d.documentElement.requestFullscreen?.().catch(()=>{})};
  copy=c.getContext('2d',{alpha:false});copy.drawImage(film,0,0);
  const wnd=projector;
  function tickOutput(){
    if(wnd!==projector||wnd.closed)return;
    const ts=now();
    if(engine&&ts-lastPaint>.032&&(isRunning()||dirty)){paint(ts);lastPaint=ts}
    wnd.requestAnimationFrame(tickOutput)
  }
  wnd.requestAnimationFrame(tickOutput);
  $('output').setAttribute('aria-pressed','true');
}
function fullscreen(){
  if(document.body.classList.contains('perform')){
    document.body.classList.remove('perform');
    if(document.fullscreenElement)document.exitFullscreen?.().catch(()=>{});
  }else{
    document.body.classList.add('perform');
    document.documentElement.requestFullscreen?.({navigationUI:'hide'}).catch(()=>{})
  }
  lastWavePos=-1;dirty=true
}
function record(){
  if(take?.state==='recording'){stopRec();return}
  if(take||starting)return;
  if(!window.MediaRecorder||!film.captureStream){note('Recording unavailable. Try desktop Chrome or Edge.');return}
  try{
    audioInit();
    if(!recDest)throw Error();
    const types=['video/webm;codecs=vp8,opus','video/webm;codecs=vp9,opus','video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/mp4','video/webm'];
    const mimeType=types.find(t=>MediaRecorder.isTypeSupported(t));
    recStream=film.captureStream(30);recStream.addTrack(recDest.stream.getAudioTracks()[0]);
    captureChunks=[];take=new MediaRecorder(recStream,{...(mimeType?{mimeType}:{}),videoBitsPerSecond:7200000,audioBitsPerSecond:192000});
    const recording=take;
    take.ondataavailable=e=>{if(e.data?.size)captureChunks.push(e.data)};
    take.onstop=()=>{
      const format=recording.mimeType||captureChunks[0]?.type||'video/webm';
      const blob=new Blob(captureChunks,{type:format});
      if(blob.size){
        const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='Take-'+new Date().toISOString().slice(0,19).replaceAll(':','-')+(format.includes('mp4')?'.mp4':'.webm');
        document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),90000);

      }else note('Recording too short to save.');
      clearRecording()
    };
    take.onerror=()=>{note('Recording interrupted. Try a shorter take.');if(take?.state==='recording')take.stop()};
    take.start(1000);recordAt=now();
    recClock=window.setInterval(()=>{
      const ts=now();
      if(engine&&take?.state==='recording'&&ts-lastPaint>.032){
        if(isRunning()||dirty){paint(ts);lastPaint=ts}
        else if(screenData)ctx.putImageData(screenData,0,0);
      }
    },33);$('rec').classList.add('active');$('rec').setAttribute('aria-label','Stop recording');
    if(!isRunning())begin();
  }catch(e){clearRecording();note('Could not start recording. Try desktop Chrome or Edge.')}
}
function clearRecording(){
  window.clearInterval(recClock);
  recStream?.getVideoTracks().forEach(v=>v.stop());take=null;captureChunks=[];recStream=null;
  $('rec').classList.remove('active');$('rec').setAttribute('aria-label','Record');$('recText').textContent='REC'
}
function stopRec(){if(take?.state==='recording'){take.stop();$('recText').textContent='…'}}
function levels(ts){
  const running=isRunning(),t=seconds();
  if(lastTime>t+.1)clearSignal();
  if(running&&ac){
    features=follower.tick(ts,getBands(analyser,fft,ac.sampleRate));
    if(tempoMode==='follow'&&features.onset&&document.activeElement!==$('bpm')){
      const guess=follower.rate();
      if(guess){
        const beat=getBeat(t),diff=Math.round(beat)-beat;
        timebase(guess,t,beat+.18*diff,'follow')
      }
    }
    if(live||!waveform)addSample()
  }
  lastTime=t;return t
}
let average=28,slow=0;
function paint(ts){
  const t=levels(ts),playing=isRunning(),idle=!hasPlayed&&!live&&!playing,dt=Math.min(.1,Math.max(0,ts-then));then=ts;
  if(idle)viewTime+=dt*.31;else viewTime=t;
  const b=getBeat(t);
  desk.tick(b,playing);
  const q=choose(b,ts),sim=idle?{mid:.34+.18*Math.sin(viewTime),air:.09,low:.34,hit:0}:features;
  const rgba=engine.frame({...sim,...desk.current(),oldView:q.oldView,beat:b,time:viewTime,cue:q,drive:+$('drive').value/100,type:+$('type').value/100,tear:+$('tear').value/100,burst:held?1.43:0,black:black?1:0});
  if(!screenData)screenData=new ImageData(rgba,film.width,film.height);
  ctx.putImageData(screenData,0,0);
  if(copy&&projector&&!projector.closed)copy.drawImage(film,0,0,copy.canvas.width,copy.canvas.height);
  else if(copy){copy=null;projector=null;$('output').setAttribute('aria-pressed','false')}
  if(ts-lastUi>.04||dirty){
    const position=audio.duration?t/audio.duration:0;
    $('elapsed').textContent=clock(t);
    if(!live)$('seek').value=10000*position;
    $('beatLED').style.opacity=playing?.21+.79*Math.exp(-((b%1+1)%1)*8):.6;
    if(take?.state==='recording')$('recText').textContent=clock(ts-recordAt);
    waveformDraw(position);lastUi=ts
  }
  desk.redraw(ts,dirty);
  dirty=false;
  // Fall back to a smaller physical frame if the graphics load persists.
  const ms=(now()-ts)*1000;average=average*.94+ms*.06;
  if(average>40&&playing&&!take)slow++;else slow=Math.max(0,slow-1);
  if(slow>30&&film.width>640){resizeOutput(film.width>960?960:640);average=27;slow=0}
}
function loop(){
  const ts=now(),active=isRunning()||transition||held,preview=!hasPlayed&&!live;
  if(engine&&(dirty||((active||preview)&&(ts-lastPaint)>(active?.027:.063)))){
    paint(ts);lastPaint=ts
  }
  requestAnimationFrame(loop)
}
function styleLevel(r){
  r.style.setProperty('--p',100*(+r.value-r.min)/(r.max-r.min)+'%');
  if(r.id==='gain'){
    if(ac)monitor.gain.setTargetAtTime(+r.value/100,ac.currentTime,.014);
    $('volUse').setAttribute('href',+r.value?'#i-volume':'#i-mute')
  }dirty=true
}
const desk=createFraming({
  engine:()=>engine,mode:()=>mode,scene:()=>visible,transition:()=>transition,
  select:selectScene,paint:()=>paint(now()),playing:isRunning,blacked:()=>black,
  refresh:()=>{dirty=true},note,fader:styleLevel
});
for(const id of ['drive','type','tear','gain']){
  const r=$(id);styleLevel(r);r.oninput=()=>{styleLevel(r);if(id!=='gain')desk.touch()}
}
$('reset').onclick=()=>{desk.touch();for(const id of ['drive','type','tear']){const r=$(id);r.value=r.defaultValue;styleLevel(r)}};
$('mute').onclick=()=>{const g=$('gain');if(+g.value){userVol=+g.value/100;g.value=0}else g.value=Math.round(userVol*100);styleLevel(g)};
$('load').onclick=()=>$('file').click();$('file').onchange=e=>{const file=e.target.files[0];e.target.value='';if(file)setFile(file)};
$('mic').onclick=()=>live?disconnect():openLive();$('inputList').onchange=e=>openLive(e.target.value);
$('play').onclick=toggle;$('full').onclick=fullscreen;$('output').onclick=output;$('rec').onclick=record;
$('loop').onclick=()=>{audio.loop=!audio.loop;$('loop').setAttribute('aria-pressed',audio.loop)};
$('tap').onclick=applyTap;$('sync').onclick=()=>{restoreGrid();};
$('bpm').onchange=()=>{const v=+$('bpm').value,t=seconds();timebase(v||tempo,t,getBeat(t),'tap')};
$('bpm').onkeydown=e=>{if(e.key==='Enter')e.target.blur()};
$('info').onclick=()=>$('guide').showModal();$('close').onclick=()=>$('guide').close();
$('guide').onclick=e=>{if(e.target===$('guide')){let r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close()}};
$('demo').onclick=()=>{$('guide').close();setFile(null)};
$('seek').oninput=e=>{if(!live&&Number.isFinite(audio.duration)){hasPlayed=true;audio.currentTime=+e.target.value*audio.duration/10000;clearSignal()}};
scenes.forEach(btn=>btn.addEventListener('click',()=>desk.scene(+btn.dataset.part)));
$('blackLabel').onclick=()=>{black=false;$('blackLabel').hidden=true;dirty=true};
let exitAt=0;
film.addEventListener('click',()=>{if(document.body.classList.contains('perform')){exitAt=now();fullscreen()}});
film.addEventListener('dblclick',()=>{if(!desk.blockDouble()&&now()-exitAt>.4&&!document.body.classList.contains('perform'))fullscreen()});
document.addEventListener('fullscreenchange',()=>{if(!document.fullscreenElement)document.body.classList.remove('perform');lastWavePos=-1;dirty=true});
for(const event of ['loadedmetadata','play','pause','ended','seeked'])audio.addEventListener(event,()=>{updateButton();if(event==='ended')stopRec()});
audio.addEventListener('error',()=>{if(audio.currentSrc)note('Could not decode the track. Try a local MP3 or WAV.',4600)});
document.addEventListener('keydown',e=>{
  if(e.ctrlKey||e.altKey||e.metaKey||$('guide').open||e.target.matches('input[type=number]'))return;
  if(e.target.matches('select,input[type=color]')&&e.key===' ')return;
  if(desk.keysDown(e)){e.preventDefault();return}
  const k=e.key.toLowerCase();
  if(!['1','2','3','0','a','b','t','f','g',' ','?','escape'].includes(k))return;
  if(k==='escape'){if(document.body.classList.contains('perform')&&!document.fullscreenElement)fullscreen();return}
  e.preventDefault();if(e.repeat)return;
  if(k===' ')toggle();else if(k==='a'||k==='0')desk.scene(-1);
  else if(k==='g'){held=true;dirty=true}
  else if(k==='t')applyTap();else if(k==='f')fullscreen();
  else if(k==='?')$('guide').showModal();
  else if(k==='b'){black=!black;$('blackLabel').hidden=!black;dirty=true}
  else desk.scene(+k-1)
});
window.addEventListener('keyup',e=>{if(e.key.toLowerCase()==='g'){held=false;dirty=true}});
window.addEventListener('blur',()=>{held=false;dirty=true});
window.addEventListener('resize',()=>{lastWavePos=-1;dirty=true});
window.addEventListener('dragover',e=>{e.preventDefault();$('drop').hidden=false});
window.addEventListener('dragleave',e=>{if(!e.relatedTarget)$('drop').hidden=true});
window.addEventListener('drop',e=>{e.preventDefault();$('drop').hidden=true;const f=e.dataTransfer.files[0];if(f)setFile(f)});
window.addEventListener('pagehide',()=>{if(live)disconnect();if(projector&&!projector.closed)projector.close()});

scenes.slice(1).forEach((s,i)=>s.querySelector('img').src=ASSET.plates[i]);
audio.src=ASSET.audio;updateButton();waveformDraw(0);
Promise.all([...ASSET.plates,ASSET.letters].map(imageRead)).then(a=>{
  engine=createEngine(a.slice(0,3),a[3]);
  resizeOutput(window.innerWidth<=720?800:window.innerWidth>1400?1280:960);
  paint(now());loop()
}).catch(e=>{note('Could not load the source images. Reload to try again.',8000);console.error(e)});
})();
