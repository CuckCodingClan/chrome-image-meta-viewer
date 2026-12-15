const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadContent } = require('./content-harness.cjs');
require('../modules/prefs.js');
require('../modules/shortcuts.js');

const item = (name, meta = {}, colorStats) => ({ fileName: name, listMeta: meta, colorStats });
const ITEMS = [
  item('b.jpg', { fileSize: 300, width: 100, height: 50, date: '2024-01-02', copyright: 'Bob' }, { hue: 200 }),
  item('a.jpg', { fileSize: 100, width: 400, height: 400, date: '2023-05-01', copyright: '' }, { hue: 10 }),
  item('c.jpg', { fileSize: 0, width: 0, height: 0, date: '', copyright: 'Alice' }),
  item('(image)', { fileSize: 999, width: 900, height: 10 })
];

function sorted(run, key, direction) {
  run(`listSortKey=${JSON.stringify(key)}; listSortDirection=${JSON.stringify(direction)}`);
  return run(`__items.slice().sort(compareListItems).map((i) => i.fileName)`);
}

test('sort direction: default keeps each key\'s natural direction, asc/desc override it', () => {
  const { run, context } = loadContent();
  context.__items = ITEMS;
  assert.deepEqual([...sorted(run, 'fileName', 'default')], ['a.jpg', 'b.jpg', 'c.jpg', '(image)']);
  assert.deepEqual([...sorted(run, 'fileName', 'desc')], ['c.jpg', 'b.jpg', 'a.jpg', '(image)']);
  assert.deepEqual([...sorted(run, 'fileSize', 'default')], ['b.jpg', 'a.jpg', 'c.jpg', '(image)']);
  assert.deepEqual([...sorted(run, 'fileSize', 'asc')], ['a.jpg', 'b.jpg', 'c.jpg', '(image)'], 'missing size stays last');
  assert.deepEqual([...sorted(run, 'longEdge', 'asc')], ['b.jpg', 'a.jpg', 'c.jpg', '(image)']);
  assert.deepEqual([...sorted(run, 'date', 'default')], ['b.jpg', 'a.jpg', 'c.jpg', '(image)'], 'newest first');
  assert.deepEqual([...sorted(run, 'date', 'asc')], ['a.jpg', 'b.jpg', 'c.jpg', '(image)']);
  assert.deepEqual([...sorted(run, 'copyright', 'default')], ['c.jpg', 'b.jpg', 'a.jpg', '(image)'], 'A-Z, empty last');
  assert.deepEqual([...sorted(run, 'copyright', 'desc')], ['b.jpg', 'c.jpg', 'a.jpg', '(image)']);
  assert.deepEqual([...sorted(run, 'hue', 'default')], ['a.jpg', 'b.jpg', 'c.jpg', '(image)']);
  assert.deepEqual([...sorted(run, 'hue', 'desc')], ['b.jpg', 'a.jpg', 'c.jpg', '(image)'], 'missing stats stay last');
});

test('reversing flips the effective direction and returns to "default" at the natural one', () => {
  const { run } = loadContent();
  assert.equal(run(`nextSortDirection('fileName', 'default')`), 'desc');
  assert.equal(run(`nextSortDirection('fileName', 'desc')`), 'default');
  assert.equal(run(`nextSortDirection('fileSize', 'default')`), 'asc');
  assert.equal(run(`nextSortDirection('fileSize', 'asc')`), 'default');
  assert.equal(run(`nextSortDirection('hue', 'asc')`), 'desc');
});

test('direction toggle button, Shift+S and prefs round-trip', async () => {
  const { run } = loadContent({ images: [] });
  run('openOverlay()');
  assert.equal(run('sortDirectionBtnEl.dataset.direction'), 'asc');
  assert.equal(run('sortDirectionBtnEl.getAttribute("aria-label")'), 'Sort ascending');
  // fake-dom fires a target's own listener in both phases, so call it once directly.
  run('sortDirectionBtnEl.listeners.click[0].fn(new Event("click"))');
  assert.equal(run('listSortDirection'), 'desc');
  assert.equal(run('sortDirectionBtnEl.textContent'), '\u2193');
  assert.equal(run('ImageMetaPrefs.normalize(collectPrefs()).listSortDirection'), 'desc');
  assert.equal(run('runShortcutAction("reverseSort", {})'), true);
  assert.equal(run('listSortDirection'), 'default');
  run(`sortSelectEl.value='fileSize'; sortSelectEl.dispatchEvent(new Event('change',{bubbles:true}))`);
  assert.equal(run('sortDirectionBtnEl.dataset.direction'), 'desc', 'new key starts in its natural direction');
  run(`applyPrefsToState(ImageMetaPrefs.normalize({ listSortKey: 'date', listSortDirection: 'asc' }))`);
  assert.equal(run('getEffectiveSortDirection()'), 'asc');
});

test('prefs normalize listSortDirection and Shift+S resolves to reverseSort', () => {
  const P = globalThis.ImageMetaPrefs;
  assert.equal(P.normalize({}).listSortDirection, 'default');
  assert.equal(P.normalize({ listSortDirection: 'asc' }).listSortDirection, 'asc');
  assert.equal(P.normalize({ listSortDirection: 'up' }).listSortDirection, 'default');
  const S = globalThis.ImageMetaShortcuts;
  assert.equal(S.resolveShortcut({ key: 'S', shiftKey: true }), 'reverseSort');
  assert.equal(S.resolveShortcut({ key: 's' }), 'cycleSort');
});
