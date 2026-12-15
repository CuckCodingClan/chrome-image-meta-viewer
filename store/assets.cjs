// Render Chrome Web Store assets from the real extension on a local demo page.
// Output: dist/store-assets/ — 5 screenshots 1280x800, small promo 440x280, marquee 1400x560.
// Usage: node store/assets.cjs   (PLAYWRIGHT_PACKAGE may point at a Playwright package.json)
const {createRequire}=require('node:module');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),http=require('node:http');
const {chromium}=createRequire(process.env.PLAYWRIGHT_PACKAGE||path.join(process.cwd(),'package.json'))('playwright');
const root=path.resolve(__dirname,'..');const demo=path.join(__dirname,'demo');const out=path.join(root,'dist','store-assets');
fs.mkdirSync(out,{recursive:true});
const TYPES={'.jpg':'image/jpeg','.webp':'image/webp','.png':'image/png'};
const files=fs.readdirSync(demo).filter(f=>TYPES[path.extname(f)]);
const page=`<!doctype html><html><head><title>Field notes — Alps</title><style>
html{overflow:hidden}body{margin:0;font:16px/1.5 Georgia,serif;background:#f4f1ea;color:#222;height:100vh;overflow:hidden}header{padding:28px 48px;background:#fff;border-bottom:1px solid #ddd}
h1{margin:0;font-size:28px}main{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;padding:32px 48px;max-height:calc(100vh - 220px);overflow:hidden}
main img{width:100%;height:180px;object-fit:cover;border-radius:6px}.hero{grid-column:span 2;height:376px!important}</style></head>
<body><header><h1>Field notes</h1><div>Mountains, cities and light — a photo journal</div></header><main>
<img class="hero" src="/img/alpine-dusk.jpg" alt="Alpine dusk"><img src="/img/forest-ridge.jpg" alt="Forest ridge"><img src="/img/city-night.jpg" alt="Graz after sunset">
<img src="/img/desert-light.jpg" alt="Canyon light"><img src="/img/web-1.webp"><img src="/img/web-2.webp"><img src="/img/web-3.webp"><img src="/img/logo.png" style="object-fit:contain;background:#fff"></main></body></html>`;
(async()=>{
 const server=http.createServer((req,res)=>{const m=req.url.match(/^\/img\/([\w.-]+)/);
  if(m&&files.includes(m[1])){res.setHeader('Content-Type',TYPES[path.extname(m[1])]);res.setHeader('Last-Modified','Tue, 01 Dec 2026 09:00:00 GMT');res.end(fs.readFileSync(path.join(demo,m[1])));return;}
  res.setHeader('Content-Type','text/html');res.end(page);});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://photos.example.com';
 const profile=fs.mkdtempSync(path.join(process.env.TMPDIR||os.tmpdir(),'imv-store-'));
 const ctx=await chromium.launchPersistentContext(profile,{headless:true,channel:'chromium',viewport:{width:1280,height:800},deviceScaleFactor:1,ignoreDefaultArgs:['--hide-scrollbars'],args:[`--host-resolver-rules=MAP photos.example.com 127.0.0.1:${server.address().port}`,`--disable-extensions-except=${root}`,`--load-extension=${root}`]});
 try{
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  const p=await ctx.newPage();await p.goto(origin+'/');await p.waitForTimeout(800);
  await worker.evaluate(async()=>{const t=(await chrome.tabs.query({})).find(t=>t.url?.startsWith('http://photos.example.com'));await chrome.tabs.sendMessage(t.id,{type:'TOGGLE_IMAGE_META_OVERLAY'})});
  const item=n=>p.locator('.imv-item',{hasText:n}).first();
  await item('alpine-dusk').waitFor();await p.waitForTimeout(1500);
  await item('alpine-dusk').click();await p.waitForTimeout(2500);
  await p.screenshot({path:path.join(out,'screenshot-1-overview.png')});
  await p.evaluate(()=>{const sr=document.getElementById('imv-overlay-host').shadowRoot;const st=document.createElement('style');st.id='imv-store-shot';st.textContent='.imv-preview-side{scrollbar-width:none!important;overflow:hidden!important}';sr.appendChild(st);});
  const scopeBox=await p.evaluate(()=>{const r=document.getElementById('imv-overlay-host').shadowRoot.querySelector('.imv-scope-card').getBoundingClientRect();return {x:r.left-8,y:r.top-8,width:r.width+16,height:r.height+16};});
  await p.screenshot({path:path.join(out,'.scope.png'),clip:scopeBox});
  const panelBox=await p.evaluate(()=>{const sr=document.getElementById('imv-overlay-host').shadowRoot;
   const scope=sr.querySelector('.imv-scope-card');const sum=sr.querySelector('.imv-photo-summary');
   const a=scope.getBoundingClientRect(),b=sum.getBoundingClientRect();
   return {x:Math.min(a.left,b.left)-10,y:a.top-10,width:Math.max(a.right,b.right)-Math.min(a.left,b.left)+20,height:b.bottom-a.top+20};});
  await p.screenshot({path:path.join(out,'.panel.png'),clip:panelBox});
  await p.evaluate(()=>document.getElementById('imv-overlay-host').shadowRoot.getElementById('imv-store-shot').remove());
  const side=p.locator('.imv-preview-side');
  await side.evaluate(el=>{const c=[...el.querySelectorAll('.imv-section-title')].find(h=>/Location/.test(h.textContent));if(c)el.scrollTop=c.closest('.imv-section-card').offsetTop-el.offsetTop-8});
  await p.waitForTimeout(400);await p.screenshot({path:path.join(out,'screenshot-2-details.png')});
  await side.evaluate(el=>{el.scrollTop=0});
  await p.locator('.imv-scope-btn[data-scope="waveform"]').click();await p.waitForTimeout(400);
  await item('city-night').click();await p.waitForTimeout(2500);
  await p.locator('.imv-preview-mode-btn',{hasText:/False/i}).first().click();await p.waitForTimeout(1500);
  await p.screenshot({path:path.join(out,'screenshot-3-scopes.png')});
  await p.locator('.imv-preview-mode-btn',{hasText:/Normal/i}).first().click();
  await p.locator('.imv-scope-btn[data-scope="histogram"]').click();await p.waitForTimeout(300);
  const search=p.locator('.imv-list-search-input');await search.fill('iso>1000');await p.waitForTimeout(800);
  await search.fill('focal:20..140 f<=8');await p.waitForTimeout(900);
  await p.screenshot({path:path.join(out,'screenshot-4-search.png')});
  await search.fill('');await p.waitForTimeout(500);
  await item('alpine-dusk').click();await p.waitForTimeout(1500);
  await p.locator('.imv-preview-mode-btn',{hasText:/Clip/i}).first().click();await p.waitForTimeout(1500);
  await p.screenshot({path:path.join(out,'screenshot-5-clipping.png')});
  // Promo tiles: icon + name on a dark panel, with a real crop of the viewer.
  const icon='data:image/png;base64,'+fs.readFileSync(path.join(root,'icons','icon128.png')).toString('base64');
  const panelShot='data:image/png;base64,'+fs.readFileSync(path.join(out,'.panel.png')).toString('base64');
  const scopeShot='data:image/png;base64,'+fs.readFileSync(path.join(out,'.scope.png')).toString('base64');
  const promo=async(w,h,file,big)=>{const q=await ctx.newPage();await q.setViewportSize({width:w,height:h});
   await q.setContent(`<html><body style="margin:0;width:${w}px;height:${h}px;overflow:hidden;background:linear-gradient(135deg,#1c2026,#2e343b);font-family:system-ui,sans-serif;color:#f5f7fa;position:relative">
    <div style="position:absolute;left:${big?72:24}px;top:${big?150:34}px;width:${big?560:200}px">
     <img src="${icon}" style="width:${big?96:64}px;height:${big?96:64}px;display:block;margin:0 0 ${big?24:14}px -${big?12:8}px">
     <div style="font-size:${big?50:24}px;font-weight:700;line-height:1.1">${big?'Image Metadata Viewer':'Image<br>Metadata<br>Viewer'}</div>
     <div style="font-size:${big?24:13}px;color:#ffc93c;margin-top:${big?14:8}px;font-weight:600">EXIF · Histogram · Scopes</div>
     ${big?'<div style="font-size:20px;color:#b9c0c8;margin-top:18px;line-height:1.4">Every image on the page — camera, lens, exposure,<br>GPS, colour profile and real pixel scopes.</div>':''}
    </div>
    <div style="position:absolute;right:${big?72:16}px;top:${big?'50%':'60%'};transform:translateY(-50%);padding:${big?14:6}px;background:#16191d;border:1px solid #3c444d;border-radius:${big?14:8}px;box-shadow:0 20px 60px rgba(0,0,0,.55)"><img src="${big?panelShot:scopeShot}" style="display:block;${big?'height:440px':'width:176px'};border-radius:${big?8:5}px"></div>
   </body></html>`);
   await q.evaluate(()=>Promise.all([...document.images].map(i=>i.decode())));await q.screenshot({path:path.join(out,file)});await q.close();};
  await promo(440,280,'promo-small-440x280.png',false);
  await promo(1400,560,'promo-marquee-1400x560.png',true);
  for(const f of ['.panel.png','.scope.png'])fs.rmSync(path.join(out,f),{force:true});
  console.log('assets in',path.relative(root,out),fs.readdirSync(out).join(', '));
 }finally{await ctx.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
