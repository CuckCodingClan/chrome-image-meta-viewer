// Real-Chromium checks of the service-worker paths that otherwise only have Node unit tests:
// (a) list prefix fetch with and without server Range support (does the cancel really stop
//     the download?), (b) ZIP export through the Download All button (entries, skipped
//     non-images, progress messages, second export refused), (c) re-injection into a tab
//     opened before an extension reload. Local fixture server only; run headless.
const {createRequire}=require('node:module');
const requirePw=createRequire(process.env.PLAYWRIGHT_PACKAGE || '/home/hermes/tools/pw/package.json');
const {chromium}=requirePw('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const zlib=require('node:zlib');
const {execFileSync}=require('node:child_process');

const FIXTURES=process.env.IMV_JPEG_FIXTURES || '/mnt/nas/tmp/rawgraph-work/metadata-fixtures';
const PREFIX=64*1024;

// --- fixtures -------------------------------------------------------------------------
function crc32(buf){let c,crc=0xffffffff;for(const b of buf){c=(crc^b)&0xff;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;crc=(crc>>>8)^c;}return (crc^0xffffffff)>>>0;}
function pngChunk(type,data){const len=Buffer.alloc(4);len.writeUInt32BE(data.length);const td=Buffer.concat([Buffer.from(type,'ascii'),data]);const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(td));return Buffer.concat([len,td,crc]);}
function makePng(w,h,seed=1){
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w,0);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=2;
 const raw=Buffer.alloc((w*3+1)*h);const noise=require('node:crypto').randomBytes(w*3*h);
 for(let y=0;y<h;y++){raw[y*(w*3+1)]=0;noise.copy(raw,y*(w*3+1)+1,y*w*3,(y+1)*w*3);}
 return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),pngChunk('IHDR',ihdr),pngChunk('IDAT',zlib.deflateSync(raw,{level:1})),pngChunk('IEND',Buffer.alloc(0))]);
}
// JPEG with an EXIF APP1 (Make in IFD0, DateTimeOriginal in the Exif IFD) inserted after SOI.
function withExif(jpeg,make,date){
 const ascii=(t)=>Buffer.from(t+'\0','latin1');
 const makeB=ascii(make),dateB=ascii(date);
 const t=Buffer.alloc(8+2+2*12+4+2+12+4+makeB.length+dateB.length);
 t.write('II',0,'latin1');t.writeUInt16LE(42,2);t.writeUInt32LE(8,4);
 const exifIfd=8+2+24+4, makeOff=exifIfd+2+12+4, dateOff=makeOff+makeB.length;
 let p=8;t.writeUInt16LE(2,p);p+=2;
 t.writeUInt16LE(0x010f,p);t.writeUInt16LE(2,p+2);t.writeUInt32LE(makeB.length,p+4);t.writeUInt32LE(makeOff,p+8);p+=12;
 t.writeUInt16LE(0x8769,p);t.writeUInt16LE(4,p+2);t.writeUInt32LE(1,p+4);t.writeUInt32LE(exifIfd,p+8);p+=12;
 t.writeUInt32LE(0,p);p+=4;
 t.writeUInt16LE(1,p);p+=2;
 t.writeUInt16LE(0x9003,p);t.writeUInt16LE(2,p+2);t.writeUInt32LE(dateB.length,p+4);t.writeUInt32LE(dateOff,p+8);p+=12;
 t.writeUInt32LE(0,p);p+=4;makeB.copy(t,makeOff);dateB.copy(t,dateOff);
 const payload=Buffer.concat([Buffer.from('Exif\0\0','latin1'),t]);
 const seg=Buffer.alloc(4);seg[0]=0xff;seg[1]=0xe1;seg.writeUInt16BE(payload.length+2,2);
 return Buffer.concat([jpeg.subarray(0,2),seg,payload,jpeg.subarray(2)]);
}
const landscape=withExif(fs.readFileSync(path.join(FIXTURES,'Landscape_6.jpg')),'TestCam','2024:05:06 07:08:09');
const portrait=withExif(fs.readFileSync(path.join(FIXTURES,'Portrait_1.jpg')),'TestCam','2023:11:12 13:14:15');
const bigPng=makePng(600,400,7);
const tinyPng=makePng(2,2,3);
const FILES={
 'exif-land.jpg':{body:landscape,type:'image/jpeg',w:1200,h:1800,date:'2024-05-06 07:08:09'},
 'exif-port.jpg':{body:portrait,type:'image/jpeg',w:1200,h:1800,date:'2023-11-12 13:14:15'},
 'noise.png':{body:bigPng,type:'image/png',w:600,h:400,date:''},
 'noise2.png':{body:bigPng,type:'image/png',w:600,h:400,date:''},
 'aaa-first.png':{body:tinyPng,type:'image/png',w:2,h:2,date:''}
};

// --- server ---------------------------------------------------------------------------
const log=[];
const pages={};
function serveRange(req,res,f,entry){
 const m=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
 const total=f.body.length;
 if(!m){entry.status=200;res.writeHead(200,{'Content-Type':f.type,'Content-Length':total,'Accept-Ranges':'bytes','Cache-Control':'no-store'});entry.written=total;res.end(f.body);return;}
 const start=Number(m[1]),end=Math.min(m[2]?Number(m[2]):total-1,total-1);
 const part=f.body.subarray(start,end+1);
 entry.status=206;entry.written=part.length;
 res.writeHead(206,{'Content-Type':f.type,'Content-Length':part.length,'Content-Range':`bytes ${start}-${end}/${total}`,'Accept-Ranges':'bytes','Cache-Control':'no-store'});
 res.end(part);
}
// Ignores Range: 200 with the whole body, streamed in 25 chunks over about 2 s.
function serveSlow(req,res,f,entry,{chunks=25,delay=80}={}){
 const body=f.body,step=Math.ceil(body.length/chunks);let off=0,timer=null;
 entry.status=200;entry.written=0;
 res.writeHead(200,{'Content-Type':f.type,'Content-Length':body.length,'Cache-Control':'no-store'});
 res.on('close',()=>{clearTimeout(timer);if(!entry.finished)entry.closedEarly=true;entry.closedAt=Date.now();});
 const tick=()=>{
  if(res.destroyed||entry.closedEarly)return;
  const part=body.subarray(off,off+step);off+=part.length;entry.written+=part.length;
  if(off>=body.length){entry.finished=true;res.end(part);}else{res.write(part);timer=setTimeout(tick,delay);}
 };
 tick();
}
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://x');
 const entry={path:url.pathname,range:req.headers.range||'',dest:req.headers['sec-fetch-dest']||'',written:0,start:Date.now()};
 log.push(entry);
 if(pages[url.pathname]){res.writeHead(200,{'Content-Type':'text/html'});res.end(pages[url.pathname]);return;}
 const [,route,...rest]=url.pathname.split('/');const name=rest.join('/');
 if(route==='z'){ // export fixtures
  if(name==='missing.png'){entry.status=404;res.writeHead(404,{'Content-Type':'text/html'});res.end('<h1>404</h1>');return;}
  if(name==='login.jpg'){entry.status=200;res.writeHead(200,{'Content-Type':'image/jpeg'});res.end('<!doctype html><html><body>Please log in</body></html>');return;}
  const map={'a/photo.jpg':'exif-land.jpg','b/photo.jpg':'exif-port.jpg','pic.jpg':'noise.png','noext':'exif-land.jpg','slow/stream.jpg':'exif-port.jpg'};
  const f=FILES[map[name]];
  if(!f){entry.status=404;res.writeHead(404);res.end();return;}
  if(name.startsWith('slow/'))return serveSlow(req,res,f,entry,{chunks:20,delay:150});
  entry.status=200;entry.written=f.body.length;
  res.writeHead(200,{'Content-Type':f.type,'Content-Length':f.body.length,'Cache-Control':'no-store'});res.end(f.body);return;
 }
 const f=FILES[name];
 if(!f){entry.status=404;res.writeHead(404);res.end();return;}
 if(route==='r')return serveRange(req,res,f,entry);
 if(route==='n')return serveSlow(req,res,f,entry);
 entry.status=200;entry.written=f.body.length;
 res.writeHead(200,{'Content-Type':f.type,'Content-Length':f.body.length,'Cache-Control':'no-store'});res.end(f.body);
});
const imgs=(list)=>`<!doctype html><html><body>${list.map((s)=>`<img src="${s}" width="60" height="60">`).join('')}</body></html>`;
pages['/list']=imgs(['/p/aaa-first.png','/r/exif-land.jpg','/n/exif-port.jpg','/r/noise.png','/n/noise2.png']);
pages['/export']=imgs(['/z/a/photo.jpg','/z/b/photo.jpg','/z/pic.jpg','/z/noext','/z/login.jpg','/z/missing.png','/z/slow/stream.jpg']);
pages['/reinject']=imgs(['/p/aaa-first.png','/p/noise.png']);

// Mirrors shared.formatFileSize: locale-aware decimals (headless Chromium runs en-US).
const fmt=(v,d)=>new Intl.NumberFormat('en-US',{maximumFractionDigits:d,minimumFractionDigits:d}).format(v);
function formatFileSize(bytes){const kb=bytes/1024;if(bytes<1024)return `${bytes} B`;if(kb<1024)return `${fmt(kb,1)} KB`;return `${fmt(kb/1024,2)} MB`;}
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));

// Requests made by the extension worker (fetch(), not <img> loads by the page).
const swRequests=(prefix)=>log.filter((e)=>e.path.startsWith(prefix)&&e.dest==='empty');
const results=[];
const pass=(name,detail)=>{results.push({name,ok:true,detail});console.log(`PASS ${name}: ${detail}`);};

async function waitFor(fn,timeout=15000,label='condition'){
 const t0=Date.now();
 for(;;){const v=await fn();if(v)return v;if(Date.now()-t0>timeout)throw new Error(`timeout waiting for ${label}`);await sleep(100);}
}
async function getWorker(context,extId){
 return waitFor(()=>context.serviceWorkers().find((w)=>w.url().startsWith(`chrome-extension://${extId}/`)&&!w.__imvDead),20000,'service worker');
}
const tabIdFor=(worker,pathName)=>worker.evaluate(async(p)=>{
 const tabs=await chrome.tabs.query({});return tabs.find((t)=>t.url&&new URL(t.url).pathname===p)?.id;
},pathName);
const rowsText=(page)=>page.evaluate(()=>[...((document.getElementById('imv-overlay-host')?.shadowRoot)?.querySelectorAll('#imv-overlay-root .imv-item')||[])].map((r)=>({
 src:r.dataset.srcAbs,text:r.querySelector('.imv-meta').innerText})));

(async()=>{
 const root=path.resolve(__dirname,'..');
 const temp=fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(),'imv-sw-'));
 const downloads=path.join(temp,'downloads');fs.mkdirSync(downloads);
 await new Promise((r)=>server.listen(0,'127.0.0.1',r));
 const base=`http://127.0.0.1:${server.address().port}`;
 const only=(process.env.IMV_SW_ONLY||'abc').split('');
 let context;
 try{
  context=await chromium.launchPersistentContext(temp,{headless:true,channel:'chromium',acceptDownloads:true,downloadsPath:downloads,
   args:[`--disable-extensions-except=${root}`,`--load-extension=${root}`]});
  const first=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');
  const extId=new URL(first.url()).host;
  const page=await context.newPage();
  const errors=[];page.on('pageerror',(e)=>errors.push(e.message));
  const s=require('./browser-sw-scenarios.cjs')({FILES,log,PREFIX,formatFileSize,sleep,assert,fs,path,execFileSync,swRequests,pass,waitFor,getWorker,tabIdFor,rowsText});
  const env={context,extId,page,base,downloads,temp,worker:first};
  if(only.includes('a'))await s.scenarioA(env);
  if(only.includes('b'))await s.scenarioB(env);
  if(only.includes('c'))await s.scenarioC(env);
  assert.deepEqual(errors,[],'page errors');
  console.log(`PASS browser-sw: ${results.length} scenario(s)`);
 }finally{
  if(context)await context.close();
  await new Promise((r)=>server.close(r));
  fs.rmSync(temp,{recursive:true,force:true});
 }
})().catch((e)=>{console.error(e);process.exitCode=1;});
