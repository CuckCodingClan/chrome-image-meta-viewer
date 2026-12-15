const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../modules/prefs.js');
const P=globalThis.ImageMetaPrefs;
function fakeStorage(initial={}){
 const data={...initial};const sets=[];
 return {data,sets,async get(key){return key in data?{[key]:data[key]}:{}},async set(items){sets.push(items);Object.assign(data,items)}};
}
test('normalize fills defaults for missing or garbage input',()=>{
 for(const raw of [undefined,null,42,'x',[],{}]){
  const p=P.normalize(raw);
  assert.equal(p.listSortKey,'fileName');assert.equal(p.listSearchMode,'metadata');assert.equal(p.listSearchQuery,'');
  assert.deepEqual(p.listTypeFilters,P.FILTER_TYPES);assert.equal(p.showImageVariants,false);
  assert.equal(p.scopeType,'histogram');assert.equal(p.previewMode,'normal');assert.equal(p.listWidth,340);
 }
});
test('normalize keeps valid values',()=>{
 const raw={listSortKey:'hue',listSearchMode:'path',listSearchQuery:'  canon ',listTypeFilters:['png','jpeg'],showImageVariants:true,scopeType:'vectorscope',previewMode:'peaking',listWidth:400};
 const p=P.normalize(raw);
 assert.deepEqual(p,{...raw,listSortDirection:'default',listSearchQuery:'canon',listTypeFilters:['jpeg','png']});
});
test('normalize drops unknown sort keys, modes, scopes and filters',()=>{
 const p=P.normalize({listSortKey:'bogus',listSearchMode:'regex',scopeType:'parade',previewMode:'zebra',showImageVariants:'yes',listSearchQuery:7,listTypeFilters:['png','raw',3]});
 assert.equal(p.listSortKey,'fileName');assert.equal(p.listSearchMode,'metadata');assert.equal(p.scopeType,'histogram');
 assert.equal(p.previewMode,'normal');assert.equal(p.showImageVariants,false);assert.equal(p.listSearchQuery,'');
 assert.deepEqual(p.listTypeFilters,['png']);
 assert.deepEqual(P.normalize({listTypeFilters:['raw']}).listTypeFilters,P.FILTER_TYPES);
 assert.deepEqual(P.normalize({listTypeFilters:[]}).listTypeFilters,P.FILTER_TYPES);
 assert.deepEqual(P.normalize({listTypeFilters:'png'}).listTypeFilters,P.FILTER_TYPES);
});
test('list width is clamped to 220..640 and rounded',()=>{
 assert.equal(P.normalize({listWidth:10}).listWidth,220);
 assert.equal(P.normalize({listWidth:9999}).listWidth,640);
 assert.equal(P.normalize({listWidth:'300.6'}).listWidth,301);
 assert.equal(P.normalize({listWidth:'abc'}).listWidth,340);
 assert.equal(P.normalize({listWidth:null}).listWidth,340);
 assert.equal(P.normalize({listWidth:Infinity}).listWidth,340);
});
test('normalize does not share the defaults filter array',()=>{
 const p=P.normalize({});p.listTypeFilters.push('x');
 assert.deepEqual(P.DEFAULTS.listTypeFilters,P.FILTER_TYPES);
});
test('load reads and normalizes imvPrefs, falls back on missing or failing storage',async()=>{
 const s=fakeStorage({imvPrefs:{listSortKey:'date',listWidth:5000}});
 const p=await P.load(s);assert.equal(p.listSortKey,'date');assert.equal(p.listWidth,640);
 assert.deepEqual(await P.load(fakeStorage()),P.normalize({}));
 assert.deepEqual(await P.load(null),P.normalize({}));
 assert.deepEqual(await P.load({get:async()=>{throw Error('quota')}}),P.normalize({}));
});
test('save writes normalized prefs under one key',async()=>{
 const s=fakeStorage();
 assert.equal(await P.save(s,{listSortKey:'nope',listWidth:100}),true);
 assert.deepEqual(Object.keys(s.data),['imvPrefs']);
 assert.equal(s.data.imvPrefs.listSortKey,'fileName');assert.equal(s.data.imvPrefs.listWidth,220);
 assert.equal(await P.save({set:async()=>{throw Error('x')}},{}),false);
 assert.equal(await P.save(null,{}),false);
});
test('debounced saver coalesces changes and reads lazy state when the timer fires',async()=>{
 const s=fakeStorage();const timers=[];
 const saver=P.createDebouncedSaver(s,{delay:300,setTimer:(fn,ms)=>{timers.push({fn,ms,live:true});return timers.length-1},clearTimer:id=>{timers[id].live=false}});
 let state={listSortKey:'fileSize'};
 saver.schedule(()=>state);saver.schedule(()=>state);
 state={listSortKey:'longEdge'};
 assert.equal(timers.filter(t=>t.live).length,1);assert.equal(timers[1].ms,300);
 await timers[1].fn();
 assert.equal(s.sets.length,1);assert.equal(s.data.imvPrefs.listSortKey,'longEdge');
 saver.schedule(()=>state);await saver.flush();
 assert.equal(s.sets.length,1,'unchanged prefs are not written again');
 saver.markSaved({listSortKey:'hue'});saver.schedule({listSortKey:'hue'});await saver.flush();
 assert.equal(s.sets.length,1,'marked-as-loaded prefs are not written back');
 saver.schedule({listSortKey:'date'});saver.cancel();assert.equal(await saver.flush(),false);
 assert.equal(s.sets.length,1);
});
test('nextTypeFilters keeps choices for types the current page lacks',()=>{
 const all=P.FILTER_TYPES;
 // all available active -> everything
 assert.deepEqual(P.nextTypeFilters(['png'],['png','jpeg'],['png','jpeg']),all);
 // exclusive click -> just that type
 assert.deepEqual(P.nextTypeFilters(all,['png'],['png','jpeg'],true),['png']);
 // exclusive click on the only available type stays exclusive
 assert.deepEqual(P.nextTypeFilters(all,['png'],['png'],true),['png']);
 // toggle keeps unavailable types from the previous choice
 assert.deepEqual(P.nextTypeFilters(['png','webp','gif'],['jpeg'],['png','jpeg','svg']),['jpeg','webp','gif']);
 // missing previous choice behaves as all types
 assert.deepEqual(P.nextTypeFilters(null,['jpeg'],['png','jpeg']),all.filter(t=>t!=='png'));
});

test('content.js applies loaded prefs to list state and module selections',()=>{
 const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
 const calls={};
 const context=vm.createContext({URL,console,setTimeout,clearTimeout,window:{location:{href:'https://example.test/'}},
  chrome:{runtime:{onMessage:{addListener(){}}}},
  ImageMetaScopes:{setScopeType:t=>calls.scope=t,getScopeType:()=>calls.scope},
  ImageMetaPreviewModes:{setMode:m=>calls.mode=m,getMode:()=>calls.mode}});
 for(const f of ['modules/shared.js','modules/prefs.js','content.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..',f),'utf8'),context);
 const run=c=>vm.runInContext(c,context);
 run(`applyPrefsToState(ImageMetaPrefs.normalize({listSortKey:'date',listSearchMode:'path',listSearchQuery:'Canon',listTypeFilters:['png'],showImageVariants:true,scopeType:'waveform',previewMode:'alpha',listWidth:500}))`);
 assert.equal(run('listSortKey'),'date');assert.equal(run('listSearchMode'),'path');assert.equal(run('listSearchQuery'),'canon');
 assert.deepEqual([...run('Array.from(listTypeFilters)')],['png']);assert.equal(run('showImageVariants'),true);assert.equal(run('listColumnWidth'),500);
 assert.equal(calls.scope,'waveform');assert.equal(calls.mode,'alpha');
 const saved=run('ImageMetaPrefs.normalize(collectPrefs())');
 assert.equal(saved.scopeType,'waveform');assert.equal(saved.previewMode,'alpha');assert.equal(saved.listWidth,500);assert.deepEqual([...saved.listTypeFilters],['png']);
});

test('late prefs keep fields the user changed before they arrived (R17)',()=>{
 const before={listSortKey:'fileName',listSearchQuery:'',listTypeFilters:null,listWidth:340};
 const current={listSortKey:'fileName',listSearchQuery:'abc',listTypeFilters:null,listWidth:340};
 assert.deepEqual(P.changedFields(before,current),['listSearchQuery']);
 const merged=P.mergeLatePrefs({listSortKey:'hue',listSearchQuery:'stored',listWidth:500},current,['listSearchQuery']);
 assert.equal(merged.listSortKey,'hue');assert.equal(merged.listSearchQuery,'abc');assert.equal(merged.listWidth,500);
});

test('clipping preview mode survives normalize (saved Clipping mode is restored)', () => {
 assert.equal(P.normalize({previewMode:'clipping'}).previewMode,'clipping');
 require('../modules/preview-modes.js');
 assert.deepEqual([...P.PREVIEW_MODES],[...globalThis.ImageMetaPreviewModes.PREVIEW_MODES],'prefs accepts every preview mode');
});
