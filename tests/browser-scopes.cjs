// Verify actual unpacked MV3 scope animation for both click and wheel navigation.
const {createRequire}=require('node:module');
const {chromium}=createRequire(process.env.PLAYWRIGHT_PACKAGE || require('node:path').join(process.cwd(),'package.json'))('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
(async()=>{
 const root=process.env.EXTENSION_PATH || path.resolve(__dirname,'..');
 const profile=fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(),'imv-scopes-'));
 const server=http.createServer((req,res)=>{
  if(req.url.endsWith('.svg')){
   const color=req.url.includes('blue')?'blue':req.url.includes('green')?'lime':'red';
   res.setHeader('Content-Type','image/svg+xml');
   res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><defs><linearGradient id="g"><stop stop-color="black"/><stop offset="1" stop-color="${color}"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/></svg>`);
  }else{res.setHeader('Content-Type','text/html');res.end('<img src="/red.svg"><img src="/blue.svg"><img src="/green.svg">')}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 let context;
 try{
  context=await chromium.launchPersistentContext(profile,{headless:true,channel:'chromium',ignoreDefaultArgs:['--hide-scrollbars'],args:[...(process.env.GPU_SOFTWARE ? ['--enable-unsafe-swiftshader'] : []),...(process.env.DISABLE_SCOPE_GPU ? ['--disable-webgl'] : []),`--disable-extensions-except=${root}`,`--load-extension=${root}`]});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const devtools=await context.newCDPSession(page),worlds=[];
  devtools.on('Runtime.executionContextCreated',event=>worlds.push(event.context.id));
  await devtools.send('Runtime.enable');
  const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await worker.evaluate(async()=>{const tab=(await chrome.tabs.query({})).find(t=>t.url?.startsWith('http://127.0.0.1:'));await chrome.tabs.sendMessage(tab.id,{type:'TOGGLE_IMAGE_META_OVERLAY'})});
  await page.locator('.imv-scope-canvas').waitFor();
  await page.waitForTimeout(800);
  const attributes=await page.evaluate(()=>['.imv-scope-canvas','.imv-preview-canvas'].map(selector=>(document.getElementById('imv-overlay-host')?.shadowRoot||document).querySelector(selector).getContext('2d').getContextAttributes().willReadFrequently));
  assert.deepEqual(attributes,[false,false],'Display canvases must remain GPU-friendly; sampling uses separate readback surfaces');
  for(const mode of ['histogram','waveform','vectorscope']){
   await page.locator(`.imv-scope-btn[data-scope="${mode}"]`).click();
   await page.waitForTimeout(800);
   for(const navigation of ['click','wheel','resize','fullscreen']){
    // Prime blue so the next target (red or green) always has different pixels.
    await page.locator('.imv-item').filter({has:page.locator('[title$="/blue.svg"]')}).click();
    await page.waitForTimeout(800);
    if(navigation==='fullscreen'){await page.locator('.imv-scope-canvas').click();await page.waitForTimeout(500);}
    const resizeStyle=navigation==='resize' ? await page.evaluateHandle(()=>{const s=document.createElement('style');s.textContent='#imv-overlay-root .imv-scope-canvas { width:600px !important; height:280px !important; max-width:none !important; }';(document.getElementById('imv-overlay-host')?.shadowRoot||document).appendChild(s);return s;}) : null;
    await page.evaluate(()=>{
     window.__scopeFrames=[];
     const probe=document.createElement('canvas');probe.width=96;probe.height=48;
     const probeCtx=probe.getContext('2d',{willReadFrequently:true});
     const start=performance.now();
     function sample(){
      const r=(document.getElementById('imv-overlay-host')?.shadowRoot||document);const c=r.querySelector('.imv-fullscreen-scope') || r.querySelector('.imv-scope-canvas');
      if(c){probeCtx.clearRect(0,0,96,48);probeCtx.drawImage(c,0,0,96,48);const data=probeCtx.getImageData(0,0,96,48).data;
       let hash=2166136261,alpha=0;for(let i=0;i<data.length;i+=16){hash=Math.imul(hash^data[i],16777619);hash=Math.imul(hash^data[i+1],16777619);hash=Math.imul(hash^data[i+2],16777619);alpha+=data[i+3]}
       window.__scopeFrames.push({time:performance.now()-start,hash,alpha,width:c.width,height:c.height});
      }
      if(performance.now()-start<900)requestAnimationFrame(sample);
     }sample();
    });
    if(navigation==='click'||navigation==='resize')await page.locator('.imv-item').filter({has:page.locator('[title$="/red.svg"]')}).click();
    else await page.locator(navigation==='fullscreen'?'.imv-fullscreen-scope':'.imv-scope-canvas').dispatchEvent('wheel',{deltaY:120,bubbles:true,cancelable:true});
    await page.waitForTimeout(1000);
    const attributesAfterSwitch=await page.evaluate(()=>['.imv-scope-canvas','.imv-preview-canvas'].map(selector=>(document.getElementById('imv-overlay-host')?.shadowRoot||document).querySelector(selector).getContext('2d').getContextAttributes().willReadFrequently));
    assert.deepEqual(attributesAfterSwitch,[false,false],'Frame carry must not force CPU rendering on drawing-only canvases');
    if(mode!=='histogram' && (process.env.GPU_SOFTWARE || process.env.DISABLE_SCOPE_GPU)){
      const backend=await page.locator('.imv-scope-canvas').getAttribute('data-imv-trace-backend');
      assert.equal(backend,process.env.GPU_SOFTWARE?'webgl':'canvas2d',`${mode} must use the expected real trace backend`);
    }
    const frames=await page.evaluate(()=>window.__scopeFrames);
    assert.ok(frames.length>=8,`${mode}/${navigation}: insufficient rendered frames`);
    assert.ok(frames.every(f=>f.alpha>0),`${mode}/${navigation}: blank scope frame`);
    const unique=new Set(frames.map(f=>f.hash)).size;
    assert.ok(unique>=4,`${mode}/${navigation}: expected interpolation, saw only ${unique} distinct frames`);
    if(navigation==='resize'){
      const sizes=new Set(frames.map(f=>`${f.width}x${f.height}`));
      assert.ok(sizes.size>1,`${mode}: resize fixture must change the backing canvas size`);
    }
    console.log(`PASS ${mode}/${navigation}: ${frames.length} frames, ${unique} distinct, none blank`);
    if(resizeStyle)await resizeStyle.evaluate(el=>el.remove());
    if(navigation==='fullscreen')await page.locator('.imv-fullscreen-scope').click();
   }
  }
  const statuses=[];
  for(const id of worlds){try{const result=await devtools.send('Runtime.evaluate',{contextId:id,expression:'globalThis.ImageMetaScopeGpu?.getStatus()',returnByValue:true});if(result.result.value)statuses.push(result.result.value)}catch{}}
  if(process.env.GPU_SOFTWARE)assert.ok(statuses.some(s=>s.available&&s.drawCalls>0),'Real GPU scope backend must draw in this test');
  if(process.env.DISABLE_SCOPE_GPU)assert.ok(statuses.every(s=>!s.available&&s.drawCalls===0),'WebGL-disabled case must use CPU fallback');
  console.log('Scope backend diagnostics:',JSON.stringify(statuses));
  assert.deepEqual(errors,[]);
 }finally{if(context)await context.close();await new Promise(r=>server.close(r));fs.rmSync(profile,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1});
