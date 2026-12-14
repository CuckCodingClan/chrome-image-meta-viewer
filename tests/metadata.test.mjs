import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';
import { parseImageInfo } from '../modules/image-parsers/index.js';
import { extractExif } from '../modules/exif.js';
import { parseAvifHeifInfo } from '../modules/image-parsers/avif-heif.js';
import { parseWebpInfo } from '../modules/image-parsers/webp.js';

const box = (type, data = Buffer.alloc(0)) => {
  const out = Buffer.alloc(8 + data.length);
  out.writeUInt32BE(out.length); out.write(type, 4); data.copy(out, 8); return out;
};
const ab = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const ftyp = box('ftyp', Buffer.from('avif\0\0\0\0avif'));
function tiff(count = 1) {
  const b = Buffer.alloc(30); b.write('II'); b.writeUInt16LE(42, 2); b.writeUInt32LE(8, 4);
  b.writeUInt16LE(1, 8); b.writeUInt16LE(0x100, 10); b.writeUInt16LE(4, 12);
  b.writeUInt32LE(count, 14); b.writeUInt32LE(640, 18); return b;
}
function jpeg(payload, suffix = Buffer.alloc(0)) {
  const head = Buffer.alloc(4); head[0] = 255; head[1] = 225; head.writeUInt16BE(payload.length + 2, 2);
  return ab(Buffer.concat([Buffer.from([255, 216]), head, payload, suffix]));
}
test('standalone TIFF and JPEG EXIF retain dimensions', () => {
  assert.equal(extractExif(ab(tiff())).ImageWidth, 640);
  assert.equal(extractExif(jpeg(Buffer.concat([Buffer.from('Exif\0\0'), tiff()]))).ImageWidth, 640);
});
test('truncated APP1 never reads following JPEG data', () => {
  const short = tiff().subarray(0, 8);
  assert.deepEqual(extractExif(jpeg(Buffer.concat([Buffer.from('Exif\0\0'), short]), tiff().subarray(8))), {});
  assert.doesNotThrow(() => extractExif(ab(Buffer.from([255,216,255,225,0,2]))));
});
test('EXIF count expansion is bounded', () => {
  const bytes = Buffer.alloc(300000); tiff(70000).copy(bytes); bytes.writeUInt32LE(30,18);
  assert.equal(extractExif(ab(bytes)).ImageWidth, null);
});
test('AVIF pixi skips FullBox version and flags', () => {
  const info = parseAvifHeifInfo(ab(Buffer.concat([ftyp, box('pixi', Buffer.from([0,0,0,0,3,10,10,10]))])));
  assert.equal(info.channels, 3); assert.equal(info.bitDepth, 10);
});
test('AVIF limits nesting and rejects children beyond parent boundary', () => {
  let nested = box('ispe', Buffer.from([0,0,0,0,0,0,0,99,0,0,0,88]));
  for (let i = 0; i < 10000; i++) nested = box('ipco', nested);
  assert.doesNotThrow(() => parseAvifHeifInfo(ab(Buffer.concat([ftyp, nested]))));
  const bad = Buffer.alloc(16); bad.writeUInt32BE(16); bad.write('ipco',4); bad.writeUInt32BE(20,8); bad.write('ispe',12);
  assert.equal(parseAvifHeifInfo(ab(Buffer.concat([ftyp,bad,Buffer.alloc(12,1)]))).width, 0);
});
test('lossless WebP alpha hint is reported', () => {
  const bytes = Buffer.alloc(30); bytes.write('RIFF'); bytes.writeUInt32LE(22,4); bytes.write('WEBP',8);
  bytes.write('VP8L',12); bytes.writeUInt32LE(5,16); bytes[20]=0x2f; bytes.writeUInt32LE(0x10000000,21);
  assert.equal(parseWebpInfo(new DataView(ab(bytes))).alpha, 'Yes');
});
async function worker(fetchImpl, stats = {}) {
  const source = (await readFile(new URL('../service_worker.js', import.meta.url), 'utf8')).replace(/^import .*;\r?\n/gm, '');
  let listener;
  const event = { addListener() {} };
  const ctx = vm.createContext({ TextEncoder, Uint8Array, Uint32Array, ArrayBuffer, DataView, URL, AbortController,
    setTimeout, clearTimeout, btoa, console,
    extractExif: buf => { stats.exif = (stats.exif || 0) + 1; return extractExif(buf); },
    parseImageInfo: (buf, type) => { stats.parse = (stats.parse || 0) + 1; return parseImageInfo(buf, type); }, fetch: fetchImpl,
    chrome: { runtime: { onInstalled:event, onStartup:event, onMessage: { addListener(fn) {listener=fn;} } },
      contextMenus:{onClicked:event}, action:{onClicked:event} } });
  vm.runInContext(source, ctx);
  return {ctx, listener};
}
test('CSV formula escaping and ZIP UTF8 flags', async () => {
  const {ctx} = await worker();
  assert.equal(vm.runInContext('escapeCsvCell("=1+1")',ctx), "'=1+1");
  assert.equal(vm.runInContext('escapeCsvCell("normal")',ctx), 'normal');
  const zip = vm.runInContext('buildZip([{name:"ä.png",data:new Uint8Array([1])}])',ctx);
  const view = new DataView(zip.buffer); assert.equal(view.getUint16(6,true),0x800);
  const central = 30 + new TextEncoder().encode('ä.png').length + 1;
  assert.equal(view.getUint16(central+8,true),0x800);
});
test('metadata uses one GET and preserves response headers', async () => {
  let calls=0;
  const {listener} = await worker(async (_url, options) => { calls++; assert.ok(options.signal); return new Response('abc',{headers:{'content-type':'image/png','x-test':'yes'}}); });
  const result = await new Promise(resolve => listener({type:'GET_IMAGE_METADATA',url:'https://example.test/a'}, {}, resolve));
  assert.equal(calls,1); assert.equal(result.headers['x-test'],'yes'); assert.equal(result.fetchInfo.ok,true);
  assert.equal(listener({type:'unrelated'}, {}, () => {}), false);
});
test('stream byte limit cancels unknown-length bodies', async () => {
  let canceled = false, released = false;
  const {ctx} = await worker(async () => ({
    headers: new Headers(),
    body: {getReader: () => ({
      read: async () => ({done:false,value:{byteLength:33*1024*1024}}),
      cancel: async () => {canceled=true;}, releaseLock: () => {released=true;}
    })}
  }));
  await assert.rejects(vm.runInContext('fetchBytes("https://example.test/a")',ctx), /64 MiB/);
  assert.equal(canceled,true); assert.equal(released,true);
});
test('fetch rejects unsupported schemes and oversized advertised bodies', async () => {
  let calls=0;
  const {ctx} = await worker(async () => {calls++; return new Response('',{headers:{'content-length':String(65*1024*1024)}});});
  await assert.rejects(vm.runInContext('fetchBytes("file:///secret")',ctx), /protocol/);
  assert.equal(calls,0);
  await assert.rejects(vm.runInContext('fetchBytes("https://example.test/a")',ctx), /64 MiB/);
});

test('ZIP export aborts aggregate unknown-length streams before ZIP/base64 allocation', async () => {
  let calls = 0, canceled = false, released = false, downloads = 0;
  const {ctx, listener} = await worker(async () => {
    calls++;
    if (calls === 1) return new Response(new Uint8Array(9 * 1024 * 1024));
    return {headers: new Headers(), body: {getReader: () => ({
      read: async () => ({done: false, value: {byteLength: 8 * 1024 * 1024}}),
      cancel: async () => {canceled = true;}, releaseLock: () => {released = true;}
    })}};
  });
  ctx.chrome.downloads = {download: async () => {downloads++;}};
  vm.runInContext('buildZip = () => {throw new Error("ZIP must not run");}; arrayBufferToBase64 = () => {throw new Error("base64 must not run");}', ctx);
  const result = await new Promise(resolve => listener({type: 'DOWNLOAD_IMAGES_ZIP', images:
    [1,2,3].map(i => ({src: `https://example.test/${i}.png`}))}, {}, resolve));
  assert.match(result.error, /16 MiB total archive limit/);
  assert.equal(calls, 2); assert.equal(downloads, 0);
  assert.equal(canceled, true); assert.equal(released, true);
});

test('ZIP fetch budget rejects advertised bodies and buildZip counts UTF8/header overhead', async () => {
  const {ctx} = await worker(async () => ({headers: new Headers({'content-length': '101'}),
    get body() {throw new Error('must reject before reading');}}));
  await assert.rejects(vm.runInContext('fetchBytes("https://example.test/a", 100)', ctx), /16 MiB/);
  // Synthetic data avoids allocating a large fixture; rejection must precede CRC/allocation.
  assert.throws(() => vm.runInContext('buildZip([{name:"ä", data:{byteLength:16*1024*1024-100}}])', ctx), /16 MiB/);
  const zip = vm.runInContext('buildZip([{name:"ä",data:new Uint8Array([1,2])}])', ctx);
  assert.equal(zip.byteLength, 22 + 76 + 4 + 2);
});

test('ZIP export includes summaries in its limit and still downloads small archives', async () => {
  const {ctx, listener} = await worker(async () => new Response('abc', {headers:{'content-type':'image/png'}}));
  const downloads = [];
  ctx.chrome.downloads = {download: async options => {downloads.push(options); return 1;}};
  const send = images => new Promise(resolve => listener({type:'DOWNLOAD_IMAGES_ZIP', images}, {}, resolve));
  const result = await send([{src:'https://example.test/a.png'}]);
  assert.equal(result.started, 1); assert.equal(result.metadataIncluded, true);
  const bytes = Buffer.from(downloads[0].url.split(',')[1], 'base64');
  assert.ok(bytes.includes(Buffer.from('metadata/summary.json')));
  assert.ok(bytes.includes(Buffer.from('metadata/summary.csv')));
  assert.match((await send([{alt:'x'.repeat(200000)}])).error, /Export fewer images/);
  assert.equal(downloads.length, 1);
});

test('ZIP summary bytes can push otherwise fitting image data over aggregate cap', async () => {
  const {ctx, listener} = await worker(async () => new Response(new Uint8Array(16 * 1024 * 1024 - 200)));
  let downloads = 0;
  ctx.chrome.downloads = {download: async () => {downloads++;}};
  vm.runInContext('arrayBufferToBase64 = () => {throw new Error("base64 must not run");}', ctx);
  const result = await new Promise(resolve => listener({type:'DOWNLOAD_IMAGES_ZIP',
    images:[{src:'https://example.test/a.png'}]}, {}, resolve));
  assert.match(result.error, /16 MiB total archive limit/);
  assert.equal(downloads, 0);
});

const metadata = (listener, url = 'https://example.test/cache.png', includeDataUrl = false, sender = {}) =>
  new Promise(resolve => listener({type:'GET_IMAGE_METADATA', url, includeDataUrl}, sender, resolve));
const pngResponse = (bytes = new Uint8Array([137,80,78,71,13,10,26,10])) =>
  new Response(bytes, {headers:{'content-type':'image/png'}});

test('metadata list/detail/color reuse bytes and parsing, without leaking inline payloads or mutations', async () => {
  let calls = 0; const stats = {};
  const {listener, ctx} = await worker(async () => { calls++; return pngResponse(); }, stats);
  const list = await metadata(listener);
  assert.equal(list.imageDataUrl, '');
  const detail = await metadata(listener, undefined, true);
  assert.match(detail.imageDataUrl, /^data:image\/png;base64,/);
  detail.headers['content-type'] = 'changed';
  const color = await metadata(listener, undefined, true);
  const again = await metadata(listener);
  assert.equal(color.imageDataUrl, detail.imageDataUrl);
  assert.equal(again.imageDataUrl, '');
  assert.equal(again.headers['content-type'], 'image/png');
  assert.equal(calls, 1); assert.equal(stats.parse, 1); assert.equal(stats.exif, 1);
  assert.ok(vm.runInContext('metadataCacheBytes <= METADATA_CACHE_BYTES', ctx));
  await metadata(listener, undefined, false, {tab:{id:99}, documentId:'other'});
  assert.equal(calls, 2);
});

test('mixed inline callers coalesce in-flight fetches and errors clear the pending slot', async () => {
  let calls = 0, release;
  const {listener, ctx} = await worker(async () => {
    calls++; await new Promise(resolve => {release = resolve;});
    if (calls === 1) throw new Error('temporary');
    return pngResponse();
  });
  const a = metadata(listener), b = metadata(listener, undefined, true);
  assert.equal(calls, 1); release();
  const failures = await Promise.all([a,b]);
  assert.match(failures[0].fetchInfo.error, /temporary/);
  assert.match(failures[1].fetchInfo.error, /temporary/);
  assert.equal(vm.runInContext('metadataInflight.size + metadataCache.size', ctx), 0);
  const c = metadata(listener), d = metadata(listener, undefined, true);
  assert.equal(calls, 2); release();
  const [list, detail] = await Promise.all([c,d]);
  assert.equal(list.imageDataUrl, ''); assert.ok(detail.imageDataUrl);
  assert.equal(vm.runInContext('metadataInflight.size', ctx), 0);
});

test('HTTP failures, no-store/no-cache, parser errors and unsupported schemes are never cached', async () => {
  let calls = 0;
  const {listener, ctx} = await worker(async url => {
    calls++;
    if (url.includes('http-error')) return new Response('oops', {status:503});
    return new Response('abc', {headers:{'cache-control':url.includes('no-store') ? 'private, no-store' : 'no-cache'}});
  });
  for (const kind of ['http-error','no-store','no-cache']) {
    await metadata(listener, `https://example.test/${kind}`);
    await metadata(listener, `https://example.test/${kind}`);
  }
  assert.equal(calls, 6);
  const bad = await metadata(listener, 'file:///secret');
  assert.match(bad.fetchInfo.error, /protocol/); assert.equal(calls, 6);
  ctx.fetch = async () => { calls++; return pngResponse(); };
  ctx.extractExif = () => {throw new Error('parser error');};
  await metadata(listener); await metadata(listener);
  assert.equal(calls, 8); assert.equal(vm.runInContext('metadataCache.size', ctx), 0);
});

test('LRU count, TTL, byte eviction, inline accounting and oversized bodies remain bounded', async () => {
  let calls = 0;
  const {listener, ctx} = await worker(async () => { calls++; return pngResponse(); });
  for (let i = 0; i < 129; i++) await metadata(listener, `https://example.test/${i}`);
  assert.equal(vm.runInContext('metadataCache.size',ctx), 128);
  await metadata(listener, 'https://example.test/1'); // touch LRU
  await metadata(listener, 'https://example.test/129');
  await metadata(listener, 'https://example.test/1'); assert.equal(calls, 130);
  await metadata(listener, 'https://example.test/0'); assert.equal(calls, 131);
  vm.runInContext('for (const entry of metadataCache.values()) entry.expires = 0;',ctx);
  await metadata(listener, 'https://example.test/0'); assert.equal(calls, 132);
  vm.runInContext('metadataCache.clear(); metadataCacheBytes = 0;',ctx);
  ctx.fetch = async () => {calls++; return pngResponse(new Uint8Array(8*1024*1024));};
  for (let i = 0; i < 5; i++) await metadata(listener, `https://example.test/big${i}`);
  assert.equal(vm.runInContext('metadataCache.size',ctx), 3);
  await metadata(listener, 'https://example.test/big4', true);
  assert.ok(vm.runInContext('metadataCacheBytes <= METADATA_CACHE_BYTES',ctx));
  assert.equal(vm.runInContext('metadataCache.size',ctx), 1);
  ctx.fetch = async () => {calls++; return pngResponse(new Uint8Array(13*1024*1024));};
  const before = calls;
  const huge = await metadata(listener, 'https://example.test/huge', true);
  await metadata(listener, 'https://example.test/huge');
  assert.equal(huge.imageDataUrl, ''); assert.equal(calls-before, 1);
  assert.equal(vm.runInContext('[...metadataCache.values()].at(-1).buf',ctx), null);
});

test('pending map and giant URL retention are bounded', async () => {
  const releases = [];
  const {listener, ctx} = await worker(async () => {
    await new Promise(resolve => releases.push(resolve)); return pngResponse();
  });
  const requests = Array.from({length:40}, (_, i) => metadata(listener, `https://example.test/pending${i}`));
  assert.equal(vm.runInContext('metadataInflight.size',ctx), 32);
  for (const release of releases) release();
  await Promise.all(requests);
  assert.equal(vm.runInContext('metadataInflight.size',ctx), 0);
  let calls = 0;
  ctx.fetch = async () => { calls++; return pngResponse(); };
  const giantUrl = `data:image/png;base64,${'A'.repeat(17000)}`;
  await metadata(listener, giantUrl); await metadata(listener, giantUrl);
  assert.equal(calls, 2);
  assert.ok(vm.runInContext('[...metadataCache.keys()].every(key => key.length < 17000)',ctx));
});

test('synthetic benchmark: repeated real handler list/detail/color navigation', async t => {
  // Synthetic PNG + deterministic 2ms transport delay, NOT a real-network/browser benchmark.
  const bytes = new Uint8Array(64*1024);
  bytes.set([137,80,78,71,13,10,26,10]);
  const run = async cold => {
    let fetches = 0; const stats = {};
    const {listener, ctx} = await worker(async () => {
      fetches++; await new Promise(resolve => setTimeout(resolve, 2)); return pngResponse(bytes);
    }, stats);
    const start = performance.now();
    for (let visit = 0; visit < 10; visit++) {
      for (let image = 0; image < 8; image++) {
        for (const inline of [false, true, true]) {
          if (cold) vm.runInContext('metadataCache.clear(); metadataCacheBytes = 0;',ctx);
          const result = await metadata(listener, `https://example.test/bench${image}`, inline);
          assert.equal(result.fetchInfo.ok, true);
          assert.equal(Boolean(result.imageDataUrl), inline);
        }
      }
    }
    return {fetches, parses:stats.parse, exif:stats.exif, ms:Number((performance.now()-start).toFixed(1))};
  };
  const uncached = await run(true), cached = await run(false);
  assert.equal(uncached.fetches, 240); assert.equal(cached.fetches, 8);
  assert.equal(uncached.parses, 240); assert.equal(cached.parses, 8);
  t.diagnostic(`SYNTHETIC 240 real handler calls, 8 images, 64KiB PNG, 2ms fetch delay: uncached=${JSON.stringify(uncached)} cached=${JSON.stringify(cached)}`);
});

test('R14: a throwing image parser degrades to partial metadata in details and ZIP export', async () => {
  const {ctx, listener} = await worker(async () => pngResponse());
  ctx.parseImageInfo = () => { throw new RangeError('Offset is outside the bounds of the DataView'); };
  const meta = await metadata(listener, 'https://example.test/broken.png');
  assert.equal(meta.fetchInfo.ok, true);
  assert.equal(meta.fetchInfo.error, undefined);
  assert.match(meta.imageInfo._error, /RangeError/);
  assert.equal(Object.keys(meta.exif).length, 0);
  const downloads = [];
  ctx.chrome.downloads = {download: async options => {downloads.push(options); return 1;}};
  const result = await new Promise(resolve => listener({type:'DOWNLOAD_IMAGES_ZIP', images:[{src:'https://example.test/broken.png'}]}, {}, resolve));
  assert.equal(result.started, 1);
  assert.equal(result.failed, 0);
  assert.equal(downloads.length, 1);
});
