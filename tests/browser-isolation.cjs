// R10: the overlay must be immune to hostile page CSS, html filter, dir=rtl and
// page modal dialogs / fullscreen, and pages that never open it get no extension CSS.
const {createRequire}=require('node:module');
const {chromium}=createRequire(process.env.PLAYWRIGHT_PACKAGE || require('node:path').join(process.cwd(),'package.json'))('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const HOSTILE='*{box-sizing:content-box!important} img{max-width:100%;border:3px solid hotpink} button{background:yellow;font:20px serif;padding:20px} div{line-height:3}';
(async()=>{
 const root=process.env.EXTENSION_PATH || path.resolve(__dirname,'..');
 const temp=fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(),'imv-isolation-'));
 const svg=(c)=>`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="${c}"/></svg>`;
 const pages={
  '/hostile':`<!doctype html><html dir="rtl"><head><style>${HOSTILE} html{filter:blur(0)} body{height:4000px}</style></head><body>
   <img src="/red.svg"><img src="/blue.svg"><img src="/green.svg">
   <dialog id="d"><p>Page modal dialog</p><button>OK</button></dialog><script>document.getElementById('d').showModal()</script></body></html>`,
  '/plain':'<!doctype html><html><body><img src="/red.svg"><p>never opened</p></body></html>',
  '/fullscreen':`<!doctype html><html><body><div id="fs" style="background:#036;width:200px;height:100px"><img src="/blue.svg"></div>
   <button id="go" onclick="document.getElementById('fs').requestFullscreen()">fullscreen</button></body></html>`
 };
 const server=http.createServer((req,res)=>{
  if(req.url.endsWith('.svg')){res.setHeader('Content-Type','image/svg+xml');res.end(svg(req.url.slice(1,-4)));return;}
  res.setHeader('Content-Type','text/html');res.end(pages[req.url] || pages['/plain']);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin=`http://127.0.0.1:${server.address().port}`;
 const shotDir=process.env.SHOT_DIR || '';
 let context;
  try{
  context=await chromium.launchPersistentContext(temp,{headless:true,channel:'chromium',viewport:{width:1280,height:800},args:[`--disable-extensions-except=${root}`,`--load-extension=${root}`]});
  const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const toggle=(url)=>worker.evaluate(async(u)=>{const tab=(await chrome.tabs.query({})).find(t=>t.url===u);return chrome.tabs.sendMessage(tab.id,{type:'TOGGLE_IMAGE_META_OVERLAY'});},url);

  // 1. A page where the overlay is never opened gets no extension CSS.
  const plain=await context.newPage();
  await plain.goto(origin+'/plain');await plain.waitForTimeout(500);
  const leaked=await plain.evaluate(()=>{
   const texts=[];
   for(const sheet of [...document.styleSheets,...(document.adoptedStyleSheets||[])]){try{for(const r of sheet.cssRules)texts.push(r.cssText)}catch{}}
   return {imv:texts.filter(t=>/imv-/.test(t)).length,host:!!document.getElementById('imv-overlay-host'),hasScript:typeof globalThis.ImageMetaOverlayHost};
  });
  assert.equal(leaked.imv,0,'no imv- rules in a page that never opened the overlay');
  assert.equal(leaked.host,false);
  console.log('PASS no extension CSS injected into a page that never opens the overlay');
  await plain.close();

  // 2. Hostile page: CSS, html filter, dir=rtl, open modal dialog.
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/hostile');
  const htmlStyleBefore=await page.evaluate(()=>document.documentElement.getAttribute('style'));
  await toggle(origin+'/hostile');
  await page.locator('#imv-overlay-root .imv-item').first().waitFor();
  await page.waitForFunction(()=>(document.getElementById('imv-overlay-host')?.shadowRoot?.querySelectorAll('.imv-item').length||0)===3);
  await page.waitForFunction(()=>!document.getElementById('imv-overlay-host').shadowRoot.querySelector('#imv-overlay-root').innerText.includes('loading...'));
  await page.locator('.imv-details .imv-section-card').first().waitFor();
  await page.waitForTimeout(600); // open transition
  const s=await page.evaluate(()=>{
   const sr=document.getElementById('imv-overlay-host').shadowRoot;
   const cs=(sel)=>getComputedStyle(sr.querySelector(sel));
   const thumb=cs('.imv-thumb'),btn=cs('.imv-btn'),meta=cs('.imv-submeta'),panel=cs('.imv-panel'),glyph=cs('.imv-btn-glyph');
   const panelEl=sr.querySelector('.imv-panel').getBoundingClientRect();
   const cx=panelEl.left+panelEl.width/2,cy=panelEl.top+panelEl.height/2;
   const hit=document.elementFromPoint(cx,cy);
   const list=sr.querySelector('.imv-list').getBoundingClientRect(),details=sr.querySelector('.imv-details').getBoundingClientRect();
   return {thumbBorder:thumb.borderTopWidth,glyphBorder:glyph.borderTopWidth,btnFont:btn.fontFamily,btnBg:btn.backgroundColor,btnPadding:btn.paddingTop,
    metaFont:parseFloat(meta.fontSize),metaLine:meta.lineHeight,boxSizing:panel.boxSizing,direction:panel.direction,
    hitIsHost:hit===document.getElementById('imv-overlay-host'),innerHit:sr.elementFromPoint(cx,cy)?.closest?.('.imv-panel')?true:false,
    listLeftOfDetails:list.left<details.left,panel:[panelEl.left,panelEl.top,panelEl.width,panelEl.height],
    pageDialogOpen:document.getElementById('d').open};
  });
  console.log('Computed inside overlay:',JSON.stringify(s));
  assert.equal(s.thumbBorder,'0px','thumbnail has no page border');
  assert.equal(s.glyphBorder,'0px','icon has no page border');
  assert.ok(!/serif/.test(s.btnFont.replace(/sans-serif/g,'')),`button font is not serif (${s.btnFont})`);
  assert.notEqual(s.btnBg,'rgb(255, 255, 0)','button background is not the page yellow');
  assert.notEqual(s.btnPadding,'20px');
  const lh=s.metaLine==='normal'?s.metaFont*1.2:parseFloat(s.metaLine);
  assert.ok(lh<s.metaFont*2,`meta line-height ${s.metaLine} is not 3x font size ${s.metaFont}px`);
  assert.equal(s.boxSizing,'border-box');
  assert.equal(s.direction,'ltr','RTL page does not mirror the overlay');
  assert.ok(s.listLeftOfDetails,'list stays on the left');
  assert.ok(s.panel[2]>1000&&s.panel[3]>600&&s.panel[0]>=0&&s.panel[0]<100,`panel fills the viewport despite html filter (${s.panel})`);
  assert.ok(s.hitIsHost&&s.innerHit,'overlay is the hit-test target above the page modal dialog');
  assert.equal(s.pageDialogOpen,true);
  console.log('PASS hostile CSS, html filter, dir=rtl and page modal dialog do not affect the overlay');

  // Real pointer input reaches the overlay above the page modal.
  const second=page.locator('#imv-overlay-root .imv-item').nth(1);
  await second.click();
  await page.waitForTimeout(200);
  assert.equal(await second.evaluate(e=>e.classList.contains('imv-item-selected')),true,'click selects a row');
  // Keyboard: j navigates (focus is inside the shadow root), / focuses search, typing works.
  await page.keyboard.press('j');await page.waitForTimeout(150);
  assert.equal(await page.locator('#imv-overlay-root .imv-item').nth(2).evaluate(e=>e.classList.contains('imv-item-selected')),true,'j navigates');
  await page.keyboard.press('/');await page.keyboard.type('blue');await page.waitForTimeout(400);
  assert.equal(await page.locator('#imv-overlay-root .imv-item').count(),1,'typing in the shadow-root search box filters');
  await page.keyboard.press('Escape');await page.waitForTimeout(300);
  assert.equal(await page.locator('#imv-overlay-root .imv-item').count(),3);
  console.log('PASS pointer and keyboard input reach the overlay above the page modal');

  // Scroll lock: wheel over the overlay does not scroll the page; page styles untouched.
  await page.mouse.move(640,30);await page.mouse.wheel(0,1500);await page.waitForTimeout(300);
  const box=await page.locator('#imv-overlay-root .imv-preview-media').boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.wheel(0,1500);await page.waitForTimeout(300);
  assert.equal(await page.evaluate(()=>scrollY),0,'page behind does not scroll');
  if(shotDir){fs.mkdirSync(shotDir,{recursive:true});await page.screenshot({path:path.join(shotDir,'hostile-overlay-open.png')});}
  await toggle(origin+'/hostile');
  await page.waitForFunction(()=>!document.getElementById('imv-overlay-host'));
  assert.equal(await page.evaluate(()=>document.documentElement.getAttribute('style')),htmlStyleBefore,'html style restored exactly');
  assert.equal(await page.evaluate(()=>document.getElementById('d').open),true,'page dialog untouched');
  if(shotDir)await page.screenshot({path:path.join(shotDir,'hostile-overlay-closed.png')});
  console.log('PASS wheel does not scroll the page; close leaves page styles and the page dialog as they were');
  assert.deepEqual(errors,[]);

  // 3. Fullscreen page element: the overlay still paints above it.
  const fsPage=await context.newPage();const fsErrors=[];fsPage.on('pageerror',e=>fsErrors.push(e.message));
  await fsPage.goto(origin+'/fullscreen');
  await fsPage.click('#go');await fsPage.waitForTimeout(400);
  const isFs=await fsPage.evaluate(()=>!!document.fullscreenElement);
  await toggle(origin+'/fullscreen');
  await fsPage.locator('#imv-overlay-root .imv-item').first().waitFor();await fsPage.waitForTimeout(500);
  const fsHit=await fsPage.evaluate(()=>{const h=document.getElementById('imv-overlay-host');const r=h.shadowRoot.querySelector('.imv-panel').getBoundingClientRect();return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===h;});
  assert.ok(fsHit,'overlay above the fullscreen element');
  assert.deepEqual(fsErrors,[]);
  console.log(`PASS overlay paints above a fullscreen page element (fullscreen active: ${isFs})`);
  console.log('ALL PASS isolation; no page errors');
 }finally{if(context)await context.close();await new Promise(r=>server.close(r));fs.rmSync(temp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
