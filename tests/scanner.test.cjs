const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const code = fs.readFileSync(require('node:path').join(__dirname, '../modules/scanner.js'), 'utf8');

function element(tag, attrs = {}, props = {}) {
  return { tagName: tag.toUpperCase(), clientWidth: 0, clientHeight: 0,
    getAttribute(name) { return attrs[name] ?? null; }, ...props };
}
function root(elements) {
  return { querySelectorAll(selector) {
    if (selector === '*') return elements;
    return elements.filter(el => el.tagName?.toLowerCase() === selector);
  } };
}
function documentFor(elements, baseURI = 'https://example.test/page/') {
  const doc = { baseURI, documentElement: root(elements), contentType: 'text/html' };
  for (const el of elements) el.ownerDocument = doc;
  return doc;
}
function scanner(extra = {}) {
  const context = { URL, URLSearchParams, getComputedStyle: el => ({ backgroundImage: el.background || 'none' }), ...extra };
  vm.runInNewContext(code, context);
  return context.ImageMetaScanner;
}
const urls = result => Array.from(result, item => item.src);

test('preserves all pre-existing carousel lazy attributes', () => {
  const scan = scanner();
  const doc = documentFor(['data-flickity-lazyload', 'data-lazy', 'data-background-src'].map((attr, i) => element('img', { [attr]: `carousel-${i}.jpg` })));
  assert.equal(scan.collectImages(doc).length, 3);
});
test('resolves against document base URI and supports explicit overrides', () => {
  const doc = documentFor([element('img', { 'data-src': 'photo.jpg' })], 'https://cdn.test/assets/');
  assert.deepEqual(urls(scanner().collectImages(doc)), ['https://cdn.test/assets/photo.jpg']);
  assert.deepEqual(urls(scanner().collectImages(doc, 'https://override.test/')), ['https://override.test/photo.jpg']);
});
test('iframe and shadow descendants use their own inherited base and noscript is scanned in each root', () => {
  const child = documentFor([element('img', { 'data-src': 'child.jpg' }), element('noscript', {}, { textContent: '<img src="fallback.jpg">' })], 'https://child.test/assets/');
  const shadow = root([element('img', { 'data-src': 'shadow.jpg' }), element('noscript', {}, { textContent: '<img src="fallback.jpg">' })]);
  const parser = class { parseFromString() { return { querySelectorAll: tag => tag === 'img' ? [element('img', { src: 'fallback.jpg' }, { src: 'about:blank' })] : [] }; } };
  const doc = documentFor([element('iframe', {}, { contentDocument: child }), element('div', {}, { shadowRoot: shadow })]);
  assert.deepEqual(new Set(urls(scanner({ DOMParser: parser }).collectImages(doc))), new Set([
    'https://child.test/assets/child.jpg', 'https://child.test/assets/fallback.jpg',
    'https://example.test/page/shadow.jpg', 'https://example.test/page/fallback.jpg'
  ]));
});
test('repeated roots are visited once, preventing cyclic iframe recursion', () => {
  const frame = element('iframe');
  const doc = documentFor([frame, element('img', { 'data-src': 'photo.jpg' })]);
  frame.contentDocument = doc;
  let reads = 0;
  const scan = scanner({ getComputedStyle() { reads++; return { backgroundImage: 'none' }; } });
  assert.equal(scan.collectImages(doc).length, 1);
  assert.equal(reads, 2);
});
test('duplicate URLs enrich metadata rather than losing later dimensions and alt', () => {
  const doc = documentFor([element('div', {}, { background: 'url(photo.jpg)' }), element('img', {}, { src: 'photo.jpg', alt: 'Useful caption', naturalWidth: 1200, naturalHeight: 800 })]);
  const result = scanner().collectImages(doc);
  assert.equal(result.length, 1);
  assert.equal(result[0].alt, 'Useful caption');
  assert.equal(result[0].width, 1200);
  assert.equal(result[0].sourceKind, 'img');
});
test('CSS extensionless URLs and uppercase lazy URL syntax are supported', () => {
  const doc = documentFor([element('div', { 'data-bg': 'URL("/lazy/123")' }, { background: 'url("/render/456?width=900")' })]);
  assert.deepEqual(new Set(urls(scanner().collectImages(doc))), new Set(['https://example.test/lazy/123', 'https://example.test/render/456?width=900']));
});
test('one computed-style failure does not abort the scan', () => {
  const bad = element('div');
  const doc = documentFor([bad, element('img', { 'data-src': 'ok.jpg' })]);
  const scan = scanner({ getComputedStyle(el) { if (el === bad) throw new Error('detached'); return null; } });
  assert.equal(scan.collectImages(doc).length, 1);
});
test('rejects executable, non-image data, invalid and extension asset URLs', () => {
  const values = ['JaVaScRiPt:alert(1)', 'data:text/html,hello', 'about:blank', 'http://[', 'chrome-extension://ours/icons/a.svg', 'https://good.test/a.jpg'];
  const scan = scanner({ chrome: { runtime: { id: 'ours', getURL: () => 'chrome-extension://ours/' } } });
  assert.deepEqual(urls(scan.collectImages(documentFor(values.map(src => element('img', {}, { src }))))), ['https://good.test/a.jpg']);
});
test('srcset retains commas in data URLs and CDN paths while selecting highest descriptor', () => {
  for (const [srcset, expected] of [
    ['small.jpg 100w, large.jpg 900w', 'https://example.test/page/large.jpg'],
    ['small.jpg, large.jpg 2x', 'https://example.test/page/large.jpg'],
    ['small.jpg 1x, data:image/png;base64,AAAA 2x', 'data:image/png;base64,AAAA'],
    ['small.jpg 100w, /transform/w_900,q_80/photo.jpg 900w', 'https://example.test/transform/w_900,q_80/photo.jpg']
  ]) {
    assert.deepEqual(urls(scanner().collectImages(documentFor([element('img', { srcset })]))), [expected]);
  }
});
test('blob URLs remain distinct even though URL.origin can be null', () => {
  const values = ['blob:null/first', 'blob:null/second'];
  assert.deepEqual(urls(scanner().collectImages(documentFor(values.map(src => element('img', {}, { src }))))), values);
});
test('larger variants still win and unrelated images remain separate', () => {
  const doc = documentFor(['photo_100x100.jpg', 'photo_900x600.jpg', 'other.jpg'].map(src => element('img', {}, { src })));
  assert.deepEqual(urls(scanner().collectImages(doc)), ['https://example.test/page/photo_900x600.jpg', 'https://example.test/page/other.jpg']);
});

test('unloaded Flickity full-size image wins over loaded thumbnail in either DOM order',()=>{
 const lazy=element('img',{'data-flickity-lazyload':'https://cache.willhaben.at/mmo/0/167/387/2360_-2093858922.jpg'},{alt:'Bild 3 von 4',naturalWidth:0,naturalHeight:0});
 const thumb=element('img',{}, {src:'https://cache.willhaben.at/mmo/0/167/387/2360_-2093858922_thumb.jpg',naturalWidth:88,naturalHeight:75});
 for(const elements of [[lazy,thumb],[thumb,lazy]]){
  const images=scanner().collectImages(documentFor(elements));
  assert.equal(images.length,1);
  assert.equal(images[0].src,'https://cache.willhaben.at/mmo/0/167/387/2360_-2093858922.jpg');
 }
});

test('rescan skips the overlay root and its preview/fullscreen images (R3)', () => {
  const pageImg = element('img', {}, { src: 'https://example.test/photo.jpg', naturalWidth: 4000, naturalHeight: 3000 });
  const preview = element('img', {}, { src: 'data:image/jpeg;base64,' + 'A'.repeat(64) });
  const fullscreen = element('img', {}, { src: 'data:image/png;base64,' + 'B'.repeat(64) });
  const thumb = element('img', {}, { src: 'https://example.test/other-thumb-only.jpg' });
  const overlay = element('div', {}, { id: 'imv-overlay-root', contains: el => [preview, fullscreen, thumb].includes(el) });
  const after = element('img', {}, { src: 'https://example.test/after.jpg' });
  const doc = documentFor([pageImg, overlay, preview, thumb, fullscreen, after]);
  assert.deepEqual(urls(scanner().collectImages(doc)), ['https://example.test/photo.jpg', 'https://example.test/after.jpg']);
});

test('srcset images keep the largest candidate as identity and record the smallest as thumbnail (P10)', () => {
  const imgEl = element('img', { srcset: 'p.jpg?width=400 400w, p.jpg?width=1600 1600w, p.jpg?width=800 800w' },
    { currentSrc: 'https://example.test/page/p.jpg?width=800', src: 'https://example.test/page/p.jpg?width=800' });
  const [result] = scanner().collectImages(documentFor([imgEl]));
  assert.equal(result.src, 'https://example.test/page/p.jpg?width=1600');
  assert.equal(result.thumbSrc, 'https://example.test/page/p.jpg?width=400');
  // No srcset, a lazy placeholder currentSrc of another resource: no thumbnail hint.
  const lazy = element('img', { 'data-src': 'real.jpg' }, { currentSrc: 'https://example.test/page/spinner.gif', src: 'https://example.test/page/spinner.gif' });
  for (const r of scanner().collectImages(documentFor([lazy]))) assert.equal(r.thumbSrc, undefined);
});
