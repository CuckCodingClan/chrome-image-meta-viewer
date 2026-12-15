// End-to-end benchmark using generated 3840x2561 JPEGs and the real MV3 worker.
// EXTENSION_PATH points to a comparison checkout; BASELINE=1 permits old layout.
const {createRequire}=require('node:module');
const {chromium}=createRequire(process.env.PLAYWRIGHT_PACKAGE || require('node:path').join(process.cwd(),'package.json'))('playwright');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict');
(async()=>{
 const root=process.env.EXTENSION_PATH || path.resolve(__dirname,'..');
 const profile=fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(),'imv-perf-'));
 let context,server;
 try{
  context=await chromium.launchPersistentContext(profile,{headless:true,channel:'chromium',ignoreDefaultArgs:['--hide-scrollbars'],args:[...(process.env.GPU_SOFTWARE ? ['--enable-unsafe-swiftshader'] : []),`--disable-extensions-except=${root}`,`--load-extension=${root}`]});
  const generator=await context.newPage();
  const fixtures=await generator.evaluate(()=>['red','blue','green'].map(color=>{
   const c=document.createElement('canvas');c.width=3840;c.height=2561;const x=c.getContext('2d');
   const g=x.createLinearGradient(0,0,3840,2561);g.addColorStop(0,'black');g.addColorStop(0.5,color);g.addColorStop(1,'white');x.fillStyle=g;x.fillRect(0,0,3840,2561);
   for(let i=0;i<180;i++){x.fillStyle=`rgba(255,255,255,${(i%5)/20})`;x.fillRect(i*23,0,4,2561)}
   return c.toDataURL('image/jpeg',0.85).split(',')[1];
  }));
  await generator.close();
  const names=['red','blue','green'];let metadataGets=0,imageGets=0;
  server=http.createServer((req,res)=>{
   res.setHeader('Cache-Control','private, max-age=60');res.setHeader('Access-Control-Allow-Origin','*');
   const name=req.url.match(/^\/(red|blue|green)\.jpg$/)?.[1];
   if(name){const isMetadata=req.headers['sec-fetch-dest']!=='image';if(isMetadata)metadataGets++;else imageGets++;
    res.setHeader('Content-Type','image/jpeg');setTimeout(()=>res.end(Buffer.from(fixtures[names.indexOf(name)],'base64')),isMetadata?20:0);
   }else{res.setHeader('Content-Type','text/html');res.end(names.map(n=>`<img width="120" height="80" src="/${n}.jpg">`).join(''))}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const devtools=await context.newCDPSession(page),executionContexts=[];
  devtools.on('Runtime.executionContextCreated',event=>executionContexts.push(event.context));
  await devtools.send('Runtime.enable');
  await devtools.send('Network.enable');
  await devtools.send('Network.setCacheDisabled',{cacheDisabled:true});
  const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(()=>{window.__renders=[];document.addEventListener('imv-scope-rendered',e=>window.__renders.push({time:performance.now(),file:(document.getElementById('imv-overlay-host')?.shadowRoot||document).querySelector('.imv-kv-row[data-key="fileName"] .imv-kv-value')?.textContent,quality:e.detail.quality}),true)});
  await worker.evaluate(()=>{const original=globalThis.fetch;globalThis.__benchmarkFetchCalls=0;globalThis.fetch=(...args)=>{globalThis.__benchmarkFetchCalls++;return original(...args)}});
  const openedAt=await page.evaluate(()=>performance.now());
  await worker.evaluate(async()=>{const tab=(await chrome.tabs.query({})).find(t=>t.url?.startsWith('http://127.0.0.1:'));await chrome.tabs.sendMessage(tab.id,{type:'TOGGLE_IMAGE_META_OVERLAY'})});
  await page.waitForFunction(()=>window.__renders.length>0);
  const openMs=await page.evaluate(t=>window.__renders[0].time-t,openedAt);
  await page.waitForTimeout(1000);
  // Force overflow off/on without changing the scope or its column width.
  const layout=await page.evaluate(async()=>{
   const side=(document.getElementById('imv-overlay-host')?.shadowRoot||document).querySelector('.imv-preview-side'),scope=side.querySelector('.imv-scope-card');
   const hidden=[...side.children].filter(el=>el!==scope);hidden.forEach(el=>el.style.display='none');
   await new Promise(r=>requestAnimationFrame(r));
   const before={width:scope.getBoundingClientRect().width,overflow:side.scrollHeight>side.clientHeight,client:side.clientWidth};
   const filler=document.createElement('div');filler.style.height='5000px';side.appendChild(filler);
   await new Promise(r=>requestAnimationFrame(r));
   const after={width:scope.getBoundingClientRect().width,overflow:side.scrollHeight>side.clientHeight,client:side.clientWidth};
   filler.remove();hidden.forEach(el=>el.style.display='');
   return {before,after,gutter:getComputedStyle(side).scrollbarGutter,scrollbar:getComputedStyle(side).scrollbarWidth};
  });
  if(!process.env.BASELINE){assert.equal(layout.before.overflow,false);assert.equal(layout.after.overflow,true);assert.equal(layout.before.width,layout.after.width,'Metadata overflow must not move or shrink scopes');assert.equal(layout.gutter,'stable');assert.equal(layout.scrollbar,'thin')}
  const navigation={};
  for(const mode of ['histogram','waveform','vectorscope']){
   await page.locator(`.imv-scope-btn[data-scope="${mode}"]`).dispatchEvent('click');await page.waitForTimeout(900);
   const times=[];
   for(const name of ['red','blue','green','red','blue','green']){
    const start=await page.evaluate(()=>{window.__renders=[];return performance.now()});
    await page.locator('.imv-item').filter({has:page.locator(`[title$="/${name}.jpg"]`)}).dispatchEvent('click');
    await page.waitForFunction(file=>window.__renders.some(r=>r.file===file),name+'.jpg');
    times.push(await page.evaluate(({file,start})=>window.__renders.find(r=>r.file===file).time-start,{file:name+'.jpg',start}));
    await page.waitForTimeout(850);
   }
   const sorted=[...times].sort((a,b)=>a-b);
   navigation[mode]={medianMs:(sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2,samplesMs:times};
  }
  assert.deepEqual(errors,[]);
  if(process.env.SCREENSHOT_PATH){
   await page.locator('.imv-scope-btn[data-scope="waveform"]').dispatchEvent('click');await page.waitForTimeout(1000);
   await page.locator('.imv-preview-side').screenshot({path:process.env.SCREENSHOT_PATH});
  }
  const gpuStatuses=[];
  for(const ctx of executionContexts){
   try{const result=await devtools.send('Runtime.evaluate',{contextId:ctx.id,expression:'globalThis.ImageMetaScopeGpu?.getStatus()',returnByValue:true});if(result.result.value)gpuStatuses.push(result.result.value)}catch{}
  }
  const workerFetchCalls=await worker.evaluate(()=>globalThis.__benchmarkFetchCalls);
  const result={workerFetchCalls,gpuStatuses,version:JSON.parse(fs.readFileSync(path.join(root,'manifest.json'))).version,fixture:'3 generated 3840x2561 JPEGs; private,max-age=60; browser HTTP cache disabled; 20ms metadata GET delay',openMs,metadataGets,imageGets,layout,navigation};
  if(process.env.RESULT_PATH)fs.writeFileSync(process.env.RESULT_PATH,JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result,null,2));
 }finally{if(context)await context.close();if(server)await new Promise(r=>server.close(r));fs.rmSync(profile,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
