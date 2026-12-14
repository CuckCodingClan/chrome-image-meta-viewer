const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadContent, tick } = require('./content-harness.cjs');
require('../modules/shared.js');
const S = globalThis.ImageMetaShared;

const img = (i) => ({ src: `https://example.test/img-${i}.jpg`, alt: '', width: 0, height: 0, sourceKind: 'img' });
const okMeta = (msg) => ({ fetchInfo: { ok: true, contentType: 'image/jpeg' }, imageInfo: { format: 'jpeg', width: 100, height: 50 }, exif: {}, url: msg.url });

test('image count uses a proper plural', () => {
  assert.equal(S.formatImageCount(0), '0 images');
  assert.equal(S.formatImageCount(1), '1 image');
  assert.equal(S.formatImageCount(3), '3 images');
});

test('scan status line counts images without claiming which one is shown', async () => {
  for (const [images, expected] of [[[img(1)], 'Found 1 image.'], [[img(1), img(2), img(3)], 'Found 3 images.']]) {
    const { run } = loadContent({ images, sendMessage: async (msg) => okMeta(msg) });
    run('openOverlay()');
    await tick(20);
    assert.equal(run('statusEl.textContent'), expected);
    run(`scanNow(${JSON.stringify(images[images.length - 1].src)})`);
    await tick(20);
    assert.equal(run('statusEl.textContent'), expected, 'selected image: same neutral text');
  }
});
