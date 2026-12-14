// ZIP export: entry names (R21), body sniffing (R16), single export (R8), progress and
// bounded concurrency/deadline (R15).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeEntryName, provisionalEntryName, sniffExportBody, MAX_ENTRY_NAME_CHARS } from '../modules/export-names.js';
import { loadServiceWorker, readZip } from './sw-harness.mjs';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000050001', 'hex');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0, 0, 0, 0, 0x3b])]);
const HTML = Buffer.from('<!doctype html><html><body>Please log in</body></html>');
const utf8 = (s) => Buffer.byteLength(s);

async function exportWorker(routes, { tabs, downloads = [] } = {}) {
  const fetch = async (url, options = {}) => {
    const route = typeof routes === 'function' ? routes : (u) => routes[u];
    const r = await route(url, options);
    if (!r) return new Response('missing', { status: 404 });
    if (r instanceof Response) return r;
    return new Response(r.body, { status: r.status || 200, headers: r.headers || {} });
  };
  const sent = [];
  const chrome = {
    downloads: { download: async (opts) => { downloads.push(opts); return downloads.length; } },
    tabs: tabs || { sendMessage: async (tabId, msg) => { sent.push({ tabId, msg }); } }
  };
  const w = await loadServiceWorker({ fetch, chrome });
  const exportZip = (images, sender = { tab: { id: 7 } }) =>
    new Promise((resolve) => w.listener({ type: 'DOWNLOAD_IMAGES_ZIP', images }, sender, resolve));
  const zipOf = (i = downloads.length - 1) => readZip(new Uint8Array(Buffer.from(downloads[i].url.split(',')[1], 'base64')));
  return { ...w, exportZip, downloads, sent, zipOf };
}
const summaryOf = (entries) => JSON.parse(entries.find((e) => e.name === 'metadata/summary.json').data.toString('utf8'));

test('R21 entry names: capped, sanitized, extension from sniffed type, data: URLs get image-<n>', () => {
  const used = new Set();
  const dataName = makeEntryName(`data:image/png;base64,${'A'.repeat(200000)}`, 4, 'png', used);
  assert.equal(dataName, 'image-5.png');
  const long = makeEntryName(`https://cdn.test/${'x'.repeat(300)}.jpg`, 0, 'jpg', used);
  assert.ok(long.length <= MAX_ENTRY_NAME_CHARS && long.endsWith('.jpg') && long.startsWith('001_x'), long);
  const multi = makeEntryName(`https://cdn.test/${encodeURIComponent('ü'.repeat(120))}`, 1, 'webp', used);
  assert.ok(utf8(multi) <= MAX_ENTRY_NAME_CHARS && multi.endsWith('.webp'), multi);
  assert.equal(makeEntryName('https://cdn.test/photo.jpg?w=200', 2, 'png', used), '003_photo.png');
  assert.equal(makeEntryName('https://cdn.test/a%2F..%5Cb%3A.png', 3, 'png', used), '004_a_.._b_.png');
  assert.equal(makeEntryName('blob:https://x.test/1234-uuid', 6, 'gif', used), 'image-7.gif');
  assert.equal(makeEntryName('https://cdn.test/', 7, '', used), '008_image.jpg');
  // Dedupe (case-insensitive) when generated names collide.
  const d = new Set();
  assert.equal(makeEntryName('data:,x', 0, 'png', d), 'image-1.png');
  assert.equal(makeEntryName('data:,x', 0, 'PNG', d), 'image-1-2.png');
  assert.equal(provisionalEntryName('https://cdn.test/raw.webp', 0), '001_raw.webp');
});

test('R21 exported archive: names from sniffed bytes, unique, valid central directory and unzip -t', async () => {
  const big = `data:image/png;base64,${PNG.toString('base64')}${'A'.repeat(100000)}`;
  const w = await exportWorker({
    'https://cdn.test/no-extension': { body: PNG, headers: { 'content-type': 'application/octet-stream' } },
    'https://cdn.test/wrong.jpg': { body: GIF, headers: { 'content-type': 'image/jpeg' } },
    [big]: { body: PNG, headers: { 'content-type': 'image/png' } },
    [`https://cdn.test/${'y'.repeat(400)}.jpeg`]: { body: JPEG, headers: { 'content-type': 'image/jpeg' } }
  });
  const result = await w.exportZip(['https://cdn.test/no-extension', 'https://cdn.test/wrong.jpg', big,
    `https://cdn.test/${'y'.repeat(400)}.jpeg`].map((src) => ({ src })));
  assert.equal(result.started, 4, JSON.stringify(result));
  const entries = w.zipOf();
  const names = entries.map((e) => e.name);
  assert.deepEqual(names.slice(0, 3), ['001_no-extension.png', '002_wrong.gif', 'image-3.png']);
  assert.ok(names[3].startsWith('004_yyy') && names[3].endsWith('.jpg') && names[3].length <= 100);
  assert.equal(new Set(names).size, names.length);
  for (const e of entries) assert.ok(utf8(e.name) <= 100);
  assert.deepEqual(summaryOf(entries).items.map((i) => i.fileName), names.slice(0, 4));
  try {
    const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'imv-zip-'));
    const file = path.join(dir, 'export.zip');
    writeFileSync(file, Buffer.from(w.downloads[0].url.split(',')[1], 'base64'));
    assert.match(execFileSync('unzip', ['-tq', file], { encoding: 'utf8' }), /No errors detected/);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // unzip not installed: central directory already validated
  }
});

test('R16 non-image bodies (200 text/html, JSON) are skipped with a reason; blob: is reported as unsupported', async () => {
  const w = await exportWorker({
    'https://cdn.test/ok.jpg': { body: JPEG, headers: { 'content-type': 'image/jpeg' } },
    'https://cdn.test/login.jpg': { body: HTML, headers: { 'content-type': 'text/html; charset=utf-8' } },
    'https://cdn.test/lying.jpg': { body: HTML, headers: { 'content-type': 'image/jpeg' } },
    'https://cdn.test/api.png': { body: Buffer.from('{"error":1}'), headers: { 'content-type': 'application/json' } },
    'https://cdn.test/svg': { body: Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'), headers: { 'content-type': 'image/svg+xml' } }
  });
  const srcs = ['ok.jpg', 'login.jpg', 'lying.jpg', 'api.png', 'svg'].map((n) => `https://cdn.test/${n}`);
  const result = await w.exportZip([...srcs, 'blob:https://page.test/0b1c'].map((src) => ({ src })));
  assert.equal(result.started, 2, JSON.stringify(result));
  assert.equal(result.failed, 4);
  const entries = w.zipOf();
  assert.deepEqual(entries.map((e) => e.name).slice(0, 2), ['001_ok.jpg', '005_svg.svg']);
  const items = summaryOf(entries).items;
  assert.match(items[1].error, /Not an image \(text\/html\)/);
  assert.match(items[2].error, /Not an image \(image\/jpeg\)/);
  assert.match(items[3].error, /Not an image \(application\/json\)/);
  assert.match(items[5].error, /blob: URLs created by the page cannot be read/);
  assert.equal(sniffExportBody(new Uint8Array(0), 'image/png').ok, false);
  assert.equal(sniffExportBody(new Uint8Array([1, 2, 3]), 'image/x-unknown').ext, 'xunkn');
});
