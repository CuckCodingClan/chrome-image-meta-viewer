const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../modules/shared.js');
const {createBoundedCache,createTaskQueue}=globalThis.ImageMetaShared;
const tick=()=>new Promise(r=>setImmediate(r));
test('cache evicts least recently used entries and remains bounded',()=>{
 const cache=createBoundedCache(2);
 cache.set('a',1).set('b',2);
 assert.equal(cache.get('a'),1);
 cache.set('c',3);
 assert.equal(cache.has('b'),false);
 cache.set('a',4);
 assert.equal(cache.size,2);
 assert.equal(cache.get('a'),4);
 for(let i=0;i<1000;i++)cache.set(i,i);
 assert.equal(cache.size,2);
});
test('queue caps concurrency and prioritizes selected image',async()=>{
 const queue=createTaskQueue(2), release=[], starts=[];
 let active=0, peak=0;
 const task=id=>()=>new Promise(r=>{starts.push(id);active++;peak=Math.max(active,peak);release.push(()=>{active--;r(id)})});
 const tasks=[queue.run(task(1)),queue.run(task(2)),queue.run(task(3)),queue.run(task(4),true)];
 await tick();assert.deepEqual(starts,[1,2]);
 release.shift()();await tick();assert.deepEqual(starts,[1,2,4]);
 release.shift()();await tick();assert.deepEqual(starts,[1,2,4,3]);
 while(release.length)release.shift()();
 assert.deepEqual(await Promise.all(tasks),[1,2,3,4]);assert.equal(peak,2);
});
test('queued cancellation settles waiters without starting them',async()=>{
 const queue=createTaskQueue(1);let release,started=false;
 const active=queue.run(()=>new Promise(r=>release=r));
 const pending=queue.run(()=>{started=true});
 const rejected=assert.rejects(pending,{name:'AbortError'});
 await tick();queue.clear();await rejected;
 release();await active;await tick();assert.equal(started,false);
 assert.equal(await queue.run(()=>42),42);
});
test('synchronous exceptions and rejected tasks do not strand queue',async()=>{
 const queue=createTaskQueue(1);
 await assert.rejects(queue.run(()=>{throw Error('broken')}),/broken/);
 await assert.rejects(queue.run(()=>Promise.reject(Error('also broken'))),/also broken/);
 assert.equal(await queue.run(()=>7),7);
});
test('bounded cache can be resized to the scan and expiring set forgets after its TTL',()=>{
 const cache=createBoundedCache(2);cache.set('a',1).set('b',2);
 cache.resize(3);cache.set('c',3);assert.equal(cache.size,3);assert.equal(cache.limit,3);
 cache.resize(1);assert.deepEqual([...cache.keys()],['c']);
 let now=1000;const set=globalThis.ImageMetaShared.createExpiringSet(60000,2,()=>now);
 set.add('x');assert.equal(set.has('x'),true);now+=60001;assert.equal(set.has('x'),false);
 set.add('a');set.add('b');set.add('c');assert.equal(set.has('a'),false);assert.equal(set.size,2);
 set.clear();assert.equal(set.has('b'),false);
});
