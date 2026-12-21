'use strict';
// CPU score and monochrome print engine. All spatial units are frame heights.
// A camera, fibres and the print head share one sampling grid across every scene.
const TAU=Math.PI*2, {sqrt,floor,abs,min,max,exp,pow,hypot}=Math;
const phaseTable=Float32Array.from({length:16384},(_,i)=>Math.sin(i*TAU/16384));
const sin=x=>phaseTable[(x*2607.594587617613|0)&16383],cos=x=>phaseTable[((x*2607.594587617613|0)+4096)&16383];
const sat=x=>max(0,min(1,x)),smooth=x=>{x=sat(x);return x*x*(3-2*x)};
function rng(seed){return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}}
// Improved 3D Perlin noise. The third coordinate moves continuously through time.
function makePerlin(seed){
  const r=rng(seed),perm=new Uint16Array(512);
  for(let i=0;i<256;i++)perm[i]=i;
  for(let i=255;i>0;i--){const j=floor(r()*(i+1)),v=perm[j];perm[j]=perm[i];perm[i]=v}
  for(let i=0;i<256;i++)perm[i+256]=perm[i];
  const f=u=>u*u*u*(u*(u*6-15)+10),lerp=(a,b,t)=>a+(b-a)*t;
  const gx=new Int8Array(512),gy=new Int8Array(512),gz=new Int8Array(512);
  for(let i=0;i<512;i++){
    const h=perm[i]&15,a=h&1?-1:1,b=h&2?-1:1;
    if(h<8)gx[i]=a;else gy[i]=a;
    if(h<4)gy[i]=b;else if(h===12||h===14)gx[i]=b;else gz[i]=b
  }
  const dot=(i,x,y,z)=>gx[i]*x+gy[i]*y+gz[i]*z;
  return (x,y,z)=>{
    let ix=floor(x),iy=floor(y),iz=floor(z);
    x-=ix;y-=iy;z-=iz;ix&=255;iy&=255;iz&=255;
    const xa=perm[ix]+iy,xb=perm[ix+1]+iy;
    const aa=perm[xa]+iz,ab=perm[xa+1]+iz,ba=perm[xb]+iz,bb=perm[xb+1]+iz;
    const u=f(x),v=f(y),w=f(z);
    return lerp(
      lerp(lerp(dot(aa,x,y,z),dot(ba,x-1,y,z),u),lerp(dot(ab,x,y-1,z),dot(bb,x-1,y-1,z),u),v),
      lerp(lerp(dot(aa+1,x,y,z-1),dot(ba+1,x-1,y,z-1),u),lerp(dot(ab+1,x,y-1,z-1),dot(bb+1,x-1,y-1,z-1),u),v),w)
  }
}
// Tangents follow local grey contours in the original fabric. Bundles fray near their tips.
function weave(plate,paths){
  const r=rng(74181),p=makePerlin(147),m=plate.data,w=plate.w,h=plate.h;
  const grey=(x,y)=>m[min(h-1,max(0,y|0))*w+min(w-1,max(0,x|0))];
  for(let j=0;j<410;j++){
    let x=8+(w-16)*r(),y=8+(h-16)*r();
    const v=grey(x,y),length=24+(r()*19|0);
    if(v<.065||v>.88)continue;
    let vx=1,vy=-.4,depth=.14*(r()-.5),step=1.5+r()*2.12;
    const extent=1.7+r()**2*8,sign=r()>.5?1:-1;
    const points=[];
    for(let k=0;k<=length;k++){
      const u=k/length;
      let a=grey(x+8,y)-grey(x-8,y),b=grey(x,y+8)-grey(x,y-8);
      const scale=1/sqrt(.0006+a*a+b*b);
      let dx=b*scale,dy=-a*scale;
      if(vx*dx+vy*dy<0){dx=-dx;dy=-dy}
      const ang=p(x*.012,y*.013,3.7)*.35;
      const tx=vx*.83+dx*.17-vy*ang*.16,ty=vy*.83+dy*.17+vx*ang*.16;
      const l=1/sqrt(.0000001+tx*tx+ty*ty);vx=tx*l;vy=ty*l;
      points.push([x,y,vx,vy,depth+.073*p(x*.011,y*.008,9.2)]);
      x+=step*sign*vx;y+=step*sign*vy;
      if(x<0||y<0||x>=w||y>=h)break
    }
    const count=2+(r()*5|0),g=(.018+.048*r())*(1.14-.52*v);
    for(let k=0;k<count;k++){
      const ds=extent*(r()-.5),z=.028*(r()-.5),phase=r()*6.283,glow=g*(k===0?1.7:.82);
      for(let i=0;i<points.length;i++){
        const [x,y,vx,vy,d]=points[i],u=i/max(1,points.length-1),taper=sin(u*3.14159);
        const o=ds*(.18+u*1.9)+.8*sin(phase+u*10)+.48*sin(u*17+phase);
        paths.push((x-o*vy-400)/450,(y+o*vx-225)/450,d+z*taper,i&&i<points.length-1?taper*glow:0,1)
      }
    }
  }
}
// Both the fibres and the source mesh sample the same moving noise field.
function silkField(){
  const p=makePerlin(54721),stride=174,rows=118,D=70,ox=86,oy=58;
  const plane=new Float32Array(stride*rows*3);
  let last=-1;
  function update(time){
    if(time===last)return;
    last=time;
    const z=time*.186;let k=0;
    for(let j=0;j<rows;j++)for(let i=0;i<stride;i++){
      const x=(i-ox)/D,y=(j-oy)/D;
      let u=2.32*(x+.60*y)+.097*time,v=1.55*(y-.48*x)-.045*time;
      const a=p(u,v,z+9.23),b=p(v*1.78+42,-u*1.88-3.2,z*1.25+31);
      u+=.43*a;v+=.41*b;
      const c=p(u*4.12+11,v*3.74,z*2.07-8.4);
      const d=p(v*7.68+6.32,-u*8.26,z*2.46+9);
      plane[k++]=a+.49*b+.224*c+.099*d;
      plane[k++]=b-.67*a+.25*c-.13*d;
      plane[k++]=b+.63*c+.46*d
    }
  }
  const f={x:0,y:0,tone:0,update,
    get(x,y){
      let u=max(0,min(stride-1.001,x*D+ox)),v=max(0,min(rows-1.001,y*D+oy)),a=u|0,b=v|0;
      const i=(b*stride+a)*3,j=i+stride*3;u-=a;v-=b;
      const u0=(1-u)*(1-v),u1=u*(1-v),v0=(1-u)*v,v1=u*v;
      f.x=u0*plane[i]+u1*plane[i+3]+v0*plane[j]+v1*plane[j+3];
      f.y=u0*plane[i+1]+u1*plane[i+4]+v0*plane[j+1]+v1*plane[j+4];
      f.tone=u0*plane[i+2]+u1*plane[i+5]+v0*plane[j+2]+v1*plane[j+5]
    }};
  return f
}

// Beat, scene, transition in beats, optional close-up. A full cycle is 32 bars.
const score=[[0,1,2],[16,0,2.7],[32,1,3],[48,2,1.48],[64,1,.66,true],[80,0,3.9],[88,2,3.45,true],[96,1,.82],[104,2,2.33],[116,0,2.53],[124,1,2.37]];
function cue(beat){
  const b=beat-128*floor(beat/128);
  let j=0;while(j+1<score.length&&score[j+1][0]<=b)j++;
  const k=score[j],old=score[(j+score.length-1)%score.length];
  return {part:k[1],prev:old[1],close:!!k[3],oldClose:!!old[3],mix:smooth((b-k[0])/k[2])}
}
function texture(bytes,w,h,id){
  const lut=new Float32Array(256), data=new Float32Array(w*h);
  for(let k=0;k<256;k++){
    const v=k/255;
    lut[k]=[pow(sat((v-.108)*1.135),1.29)*.99,pow(sat((v-.018)*1.31),1.07)*1.09,pow(sat((.967-v)*1.026),1.25)][id]
  }
  for(let i=0;i<data.length;i++)data[i]=lut[bytes[i]];
  return {w,h,data,id}
}
// Position of the actual spore heads and carbon rings on the two source plates.
const heads=[[97,195,32],[100,351,36],[215,199,32],[237,266,53],[258,197,24],[222,321,30],[195,430,44],[225,468,27],[309,529,37],[276,445,46],[319,349,31],[342,225,34],[356,282,21],[377,448,39],[399,142,32],[411,297,30],[401,532,27],[467,430,39],[480,298,41],[512,356,45],[467,494,29],[591,303,34],[609,231,27],[586,387,41],[538,265,24],[525,491,21],[437,197,21],[439,375,31],[334,402,28],[523,588,27],[421,580,30]];
const rings=[[54,239,15],[52,285,40],[110,284,16],[115,315,15],[281,329,14],[267,423,14],[278,395,19],[357,406,31],[391,430,10],[380,356,21],[426,117,16],[546,162,15],[513,188,12],[475,316,21],[519,287,13],[639,356,23],[658,423,11],[680,410,34],[270,206,21],[361,281,17],[477,257,25],[281,285,22]];
// Extract the midline of the dark cleft, retaining the small lateral bifurcations.
function seam(plate){
  const trace=new Float32Array(450);let prev=570;
  for(let y=0;y<450;y++){
    let mid=580-.641*y, lo=min(prev,mid)-66,hi=max(prev,mid)+66, pick=0,best=1e6;
    for(let x=lo|0;x<hi;x+=2){
      let d=.000035*(x-mid)**2+.0006*(x-prev)**2;
      for(let s=-8;s<=8;s+=4)d+=plate.data[y*800+x+s];
      if(d<best){best=d;pick=x}
    }
    trace[y]=prev=pick;
  }
  return v=>{let z=sat(v)*449,j=z|0;return (trace[j]+(trace[min(449,j+1)]-trace[j])*(z-j))/450-800/900}
}
function makeSkeleton(plates){
  const rand=rng(907), r=()=>rand()-.5, fissure=seam(plates[0]);
  const groups=[];
  for(let id=0;id<plates.length;id++){
    let paths=[];
    const bundle=(n,fn,segments=23)=>{
      for(let j=0;j<n;j++){
        let path=fn(j,n),{pos,g,deep=0,speed=1}=path;
        for(let l=0;l<=segments;l++){
          let u=l/segments,[x,y,z=0,w=1]=pos(u);
          paths.push(x,y,z+deep,w*g*(l===0?0:1),speed);
        }
      }
    };
    if(id===0){
      // Stitches load and unload across the seam. Each strand has a distinct rest length.
      for(let j=0;j<27;j++){
        const a=(j+r()*.69)/26,c=.042+.15*sin(a*3.14)**2+rand()*.024;
        const inc=.14*r(),dip=r()*.136,depth=r()*.14;
        bundle(j%4===2?21:7,()=>{let l=a+r()*.013,p=inc+r()*.025,off=r()*.015,b=rand()*14;
          return {pos:u=>[fissure(l)+(u-.5)*(c+.071)+off+.008*sin(u*8+b),l-.5+p*(u-.5)+dip*sin(u*3.14)+off+.003*sin(u*15+b),depth+.046*sin(u*3.14+b),.32+.65*sin(3.14*u)],g:.047+rand()**4*.34}
        },38);
      }
      for(let side of [-1,1]){
        bundle(155,()=>{let start=rand()*1.4-.25,s=.026+rand()**2*.27,yaw=r()*.083,z=r()*.12,d=r()*.044,ph=rand()*12;
          return {pos:u=>{let v=start+u*(.28+abs(yaw)*8);return [fissure(v)+side*(s*(.5+sin(v*3.14)**2)+.025)+yaw*cos(v*6+ph)+d*sin(v*18+ph),v-.5,z+.05*sin(v*12+ph),sin(u*3.14)]},g:.024+rand()**6*.116}
        },60);
      }
      weave(plates[0],paths);
    }else{
      const a=id===1?heads:rings,div=id===1?700:554;
      for(let i=0;i<a.length;i++){
        const cx=a[i][0]/div-(id===1?.5:368/554),cy=a[i][1]/div-.5,rad=a[i][2]/div,zz=.156*r();
        bundle(id===1?44:31,()=>{
          let ang=TAU*rand(),s=rand(),length=.022+.041*rand()+.215*rand()**6,spin=r()*2.83,fq=rand()*9,ray=r(),deep=zz+r()*.042;
          return {pos:u=>{
            let w=ang+spin*u+.295*sin(fq*u)*sin(3.14*u),l=rad*(.31+.71*s)+length*u;
            return [cx+l*cos(w),cy+l*sin(w),deep+ray*length*sin(u*4.5),(1-u*u)*(.8+.2*cos(u*10+ang))]
          },g:(id===1?.058:.044)+.155*rand()**3}
        },18)
        bundle(id===1?6:14,()=>{
          let p=TAU*rand(),d=r()*.022,t=r()*.39,q=(id===1?1.0:1.01)+r()*(id===1?.62:.17);
          return {pos:u=>{let b=p+u*5.47,l=rad*q*(1+t*sin(3*b)*.14);return [cx+l*cos(b)+d*u*.19,cy+l*sin(b),zz+.026*cos(b),sin(3.14*u)]},g:id===1?.077:.082+rand()**6*.3}
        },40)
      }
      if(id===1){
        for(let bundleID=0;bundleID<17;bundleID++){
          let [x,y]=a[(7*bundleID+2)%a.length],ang=Math.atan2(y-350,x-350)+r()*1.46;
          let w=bundleID%2===0?1:-1;
          let dx=.29+.5*rand(),dy=(.32+.36*rand())*sin(ang);
          let c=r()*.47,p=r()*9,z=r()*.23;
          bundle(29,()=>{
            const off=r()*.034,b=r()*.8;
            return {pos:u=>[x/div-.5+(x>350?1:-1)*dx*(u**1.38)+off*cos(p+u*7),y/div-.5+dy*u+c*sin(u*4.25)+off*(1+2.6*u)*cos(p+u*10+b)+.008*sin(u*19+b),z+.19*u*w, sin(u*3.14)**.68],g:.027+rand()**4*.18}
          },58)
        }
      }
    }
    groups.push(new Float32Array(paths));
  }
  return groups;
}
function cloud(plates,n){
  const rand=rng(516),out=[];
  for(let id=0;id<plates.length;id++){
    const m=plates[id], q=new Float32Array(n*4);
    for(let i=0;i<n;i++){
      let k,v;do{k=(rand()*m.data.length)|0;v=m.data[k]}while(rand()*.91>v*v*1.26);
      const z=(rand()+rand()-1)*(.07+.39*(.99-v)),scale=m.h;
      q[i*4]=((k%m.w)-.5*m.w)/scale;q[i*4+1]=((k/m.w|0)-.5*m.h)/scale;q[i*4+2]=z;q[i*4+3]=(.25+.78*rand())*(v+.23)
    }out.push(q)
  }return out
}
function createEngine(input,letters){
  const plates=input.map((v,i)=>texture(v,[800,700,736][i],[450,700,554][i],i));
  const silk=silkField();
  const hairs=makeSkeleton(plates),n=26700, dust=cloud(plates,n),rand=rng(1815);
  const noise=new Float32Array(65536),cells=new Float32Array(65536);
  for(let i=0;i<65536;i++){noise[i]=rand()+rand()-1;cells[i]=rand()}
  // Reassemble a mono bitmap type case. One scale follows the whole work.
  const cw=8,ch=12,font=new Float32Array(cw*ch*16);
  for(let i=0;i<16;i++)for(let y=0;y<ch;y++)for(let x=0;x<cw;x++)font[(i*ch+y)*cw+x]=letters[128*y+cw*i+x]/255;
  let W,H,N,A,B,raw,print,pages,buffer,index,valid,light,lenx,leny,pitch,grid,grain=0;
  function size(w,h){
    W=w;H=h;N=w*h;A=new Float32Array(N);B=new Float32Array(N);raw=new Float32Array(N);print=new Uint8ClampedArray(N);
    pages=Array.from({length:5},()=>new Uint8ClampedArray(N));index=0;valid=0;
    buffer=new Uint8ClampedArray(4*N);light=new Uint32Array(buffer.buffer);
    pitch=max(6,roundTo(H/66));lenx=Math.ceil(W/pitch)+1;leny=Math.ceil(H/pitch)+1;grid=new Float32Array(3*lenx*leny)
  }
  function roundTo(v){return floor(v+.5)}

  let b,t,kick,bass,body,hi,dyn,speed,vibe,curr,lastCamera;
  function camera(id,close,view){
    const a=.5-.5*cos(t*.33),slow=sin(t*.69+.16*body);
    let zoom,dx,dy,roll,yaw;
    if(id===0){
      zoom=1.025+.22*a+.025*kick+.064*bass;dx=-.06-.079*slow;dy=.062*cos(t*.45);roll=.086*sin(t*.41);yaw=.325*cos(t*.42)
    }else if(id===1){
      zoom=(close?1.46+.67*a:.91+.164*a)+.031*kick+.057*bass;
      dx=.052*sin(t*.43)+(close?.143*cos(t*.81):0);dy=.026*cos(t*.63)+(close?.109*sin(t*.55):0);
      roll=.28*sin(t*.29)+.08*body;yaw=.47*sin(t*.277)
    }else{
      zoom=(close?1.91:1.38)+.13*a+.018*kick+.04*bass;dx=.08*cos(t*.73);dy=.055*sin(t*.43);
      roll=.104*sin(t*.53);yaw=.21*cos(t*.31)
    }
    const bright=id===1?.991+body*.36+kick*.24:id===2?.903+.072*body: .918+.105*body+.105*kick;
    if(view){
      // Track the chosen material point even as the noise field changes.
      const {u,v,sx,sy}=view;
      zoom=view.zoom;roll=view.roll;yaw=view.yaw;
      field(u,v,id);
      const x=(u+fx)*cos(yaw),y=v+fy;
      dx=sx-zoom*(x*cos(roll)-y*sin(roll));
      dy=sy-zoom*(x*sin(roll)+y*cos(roll));
    }
    return {id,zoom,dx,dy,roll,c:cos(roll),s:sin(roll),yaw,sy:sin(yaw),cy:cos(yaw),bright,manual:!!view}
  }
  let fx=0,fy=0;
  function field(x,y,id){
    let v=cos(8.4*x+2.7*y+t*.52),u=sin(7.6*y-3.1*x-t*.68),r=sin(13*y+v*1.3+10.4*x+t*.84),a=sin(16*x-9.1*y+1.4*u-t*.39);
    let g=.016+.01*body+.008*bass;
    if(id===0){
      silk.get(x,y);
      const d=x+.625*y-.076+.057*sin(y*8.6-.29)+silk.x*.055;
      const open=.051*speed+.039*kick+.013*body, swell=.103+.047*body+.031*bass;
      fx=.49*(v+.54*r)*g+open*d/(.072+abs(d))+swell*silk.x;
      fy=.45*(u+.51*a)*g-.011*r+.010*bass*v+(.064+.036*body+.009*hi)*silk.y;
    }else{
      fx=(v+u*.39+r*.59)*g+.006*a;fy=(u-v*.44+a*.66)*g-.004*r;
      if(id===2){fx*=.69;fy*=.69}
    }
  }
  // Inverse camera in frame-height units, shared by the navigator and the crop tool.
  function pin(X=0,Y=0){
    if(!lastCamera)return null;
    const {id,dx,dy,zoom,c,s,cy,roll,yaw}=lastCamera;
    const a=(X-dx)/zoom,b=(Y-dy)/zoom,x=(a*c+b*s)/cy,y=b*c-a*s;
    field(x,y,id);
    field(x-fx*.78,y-fy*.78,id);
    const u=x-fx,v=y-fy;
    field(u,v,id);
    // Keep the on-screen position precise, including under strong Perlin displacement.
    const h=(u+fx)*cy,k=v+fy;
    return {u,v,zoom,roll,yaw,sx:dx+zoom*(h*c-k*s),sy:dy+zoom*(k*c+h*s)}
  }
  function mesh(cam){
    const {id,zoom,c,s,dx,dy,cy}=cam,m=plates[id];
    const unit=m.h;
    let q=0;
    for(let iy=0;iy<leny;iy++)for(let ix=0;ix<lenx;ix++){
      const X=(ix*pitch-W*.5)/H,Y=(iy*pitch-H*.5)/H;
      const a=(X-dx)/zoom,b=(Y-dy)/zoom;
      let x=(a*c+b*s)/cy,y=b*c-a*s;
      field(x,y,id);
      const ox=fx,oy=fy;
      field(x-ox*.78,y-oy*.78,id);
      x-=fx;y-=fy;
      grid[q++]=x*unit+m.w*.5;grid[q++]=y*unit+m.h*.5;
      const edge=max(0,x*x*.76+y*y-.081);
      const key=(id===0?sat(1.16-edge*1.52):id===1?sat(1.145-edge*.97):1);
      grid[q++]=key*cam.bright*(id===0?max(.38,1+silk.tone*(.39+.12*body)+.18*silk.x):1);
    }
  }
  function plate(cam,dest){
    mesh(cam);
    const {id}=cam,{w,h,data}=plates[id],inv=1/pitch,step=lenx*3;
    dest.fill(0);
    for(let y=0;y<H;y++){
      const y0=(y*inv)|0,f=(y-y0*pitch)*inv;
      let j=y0*step,i=y*W;
      let u=grid[j]+f*(grid[j+step]-grid[j]),v=grid[j+1]+f*(grid[j+step+1]-grid[j+1]),l=grid[j+2]+f*(grid[j+step+2]-grid[j+2]);
      for(let x=0;x<W;x+=pitch){
        j+=3;
        const a=grid[j]+f*(grid[j+step]-grid[j]),e=grid[j+1]+f*(grid[j+step+1]-grid[j+1]),d=grid[j+2]+f*(grid[j+step+2]-grid[j+2]);
        let du=(a-u)*inv,dv=(e-v)*inv,dl=(d-l)*inv,stop=i+min(pitch,W-x);
        if(cam.manual){
          // Fall off into the background rather than tiling a plate when pulled back.
          for(;i<stop;i++,u+=du,v+=dv,l+=dl){
            const border=min(u,v,w-1-u,h-1-v);
            if(border<=0)continue;
            const xx=u|0,yy=v|0,q=yy*w+xx,fr=u-xx,g=v-yy;
            const x0=data[q]+fr*(data[q+1]-data[q]),x1=data[q+w]+fr*(data[q+w+1]-data[q+w]);
            dest[i]=(x0+(x1-x0)*g)*l*smooth(border/(id===1?9:31))
          }
        }else if(id===0||id===2){
          for(;i<stop;i++,u+=du,v+=dv,l+=dl){
            let X=abs(u),Y=abs(v);if(X>=w-1)X=abs(w*2-2-X);if(Y>=h-1)Y=abs(h*2-2-Y);
            const xx=X|0,yy=Y|0,q=yy*w+xx,fr=X-xx,g=Y-yy;
            dest[i]=((data[q]+fr*(data[q+1]-data[q]))*(1-g)+(data[q+w]+fr*(data[q+w+1]-data[q+w]))*g)*l
          }
        }else if((min(u,a)>=w-1)||(max(u,a)<0)||(min(v,e)>=h-1)||(max(v,e)<0)){i=stop}
        else for(;i<stop;i++,u+=du,v+=dv,l+=dl){
          if(u<0||v<0||u>=w-1||v>=h-1)continue;
          const xx=u|0,yy=v|0,q=yy*w+xx,fr=u-xx,g=v-yy;
          dest[i]=((data[q]+fr*(data[q+1]-data[q]))*(1-g)+(data[q+w]+fr*(data[q+w+1]-data[q+w]))*g)*l
        }
        u=a;v=e;l=d
      }
    }
  }
  function stroke(D,x,y,X,Y,v){
    if(max(x,X)<1||max(y,Y)<1||min(x,X)>W-2||min(y,Y)>H-2)return;
    const dx=X-x,dy=Y-y,steps=max(abs(dx),abs(dy));
    if(steps<.05)return;
    let n=(steps|0)+1;v*=steps/n;
    for(let j=0;j<n;j++){
      if(x>=0&&x<W-1&&y>=0&&y<H-1){
        const i=(y|0)*W+(x|0),a=x-(x|0),b=y-(y|0);
        D[i]+=v*(1-a)*(1-b);D[i+1]+=v*a*(1-b);D[i+W]+=v*(1-a)*b;D[i+W+1]+=v*a*b
      }x+=dx/n;y+=dy/n
    }
  }
  function fibres(cam,D){
    const {id,zoom,c,s,dx,dy,cy,sy}=cam;
    const paths=hairs[id];let lastX=0,lastY=0;
    const force=(1+(cam.manual?smooth((zoom-1.8)/4)*.85:0))*(id===0?.97:1)*(.6+.85*body+.5*hi+.32*kick)*min(1.6,H/593);
    const zKick=.9+.41*bass+.16*speed;
    for(let j=0;j<paths.length;j+=5){
      const x=paths[j],y=paths[j+1],z=paths[j+2]*zKick;
      field(x,y,id);
      let ang=14*x-11*y+t*1.16;
      const wind=.031*body+.016*hi+.041*kick+.033;
      let xa=(x+fx)*cy+z*sy+z*wind*sin(ang*1.36);
      let ya=y+fy+z*(.084*sin(ang)+wind*cos(22*y+t*.54));
      let l=H*zoom/(1+z*.42);
      let X=(xa*c-ya*s)*l+dx*H+W*.5,Y=(ya*c+xa*s)*l+dy*H+H*.5;
      if(paths[j+3]>0)stroke(D,lastX,lastY,X,Y,force*paths[j+3]*(1-z*.75));
      lastX=X;lastY=Y
    }
  }
  // Trace fine arcs on the original ring measurements only when viewed close up.
  function detail(cam,D){
    const {id,zoom,c,s,dx,dy,cy}=cam;
    if(!cam.manual||id!==2||zoom<=2.3)return;
    const gain=smooth((zoom-2.3)/3.7)*(.54+.22*body+.13*hi);
    const l=zoom*H;
    for(const [mx,my,r] of rings){
      const u=(mx-368)/554,v=(my-277)/554,radius=r/554;
      field(u,v,id);
      const ex=(u+fx)*cy,ey=v+fy;
      if(abs((ex*c-ey*s)*zoom+dx)>.89+radius*zoom*2||
        abs((ey*c+ex*s)*zoom+dy)>.51+radius*zoom*2)continue;
      const rand=rng(mx*7919+my*31);
      for(let j=0;j<86;j++){
        const a=rand()*TAU,arc=.33+rand()*1.79,rr=radius*(.949+rand()*.11);
        const phase=rand()*TAU,lum=gain*(.09+rand()**3*.44);
        let px=0,py=0;
        for(let k=0;k<=38;k++){
          const w=k/38,ang=a+w*arc;
          const d=rr*(1+.026*sin(5*ang+phase+t*.21)+.012*sin(28*ang+phase));
          const x=u+d*cos(ang),y=v+d*sin(ang);
          field(x,y,id);
          const h=(x+fx)*cy,z=y+fy;
          const X=(h*c-z*s)*l+dx*H+W*.5,Y=(z*c+h*s)*l+dy*H+H*.5;
          if(k)stroke(D,px,py,X,Y,lum*sin(3.14159*w));
          px=X;py=Y
        }
      }
    }
  }
  function motes(cam,old,blend){
    const id=cam.id,{zoom,c,s,dx,dy,cy,sy}=cam;
    const m=dust[id],p=dust[old.id],cross=blend<1;
    const strength=(.319+.385*hi+.21*bass+.13*kick)*max(.46,min(2.35,(H/630)**1.61));
    const scattering=.07+hi*.107+body*.071+.042*kick;
    const R=1-blend,toss=3*R*blend;
    for(let j=0;j<m.length;j+=4){
      let x=m[j],y=m[j+1],z=m[j+2],lum=m[j+3];
      field(x,y,id);
      let xa=(x+fx)*cy+z*sy,ya=y+fy;
      let l=zoom/(1+z*.4),X=(xa*c-ya*s)*l+dx,Y=(ya*c+xa*s)*l+dy;
      if(cross){
        const xo=p[j],yo=p[j+1],zo=p[j+2];
        field(xo,yo,old.id);
        const a=(xo+fx)*old.cy+zo*old.sy,e=yo+fy,g=old.zoom/(1+zo*.4);
        X+=R*((a*old.c-e*old.s)*g+old.dx-X);
        Y+=R*((e*old.c+a*old.s)*g+old.dy-Y);
        z+=R*(zo-z);lum+=R*(p[j+3]-lum)
      }
      const w=(scattering+toss*1.37)*(z*1.81+noise[(j+1)&65535]*.052);
      let U=(X+w*cos(t*1.41+x*16+6*y+z*36))*H+.5*W,V=(Y+w*sin(t*.91+y*15+z*49))*H+.5*H;
      if(U>=0&&U<W-1&&V>=0&&V<H-1){
        let i=(V|0)*W+(U|0),a=U-(U|0),e=V-(V|0),v=lum*strength*(1+1.73*toss);
        raw[i]+=v*(1-a)*(1-e);raw[i+1]+=v*a*(1-e);raw[i+W]+=v*(1-a)*e;raw[i+W+1]+=v*a*e;
      }
    }
  }
  // A rotating four-dimensional curve only surfaces inside the spore cloud.
  function orbit(cam,D,amount){
    if(cam.id!==1)return;
    const A0=.35*t,cs=cos(A0),sn=sin(A0),q=cos(t*.236),r=sin(t*.236);
    for(let j=0;j<29;j++){
      let prevX=0,prevY=0;
      const ofs=.0027*j-.032,rs=.325+.08*body+.04*kick;
      for(let i=0;i<=790;i++){
        const u=TAU*i/790,a=2*u+ofs,b=3*u+t*.13+ofs*3;
        let x=cos(a)*rs,z=sin(a)*rs,y=sin(b)*(.24+ofs),w=cos(b)*.37;
        const h=H*cam.zoom/(1.2-w*q+x*r);
        let X=W*.5+H*cam.dx+h*(x*q+w*r),Y=H*.5+H*cam.dy+h*(y*cs-z*sn);
        if(i)stroke(D,prevX,prevY,X,Y,amount*(j%7===2?.1:.017)*(.55+.45*sin(u*7+t+j*.12)));
        prevX=X;prevY=Y
      }
    }
  }
  function typeset(ink,ascii,film){
    let offset=(grain*2593)&65535;

    const ww=W>=1800?12:W>=1500?10:W>=1100?8:W>=800?6:4,hh=ww*1.5;
    let jj=0,mult=1.0-ink*2.0,base=ink*.91;
    // Fine grain is temporally decorrelated. Glyphs stay on a fixed, registered grid.
    for(let y=0;y<H;y+=hh){
      const y1=min(H,y+hh);
      for(let x=0;x<W;x+=ww){
        const x1=min(W,x+ww),R=cells[jj++&65535];
        let i=(min(H-1,y+(hh>>1))|0)*W+x;
        let d=(raw[i]+raw[min(N-1,i+(ww>>1))]+raw[min(N-1,i+ww-1)])/3;
        let l=sat(d);
        const block=sat((R-.21)*3.5+vibe*.28);
        const glyph=min(15,(l*12.51+R*3.25)|0),off=glyph*96;
        const a=ascii*block*sat(l*13)*(.84+.24*hi);
        const exposure=.78+.22*R;
        for(let yy=y;yy<y1;yy++){
          let k=yy*W+x;const at=off+(((yy-y)*12/hh)|0)*8;
          for(let xx=x;xx<x1;xx++,k++){
            let v=raw[k];
            if(v>.818){let excess=v-.818;v=.818+.223*excess/(.223+excess)}
            let gl=font[at+((xx-x)*8/ww|0)];
            v+=a*(gl*(.27+.91*l)*exposure+.12*l-v*.82);
            v=base+v*mult;
            const g=noise[(k+offset)&65535];
            print[k]=255*(v+g*film*(.012+.096*min(1,v*2.81)))
          }
        }
      }
    }
  }
  function scan(tear,hit){
    const page=pages[index];page.set(print);
    const cut=hit+vibe*.66;const strength=min(1.62,tear*(.015+hi*.84+kick*.19+cut*1.07));
    if(strength>.109&&valid){
      const stepped=(floor(b*4)*3781+9189)>>>0,rand=rng(stepped);
      const n=1+floor(strength*9.1);
      for(let j=0;j<n;j++){
        const y0=floor(H*rand()),thick=rand(),height=1+floor(H*(.003+.068*thick**5)*min(strength*1.22,1.15));
        const lag=1+(rand()*min(4,valid)|0),old=pages[(index+5-lag)%5],big=rand();
        const shift=floor((rand()-.5)*W*(.064+.64*big**3)*strength),hold=rand()<.29;
        const neg=(cut>.68||strength>.66)&&rand()<.14,repeat=rand()<.34;
        for(let y=y0;y<min(H,y0+height);y++){
          let px=(y*W),q=(hold?y0:y)*W;
          const dx=(shift+(repeat?(floor((y-y0)/2)%3)*4:0))|0;
          for(let x=0;x<W;x++){
            let pos=x+dx;if(pos<0)pos+=W;else if(pos>=W)pos-=W;
            let v=old[q+pos];
            print[px+x]=neg?.84*(255-v):v
          }
        }
      }
      if(strength>.18){
        const y0=rand()*H|0, thick=floor(.176*H*strength),old=pages[(index+4)%5];
        for(let y=y0;y<min(H,y0+thick);y+=2){
          let q=y*W,shift=(((cells[(y+stepped)&65535]-.5)*W*.083)*strength)|0;
          for(let x=max(0,-shift);x<W-max(shift,0);x++)print[q+x]=old[q+x+shift]
        }
      }
    }
    index=(index+1)%5;valid=min(4,valid+1);
  }
  // Running sums keep the cost of defocus independent of the radius on mobile too.
  // The former image planes are scratch buffers once the glitch history has been captured.
  function soften(px){
    const r=px*H/540,wing=max(1,floor(r*.96+.5)),span=2*wing+1,inv=1/span;
    for(let pass=0;pass<2;pass++){
      const src=pass?B:print;
      for(let start=0;start<N;start+=W){
        const end=start+W-1;
        let sum=(wing+1)*src[start];
        for(let j=1;j<=wing;j++)sum+=src[start+j];
        for(let i=start;i<=end;i++){
          A[i]=sum*inv;
          sum+=src[min(end,i+wing+1)]-src[max(start,i-wing)]
        }
      }
      for(let j=0;j<W;j++){
        let sum=(wing+1)*A[j];
        for(let k=1;k<=wing;k++)sum+=A[j+k*W];
        for(let i=j;i<N;i+=W){
          B[i]=sum*inv;
          sum+=A[min(N-W+j,i+(wing+1)*W)]-A[max(j,i-wing*W)]
        }
      }
    }
    const f=sat(r);
    for(let i=0;i<N;i++)print[i]+=(B[i]-print[i])*f
  }
  function erode(amount){
    // Two scales of silver grain, with the coarse clumps displacing edges in little groups.
    const size=1+floor(amount*amount*5*H/540),reach=amount*amount*11*H/540;
    const offset=(grain*9137)&65535,drift=((grain>>2)*8209)&65535,contrast=1+.52*amount;
    // When displacement is subpixel, grain only needs the corresponding pixel.
    if(reach<=.5){
      for(let i=0;i<N;i++){
        const v=print[i],relief=min(1,.06+min(v,255-v)/42);
        print[i]=(v-127+amount*relief*(noise[(drift+i)&65535]*101+noise[(offset+i)&65535]*110))*contrast+127
      }
      return
    }
    A.set(print);
    for(let y=0;y<H;y++){
      const line=(y/size|0)*611+drift;
      for(let x=0,i=y*W;x<W;x++,i++){
        const j=line+(x/size|0),l=noise[j&65535],m=noise[(j+3027)&65535];
        const dx=floor(l*reach+.5),dy=floor(m*reach*.53+.5);
        let v=A[max(0,min(W-1,x+dx))+max(0,min(H-1,y+dy))*W];
        const relief=min(1,.06+min(v,255-v)/42);
        v+=amount*relief*(l*101+noise[(offset+i)&65535]*110);
        print[i]=(v-127)*contrast+127
      }
    }
  }
  function composite(amount,matte){
    // Composite here so the preview, recording and output receive identical pixels.
    const under=1-amount;
    if(matte<0){
      const base=matte===-2?under*255:0;
      for(let i=0;i<N;i++)print[i]=print[i]*amount+base;
    }else{
      if(matte===0)silk.update(t);
      const bg=camera(matte,false);
      // Only the selected foreground carries the filament, ASCII and scan layers.
      plate(bg,A);
      const paper=matte===2?.91:0,sign=matte===2?-1:1;
      for(let i=0;i<N;i++)print[i]=print[i]*amount+255*under*sat(paper+sign*A[i])
    }
  }

  const tones=new Uint32Array(256);
  let lastTone='';
  function tint(low,high,inverse,opacity,matte){
    // Neutral mattes stay neutral, including during a negative or duotone pass.
    const alpha=matte<0?opacity:1,base=matte===-2?(1-alpha)*255:0;
    if(inverse)[low,high]=[high,low];
    const key=low+high+'/'+alpha+'/'+base;
    if(lastTone===key)return;
    const a=parseInt(low.slice(1),16),b=parseInt(high.slice(1),16);
    const channel=(v,k)=>v>>k&255;
    for(let i=0;i<256;i++){
      const color=k=>Math.round(base+alpha*(channel(a,k)+(channel(b,k)-channel(a,k))*i/255));
      tones[i]=(0xff000000|(color(0)<<16)|(color(8)<<8)|color(16))>>>0
    }
    lastTone=key
  }
  function frame(f,rgba=true){
    b=f.beat;t=f.time;dyn=f.drive??1;hi=sat(f.air*dyn);kick=sat(f.hit*dyn);bass=sat(f.low*dyn);body=sat(f.mid*dyn);speed=sin(t*1.42)+.19*sin(t*2.67);
    curr=f.cue||cue(b);
    let {prev,part,mix}=curr;
    const blend=part===prev?1:mix;
    vibe=4*blend*(1-blend);
    if(part===0||(blend<1&&prev===0))silk.update(t);
    const cam=camera(part,curr.close,f.view),old=camera(prev,curr.oldClose,f.oldView);
    lastCamera=cam;
    plate(cam,A);fibres(cam,A);detail(cam,A);orbit(cam,A,.13+.64*body+.29*hi);
    let ink=part===2?1:0;
    if(blend<1){
      plate(old,B);fibres(old,B);detail(old,B);orbit(old,B,.13+.64*body+.29*hi);
      const pos=blend*(1+.23*vibe),oldPos=(1-blend)*(1+.23*vibe);
      for(let i=0;i<N;i++)raw[i]=A[i]*pos+B[i]*oldPos;
      if(part===2||prev===2){
        // Turn the negative at the shutter, avoiding a flat middle-grey frame.
        ink=part===2?smooth((blend-.38)/.23):1-smooth((blend-.38)/.23);
        const z=abs(2*ink-1);ink=ink>.5?1:0;
        if(z<1)for(let i=0;i<N;i++)raw[i]*=.54+z*.46
      }
    }else raw.set(A);
    motes(cam,old,blend);
    grain=floor(f.time*24);
    const weight=part===0?.70:1,previous=prev===0?.70:1;
    typeset(ink,(f.type??.54)*(.79+.24*cos(b*.31+.37))*(1-ink*.47)*(previous+(weight-previous)*blend),f.grain??.82);
    scan(f.tear??.68,f.burst??0);
    if(f.blur>0)soften(f.blur);
    if(f.rough>0)erode(f.rough);
    const matte=f.matte??-1,opacity=f.opacity??1;
    if(opacity<1&&(!rgba||matte>=0))composite(opacity,matte);
    if(f.black>0){
      if(f.black===1)print.fill(0);
      else for(let i=0;i<N;i++)print[i]*=1-f.black
    }
    if(!rgba)return print;
    if(f.black===1)light.fill(0xff000000);
    else{
      tint(f.shadow||'#000000',f.highlight||'#ffffff',f.invert,opacity,matte);
      for(let i=0;i<N;i++)light[i]=tones[print[i]]
    }
    return buffer
  }
  return {size,frame,pin,flush(){index=valid=0}}
}
if(typeof module!=='undefined')module.exports={createEngine,cue};
