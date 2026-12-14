// R10: overlay lives in an open shadow root inside a top-layer <dialog>; CSS is
// fetched once and adopted; keys from inside the shadow root use composedPath().
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadContent, tick } = require('./content-harness.cjs');

const img = (i) => ({ src: `https://example.test/img-${i}.jpg`, sourceKind: 'img' });

test('overlay mounts in an open shadow root on #imv-overlay-host, inside a modal dialog (R10)', async () => {
  const { run, document } = loadContent({ images: [img(1)] });
  run('openOverlay()');
  await tick(5);
  const host = document.documentElement.children.find((c) => c.id === 'imv-overlay-host');
  assert.ok(host, 'host is a direct child of <html>');
  assert.equal(host.getAttribute('dir'), 'ltr');
  assert.ok(host.shadowRoot, 'open shadow root');
  const layer = host.shadowRoot.querySelector('dialog');
  assert.ok(layer.open, 'dialog shown modal (top layer)');
  assert.equal(run('overlayRoot').parentNode, layer);
  assert.equal(document.querySelector('#imv-overlay-root'), null, 'page tree does not contain the overlay');
  run('closeOverlay(); finishPendingClose?.()');
  assert.equal(host.isConnected, false, 'host removed on close');
  assert.equal(run('overlayHost'), null);
});

test('overlay CSS is fetched once and reused for later opens; failed loads retry (R10)', async () => {
  const fetched = [];
  let fail = true;
  const { run } = loadContent({ images: [img(1)], fetch: async (url) => {
    fetched.push(url);
    if (fail) throw new Error('offline');
    return { ok: true, text: async () => '.imv-x{}' };
  } });
  run('openOverlayWithPrefs()');
  await tick(20);
  assert.ok(run('Boolean(overlayRoot)'), 'a failed CSS load still opens');
  assert.ok(fetched.length >= 2);
  assert.equal(run('overlayHost.hasAttribute("data-imv-pending")'), false, 'never left invisible');
  run('closeOverlay(); finishPendingClose?.()');
  fail = false;
  const before = fetched.length;
  run('openOverlayWithPrefs()');
  await tick(20);
  assert.deepEqual(fetched.slice(before), ['chrome-extension://test/content.css', 'chrome-extension://test/css/scopes.css'], 'retried once after the failure');
  assert.equal(run('overlayHost.hasAttribute("data-imv-pending")'), false, 'styled before it is shown');
  run('closeOverlay(); finishPendingClose?.()');
  run('openOverlayWithPrefs()');
  await tick(20);
  assert.equal(fetched.length, before + 2, 'cached sheets are reused');
});

test('keys typed in the shadow-root search box type; page inputs still get nothing (R10/R11)', async () => {
  const { run, document } = loadContent({ images: [img(1), img(2)] });
  run('openOverlay()');
  await tick(5);
  const host = run('overlayHost');
  const search = run('searchInputEl');
  // At document level the target is retargeted to the host; composedPath()[0] is the input.
  const fromShadow = (key, origin) => document.dispatch('keydown', { key, target: host, composedPath: () => [origin, host] });
  assert.equal(fromShadow('j', search).defaultPrevented, false, 'j types into the overlay search box');
  assert.equal(run('selectedImageSrc'), 'https://example.test/img-1.jpg');
  assert.equal(fromShadow('j', run('panelEl')).defaultPrevented, true, 'j on the panel navigates');
  assert.equal(run('selectedImageSrc'), 'https://example.test/img-2.jpg');
  const pageInput = document.body.appendChild(document.createElement('input'));
  const e = document.dispatch('keydown', { key: 'x', target: pageInput, composedPath: () => [pageInput] });
  assert.equal(e.defaultPrevented, true, 'page input behind the overlay gets no keystrokes');
  // Escape in the shadow-root search box clears it rather than closing.
  run(`searchInputEl.value='abc'`);
  fromShadow('Escape', search);
  assert.equal(run('searchInputEl.value'), '');
  assert.ok(run('Boolean(overlayRoot) && !overlayClosing'));
});

test('a dialog closed by the browser closes the overlay instead of leaving it dead (R10)', async () => {
  const { run } = loadContent({ images: [img(1)] });
  run('openOverlay()');
  await tick(5);
  run('overlayLayer').close();
  assert.ok(run('overlayClosing') || run('overlayRoot') === null);
  assert.equal(run('overlayKeyHandler'), null);
});

test('scanner skips the overlay host (its shadow root holds only overlay images)', () => {
  const code = fs.readFileSync(path.join(__dirname, '../modules/scanner.js'), 'utf8');
  const context = { URL, URLSearchParams, getComputedStyle: () => ({ backgroundImage: 'none' }) };
  vm.runInNewContext(code, context);
  const preview = { tagName: 'IMG', src: 'data:image/png;base64,AAAA', getAttribute: () => null };
  const shadow = { querySelectorAll: (s) => (s === '*' ? [preview] : []) };
  const host = { tagName: 'DIV', id: 'imv-overlay-host', shadowRoot: shadow, getAttribute: () => null, contains: () => false };
  const pageImg = { tagName: 'IMG', src: 'https://example.test/a.jpg', getAttribute: () => null };
  const doc = { baseURI: 'https://example.test/', contentType: 'text/html',
    documentElement: { querySelectorAll: (s) => (s === '*' ? [pageImg, host] : s === 'img' ? [pageImg] : []) } };
  pageImg.ownerDocument = host.ownerDocument = doc;
  assert.deepEqual(Array.from(context.ImageMetaScanner.collectImages(doc), (x) => x.src), ['https://example.test/a.jpg']);
});

test('manifest injects no CSS into pages; overlay CSS is web-accessible for the fetch', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../manifest.json'), 'utf8'));
  const cs = manifest.content_scripts[0];
  assert.equal(cs.css, undefined);
  assert.ok(cs.js.indexOf('modules/overlay-host.js') < cs.js.indexOf('content.js'));
  const resources = manifest.web_accessible_resources.flatMap((r) => r.resources);
  for (const file of ['content.css', 'css/scopes.css']) assert.ok(resources.includes(file), file);
});
