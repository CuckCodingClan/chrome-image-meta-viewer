const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
function setup(extra={}) {
  const context = vm.createContext({URL, console, setTimeout, clearTimeout,
    window:{location:{href:'https://example.test/'}},
    chrome:{runtime:{onMessage:{addListener(){}}}}, ...extra});
  context.globalThis=context;
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../modules/shared.js'),'utf8'),context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../modules/color-stats.js'),'utf8'),context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../content.js'),'utf8'),context);
  return code => vm.runInContext(code,context);
}
test('variant grouping preserves unrelated resources and identity queries',()=>{
 const run=setup();
 const key=src=>run(`getImageVariantGroupKey({img:{src:${JSON.stringify(src)}}})`);
 assert.notEqual(key('https://a.test/a/image.jpg'),key('https://a.test/b/image.jpg'));
 assert.notEqual(key('https://a.test/image.jpg'),key('https://b.test/image.jpg'));
 assert.notEqual(key('https://a.test/image?id=1'),key('https://a.test/image?id=2'));
 assert.equal(key('https://a.test/image.jpg?w=100'),key('https://a.test/image.jpg?w=500'));
 assert.notEqual(key('data:image/png;base64,AAA'),key('data:image/png;base64,BBB'));
});
test('semi-transparent pixels retain original brightness and saturation',()=>{
 const run=setup();
 const result=run('analyzePixelSourceData(new Uint8ClampedArray([255,255,255,128]),1,1)');
 assert.ok(Math.abs(result.brightness-100)<1e-10);
 assert.equal(result.redAveragePercent,100);
 assert.equal(result.contrastPercent,0);
 assert.equal(result.translucentPercent,100);
});
test('closing overlay invalidates requests before animation completes',()=>{
 const run=setup({document:{removeEventListener(){}}});
 run(`overlayRoot={classList:{remove(){},add(){}},parentNode:null}; activeMetadataRequestId=10; listRenderToken=20; closeOverlay()`);
 assert.equal(run('activeMetadataRequestId'),11);
 assert.equal(run('listRenderToken'),21);
});
test('late metadata after closing cannot render into a destroyed panel',async()=>{
 let resolve;
 const pending=new Promise(r=>resolve=r);
 const run=setup({document:{removeEventListener(){}},chrome:{runtime:{onMessage:{addListener(){}},sendMessage:()=>pending}}});
 run(`overlayRoot={classList:{remove(){},add(){}},parentNode:null}; detailsEl={childElementCount:0};`);
 const load=run(`loadAndShowMetadata({src:'https://example.test/a.png'})`);
 run('closeOverlay(); detailsEl=null');
 resolve({});
 await load;
});
test('stalled analysis images time out and release handlers',async()=>{
 let timeout, cleared=false, image;
 const run=setup({setTimeout(fn){timeout=fn;return 1},clearTimeout(){cleared=true},Image:class {constructor(){image=this} removeAttribute(){this.removed=true}}});
 const pending=run(`loadAnalysisImage('https://example.test/stall.png')`);
 timeout();
 await assert.rejects(pending,/timed out/);
 assert.equal(cleared,true);
 assert.equal(image.onload,null);
 assert.equal(image.onerror,null);
 assert.equal(image.removed,true);
});

test('content metadata hydration is deduplicated and limited to four requests',async()=>{
 let active=0,peak=0,calls=0;
 const run=setup({chrome:{runtime:{onMessage:{addListener(){}},sendMessage:async()=>{
   calls++;active++;peak=Math.max(peak,active);
   await new Promise(r=>setTimeout(r,2));active--;
   return {imageInfo:{format:'png',width:64,height:48}};
 }}}});
 const requests=run(`Promise.all(Array.from({length:20},(_,i)=>getListMetadataForImage('https://example.test/'+(i%10)+'.png')))`);
 await requests;
 assert.equal(calls,10);assert.equal(peak,4);
 assert.equal(run('imageMetaCache.size'),10);
});
test('transient metadata failure is negatively cached for a short TTL, then retried',async()=>{
 let calls=0;
 const run=setup({chrome:{runtime:{onMessage:{addListener(){}},sendMessage:async()=>{
  if(++calls===1)throw Error('temporary');
  return {imageInfo:{width:90,height:60}};
 }}}});
 await run(`getListMetadataForImage('https://example.test/retry.png')`);
 assert.equal(run('imageMetaCache.size'),0);
 await run(`getListMetadataForImage('https://example.test/retry.png')`);
 assert.equal(calls,1,'a failure is not refetched within the TTL');
 run(`{const realNow=Date.now;Date.now=()=>realNow()+LIST_META_FAILURE_TTL_MS+1000;}`);
 const meta=await run(`getListMetadataForImage('https://example.test/retry.png')`);
 assert.equal(calls,2);assert.equal(meta.width,90);
});

test('new canvas keeps previous scope pixels while the next preview decodes',()=>{
 const run=setup();
 const result=run(`(()=>{
  const previous={width:640,height:240};let copied=null;
  const next={getContext(){return {drawImage(source,x,y){copied={source,x,y}}}}};
  carryCanvasFrame(previous,next);
  return {width:next.width,height:next.height,copied:copied.source===previous};
 })()`);
 assert.equal(result.width,640);assert.equal(result.height,240);assert.equal(result.copied,true);
 assert.doesNotThrow(()=>run(`carryCanvasFrame(null,{}); carryCanvasFrame({width:1,height:1},{getContext(){throw Error('unavailable')}})`));
});

test('image analysis reuses decoded preview and caches summaries, not full image data',()=>{
 const run=setup({window:{location:{href:'https://example.test/'},requestIdleCallback(fn){fn()}},Image:class{constructor(){throw Error('duplicate decode')}}});
 run(`var computations=0;var rendered=[];var preview={complete:true,naturalWidth:3840,naturalHeight:2561};var target={isConnected:true,dataset:{}};
 computeImageAnalysisFromImage=(image)=>{if(image!==preview)throw Error('wrong source');computations++;return {brightness:42}};
 renderImageAnalysisCard=(target,analysis)=>rendered.push(analysis);
 queueImageAnalysis(target,preview,'https://example.test/a.jpg');
 queueImageAnalysis(target,preview,'https://example.test/a.jpg');`);
 assert.equal(run('computations'),1);assert.equal(run('rendered.length'),2);assert.equal(run('imageAnalysisCache.size'),1);
 run(`imageAnalysisCache.get('https://example.test/a.jpg').expires=0;queueImageAnalysis(target,preview,'https://example.test/a.jpg')`);
 assert.equal(run('computations'),2);
});
test('idle analysis does not process a detached image panel',()=>{
 let idle;
 const run=setup({window:{location:{href:'https://example.test/'},requestIdleCallback(fn){idle=fn}}});
 run(`var computations=0;var target={isConnected:true,dataset:{}};computeImageAnalysisFromImage=()=>{computations++};queueImageAnalysis(target,{complete:true,naturalWidth:200},'https://example.test/a.jpg');target.isConnected=false;`);
 idle();assert.equal(run('computations'),0);
});

test('hot detail responses deduplicate IPC and omit inline data for list requests',async()=>{
 let calls=0;
 const run=setup({chrome:{runtime:{onMessage:{addListener(){}},sendMessage:async()=>{calls++;return {fetchInfo:{ok:true},imageInfo:{width:4000},imageDataUrl:'data:image/png;base64,AAA'}}}}});
 await run(`Promise.all([requestImageMetadata({url:'https://example.test/a.jpg',includeDataUrl:true}),requestImageMetadata({url:'https://example.test/a.jpg',includeDataUrl:true})])`);
 const list=await run(`requestImageMetadata({url:'https://example.test/a.jpg'})`);
 const detail=await run(`requestImageMetadata({url:'https://example.test/a.jpg',includeDataUrl:true})`);
 assert.equal(calls,1);assert.equal(list.imageDataUrl,'');assert.ok(detail.imageDataUrl.startsWith('data:'));
 run(`detailMetadataCache.get('https://example.test/a.jpg').expires=0`);
 await run(`requestImageMetadata({url:'https://example.test/a.jpg',includeDataUrl:true})`);
 assert.equal(calls,2);
});
test('hot-detail cache evicts by bytes and never caches failed fetches',async()=>{
 let calls=0;
 const run=setup({chrome:{runtime:{onMessage:{addListener(){}},sendMessage:async(msg)=>{calls++;return msg.url.endsWith('error')?{fetchInfo:{ok:false}}:{fetchInfo:{ok:true},imageDataUrl:'x'.repeat(1000000)}}}}});
 await run(`(async()=>{for(let i=0;i<14;i++)await requestImageMetadata({url:'https://example.test/'+i,includeDataUrl:true})})()`);
 assert.ok(run('detailMetadataCacheBytes <= DETAIL_METADATA_CACHE_BYTES'));
 assert.ok(run('detailMetadataCache.size < 14'));
 assert.equal(run(`detailMetadataCache.has('https://example.test/0')`),false);
 await run(`requestImageMetadata({url:'https://example.test/error',includeDataUrl:true})`);
 assert.equal(run(`detailMetadataCache.has('https://example.test/error')`),false);
});

test('hot-detail response cache honors no-store and no-cache',async()=>{
 let calls=0;
 const run=setup({chrome:{runtime:{onMessage:{addListener(){}},sendMessage:async()=>{calls++;return {fetchInfo:{ok:true},headers:{'cache-control':'private, no-store'},imageDataUrl:'data:image/png;base64,AAA'}}}}});
 await run(`requestImageMetadata({url:'https://example.test/private.jpg',includeDataUrl:true})`);
 await run(`requestImageMetadata({url:'https://example.test/private.jpg',includeDataUrl:true})`);
 assert.equal(calls,2);assert.equal(run('detailMetadataCache.size'),0);
});

test('aspect ratio is formatted landscape-first with common ratios, gcd terms or decimals',()=>{
 const run=setup();
 const fmt=(w,h)=>run(`formatAspectRatio(${w},${h})`);
 assert.equal(fmt(2400,600),'4:1');
 assert.equal(fmt(600,2400),'1:4');
 assert.equal(fmt(3000,2000),'3:2');
 assert.equal(fmt(2000,3000),'2:3');
 assert.equal(fmt(1920,1080),'16:9');
 assert.equal(fmt(1080,1920),'9:16');
 assert.equal(fmt(1366,768),'16:9');
 assert.equal(fmt(1920,1200),'16:10');
 assert.equal(fmt(2520,1080),'21:9');
 assert.equal(fmt(2560,1080),'2.37:1'); // 64:27 is 1.6% off 21:9
 assert.equal(fmt(1280,1024),'5:4');
 assert.equal(fmt(1024,768),'4:3');
 assert.equal(fmt(500,500),'1:1');
 assert.equal(fmt(1001,1000),'1:1');
 assert.equal(fmt(1000,500),'2:1');
 assert.equal(fmt(900,300),'3:1');
 assert.equal(fmt(700,500),'7:5');
 assert.equal(fmt(500,700),'5:7');
 assert.equal(fmt(1000,523),'1.91:1');
 assert.equal(fmt(523,1000),'1:1.91');
 assert.equal(fmt(1900,1000),'19:10');
 assert.equal(fmt(1901,1000),'1.9:1');
 assert.equal(fmt(0,100),'');
 assert.equal(fmt(100,''),'');
});

test('list card hides the date line when metadata has no date',()=>{
 const makeEl=()=>({style:{},dataset:{},children:[],classList:{add(){},remove(){},toggle(){}},
  appendChild(c){this.children.push(c);return c},addEventListener(){},setAttribute(){}});
 const run=setup({document:{createElement:makeEl}});
 run(`globalThis.__row=createImageRow({src:'https://example.test/a.jpg'},false,{width:3000,height:2000,fileSize:1000})`);
 const dateEl=run('__row.children[1].children[2]');
 assert.equal(dateEl.style.display,'none');
 assert.equal(dateEl.textContent,'');
 run(`__row.__imvAssignListMeta({width:3000,height:2000,date:'2024-05-01'})`);
 assert.equal(dateEl.style.display,'');
 assert.equal(dateEl.textContent,'2024-05-01');
 assert.equal(run('__row.children[1].children[1].textContent'),'3000 x 2000 (3:2)');
});

test('extension-less, blob and failed rows stay listed unless proven non-image (R2)',()=>{
 const run=setup();
 const keep=(src,listMeta)=>run(`(()=>{const listMeta=${JSON.stringify(listMeta)};return shouldKeepListItem({img:{src:${JSON.stringify(src)},sourceKind:'img'},listMeta,normalizedType:normalizeListType(listMeta.fileType,${JSON.stringify(src)})})})()`);
 const empty={date:'',copyright:'',fileType:'',width:0,height:0,fileSize:0};
 for(const src of ['https://site.test/_next/image?url=%2Fhero.jpg&w=1920&q=75','https://images.unsplash.com/photo-1500530855697?ixlib=rb-4.0.3&w=1080','https://i.pravatar.cc/300','blob:https://site.test/6f1c2d7e-0000-4000-8000-000000000000'])
  assert.equal(keep(src,empty),true,src);
 // Image magic detected despite a wrong content type: kept.
 assert.equal(keep('https://i.pravatar.cc/300',{...empty,fileType:'png'}),true);
 assert.equal(keep('https://i.pravatar.cc/300',{...empty,fileType:'image/jpeg'}),true);
 // Proven non-image: content type not image and no parsed format.
 assert.equal(keep('https://site.test/page',{...empty,fileType:'text/html'}),false);
 // Image-like URL with a misleading content type stays.
 assert.equal(keep('https://site.test/a.jpg',{...empty,fileType:'application/octet-stream'}),true);
});
