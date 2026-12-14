const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadContent, tick } = require('./content-harness.cjs');

const img = (i, ext = '.jpg') => ({ src: `https://example.test/img-${i}${ext}`, alt: '', width: 0, height: 0, sourceKind: 'img' });
const okMeta = (msg) => ({ fetchInfo: { ok: true, contentType: 'image/jpeg' }, imageInfo: { format: 'jpeg', width: 100, height: 50 }, exif: {}, url: msg.url });

test('list hydration: search, sort and filter never re-request known rows; failures are not refetched (R7/P3)', async () => {
  const listCalls = [];
  const images = Array.from({ length: 30 }, (_, i) => img(i));
  const { run } = loadContent({ images, sendMessage: async (msg) => {
    if (!msg.includeDataUrl) listCalls.push(msg);
    return msg.url.includes('img-1') ? { fetchInfo: { ok: false, status: 404 } } : okMeta(msg);
  } });
  run('openOverlay()');
  await tick(50);
  const firstPass = listCalls.length;
  assert.equal(firstPass, 30, 'each scanned image is requested once');
  assert.ok(listCalls.every((m) => m.listOnly === true), 'list requests carry listOnly');
  for (const q of ['a', 'ab', 'abc', '']) {
    run(`searchInputEl.value=${JSON.stringify(q)}; searchInputEl.dispatchEvent(new Event('input',{bubbles:true}))`);
    await tick(150);
  }
  run(`sortSelectEl.value='fileSize'; sortSelectEl.dispatchEvent(new Event('change',{bubbles:true}))`);
  run(`showVariantsToggleEl.checked=true; showVariantsToggleEl.dispatchEvent(new Event('change',{bubbles:true}))`);
  await tick(50);
  assert.equal(listCalls.length, firstPass, 'no refetch for search/sort/filter, including the 11 failing images');
});

test('search input is debounced to one render per pause (P3)', async () => {
  const { run } = loadContent({ images: [img(1)], sendMessage: async (msg) => okMeta(msg) });
  run('openOverlay()');
  await tick(20);
  run('var __renders=0; const __orig=renderList; renderList=(...a)=>{__renders++; return __orig(...a)}');
  for (const q of ['c', 'ca', 'can', 'cano', 'canon']) {
    run(`searchInputEl.value=${JSON.stringify(q)}; searchInputEl.dispatchEvent(new Event('input',{bubbles:true}))`);
    await tick(10);
  }
  assert.equal(run('__renders'), 0);
  await tick(160);
  assert.equal(run('__renders'), 1);
  assert.equal(run('listSearchQuery'), 'canon');
});

test('list meta cache is sized to the scan and bounded (P3)', () => {
  const { run } = loadContent();
  run('sizeListMetaCache(1800)');
  assert.ok(run('imageMetaCache.limit') >= 1800);
  run('sizeListMetaCache(100000)');
  assert.equal(run('imageMetaCache.limit'), 5000);
  run('sizeListMetaCache(3)');
  assert.equal(run('imageMetaCache.limit'), 512);
});

test('rescan clears queued hydration and retries earlier failures (R22/R7)', async () => {
  let calls = 0;
  const pending = [];
  const images = Array.from({ length: 12 }, (_, i) => img(i));
  const { run } = loadContent({ images, sendMessage: (msg) => { calls++; return new Promise((r) => pending.push(() => r({ fetchInfo: { ok: false } }))); } });
  run('openOverlay()');
  await tick(10);
  assert.equal(calls, 4, 'four in flight, eight queued');
  run('scanNow()');
  pending.splice(0).forEach((r) => r());
  await tick(10);
  // The old scan's 8 queued requests were dropped; the 4 settled ones count as failures
  // only until the next rescan. The new scan queues all 12 again (4 start now).
  assert.equal(calls, 8);
});

const rowText = (run, src) => run(`listRowsByKey.get(${JSON.stringify(src)})?.textContent || ''`);

test('each row updates as soon as its own metadata arrives, not after the slowest (R6/P2)', async () => {
  const images = [img(0), img(1), img(2)];
  const resolvers = {};
  const { run } = loadContent({ images, sendMessage: (msg) => new Promise((r) => { if (msg.listOnly) resolvers[msg.url] = () => r(okMeta(msg)); }) });
  run('openOverlay()');
  await tick(5);
  assert.match(rowText(run, images[0].src), /loading/);
  resolvers[images[0].src]();
  await tick(5);
  assert.match(rowText(run, images[0].src), /100 x 50/, 'row 0 filled while row 1 is still pending');
  assert.match(rowText(run, images[1].src), /loading/, 'pending rows keep loading..., not Unknown');
});

test('re-sort/re-filter during hydration is coalesced to one refresh per ~250 ms (P2)', async () => {
  const images = Array.from({ length: 4 }, (_, i) => img(i));
  const { run } = loadContent({ images, sendMessage: async (msg) => okMeta(msg) });
  run('var __renders=0; const __orig=renderList; renderList=(...a)=>{__renders++; return __orig(...a)}');
  run('openOverlay()');
  await tick(60);
  assert.equal(run('__renders'), 1, 'initial render only; refresh still pending');
  await tick(260);
  assert.equal(run('__renders'), 2, 'one coalesced refresh for 4 resolved rows');
});

test('rows on screen are requested before filtered-out images (P2)', async () => {
  const order = [];
  const images = [img('a', ''), img('b'), img('c'), img('d'), img('e'), img('f')];
  // Only the filtered/visible rows (search "e") should go first.
  const { run } = loadContent({ images, sendMessage: (msg) => { order.push(msg.url); return new Promise(() => {}); } });
  run(`listSearchMode='filename'; listSearchQuery='img-e'`);
  run('openOverlay()');
  await tick(10);
  assert.equal(order[0], images[4].src);
});

test('task queue promotes a queued row behind priority work (P2)', async () => {
  const { context } = loadContent();
  const q = context.ImageMetaShared.createTaskQueue(1);
  const started = [];
  let release;
  q.run(() => new Promise((r) => { release = r; started.push('busy'); }));
  for (const k of ['a', 'b', 'c']) q.run(async () => started.push(k), false, k);
  q.run(async () => started.push('detail'), true, 'detail');
  await tick(1);
  assert.equal(q.promote('c'), true);
  assert.equal(q.promote('missing'), false);
  release();
  await tick(5);
  assert.deepEqual(started, ['busy', 'detail', 'c', 'a', 'b']);
});

test('rows show the scan thumbnail but keep the canonical src as identity; keys are derived once per scan (P10)', async () => {
  const entry = { src: 'https://example.test/p.jpg?width=1600', thumbSrc: 'https://example.test/p.jpg?width=400', sourceKind: 'img' };
  const { run, context } = loadContent({ images: [entry], sendMessage: () => new Promise(() => {}) });
  run('var __parses=0; const __gf=getFileName; getFileName=(u)=>{__parses++; return __gf(u)}');
  run('openOverlay()');
  await tick(5);
  const row = run(`listRowsByKey.get('https://example.test/p.jpg?width=1600')`);
  assert.equal(row.dataset.srcAbs, 'https://example.test/p.jpg?width=1600');
  assert.equal(row.children[0].src, 'https://example.test/p.jpg?width=400');
  const afterOpen = run('__parses');
  run(`sortSelectEl.value='fileSize'; sortSelectEl.dispatchEvent(new Event('change',{bubbles:true}))`);
  run(`sortSelectEl.value='fileName'; sortSelectEl.dispatchEvent(new Event('change',{bubbles:true}))`);
  assert.equal(run('__parses'), afterOpen, 'renders reuse the per-scan file name');
  assert.equal(context.listCollator === undefined, true); // const, not a global property
  assert.equal(run('compareFileNames("a.jpg","B.jpg") < 0 && compareFileNames("b.jpg","B.JPG") === 0'), true);
});

test('context menu finds responsive images by srcset/currentSrc/picture and lists unscanned images (R4)', async () => {
  const requested = [];
  const { run, document } = loadContent({ sendMessage: (msg) => { if (msg.includeDataUrl) requested.push(msg.url); return new Promise(() => {}); } });
  // Next.js width variants: scan kept w=1920, user right-clicked the rendered w=640.
  const next = 'https://example.test/_next/image?url=%2Fhero.jpg&w=1920&q=75';
  assert.equal(run(`findImageBySrc([{src:${JSON.stringify(next)}}], 'https://example.test/_next/image?url=%2Fhero.jpg&w=640&q=75')?.src`), next);
  // WordPress size suffix variant.
  assert.equal(run(`findImageBySrc([{src:'https://blog.test/wp/photo-1024x683.jpg'}], 'https://blog.test/wp/photo-300x200.jpg')?.src`), 'https://blog.test/wp/photo-1024x683.jpg');
  // <picture><source> candidate with an unrelated URL scheme: matched through the page element.
  const picture = document.createElement('picture');
  const source = document.createElement('source');
  source.setAttribute('srcset', 'https://img.test/a/small.webp 480w, https://img.test/a/large.webp 1600w');
  const imgEl = document.createElement('img');
  imgEl.src = 'https://img.test/a/fallback.jpg';
  picture.appendChild(source); picture.appendChild(imgEl); document.body.appendChild(picture);
  assert.equal(run(`findImageBySrc([{src:'https://img.test/a/large.webp'}], 'https://img.test/a/small.webp')?.src`), 'https://img.test/a/large.webp');
  // Not in the scan at all: shown as its own entry instead of "not found".
  run(`collectImages = () => [{src:'https://example.test/other.jpg'}]`);
  run('openOverlay("https://frame.test/inside-iframe.jpg")');
  await tick(5);
  assert.equal(run('lastScannedImages[0].src'), 'https://frame.test/inside-iframe.jpg');
  assert.equal(run('selectedImageSrc'), 'https://frame.test/inside-iframe.jpg');
  assert.ok(requested.includes('https://frame.test/inside-iframe.jpg'));
});

test('cross-origin frames get a clear message (R4)', async () => {
  const { run, document } = loadContent({ images: [], sendMessage: () => new Promise(() => {}) });
  const frame = document.createElement('iframe');
  frame.contentDocument = null; // cross-origin: contentDocument is null
  document.body.appendChild(frame);
  run('openOverlay("https://ads.test/creative.png")');
  await tick(5);
  assert.match(run('statusEl.textContent'), /cross-origin frame/);
});

test('held keys do not repeat actions and ZIP export runs once at a time (R8)', async () => {
  let zips = 0, release;
  const opened = [];
  const { run, document } = loadContent({ images: [img(1), img(2)], windowOpen: (u) => opened.push(u),
    sendMessage: (msg) => msg.type === 'DOWNLOAD_IMAGES_ZIP' ? (zips++, new Promise((r) => { release = r; })) : new Promise(() => {}) });
  run('openOverlay()');
  await tick(5);
  const key = (k, repeat) => document.dispatch('keydown', { key: k, repeat, target: document.body });
  key('d', false);
  for (let i = 0; i < 5; i++) assert.equal(key('d', true).defaultPrevented, true);
  assert.equal(zips, 1);
  key('d', false); // second press while the first export runs
  assert.equal(zips, 1);
  assert.match(run('statusEl.textContent'), /already running/);
  release({ started: 2, total: 2 });
  await tick(5);
  key('d', false);
  assert.equal(zips, 2);
  key('o', false); key('o', true); key('o', true);
  assert.equal(opened.length, 1);
  key('j', false); key('j', true);
  assert.equal(run('selectedImageSrc'), 'https://example.test/img-2.jpg', 'navigation still repeats');
});
