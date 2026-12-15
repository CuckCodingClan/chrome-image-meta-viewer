// Real Chromium integration smoke; loads the unpacked MV3 extension.
const {createRequire}=require('node:module');
const requirePw=createRequire(process.env.PLAYWRIGHT_PACKAGE || require('node:path').join(process.cwd(),'package.json'));
const {chromium}=requirePw('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
(async()=>{
 const root=path.resolve(__dirname,'..');
 const temp=fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(),'imv-smoke-'));
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><rect width="64" height="48" fill="red"/></svg>';
 const server=http.createServer((req,res)=>{
  if(req.url.includes('.svg')) {res.setHeader('Content-Type','image/svg+xml');res.end(svg);return;}
  res.setHeader('Content-Type','text/html');res.end('<html><body><img src="/one/image.svg"><img src="/two/image.svg"><img data-flickity-lazyload="/lazy.svg"></body></html>');
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 let context;
 try {
 context=await chromium.launchPersistentContext(temp,{headless:true,channel:'chromium',args:[`--disable-extensions-except=${root}`,`--load-extension=${root}`]});
 const errors=[];
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
 await page.goto(`http://127.0.0.1:${server.address().port}/`);
 // Trigger via the actual extension worker, not an injected content-script mock.
 const open=()=>worker.evaluate(async()=>{
  const tabs=await chrome.tabs.query({});const tab=tabs.find(t=>t.url?.startsWith('http://127.0.0.1:'));
  return chrome.tabs.sendMessage(tab.id,{type:'TOGGLE_IMAGE_META_OVERLAY'});
 });
 await open();
 await page.locator('#imv-overlay-root .imv-item').first().waitFor();
 await page.waitForFunction(()=>(document.getElementById('imv-overlay-host')?.shadowRoot||document).querySelectorAll('#imv-overlay-root .imv-item').length===3);
 await page.waitForFunction(()=>(document.getElementById('imv-overlay-host')?.shadowRoot||document).querySelector('.imv-details .imv-section-card'));
 console.log('Metadata preview:',(await page.locator('.imv-details').innerText()).slice(0,350));
 await page.evaluate(()=>{window.__imvFirstRow=(document.getElementById('imv-overlay-host')?.shadowRoot||document).querySelector('.imv-item')});
 await page.locator('.imv-list-sort-select').selectOption('longEdge');
 await page.waitForTimeout(100);
 assert.equal(await page.evaluate(()=>window.__imvFirstRow.isConnected),true,'Sort must reuse the existing thumbnail rows');
 await open();
 await page.locator('#imv-overlay-root').waitFor({state:'detached'});
 await open();
 await page.locator('#imv-overlay-root .imv-item').first().waitFor();
 assert.deepEqual(errors,[]);
 console.log('PASS: unpacked MV3 worker, scan (3 independent images including lazy carousel), metadata, close/reopen; no page errors');
 } finally {if(context) await context.close();await new Promise(r=>server.close(r));fs.rmSync(temp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
