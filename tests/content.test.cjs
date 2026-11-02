const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
function setup(extra={}) {
  const context = vm.createContext({URL, console, setTimeout, clearTimeout,
    window:{location:{href:'https://example.test/'}},
    chrome:{runtime:{onMessage:{addListener(){}}}}, ...extra});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../modules/shared.js'),'utf8'),context);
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
test('transient metadata failure is retried rather than cached permanently',async()=>{
 let calls=0;
 const run=setup({chrome:{runtime:{onMessage:{addListener(){}},sendMessage:async()=>{
  if(++calls===1)throw Error('temporary');
  return {imageInfo:{width:90,height:60}};
 }}}});
 await run(`getListMetadataForImage('https://example.test/retry.png')`);
 assert.equal(run('imageMetaCache.size'),0);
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
