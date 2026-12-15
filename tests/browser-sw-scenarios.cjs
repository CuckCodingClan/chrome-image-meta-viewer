// Scenario code for tests/browser-sw.cjs (kept in a second file so each stays short).
module.exports=function(h){
const {FILES,log,PREFIX,formatFileSize,sleep,assert,fs,path,execFileSync,swRequests,pass,waitFor,getWorker,tabIdFor,rowsText}=h;

async function openOverlay(worker,page,pathName){
 const tabId=await tabIdFor(worker,pathName);
 assert.ok(tabId,`tab for ${pathName}`);
 await worker.evaluate((id)=>globalThis.imvClickHandlers.onActionClicked({id}),tabId);
 await page.locator('#imv-overlay-root .imv-item').first().waitFor({timeout:15000});
 return tabId;
}
async function waitRowsHydrated(page,count){
 await page.waitForFunction((n)=>{
  const rows=[...((document.getElementById('imv-overlay-host')?.shadowRoot)?.querySelectorAll('#imv-overlay-root .imv-item')||[])];
  return rows.length===n&&rows.every((r)=>!/loading/.test(r.innerText));
 },count,{timeout:30000});
}

// (a) list prefix fetch -----------------------------------------------------------------
async function scenarioA({worker,page,base}){
 await page.goto(`${base}/list`);
 await openOverlay(worker,page,'/list');
 await waitRowsHydrated(page,5);
 const rows=await rowsText(page);
 for(const [route,name] of [['r','exif-land.jpg'],['n','exif-port.jpg'],['r','noise.png'],['n','noise2.png']]){
  const f=FILES[name];
  const row=rows.find((r)=>r.src.endsWith(`/${route}/${name}`));
  assert.ok(row,`row ${route}/${name}`);
  assert.match(row.text,new RegExp(`${f.w} × ${f.h}`),`${name} dimensions: ${row.text}`);
  if(f.date)assert.ok(row.text.includes(f.date),`${name} EXIF date: ${row.text}`);
  assert.ok(row.text.includes(`Size: ${formatFileSize(f.body.length)}`),`${name} size ${formatFileSize(f.body.length)}: ${row.text}`);
 }
 // Range route: one 206 request each, only the first 64 KiB, nothing else from the worker.
 const ranged=swRequests('/r/');
 const evidence=[];
 for(const name of ['exif-land.jpg','noise.png']){
  const reqs=ranged.filter((e)=>e.path===`/r/${name}`);
  assert.equal(reqs.length,1,`one worker request for /r/${name}: ${JSON.stringify(reqs)}`);
  assert.equal(reqs[0].range,`bytes=0-${PREFIX-1}`);
  assert.equal(reqs[0].status,206);
  assert.ok(reqs[0].written<=PREFIX&&reqs[0].written<FILES[name].body.length,`/r/${name}: ${JSON.stringify(reqs[0])} size ${FILES[name].body.length}`);
  evidence.push(`/r/${name} 206 ${reqs[0].written}/${FILES[name].body.length} B`);
 }
 // No-Range route: the server must see the connection closed long before the body ends.
 const slow=swRequests('/n/');
 await waitFor(()=>slow.every((e)=>e.closedEarly||e.finished),10000,'slow responses to end');
 for(const name of ['exif-port.jpg','noise2.png']){
  const reqs=slow.filter((e)=>e.path===`/n/${name}`);
  assert.equal(reqs.length,1,`one worker request for /n/${name}: ${JSON.stringify(reqs)}`);
  const e=reqs[0];const size=FILES[name].body.length;
  assert.equal(e.status,200);
  assert.ok(e.closedEarly,`/n/${name}: connection not closed early (wrote ${e.written}/${size})`);
  assert.ok(e.written<size/4,`/n/${name}: wrote ${e.written} of ${size}`);
  evidence.push(`/n/${name} 200 cancelled after ${e.written}/${size} B (${e.closedAt-e.start} ms)`);
 }
 pass('a list prefix fetch',evidence.join('; '));
 await worker.evaluate((id)=>globalThis.imvClickHandlers.onActionClicked({id}),await tabIdFor(worker,'/list'));
 await page.locator('#imv-overlay-host').waitFor({state:'detached'});
}

// (b) ZIP export --------------------------------------------------------------------------
function readZip(buf){
 const eocd=buf.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
 assert.ok(eocd>=0,'EOCD');
 const count=buf.readUInt16LE(eocd+10),cdSize=buf.readUInt32LE(eocd+12);let p=buf.readUInt32LE(eocd+16);
 assert.equal(p+cdSize,eocd,'central directory offset+size');
 const out=[];
 for(let i=0;i<count;i++){
  assert.equal(buf.readUInt32LE(p),0x02014b50,`central header ${i}`);
  const size=buf.readUInt32LE(p+20),n=buf.readUInt16LE(p+28),x=buf.readUInt16LE(p+30),c=buf.readUInt16LE(p+32),local=buf.readUInt32LE(p+42);
  const name=buf.subarray(p+46,p+46+n).toString('utf8');
  assert.equal(buf.readUInt32LE(local),0x04034b50,`local header ${name}`);
  const start=local+30+buf.readUInt16LE(local+26)+buf.readUInt16LE(local+28);
  out.push({name,data:buf.subarray(start,start+size)});p+=46+n+x+c;
 }
 return out;
}
async function scenarioB({context,worker,page,base,downloads}){
 await page.goto(`${base}/export`);
 const page2=await context.newPage();
 await page2.goto(`${base}/export#second`);
 await openOverlay(worker,page,'/export');
 await waitRowsHydrated(page,7);
 // Second tab: same page, its own content script (and its own one-export guard).
 const tab2=(await worker.evaluate(async()=>(await chrome.tabs.query({})).find((t)=>t.url?.endsWith('#second'))?.id));
 await worker.evaluate((id)=>globalThis.imvClickHandlers.onActionClicked({id}),tab2);
 await page2.locator('#imv-overlay-root .imv-item').first().waitFor();
 await waitRowsHydrated(page2,7);
 // Probe: record every progress message and whether a receiver in the tab got it.
 await worker.evaluate(()=>{
  globalThis.__imvProgress=[];globalThis.__imvDownloads=[];
  const send=chrome.tabs.sendMessage.bind(chrome.tabs);
  chrome.tabs.sendMessage=(tabId,msg,...rest)=>{
   const p=send(tabId,msg,...rest);
   if(msg?.type==='IMV_EXPORT_PROGRESS'){
    const rec={tabId,...msg,delivered:null};globalThis.__imvProgress.push(rec);
    p.then(()=>{rec.delivered=true;},(e)=>{rec.delivered=String(e);});
   }
   return p;
  };
  chrome.downloads.onCreated.addListener((d)=>globalThis.__imvDownloads.push({id:d.id,mime:d.mime,filename:d.filename}));
 });
 const tab1=await tabIdFor(worker,'/export');
 const before=new Set(fs.readdirSync(downloads));
 const dl=page.waitForEvent('download',{timeout:60000}).catch(()=>null);
 await page.locator('#imv-overlay-root .imv-list-action-btn',{hasText:'Download All'}).click();
 await page.waitForFunction(()=>/Preparing ZIP|Exporting/.test((document.getElementById('imv-overlay-host')?.shadowRoot)?.querySelector('#imv-overlay-root .imv-status')?.textContent||''));
 await sleep(300); // the slow image keeps export 1 running for about 3 s
 await page2.locator('#imv-overlay-root .imv-list-action-btn',{hasText:'Download All'}).click();
 await page2.waitForFunction(()=>/Export already running/.test((document.getElementById('imv-overlay-host')?.shadowRoot)?.querySelector('#imv-overlay-root .imv-status')?.textContent||''),null,{timeout:5000});
 await page.waitForFunction(()=>/ZIP started|ZIP export failed/.test((document.getElementById('imv-overlay-host')?.shadowRoot)?.querySelector('#imv-overlay-root .imv-status')?.textContent||''),null,{timeout:60000});
 const status1=await page.locator('#imv-overlay-root .imv-status').textContent();
 assert.match(status1,/ZIP started: 5\/7 images \(2 failed: not an image, HTTP 404\)/,status1);
 // Find the archive: Playwright download event (page-less downloads may not raise it) or the downloads dir.
 let zipPath=null;
 const d=await Promise.race([dl,sleep(5000).then(()=>null)]);
 if(d)zipPath=await d.path();
 if(!zipPath){
  zipPath=await waitFor(()=>{const f=fs.readdirSync(downloads).filter((n)=>!before.has(n)&&!/\.crdownload$/.test(n));return f.length?path.join(downloads,f[0]):null;},20000,'zip file');
 }
 const buf=fs.readFileSync(zipPath);
 const entries=readZip(buf);
 const names=entries.map((e)=>e.name);
 let unzipList='';try{unzipList=execFileSync('unzip',['-l',zipPath],{encoding:'utf8'});}catch(e){unzipList=`unzip failed: ${e.message}`;}
 assert.ok(!/unzip failed|error/i.test(unzipList),unzipList);
 const summary=JSON.parse(entries.find((e)=>e.name==='metadata/summary.json').data.toString('utf8'));
 // Export order follows the list sort, so check names per URL rather than by position.
 assert.deepEqual(names.slice(-2),['metadata/summary.json','metadata/summary.csv']);
 assert.equal(names.length,7,names.join(', '));
 assert.equal(new Set(names.map((n)=>n.toLowerCase())).size,names.length,'unique names');
 const byUrl=Object.fromEntries(summary.items.map((r)=>[new URL(r.url).pathname,r]));
 const expect={'/z/a/photo.jpg':['photo.jpg','exif-land.jpg'],'/z/b/photo.jpg':['photo.jpg','exif-port.jpg'],'/z/pic.jpg':['pic.png','noise.png'],'/z/noext':['noext.jpg','exif-land.jpg'],'/z/slow/stream.jpg':['stream.jpg','exif-port.jpg']};
 for(const [p,[suffix,file]] of Object.entries(expect)){
  const row=byUrl[p];
  assert.match(row.fileName,new RegExp(`^\\d{3}_${suffix.replace('.','\\.')}$`),`${p} -> ${row.fileName}`);
  const entry=entries.find((e)=>e.name===row.fileName);
  assert.ok(entry,`${row.fileName} in zip`);
  assert.ok(entry.data.equals(FILES[file].body),`${row.fileName} bytes match ${file}`);
 }
 assert.ok(!names.some((n)=>/login|missing/.test(n)),'failed images are not packed');
 assert.equal(summary.exportedImages,5);assert.equal(summary.failedImages,2);
 const login=summary.items.find((r)=>r.url.endsWith('/z/login.jpg'));
 const missing=summary.items.find((r)=>r.url.endsWith('/z/missing.png'));
 assert.match(login.error,/Not an image/,JSON.stringify(login));
 assert.match(missing.error,/status 404/,JSON.stringify(missing));
 assert.equal(summary.items.find((r)=>r.url.endsWith('/a/photo.jpg')).dateTimeOriginal,'2024:05:06 07:08:09');
 // Progress: 0/7 then one per image, all to tab 1 and delivered to its content script.
 const progress=await worker.evaluate(()=>globalThis.__imvProgress);
 const mine=progress.filter((p)=>p.tabId===tab1);
 assert.equal(progress.length,mine.length,'progress only to the requesting tab');
 assert.deepEqual(mine.map((p)=>p.done),[0,1,2,3,4,5,6,7]);
 assert.ok(mine.every((p)=>p.total===7));
 const delivered=mine.filter((p)=>p.delivered===true).length;
 assert.equal(delivered,8,`delivered: ${JSON.stringify(mine.map((p)=>p.delivered))}`);
 pass('b zip export',`zip ${buf.length} B, entries [${names.join(', ')}]; login.jpg "${login.error}", missing.png "${missing.error}"; ${mine.length} progress msgs (${delivered} delivered); second tab got "Export already running"`);
 await page2.close();
 return {zipPath};
}

// (c) re-injection after an extension reload ----------------------------------------------
async function scenarioC(env){
 const {context,extId,page,base}=env;
 let worker=env.worker;
 await page.goto(`${base}/reinject`);
 // Overlay open before the reload: its DOM stays in the page while its script is orphaned.
 await openOverlay(worker,page,'/reinject');
 // Without developer mode a reloaded unpacked extension stays disabled
 // ("unsupportedDeveloperExtension"), so switch it on from chrome://extensions first.
 const ext=await context.newPage();
 await ext.goto('chrome://extensions/');
 await ext.evaluate(()=>new Promise((r)=>chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true},r)));
 await ext.close();
 await page.bringToFront();
 const oldWorker=worker;
 const reloaded=context.waitForEvent('serviceworker',{timeout:30000});
 await worker.evaluate(()=>{setTimeout(()=>chrome.runtime.reload(),50);}).catch(()=>{});
 const fresh=await reloaded;
 oldWorker.__imvDead=true;
 worker=await waitFor(async()=>{try{return await fresh.evaluate(()=>Boolean(globalThis.imvClickHandlers))?fresh:null;}catch{return null;}},20000,'new worker');
 env.worker=worker;
 // Old receiver gone: a plain sendMessage must fail before the handler re-injects.
 const tabId=await tabIdFor(worker,'/reinject');
 const plain=await worker.evaluate((id)=>chrome.tabs.sendMessage(id,{type:'IMV_PING'}).then(()=>'ok',(e)=>String(e)),tabId);
 assert.match(plain,/Receiving end does not exist|Could not establish connection/,`old content script still answers: ${plain}`);
 const countRoots=()=>page.evaluate(()=>document.querySelectorAll('#imv-overlay-host').length);
 const before=await countRoots();
 const errors=[];const onErr=(e)=>errors.push(e.message);page.on('pageerror',onErr);
 const injects=await worker.evaluate(()=>{
  globalThis.__imvInjects=0;const orig=chrome.scripting.executeScript.bind(chrome.scripting);
  chrome.scripting.executeScript=(...a)=>{if(a[0]?.files)globalThis.__imvInjects+=1;return orig(...a);};
  return 0;
 });
 await worker.evaluate((id)=>globalThis.imvClickHandlers.onActionClicked({id}),tabId);
 await page.waitForFunction(()=>[...document.querySelectorAll('#imv-overlay-host')].some((h)=>h.shadowRoot?.querySelector('.imv-item')),null,{timeout:15000});
 await sleep(500);
 const after=await countRoots();
 const injected=await worker.evaluate(()=>globalThis.__imvInjects);
 assert.equal(injected,1,`one re-injection (got ${injected})`);
 assert.equal(after,1,`overlay roots after re-injection: ${after} (before: ${before})`);
 // The fresh overlay belongs to the new script and lists the page's images.
 const keyCheck=await page.evaluate(()=>{const r=(document.getElementById('imv-overlay-host')?.shadowRoot)?.querySelector('#imv-overlay-root');return {rows:r.querySelectorAll('.imv-item').length};});
 assert.equal(keyCheck.rows,2,'fresh overlay lists both images');
 // The new script answers now: a second click toggles closed without injecting again.
 await worker.evaluate((id)=>globalThis.imvClickHandlers.onActionClicked({id}),tabId);
 await page.waitForFunction(()=>!document.querySelector('#imv-overlay-host'),null,{timeout:10000});
 assert.equal(await worker.evaluate(()=>globalThis.__imvInjects),1,'no second injection');
 await worker.evaluate((id)=>globalThis.imvClickHandlers.onActionClicked({id}),tabId);
 await page.locator('#imv-overlay-root .imv-item').first().waitFor();
 assert.equal(await countRoots(),1);
 page.off('pageerror',onErr);
 assert.deepEqual(errors,[],'page errors after re-injection');
 pass('c re-injection after reload',`roots before click ${before}, after ${after}; ${injected} injection; toggle close/open works without re-injecting`);
}

return {openOverlay,waitRowsHydrated,scenarioA,scenarioB,scenarioC};
};
