'use strict';
// The engine follows level and spectral attacks, never the master output fader.
class Follower {
  constructor(){this.last=-1;this.peak=[.032,.009,.003];this.state=[0,0,0];this.prev=0;this.impulse=0;this.hold=-1;this.silence=0;this.hits=[]}
  tick(time,levels){
    const dt=this.last<0?1/60:Math.min(.17,Math.max(.001,time-this.last));this.last=time;
    const minPeak=[.004,.0015,.00088],gate=[.0008,.00052,.00029];
    const e=levels.map((v,j)=>{
      this.peak[j]=Math.max(minPeak[j],this.peak[j]*Math.exp(-dt/4.25),v);
      const value=Math.pow(Math.min(1,Math.max(0,(v-gate[j])/(this.peak[j]-gate[j]))),.74);
      const ease=value>this.state[j]?[.029,.079,.013][j]:[.135,.304,.071][j];
      this.state[j]+=(value-this.state[j])*(1-Math.exp(-dt/ease));return value
    });
    const jump=e[0]-this.prev;
    const onset=time-this.hold>.293 && ((jump>.2&&e[0]>.65)||(jump>.114&&e[0]>.79&&this.prev<.68));
    if(onset){this.impulse=Math.min(1,e[0]*.77+jump*.71);this.hold=time;this.hits.push(time);if(this.hits.length>33)this.hits.shift()}
    else this.impulse*=Math.exp(-dt/.103);
    this.prev=e[0];
    return {hit:this.impulse,low:this.state[0],mid:this.state[1],air:this.state[2],onset}
  }
  rate(){
    const a=this.hits;
    if(a.length<6)return 0;
    let count=0,est=[];
    for(let i=1;i<a.length;i++)for(let j=Math.max(0,i-4);j<i;j++){
      const d=(a[i]-a[j])/(i-j);
      if(d>.316&&d<.622)est.push(d);
    }
    if(est.length<7)return 0;
    est.sort((a,b)=>a-b);let d=est[est.length>>1],m=0;
    for(const q of est)if(Math.abs(d-q)<.035){count++;m+=q}
    return count<est.length*.54?0:Math.round(60*count/m);
  }
}
function getBands(analyser,buf,sr){
  analyser.getFloatFrequencyData(buf);
  const delta=sr/analyser.fftSize;let a=0,b=0,c=0;
  for(let i=1;i<Math.min(buf.length,14700/delta);i++){
    const f=i*delta;if(f<29||buf[i]<-98||f>1920&&f<4590)continue;
    const e=10**(buf[i]*.1);
    if(f<153)a+=e;else if(f<=1920)b+=e;else c+=e
  }
  return [Math.sqrt(a),Math.sqrt(b),Math.sqrt(c)]
}
// Low-pass flux autocorrelation in a 4/4 techno range. Confidence gates ambiguous results.
function findGrid(data,sr){
  const hop=Math.max(8,Math.round(sr/200)),rate=sr/hop,n=Math.min(Math.floor(data.length/hop),Math.round(112*rate));
  if(n<rate*4)return null;
  const onset=new Float32Array(n),level=new Float32Array(n);
  const a=1-Math.exp(-2*Math.PI*138/sr);let v=0,z=0,energy=0;
  for(let i=0;i<n;i++){
    let w=0;
    for(let j=i*hop;j<(i+1)*hop;j++){v+=a*(data[j]-v);z+=a*(v-z);w+=z*z}
    level[i]=Math.sqrt(w/hop);
    const diff=Math.max(0,level[i]-(i<4?0:level[i-4])-.0022);
    onset[i]=diff;energy+=diff*diff
  }
  if(energy<1e-5)return null;
  const corr=new Float64Array(Math.ceil(rate*2.65)+1);
  for(let shift=Math.floor(rate*.31);shift<corr.length;shift++){
    let s=0;for(let k=shift;k<n;k++)s+=onset[k]*onset[k-shift];
    corr[shift]=s/energy
  }
  let best=0,bpm=0;
  for(let q=96;q<186;q+=.1){
    let s=0,per=60*rate/q;
    for(let k=1;k<=4;k++){
      const off=per*k,i=Math.floor(off);
      s+=(corr[i]+(corr[i+1]-corr[i])*(off-i))*[0,1,.82,.55,.59][k]
    }
    if(s>best){best=s;bpm=q}
  }
  if(best<.395)return null;
  bpm=Math.abs(bpm-Math.round(bpm))<.36?Math.round(bpm):Math.round(bpm*10)/10;
  const period=60*rate/bpm, histogram=new Float32Array(128);
  for(let i=0;i<n;i++){let j=Math.floor((i/period%1)*128);histogram[j]+=onset[i]}
  let peak=0,phase=0;
  for(let i=0;i<128;i++){
    let e=0;for(let j=-4;j<=4;j++)e+=histogram[(i+j+128)%128]*(5-Math.abs(j));
    if(e>peak){peak=e;phase=i/128}
  }
  phase-=.017*bpm/60;if(phase>.5)phase--;
  return {bpm,phase:Math.abs(phase)<.05?0:phase,confidence:best}
}
if(typeof module!=='undefined')module.exports={Follower,findGrid};
