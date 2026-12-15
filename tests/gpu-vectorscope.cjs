const assert=require('node:assert/strict');
const path=require('node:path');
const {createRequire}=require('node:module');
const {chromium}=createRequire(process.env.PLAYWRIGHT_PACKAGE || require('node:path').join(process.cwd(),'package.json'))('playwright');
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 try {
 const page=await browser.newPage();
 await page.addScriptTag({path:path.join(__dirname,'../modules/scope-gpu.js')});
 const result=await page.evaluate(async()=>{
  const render=ImageMetaScopeGpu.renderVectorscopeTrace;
  const options={width:320,height:320,xMin:12,xMax:307,yMin:12,yMax:307,traceBrightness:1,uiScale:1};
  const pixels=new Uint8ClampedArray([255,0,0,255,0,0,255,255]);
  const canvas=render(pixels,2,1,options);
  if(!canvas) throw Error('WebGL unavailable');
  const status=ImageMetaScopeGpu.getStatus();
  if(!status.available||status.backend!=='webgl'||status.drawCalls!==1)throw Error('GPU diagnostics');
  const gl=canvas.getContext('webgl');
  const ext=gl.getExtension('WEBGL_debug_renderer_info');
  const renderer=ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);
  const read=c=>{const out=document.createElement('canvas');out.width=320;out.height=320;const ctx=out.getContext('2d',{willReadFrequently:true});ctx.drawImage(c,0,0);return ctx.getImageData(0,0,320,320).data;};
  const gpu=read(canvas);
  const ref=document.createElement('canvas');ref.width=320;ref.height=320;
  const ctx=ref.getContext('2d',{willReadFrequently:true});
  const chroma=(r,g,b)=>[128-.114572*r-.385428*g+.5*b,128+.5*r-.454153*g-.045847*b];
  const a=chroma(255,0,0),b=chroma(0,0,255);
  const mid=a.map((v,i)=>(v+b[i])/2-128),distance=Math.hypot(...mid),sat=Math.min(1,distance/127);
  const n=mid.map(v=>v/distance*127);
  let hue=[128+1.5748*n[1],128-.1873*n[0]-.4681*n[1],128+1.8556*n[0]];
  const low=Math.min(...hue),high=Math.max(...hue);
  hue=hue.map(v=>Math.round((v-low)*255/(high-low)));
  const rgb=hue.map(v=>Math.round(255*(1-Math.pow(sat,.9))+v*Math.pow(sat,.9)));
  ctx.lineWidth=.9;ctx.lineCap='round';ctx.strokeStyle=`rgba(${rgb.join(',')},${.1*(.35+.65*sat)})`;
  const xy=c=>[12+Math.max(0,Math.min(1,c[0]/255))*295,12+Math.max(0,Math.min(1,(255-c[1])/255))*295];
  ctx.beginPath();ctx.moveTo(...xy(a));ctx.lineTo(...xy(b));ctx.stroke();
  const cpu=ctx.getImageData(0,0,320,320).data;
  function stats(data){let alpha=0,x=0,y=0,r=0,g=0,b=0;for(let i=0;i<data.length;i+=4){const v=data[i+3];alpha+=v;x+=((i/4)%320)*v;y+=Math.floor(i/4/320)*v;r+=data[i]*v;g+=data[i+1]*v;b+=data[i+2]*v;}return {alpha,x:x/alpha,y:y/alpha,r:r/alpha,g:g/alpha,b:b/alpha};}
  const gs=stats(gpu),cs=stats(cpu);
  const benchmark=[];
  for(const [w,h] of [[320,180],[640,360],[1280,720]]){
   const data=new Uint8ClampedArray(w*h*4);for(let i=0;i<data.length;i+=4){const p=i/4;data[i]=p%256;data[i+1]=(p/w*7)%256;data[i+2]=(p*13)%256;data[i+3]=255;}
   const t=[];for(let j=0;j<8;j++){const start=performance.now();render(data,w,h,options);gl.finish();t.push(performance.now()-start);}
   benchmark.push({w,h,ms:t.slice(2),segments:Math.ceil(h/Math.max(1,Math.floor(h/80)))*(Math.ceil(w/Math.max(1,Math.floor(w/260)))-1)});
  }
  const reused=render(pixels,2,1,options)===canvas;
  const loss=gl.getExtension('WEBGL_lose_context');let lostNull=false,recovered=false;
  if(loss){loss.loseContext();await new Promise(r=>setTimeout(r,80));lostNull=render(pixels,2,1,options)===null;loss.restoreContext();await new Promise(r=>setTimeout(r,150));recovered=render(pixels,2,1,options)===canvas;}
  return {renderer,gpu:gs,cpu:cs,reused,lostNull,recovered,benchmark,invalid:render(pixels,2,1,{...options,width:5000})===null};
 });
 console.log(JSON.stringify(result,null,2));
 assert(result.reused&&result.invalid&&result.lostNull&&result.recovered);
 assert(result.gpu.alpha>0);
 assert(Math.abs(result.gpu.alpha/result.cpu.alpha-1)<.45,'thin-stroke alpha coverage (Skia and WebGL AA differ)');
 for(const key of ['x','y'])assert(Math.abs(result.gpu[key]-result.cpu[key])<1,'axis/centroid');
 for(const key of ['r','g','b'])assert(Math.abs(result.gpu[key]-result.cpu[key])<15,'segment hue');
 const noGl=await browser.newPage();await noGl.addInitScript(()=>{HTMLCanvasElement.prototype.getContext=()=>null;});await noGl.goto('about:blank');await noGl.addScriptTag({path:path.join(__dirname,'../modules/scope-gpu.js')});
 assert(await noGl.evaluate(()=>ImageMetaScopeGpu.renderVectorscopeTrace(new Uint8Array(8),2,1,{width:32,height:32,xMin:0,xMax:31,yMin:0,yMax:31})===null));
 console.log(JSON.stringify(result,null,2));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
