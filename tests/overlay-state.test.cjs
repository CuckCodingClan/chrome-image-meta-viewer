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
