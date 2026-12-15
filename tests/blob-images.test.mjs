// R16/R22 blob: images: bytes read page-side, parsed by the worker (PARSE_IMAGE_BYTES)
// and packed into the ZIP from inline bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadServiceWorker, readZip } from './sw-harness.mjs';

const require = createRequire(import.meta.url);
const { loadContent } = require('./content-harness.cjs');

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000070000000508060000001f15c4890000000d49444154789c6300010000050001', 'hex');

const ask = (listener, msg) => new Promise((resolve) => listener(msg, { tab: { id: 1 } }, resolve));

test('PARSE_IMAGE_BYTES answers in the GET_IMAGE_METADATA shape', async () => {
  const { listener } = await loadServiceWorker({ fetch: async () => { throw new Error('no fetch for page bytes'); } });
  const reply = await ask(listener, { type: 'PARSE_IMAGE_BYTES', url: 'blob:https://x.test/1', base64: PNG.toString('base64'), contentType: 'image/png' });
  assert.equal(reply.url, 'blob:https://x.test/1');
  assert.equal(reply.fetchInfo.ok, true);
  assert.equal(reply.fetchInfo.contentType, 'image/png');
  assert.equal(reply.fetchInfo.contentLength, String(PNG.length));
  assert.equal(reply.imageInfo.format, 'png');
  assert.equal(reply.imageInfo.width, 7);
  assert.equal(reply.imageInfo.height, 5);
  assert.equal(reply.imageDataUrl, '');
  assert.ok(reply.exif && typeof reply.exif === 'object');
});

test('ZIP export packs blob: images from page-side bytes', async () => {
  const downloads = [];
  const { listener } = await loadServiceWorker({
    fetch: async () => { throw new Error('worker must not fetch blob:'); },
    chrome: { downloads: { download: async (o) => { downloads.push(o); return 1; } }, tabs: { sendMessage: async () => {} } }
  });
  const result = await ask(listener, { type: 'DOWNLOAD_IMAGES_ZIP', images: [
    { src: 'blob:https://x.test/abc', pageBytesBase64: PNG.toString('base64'), pageContentType: 'image/png' },
    { src: 'blob:https://x.test/unread' }
  ] });
  assert.equal(result.started, 1, JSON.stringify(result));
  assert.equal(result.failed, 1);
  const entries = readZip(new Uint8Array(Buffer.from(downloads[0].url.split(',')[1], 'base64')));
  const img = entries.find((e) => e.name === 'image-1.png');
  assert.ok(img, entries.map((e) => e.name).join());
  assert.deepEqual(Buffer.from(img.data), PNG);
});

function pageWithBlob(bytes, type, sent) {
  return loadContent({
    fetch: async (url) => {
      if (!String(url).startsWith('blob:')) return { ok: true, text: async () => '' };
      if (url.endsWith('revoked')) throw new TypeError('Failed to fetch');
      return { blob: async () => ({ size: bytes.length, type, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }) };
    },
    sendMessage: async (msg) => { sent.push(msg); return { url: msg.url, fetchInfo: { ok: true }, imageInfo: { format: 'png' } }; }
  });
}

test('content script reads blob: bytes itself and sends PARSE_IMAGE_BYTES', async () => {
  const sent = [];
  const { run, context } = pageWithBlob(new Uint8Array(PNG), 'image/png', sent);
  context.btoa = btoa;
  const meta = await run(`requestImageMetadata({ type: 'GET_IMAGE_METADATA', url: 'blob:https://example.test/1', includeDataUrl: true }, true)`);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'PARSE_IMAGE_BYTES');
  assert.equal(sent[0].contentType, 'image/png');
  assert.equal(Buffer.from(sent[0].base64, 'base64').equals(PNG), true);
  assert.equal(meta.imageInfo.format, 'png');
});

test('revoked blob: gives a readable fetch error and no worker call', async () => {
  const sent = [];
  const { run, context } = pageWithBlob(new Uint8Array(PNG), 'image/png', sent);
  context.btoa = btoa;
  const meta = await run(`requestImageMetadata({ type: 'GET_IMAGE_METADATA', url: 'blob:https://example.test/revoked' })`);
  assert.equal(sent.length, 0);
  assert.match(meta.fetchInfo.error, /blob: URL could not be read/);
});

test('export attaches page bytes for blob: images only', async () => {
  const sent = [];
  const { run, context } = pageWithBlob(new Uint8Array(PNG), 'image/png', sent);
  context.btoa = btoa;
  const out = await run(`attachPageBytesForExport([{ src: 'https://example.test/a.jpg' }, { src: 'blob:https://example.test/1' }, { src: 'blob:https://example.test/revoked' }])`);
  assert.equal(out[0].pageBytesBase64, undefined);
  assert.equal(out[1].pageBytesBase64, PNG.toString('base64'));
  assert.equal(out[1].pageContentType, 'image/png');
  assert.equal(out[2].pageBytesBase64, undefined);
});
