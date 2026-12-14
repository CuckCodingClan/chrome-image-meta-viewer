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
