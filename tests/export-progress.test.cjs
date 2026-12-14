// ZIP export progress/outcome formatting and button state (modules/export-progress.js),
// plus the content.js hooks: progress label, disabled buttons, close, EXPORT_BUSY.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../modules/export-progress.js');
const P = globalThis.ImageMetaExportProgress;
const { createDocument } = require('./fake-dom.cjs');
const { loadContent, tick } = require('./content-harness.cjs');

test('formatProgress shows done/total with an ellipsis and clamps bad input', () => {
  assert.equal(P.formatProgress(12, 40), 'Exporting 12/40\u2026');
  assert.equal(P.formatProgress(0, 3), 'Exporting 0/3\u2026');
  assert.equal(P.formatProgress(9, 4), 'Exporting 4/4\u2026');
  assert.equal(P.formatProgress(undefined, 'x'), 'Exporting 0/0\u2026');
});

test('shortReason maps service-worker failure texts to short labels', () => {
  assert.equal(P.shortReason('Not an image (text/html).'), 'not an image');
  assert.equal(P.shortReason('Timed out after 30 s.'), 'timeout');
  assert.equal(P.shortReason('Export time limit (240 s) reached before this image finished.'), 'export time limit');
  assert.equal(P.shortReason('Fetch failed with status 404.'), 'HTTP 404');
  assert.equal(P.shortReason('Error: blob: URLs created by the page cannot be read by the extension service worker.'), 'blob: URL unsupported');
  assert.equal(P.shortReason('Empty response body.'), 'empty response');
  assert.equal(P.shortReason('TypeError: Failed to fetch'), 'network error');
  assert.equal(P.shortReason('Error: Image exceeds the 64 MiB fetch limit.'), 'over 64 MiB');
  assert.equal(P.shortReason(''), 'unknown error');
  assert.equal(P.shortReason('Something Odd happened.'), 'something Odd happened');
  assert.equal(P.shortReason('x'.repeat(100)).length, 60);
});

test('groupReasons counts duplicates, most frequent first, ties in first-seen order', () => {
  const reasons = ['Timed out after 30 s.', 'Not an image (text/html).', 'Fetch failed with status 403.',
    'Not an image (application/json).', 'Timed out after 30 s.', 'Not an image (image/jpeg).'];
  assert.deepEqual(P.groupReasons(reasons), [
    { label: 'not an image', count: 3 }, { label: 'timeout', count: 2 }, { label: 'HTTP 403', count: 1 }]);
  assert.equal(P.formatReasons(reasons), '3\u00d7 not an image, 2\u00d7 timeout, HTTP 403');
  assert.deepEqual(P.groupReasons(undefined), []);
});

test('formatOutcome summarises success, failures, errors and EXPORT_BUSY', () => {
  assert.equal(P.formatOutcome({ started: 38, failed: 2, total: 40,
    failureReasons: ['Not an image (text/html).', 'Timed out after 30 s.'] }), 'ZIP started: 38/40 images (2 failed: not an image, timeout)');
  assert.equal(P.formatOutcome({ started: 5, failed: 0, total: 5 }), 'ZIP started: 5/5 images');
  assert.equal(P.formatOutcome({ started: 1, total: 1 }), 'ZIP started: 1/1 image');
  assert.equal(P.formatOutcome({ started: 3, failed: 1 }, 4), 'ZIP started: 3/4 images (1 failed)', 'older SW without reasons');
  assert.equal(P.formatOutcome({ started: 0, failed: 2, total: 2, error: 'No images could be fetched.',
    failureReasons: ['Timed out after 30 s.', 'Timed out after 30 s.'] }), 'ZIP export failed: No images could be fetched. (2 failed: 2\u00d7 timeout)');
  assert.equal(P.formatOutcome({ started: 0, failed: 0, total: 3, error: 'Export already running', code: 'EXPORT_BUSY' }), 'Export already running.');
  assert.equal(P.formatOutcome(new Error('port closed')), 'ZIP export failed: port closed');
  assert.equal(P.formatOutcome(undefined, 2), 'ZIP started: 0/2 images');
});

test('controller disables tracked buttons, shows progress, restores label/state on end', () => {
  const doc = createDocument();
  const all = doc.createElement('button');
  all.appendChild(doc.createElement('img'));
  all.appendChild(doc.createTextNode('Download All'));
  const sel = doc.createElement('button');
  sel.textContent = 'Download';
  doc.body.appendChild(all); doc.body.appendChild(sel);
  const c = P.createController();
  c.track(all); c.track(sel);
  assert.equal(c.progress(1, 2), null, 'ignored while idle');
  c.begin(40);
  assert.equal(all.disabled, true); assert.equal(sel.disabled, true);
  assert.equal(c.progress(12, 40), 'Exporting 12/40\u2026');
  assert.equal(all.textContent, 'Exporting 12/40\u2026');
  assert.equal(all.children[0].tagName, 'IMG', 'icon kept');
  assert.equal(sel.textContent, 'Exporting 12/40\u2026');
  const late = doc.createElement('button'); late.textContent = 'Download';
  doc.body.appendChild(late);
  c.track(late);
  assert.equal(late.disabled, true, 'button built during an export starts busy');
  c.end();
  assert.equal(all.disabled, false); assert.equal(all.textContent, 'Download All');
  assert.equal(sel.textContent, 'Download'); assert.equal(late.textContent, 'Download');
  assert.equal(c.progress(13, 40), null);
});

function img(i) { return { src: `https://example.test/img-${i}.jpg`, width: 10, height: 10, sourceKind: 'img' }; }
// The overlay renders inside the host's shadow root (R10); search there and in the document.
const findButton = (document, text) => {
  const host = document.documentElement.querySelectorAll('#imv-overlay-host')[0];
  const scopes = [host?.shadowRoot, document.documentElement].filter(Boolean);
  for (const scope of scopes) {
    const hit = scope.querySelectorAll('button').find((b) => b.textContent === text);
    if (hit) return hit;
  }
  return undefined;
};

test('content.js: Download All shows progress, is disabled, then shows the grouped outcome', async () => {
  let release, request;
  const { run, document, context } = loadContent({ images: [img(1), img(2), img(3)],
    sendMessage: (msg) => msg.type === 'DOWNLOAD_IMAGES_ZIP' ? (request = msg, new Promise((r) => { release = r; })) : new Promise(() => {}) });
  run('openOverlay()');
  await tick(5);
  const btn = findButton(document, 'Download All');
  const selBtn = findButton(document, 'Download');
  assert.ok(btn && selBtn, 'Download All and selection-bar Download buttons');
  run('downloadAllImages()');
  assert.equal(request.images.length, 3);
  assert.equal(btn.disabled, true);
  assert.equal(selBtn.disabled, true);
  context.__onMessage({ type: 'IMV_EXPORT_PROGRESS', done: 2, total: 3 }, {}, () => {});
  assert.equal(btn.textContent, 'Exporting 2/3\u2026');
  assert.equal(selBtn.textContent, 'Exporting 2/3\u2026');
  release({ started: 2, failed: 1, total: 3, failureReasons: ['Not an image (text/html).'] });
  await tick(5);
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, 'Download All');
  assert.equal(selBtn.disabled, false);
  assert.equal(selBtn.textContent, 'Download');
  assert.equal(run('statusEl.textContent'), 'ZIP started: 2/3 images (1 failed: not an image)');
});

test('content.js: EXPORT_BUSY says "Export already running"; closing re-enables and ignores progress', async () => {
  let release;
  const { run, document, context } = loadContent({ images: [img(1), img(2)],
    sendMessage: (msg) => msg.type === 'DOWNLOAD_IMAGES_ZIP' ? new Promise((r) => { release = r; }) : new Promise(() => {}) });
  run('openOverlay()');
  await tick(5);
  run('downloadAllImages()');
  release({ started: 0, failed: 0, total: 2, error: 'Export already running', code: 'EXPORT_BUSY' });
  await tick(5);
  assert.equal(run('statusEl.textContent'), 'Export already running.');
  const btn = findButton(document, 'Download All');
  run('downloadAllImages()');
  assert.equal(btn.disabled, true);
  run('closeOverlay()');
  assert.equal(btn.disabled, false, 're-enabled on close');
  assert.doesNotThrow(() => context.__onMessage({ type: 'IMV_EXPORT_PROGRESS', done: 1, total: 2 }, {}, () => {}));
  assert.equal(btn.textContent, 'Download All', 'progress after close is ignored');
  release({ started: 2, total: 2 });
  await tick(5);
});
