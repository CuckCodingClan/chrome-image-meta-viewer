const assert=require('node:assert/strict');
const path=require('node:path');
const {createRequire}=require('node:module');
const {chromium}=createRequire(process.env.PLAYWRIGHT_PACKAGE || require('node:path').join(process.cwd(),'package.json'))('playwright');
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 try{
 const page=await browser.newPage();await page.addScriptTag({path:path.join(__dirname,'../modules/scope-gpu.js')});
 const result=await page.evaluate(async()=>{
  const render=ImageMetaScopeGpu.renderWaveformTrace,o={width:320,height:200,plotLeft:20,plotWidth:280,traceBrightness:1,renderScale:1};
  const read=c=>{const d=document.createElement('canvas');d.width=o.width;d.height=o.height;const ctx=d.getContext('2d',{willReadFrequently:true});ctx.drawImage(c,0,0);return ctx.getImageData(0,0,d.width,d.height).data;};
  const stats=d=>{let a=0,x=0,y=0,r=0,g=0,b=0;for(let i=0;i<d.length;i+=4){const v=d[i+3];a+=v;x+=(i/4%o.width)*v;y+=Math.floor(i/4/o.width)*v;r+=d[i]*v;g+=d[i+1]*v;b+=d[i+2]*v;}return {a,x:x/a,y:y/a,r:r/a,g:g/a,b:b/a};};
  const cases=[];
  // Independent direct nine-tap reference, not the optimized lattice implementation.
  for(const [w,h,kind] of [[2,1,'hue'],[19,3,'edges'],[1801,181,'lattice']]){
   const p=new Uint8ClampedArray(w*h*4);for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;const rgb=kind==='hue'?(x?[0,0,255]:[255,0,0]):kind==='edges'?(x<3||x>w-4?[250,30,10]:[10,90,160]):[(x*13+y)%256,(x+y*17)%256,(x*3+y*7)%256];p.set([...rgb,255],i);}
   const before=ImageMetaScopeGpu.getStatus().drawCalls,c=render(p,w,h,o);if(!c)throw Error('no GPU');
   const gpuPixels=read(c),gpu=stats(gpuPixels);if(ImageMetaScopeGpu.getStatus().drawCalls!==before+1)throw Error('not one draw');
   const ref=document.createElement('canvas');ref.width=o.width;ref.height=o.height;const ctx=ref.getContext('2d',{willReadFrequently:true});ctx.lineWidth=.75;ctx.lineCap='butt';
   const ys=Math.max(1,Math.floor(h/90)),xs=Math.max(1,Math.floor(w/900));
   const luma=(x,y)=>{const i=(Math.max(0,Math.min(h-1,y))*w+Math.max(0,Math.min(w-1,x)))*4;return .2126*p[i]+.7152*p[i+1]+.0722*p[i+2];};
   for(let y=0;y<h;y+=ys){let prev;for(let x=0;x<w;x+=xs){const base=luma(x,y),blur=(luma(x-2*xs,y)+luma(x-xs,y)+luma(x+xs,y)+luma(x+2*xs,y)+luma(x,y-2*ys)+luma(x,y-ys)+luma(x,y+ys)+luma(x,y+2*ys)+base)/9;const pt=[o.plotLeft+x/Math.max(w-1,1)*(o.plotWidth-1),(255-(base*.5+blur*.5))/255*(o.height-1)],i=(y*w+x)*4;if(prev){const rgb=[0,1,2].map(k=>Math.round((p[prev.i+k]+p[i+k])/2)),m=Math.max(...rgb);const hue=m?rgb.map(v=>Math.round(v*255/m)):[255,255,255];ctx.strokeStyle=`rgba(${hue},.11)`;ctx.beginPath();ctx.moveTo(...prev.pt);ctx.lineTo(...pt);ctx.stroke();}prev={pt,i};}}
   const cpuPixels=ctx.getImageData(0,0,o.width,o.height).data,cpu=stats(cpuPixels);
   let maxColumnError=0;
   if(kind==='edges')for(let x=o.plotLeft;x<o.plotLeft+o.plotWidth-1;x++){
    const centroid=d=>{let a=0,ySum=0;for(let y=0;y<o.height;y++){const v=d[(y*o.width+x)*4+3];a+=v;ySum+=v*y;}return ySum/a;};
    maxColumnError=Math.max(maxColumnError,Math.abs(centroid(gpuPixels)-centroid(cpuPixels)));
   }
   if(maxColumnError>1.5)throw Error('local edge/filter mismatch '+maxColumnError);
   cases.push({kind,gpu,cpu,maxColumnError});
  }
  const w=3840,h=2160,p=new Uint8ClampedArray(w*h*4);for(let i=0;i<p.length;i+=4){p[i]=(i/4)%256;p[i+1]=(i/w*7)%256;p[i+2]=(i*13)%256;p[i+3]=255;}
  const times=[];let canvas;for(let j=0;j<6;j++){const t=performance.now();canvas=render(p,w,h,o);canvas.getContext('webgl').finish();times.push(performance.now()-t);}
  const reused=render(p,w,h,o)===canvas,gl=canvas.getContext('webgl'),loss=gl.getExtension('WEBGL_lose_context');loss.loseContext();await new Promise(r=>setTimeout(r,80));const lost=render(p,w,h,o)===null;loss.restoreContext();await new Promise(r=>setTimeout(r,160));const recovered=render(p,w,h,o)===canvas;
  return {cases,times,status:ImageMetaScopeGpu.getStatus(),reused,lost,recovered,invalid:render(p,w,h,{...o,width:5000})===null};
 });
 console.log(JSON.stringify(result,null,2));
 for(const {kind,gpu,cpu} of result.cases){assert(gpu.a>0);assert(Math.abs(gpu.a/cpu.a-1)<.45,kind+' raster AA coverage');for(const k of ['x','y'])assert(Math.abs(gpu[k]-cpu[k])<1.5,kind+' centroid '+k);for(const k of ['r','g','b'])assert(Math.abs(gpu[k]-cpu[k])<15,kind+' hue '+k);}
 assert(result.reused&&result.lost&&result.recovered&&result.invalid);
 const no=await browser.newPage();await no.addScriptTag({content:'HTMLCanvasElement.prototype.getContext=()=>null'});await no.addScriptTag({path:path.join(__dirname,'../modules/scope-gpu.js')});assert(await no.evaluate(()=>ImageMetaScopeGpu.renderWaveformTrace(new Uint8Array(8),2,1,{width:32,height:32,plotLeft:0,plotWidth:32})===null));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
