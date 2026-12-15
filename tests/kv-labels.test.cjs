const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadContent } = require('./content-harness.cjs');

test('humanizeKey turns camelCase data keys into sentence-case labels', () => {
  const { run } = loadContent();
  const h = (k) => run(`humanizeKey(${JSON.stringify(k)})`);
  assert.equal(h('bitDepthPerChannel'), 'Bit depth per channel');
  assert.equal(h('colorProfileName'), 'Color profile name');
  assert.equal(h('embeddedXmp'), 'Embedded XMP');
  assert.equal(h('dpi'), 'DPI');
  assert.equal(h('imageURL'), 'Image URL');
  assert.equal(h('Captured'), 'Captured', 'already a label');
  assert.equal(h('XMP Title'), 'XMP Title');
  assert.equal(h('File modified (server)'), 'File modified (server)');
  assert.equal(h(''), '');
});

test('key/value sections show labels but keep raw data-key attributes', () => {
  const { run } = loadContent();
  run(`var __card = createKeyValueSection('Image', { fileName: 'a.jpg', sourceUrl: 'https://example.test/very/long/a.jpg', aspectRatio: '4:3', bitDepth: 8, Captured: '2024' })`);
  const rows = run(`__card.querySelectorAll('.imv-kv-row').map((r) => [r.dataset.key, r.querySelector('.imv-kv-key').textContent])`);
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
    ['fileName', 'File name'], ['sourceUrl', 'Source URL'], ['aspectRatio', 'Aspect ratio'], ['bitDepth', 'Bit depth'], ['Captured', 'Captured']
  ]);
  // fake-dom has no attribute/descendant selectors: find rows by dataset.
  run(`var __row = (k) => __card.querySelectorAll('.imv-kv-row').find((r) => r.dataset.key === k)`);
  assert.equal(run(`__row('sourceUrl').querySelector('.imv-kv-value').title`), 'https://example.test/very/long/a.jpg');
  run(`applyKvLabels(__card)`);
  assert.equal(run(`__row('fileName').querySelector('.imv-kv-key').textContent`), 'File name', 'idempotent');
  run(`var __inline = createInlineKeyValueList({ 'Avg Brightness': '50%', lumaRange: '1-99%' })`);
  assert.deepEqual(JSON.parse(JSON.stringify(run(`__inline.querySelectorAll('.imv-kv-key').map((k) => k.textContent)`))), ['Avg Brightness', 'Luma range']);
});
