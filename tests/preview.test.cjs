const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
function fixture(){
 let workCreated=0,output,displayReads=0;const displayOptions=[],readOptions=[];
 const readCtx={drawImage(){},getImageData(){return {data:new Uint8ClampedArray([10,20,30,128])}}};
 const doc={createElement(tag){assert.equal(tag,'canvas');workCreated++;return {getContext(type,options){readOptions.push(options);return readCtx}}}};
 const displayCtx={clearRect(){},drawImage(){},getImageData(){displayReads++;throw Error('display readback')},putImageData(img){output=img.data}};
 const canvas={getContext(type,options){displayOptions.push(options);return displayCtx}};
 const context=vm.createContext({document:doc});
 const source=fs.readFileSync(path.join(__dirname,'../modules/preview-modes.js'),'utf8').replace('    createControls,','    setModeForTest: mode => selectedPreviewMode = mode,\n    createControls,');
 vm.runInContext(source,context);return {api:context.ImageMetaPreviewModes,canvas,image:{naturalWidth:1,naturalHeight:1},stats:()=>({workCreated,output,displayReads,displayOptions,readOptions})};
}
test('normal preview draws without pixel readbacks or extra analysis surfaces',()=>{
 const f=fixture();assert.equal(f.api.renderToCanvas(f.image,f.canvas),true);assert.equal(f.api.renderToCanvas(f.image,f.canvas),true);
 const s=f.stats();assert.equal(s.workCreated,0);assert.equal(s.displayReads,0);assert.ok(s.displayOptions.every(o=>o.willReadFrequently===false));
});
test('pixel preview modes reuse a separate readback-optimized surface',()=>{
 const f=fixture();f.api.setModeForTest('alpha');assert.equal(f.api.renderToCanvas(f.image,f.canvas),true);
 assert.deepEqual([...f.stats().output],[128,128,128,255]);
 f.api.setModeForTest('falseColor');assert.equal(f.api.renderToCanvas(f.image,f.canvas),true);
 f.api.setModeForTest('peaking');assert.equal(f.api.renderToCanvas(f.image,f.canvas),true);
 const s=f.stats();assert.equal(s.workCreated,1);assert.equal(s.displayReads,0);assert.ok(s.readOptions.every(o=>o.willReadFrequently===true));
});
