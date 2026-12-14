// ZIP export: entry names (R21), body sniffing (R16), single export (R8), progress and
// bounded concurrency/deadline (R15).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeEntryName, provisionalEntryName, sniffExportBody, MAX_ENTRY_NAME_CHARS } from '../modules/export-names.js';
import vm from 'node:vm';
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
  assert.equal(result.failureReasons.length, 4, 'one reason per failed item for the overlay status');
  assert.match(result.failureReasons[0], /Not an image \(text\/html\)/);
  assert.match(result.failureReasons[3], /blob: URLs/);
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

test('R8 a second concurrent ZIP export is rejected with "Export already running"; a later one works', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = await exportWorker(async () => { await gate; return { body: PNG, headers: { 'content-type': 'image/png' } }; });
  const first = w.exportZip([{ src: 'https://cdn.test/a.png' }]);
  await new Promise((r) => setImmediate(r));
  const second = await w.exportZip([{ src: 'https://cdn.test/b.png' }]);
  assert.equal(second.error, 'Export already running');
  assert.equal(second.code, 'EXPORT_BUSY');
  release();
  assert.equal((await first).started, 1);
  assert.equal((await w.exportZip([{ src: 'https://cdn.test/c.png' }])).started, 1);
  assert.equal(w.downloads.length, 2);
  // A failed export also releases the lock.
  const w2 = await exportWorker(async () => { throw new Error('net'); });
  assert.match((await w2.exportZip([{ src: 'https://cdn.test/x.png' }])).error, /No images/);
  assert.match((await w2.exportZip([{ src: 'https://cdn.test/x.png' }])).error, /No images/);
});

test('R15 export fetches 4 at a time, reports progress to the tab and keeps original order', async () => {
  let active = 0, peak = 0;
  const w = await exportWorker(async (url) => {
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, url.endsWith('0.png') ? 30 : 5));
    active--;
    return { body: PNG, headers: { 'content-type': 'image/png' } };
  });
  const images = Array.from({ length: 10 }, (_, i) => ({ src: `https://cdn.test/${i}.png` }));
  const result = await w.exportZip(images, { tab: { id: 42 } });
  assert.equal(result.started, 10);
  assert.equal(peak, 4);
  const progress = w.sent.map((s) => s.msg);
  assert.ok(w.sent.every((s) => s.tabId === 42 && s.msg.type === 'IMV_EXPORT_PROGRESS'));
  assert.deepEqual(progress.map((m) => m.done), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(progress.every((m) => m.total === 10));
  assert.deepEqual(w.zipOf().slice(0, 10).map((e) => e.name), images.map((_, i) => `${String(i + 1).padStart(3, '0')}_${i}.png`));
  // A closed tab (sendMessage rejects) must not break the export.
  const w2 = await exportWorker({ 'https://cdn.test/a.png': { body: PNG, headers: { 'content-type': 'image/png' } } },
    { tabs: { sendMessage: async () => { throw new Error('Could not establish connection. Receiving end does not exist.'); } } });
  assert.equal((await w2.exportZip([{ src: 'https://cdn.test/a.png' }])).started, 1);
});

test('R15 per-item timeout and the export deadline pack what finished and count the rest as failed', async () => {
  const hang = (_url, options) => new Promise((_, reject) => {
    options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
  const w = await exportWorker((url, options) => url.includes('slow') ? hang(url, options)
    : { body: PNG, headers: { 'content-type': 'image/png' } });
  vm.runInContext('EXPORT_LIMITS.itemTimeoutMs = 40; EXPORT_LIMITS.deadlineMs = 5000;', w.ctx);
  const r1 = await w.exportZip([{ src: 'https://cdn.test/ok.png' }, { src: 'https://cdn.test/slow.png' }]);
  assert.equal(r1.started, 1); assert.equal(r1.failed, 1);
  assert.match(summaryOf(w.zipOf()).items[1].error, /Timed out after/);
  // Deadline: slow items are aborted at the deadline, queued ones never start.
  vm.runInContext('EXPORT_LIMITS.itemTimeoutMs = 60000; EXPORT_LIMITS.deadlineMs = 60;', w.ctx);
  const imgs = [{ src: 'https://cdn.test/ok.png' }, ...Array.from({ length: 6 }, (_, i) => ({ src: `https://cdn.test/slow${i}.png` }))];
  const t0 = Date.now();
  const r2 = await w.exportZip(imgs);
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(r2.started, 1); assert.equal(r2.failed, 6); assert.equal(r2.timedOut, true);
  const items = summaryOf(w.zipOf()).items;
  assert.ok(items.slice(1).every((i) => /Export time limit/.test(i.error)), JSON.stringify(items.map((i) => i.error)));
  assert.equal(vm.runInContext('exportRunning', w.ctx), false);
});
