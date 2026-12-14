const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadContent, tick } = require('./content-harness.cjs');

const img = (i) => ({ src: `https://example.test/img-${i}.jpg`, sourceKind: 'img' });
// chrome.storage.local stand-in whose get() resolves only when release() is called.
function slowStorage(stored) {
  let release;
  const gate = new Promise((r) => { release = r; });
  const sets = [];
  return { sets, release: () => release(), async get(key) { await gate; return { [key]: stored }; }, async set(items) { sets.push(JSON.parse(JSON.stringify(items))); } };
}

test('late prefs do not overwrite what the user typed, and defaults are not saved first (R17)', async () => {
  const storage = slowStorage({ listSortKey: 'date', listSearchQuery: 'stored query', listWidth: 500 });
  const { run } = loadContent({ storage, images: [img(1)] });
  run('openOverlayWithPrefs()');
  await tick(450); // past the 400 ms load timeout: overlay opens with defaults
  assert.ok(run('Boolean(overlayRoot)'));
  run(`searchInputEl.value='abc'; searchInputEl.dispatchEvent(new Event('input',{bubbles:true}))`);
  await tick(400); // the 300 ms saver would have fired here
  assert.equal(storage.sets.length, 0, 'nothing saved before prefs loaded');
  storage.release();
  await tick(20);
  assert.equal(run('searchInputEl.value'), 'abc');
  assert.equal(run('listSortKey'), 'date', 'untouched fields take the stored value');
  assert.equal(run('listColumnWidth'), 500);
  await tick(160);
  assert.equal(run('listSearchQuery'), 'abc');
  await tick(350);
  const saved = storage.sets.at(-1)?.imvPrefs;
  assert.equal(saved?.listSearchQuery, 'abc');
  assert.equal(saved?.listSortKey, 'date');
});

test('a second toggle while prefs load cancels the open (R18)', async () => {
  const storage = slowStorage({});
  const { run } = loadContent({ storage, images: [img(1)] });
  run('toggleOverlay(); toggleOverlay()');
  storage.release();
  await tick(450);
  assert.equal(run('overlayRoot'), null);
  run('toggleOverlay()');
  await tick(20);
  assert.ok(run('Boolean(overlayRoot)'), 'the next click opens normally');
});

test('a click during the close animation reopens instead of being lost (R18)', async () => {
  const { run } = loadContent({ images: [img(1)] });
  run('openOverlay()');
  await tick(5);
  run('closeOverlay()');
  assert.ok(run('overlayClosing'));
  run('toggleOverlay()');
  await tick(5);
  assert.ok(run('Boolean(overlayRoot) && !overlayClosing'));
});

test('context-menu open during the close animation selects the image without throwing (R18)', async () => {
  const requested = [];
  let resolveDetail;
  const { run } = loadContent({ images: [img(1), img(2)], sendMessage: (msg) => {
    if (msg.includeDataUrl) { requested.push(msg.url); return new Promise((r) => { resolveDetail = r; }); }
    return new Promise(() => {});
  } });
  run('openOverlay()');
  await tick(5);
  run('closeOverlay()');
  run(`openOverlayForImage('https://example.test/img-2.jpg')`);
  await tick(5);
  assert.ok(run('Boolean(overlayRoot) && !overlayClosing && Boolean(detailsEl)'));
  assert.equal(run('selectedImageSrc'), 'https://example.test/img-2.jpg');
  assert.equal(requested.at(-1), 'https://example.test/img-2.jpg');
  // Late metadata after a later close must not throw on a null detailsEl.
  run('closeOverlay(); finishPendingClose?.()');
  resolveDetail({});
  await tick(5);
  assert.equal(run('detailsEl'), null);
});

test('overlay removed by the page tears down the key handler; next toggle opens a new one (R19)', async () => {
  const { run, document } = loadContent({ images: [img(1), img(2)] });
  run('openOverlay()');
  await tick(5);
  const first = run('overlayRoot');
  first.remove(); // SPA re-render drops our root
  const e = document.dispatch('keydown', { key: 'j', target: document.body });
  assert.equal(e.defaultPrevented, false, 'keys reach the page again');
  assert.equal(run('overlayKeyHandler'), null);
  run('toggleOverlay()');
  await tick(5);
  assert.ok(run('Boolean(overlayRoot)') && run('overlayRoot') !== first && run('overlayRoot.isConnected'));
});

test('MutationObserver on documentElement notices the detach without a key press (R19)', async () => {
  let callback;
  class MO { constructor(cb) { callback = cb; } observe() {} disconnect() {} }
  const { run } = loadContent({ images: [img(1)], MutationObserver: MO });
  run('openOverlay()');
  await tick(5);
  run('overlayRoot').remove();
  callback([]);
  assert.equal(run('overlayKeyHandler'), null);
  await tick(5);
  assert.equal(run('overlayRoot'), null);
});

test('no overlay on SVG/XML documents (R19)', () => {
  const { run, document } = loadContent({ images: [img(1)] });
  document.documentElement.namespaceURI = 'http://www.w3.org/2000/svg';
  document.documentElement.tagName = 'SVG';
  run('toggleOverlay()');
  assert.equal(run('overlayRoot'), null);
  assert.equal(run('overlayKeyHandler'), null);
});


test('opening blurs a focused page input and focuses the panel; page inputs get no keystrokes (R11)', async () => {
  const { run, document } = loadContent({ images: [img(1), img(2)] });
  const pageInput = document.createElement('input');
  document.body.appendChild(pageInput);
  pageInput.focus();
  run('openOverlay()');
  await tick(5);
  assert.equal(document.activeElement, run('panelEl'));
  assert.equal(run('panelEl.tabIndex'), -1);
  // Even if the page re-focuses its input, j navigates and does not type.
  const j = document.dispatch('keydown', { key: 'j', target: pageInput });
  assert.equal(j.defaultPrevented, true);
  assert.equal(run('selectedImageSrc'), 'https://example.test/img-2.jpg');
  const x = document.dispatch('keydown', { key: 'x', target: pageInput });
  assert.equal(x.defaultPrevented, true, 'unbound keys do not reach page inputs either');
  // The overlay's own search box still types.
  const s = document.dispatch('keydown', { key: 'j', target: run('searchInputEl') });
  assert.equal(s.defaultPrevented, false);
  run('closeOverlay()');
  assert.equal(document.activeElement, pageInput, 'focus returns to the page on close');
});
