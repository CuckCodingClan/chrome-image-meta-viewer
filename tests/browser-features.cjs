// Real Chromium click-through of prefs, fielded search, multi-select and shortcuts.
const {createRequire}=require('node:module');
const requirePw=createRequire(process.env.PLAYWRIGHT_PACKAGE || require('node:path').join(process.cwd(),'package.json'));
const {chromium}=requirePw('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const svg=(w,h,c)=>`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${c}"/></svg>`;
const IMAGES={'/a/small.svg':svg(64,48,'red'),'/b/wide.svg':svg(2400,600,'green'),'/c/big.svg':svg(3000,2000,'blue'),'/d/mid.svg':svg(800,600,'orange')};
(async()=>{
 const root=path.resolve(__dirname,'..');
 const temp=fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(),'imv-features-'));
 const server=http.createServer((req,res)=>{
  const body=IMAGES[req.url.split('?')[0]];
  if(body){res.setHeader('Content-Type','image/svg+xml');res.end(body);return;}
  res.setHeader('Content-Type','text/html');
  res.end('<html><body>'+Object.keys(IMAGES).map(u=>`<img src="${u}">`).join('')+'</body></html>');
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin=`http://127.0.0.1:${server.address().port}`;
 let context;
 const results=[];
 const ok=(name)=>{results.push(name);console.log('PASS',name);};
 try{
  context=await chromium.launchPersistentContext(temp,{headless:true,channel:'chromium',permissions:['clipboard-read','clipboard-write'],args:[`--disable-extensions-except=${root}`,`--load-extension=${root}`]});
  await context.grantPermissions(['clipboard-read','clipboard-write'],{origin});
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const toggle=()=>worker.evaluate(async()=>{const tab=(await chrome.tabs.query({})).find(t=>t.url?.startsWith('http://127.0.0.1:'));return chrome.tabs.sendMessage(tab.id,{type:'TOGGLE_IMAGE_META_OVERLAY'});});
  const rows=()=>page.locator('#imv-overlay-root .imv-item');
  const names=()=>page.$$eval('#imv-overlay-root .imv-item .imv-url',els=>els.map(e=>e.textContent));
  const openFresh=async()=>{await toggle();await rows().first().waitFor();await page.waitForFunction(()=>(document.getElementById('imv-overlay-host')?.shadowRoot||document).querySelectorAll('#imv-overlay-root .imv-item').length===4);await page.waitForFunction(()=>!(document.getElementById('imv-overlay-host')?.shadowRoot||document).querySelector('#imv-overlay-root').innerText.includes('loading...'));};
  await page.goto(origin+'/');
  await openFresh();

  // Fielded search
  const search=page.locator('.imv-list-search-input');
  await search.fill('w>2000');await page.waitForTimeout(300);
  assert.deepEqual((await names()).sort(),['big.svg','wide.svg']);
  await search.fill('w>2000 -h>1000');await page.waitForTimeout(300);
  assert.deepEqual(await names(),['wide.svg']);
  await search.fill('mp:1..10');await page.waitForTimeout(300);
  assert.deepEqual((await names()).sort(),['big.svg','wide.svg']);
  await search.fill('');await page.waitForTimeout(300);
  assert.equal(await rows().count(),4);ok('fielded search w>, negation, mp range');

  // Multi-select + bulk copy
  await rows().nth(0).click();
  await rows().nth(2).click({modifiers:['Shift']});
  assert.equal(await page.locator('.imv-item-multi').count(),3);
  const bar=page.locator('.imv-selection-bar');
  assert.ok(await bar.isVisible());
  assert.match(await bar.innerText(),/3 selected/);
  await bar.getByText('Copy URLs').click();await page.waitForTimeout(200);
  const clip=await page.evaluate(()=>navigator.clipboard.readText());
  assert.equal(clip.split('\n').length,3);assert.ok(clip.startsWith(origin));
  await rows().nth(3).click({modifiers:['Control']});
  assert.equal(await page.locator('.imv-item-multi').count(),4);
  await bar.getByText('Clear').click();
  assert.equal(await page.locator('.imv-item-multi').count(),0);
  assert.ok(!(await bar.isVisible()));ok('shift range, ctrl toggle, selection bar copy URLs, clear');

  // Click-to-copy a details value
  await rows().nth(0).click();
  const kv=page.locator('.imv-kv-copyable').first();await kv.waitFor();
  await kv.click();await page.waitForTimeout(200);
  const copied=await page.evaluate(()=>navigator.clipboard.readText());
  assert.ok(copied.length>0);ok(`details value click-to-copy ("${copied.slice(0,30)}")`);

  // Shortcuts: arrows, help, search focus, Escape in search
  await page.locator('.imv-details').click({position:{x:5,y:5}}).catch(()=>{});
  await page.keyboard.press('Home');await page.waitForTimeout(150);
  const first=await page.$eval('.imv-item-selected .imv-url',e=>e.textContent);
  await page.keyboard.press('ArrowDown');await page.waitForTimeout(150);
  const second=await page.$eval('.imv-item-selected .imv-url',e=>e.textContent);
  assert.notEqual(first,second);
  await page.keyboard.press('End');await page.waitForTimeout(150);
  assert.equal(await page.$eval('.imv-item-selected .imv-url',e=>e.textContent),(await names())[3]);
  await page.keyboard.press('?');
  await page.locator('.imv-shortcut-help').waitFor();
  assert.ok((await page.locator('.imv-shortcut-help tr').count())>10);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.imv-shortcut-help').count(),0);
  assert.equal(await page.locator('#imv-overlay-root').count(),1,'Escape closes help before overlay');
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(()=>(document.activeElement?.shadowRoot?.activeElement||document.activeElement)?.className),'imv-list-search-input');
  await page.keyboard.type('wide');await page.waitForTimeout(200);
  assert.equal(await rows().count(),1);
  await page.keyboard.press('Escape');await page.waitForTimeout(200);
  assert.equal(await rows().count(),4,'Escape clears search');
  assert.equal(await page.locator('#imv-overlay-root').count(),1);
  ok('Home/ArrowDown/End navigation, ? help, Escape order, / focus search');

  // Preferences: sort, search, list width persist across reload
  await page.locator('.imv-list-sort-select').selectOption('longEdge');
  await search.fill('svg');
  const handle=page.locator('.imv-list-resizer');const box=await handle.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
  await page.mouse.move(box.x+box.width/2+120,box.y+box.height/2,{steps:5});await page.mouse.up();
  const width=await page.$eval('.imv-list',e=>e.offsetWidth);
  assert.ok(width>420,`list widened (${width})`);
  await page.waitForTimeout(500);
  await toggle();
  await page.locator('#imv-overlay-root').waitFor({state:'detached'});
  const storedBeforeReload=await worker.evaluate(()=>chrome.storage.local.get('imvPrefs'));
  await page.reload();await page.waitForTimeout(300);
  await openFresh().catch(()=>{});
  await rows().first().waitFor();
  assert.equal(await page.$eval('.imv-list-sort-select',e=>e.value),'longEdge');
  const storedPrefs=await worker.evaluate(()=>chrome.storage.local.get('imvPrefs'));
  assert.equal(await search.inputValue(),'svg',`stored before reload: ${JSON.stringify(storedBeforeReload?.imvPrefs?.listSearchQuery)}, after: ${JSON.stringify(storedPrefs)}`);
  const width2=await page.$eval('.imv-list',e=>e.offsetWidth);
  assert.ok(Math.abs(width2-width)<=2,`width restored ${width2} vs ${width}`);
  ok(`prefs restored after reload (sort, search, list width ${width2}px)`);
  if(process.env.SCREENSHOT_PATH) await page.screenshot({path:process.env.SCREENSHOT_PATH});
  assert.deepEqual(errors,[]);
  console.log(`ALL PASS (${results.length})`);
 }finally{if(context)await context.close();await new Promise(r=>server.close(r));fs.rmSync(temp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
