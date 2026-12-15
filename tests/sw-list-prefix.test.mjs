// P1: list metadata from a Range/prefix fetch must equal list metadata from the full body.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { parseImageInfo } from '../modules/image-parsers/index.js';
import { extractExif } from '../modules/exif.js';
import { assessPrefix, prepareListPrefix } from '../modules/prefix-rules.js';
import { loadServiceWorker } from './sw-harness.mjs';

const require = createRequire(import.meta.url);
require('../modules/shared.js');
const { toListMetadata } = globalThis.ImageMetaShared;
const FIXTURE_DIR = new URL('./fixtures/', import.meta.url).pathname;

// ---------- generated test images ----------
const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = ~0; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
function pngChunk(type, data = Buffer.alloc(0)) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length); out.write(type, 4); data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out;
}
const XMP = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Prefix title</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>Jane Doe</rdf:li></rdf:Seq></dc:creator><dc:subject><rdf:Bag><rdf:li>alpha</rdf:li><rdf:li>beta</rdf:li></rdf:Bag></dc:subject></rdf:Description></rdf:RDF></x:xmpmeta>';
function makePng({ idatBytes = 200000 } = {}) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1234); ihdr.writeUInt32BE(567, 4); ihdr[8] = 8; ihdr[9] = 6;
  const phys = Buffer.alloc(9); phys.writeUInt32BE(11811); phys.writeUInt32BE(11811, 4); phys[8] = 1;
  const itxt = Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0\0\0\0'), Buffer.from(XMP)]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', ihdr), pngChunk('pHYs', phys),
    pngChunk('iTXt', itxt), pngChunk('IDAT', Buffer.alloc(idatBytes, 7)), pngChunk('IEND')]);
}
function makeGif() {
  const head = Buffer.alloc(13); head.write('GIF89a'); head.writeUInt16LE(321, 6); head.writeUInt16LE(123, 8); head[10] = 0;
  const frame = Buffer.concat([Buffer.from([0x2c, 0, 0, 0, 0, 0x41, 1, 0x7b, 0, 0, 2]), Buffer.from([255]), Buffer.alloc(255, 1), Buffer.from([0])]);
  return Buffer.concat([head, ...Array(400).fill(frame), Buffer.from([0x3b])]);
}
const riff = (chunks) => { const body = Buffer.concat([Buffer.from('WEBP'), ...chunks]); const h = Buffer.alloc(8); h.write('RIFF'); h.writeUInt32LE(body.length, 4); return Buffer.concat([h, body]); };
const webpChunk = (type, data) => { const h = Buffer.alloc(8); h.write(type); h.writeUInt32LE(data.length, 4); return Buffer.concat([h, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]); };
function makeWebpLossy() {
  const d = Buffer.alloc(150000, 3); d[3] = 0x9d; d[4] = 0x01; d[5] = 0x2a; d.writeUInt16LE(800, 6); d.writeUInt16LE(600, 8);
  return riff([webpChunk('VP8 ', d)]);
}
function makeWebpLossless() {
  const d = Buffer.alloc(150001, 5); d[0] = 0x2f; d.writeUInt32LE((639) | (479 << 14) | 0x10000000, 1);
  return riff([webpChunk('VP8L', d)]);
}
function makeWebpExtended(flags, extra = []) {
  const x = Buffer.alloc(10); x[0] = flags; x.writeUIntLE(1023, 4, 3); x.writeUIntLE(767, 7, 3);
  const d = Buffer.alloc(150000, 3); d[3] = 0x9d; d[4] = 0x01; d[5] = 0x2a; d.writeUInt16LE(1024, 6); d.writeUInt16LE(768, 8);
  return riff([webpChunk('VP8X', x), webpChunk('VP8 ', d), ...extra]);
}
const box = (type, data = Buffer.alloc(0)) => { const o = Buffer.alloc(8 + data.length); o.writeUInt32BE(o.length); o.write(type, 4); data.copy(o, 8); return o; };
function makeAvif() {
  const ispe = box('ispe', Buffer.from([0, 0, 0, 0, 0, 0, 7, 128, 0, 0, 4, 56]));
  const pixi = box('pixi', Buffer.from([0, 0, 0, 0, 3, 10, 10, 10]));
  const colr = box('colr', Buffer.from([...Buffer.from('nclx'), 0, 9, 0, 16, 0, 9, 0x80]));
  const meta = box('meta', Buffer.concat([Buffer.alloc(4), box('hdlr', Buffer.alloc(20)), box('iprp', box('ipco', Buffer.concat([ispe, pixi, colr])))]));
  return Buffer.concat([box('ftyp', Buffer.from('avif\0\0\0\0avifmif1')), meta, box('mdat', Buffer.alloc(300000, 9))]);
}
// JPEG whose APP2 ICC segments push SOF0 past the first 64 KiB window.
function makeBigHeaderJpeg(fixture) {
  const icc = [];
  for (let i = 0; i < 3; i++) {
    const payload = Buffer.concat([Buffer.from('ICC_PROFILE\0'), Buffer.from([i + 1, 3]), Buffer.alloc(40000, i)]);
    const h = Buffer.from([0xff, 0xe2, 0, 0]); h.writeUInt16BE(payload.length + 2, 2); icc.push(h, payload);
  }
  return Buffer.concat([fixture.subarray(0, 2), ...icc, fixture.subarray(2)]);
}

const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
function fullMeta(bytes, contentType) {
  const buf = ab(bytes);
  return toListMetadata({ exif: extractExif(buf), imageInfo: parseImageInfo(buf, contentType),
    fetchInfo: { contentType, contentLength: String(bytes.length), lastModified: '' } });
}

// ---------- fake HTTP server ----------
function makeServer(bytes, { range = true, chunk = 8192, contentType = 'image/jpeg', lengthHeader = true } = {}) {
  const stats = { requests: 0, bytesServed: 0, ranges: [] };
  const fetch = async (_url, options = {}) => {
    stats.requests++;
    const header = options.headers?.Range || options.headers?.range;
    let start = 0, end = bytes.length - 1, status = 200;
    const headers = { 'content-type': contentType };
    if (range && header) {
      const m = /bytes=(\d+)-(\d*)/.exec(header);
      start = Number(m[1]); end = Math.min(m[2] ? Number(m[2]) : end, bytes.length - 1); status = 206;
      headers['content-range'] = `bytes ${start}-${end}/${bytes.length}`;
      stats.ranges.push(header);
    }
    if (lengthHeader) headers['content-length'] = String(end - start + 1);
    let pos = start;
    const body = new ReadableStream({
      pull(controller) {
        if (pos > end) { controller.close(); return; }
        const next = Math.min(pos + chunk, end + 1);
        stats.bytesServed += next - pos;
        controller.enqueue(new Uint8Array(bytes.subarray(pos, next))); pos = next;
      }
    }, { highWaterMark: 0 });
    return new Response(body, { status, headers });
  };
  return { fetch, stats };
}
const listRequest = (listener, url, sender = {}) =>
  new Promise((resolve) => listener({ type: 'GET_IMAGE_METADATA', url, listOnly: true }, sender, resolve));

async function cases() {
  const out = [];
  const names = (await readdir(FIXTURE_DIR).catch(() => [])).filter((n) => /\.jpe?g$/i.test(n));
  assert.ok(names.length >= 2, 'JPEG fixtures present in tests/fixtures');
  for (const n of names) out.push({ name: n, bytes: await readFile(FIXTURE_DIR + n), type: 'image/jpeg' });
  out.push({ name: 'jpeg-icc-over-64k', bytes: makeBigHeaderJpeg(out[0].bytes), type: 'image/jpeg' });
  out.push({ name: 'png-xmp', bytes: makePng(), type: 'image/png' });
  out.push({ name: 'gif-400-frames', bytes: makeGif(), type: 'image/gif' });
  out.push({ name: 'webp-lossy', bytes: makeWebpLossy(), type: 'image/webp' });
  out.push({ name: 'webp-lossless', bytes: makeWebpLossless(), type: 'image/webp' });
  out.push({ name: 'webp-vp8x-plain', bytes: makeWebpExtended(0x10), type: 'image/webp' });
  out.push({ name: 'webp-vp8x-xmp', bytes: makeWebpExtended(0x04, [webpChunk('XMP ', Buffer.from(XMP))]), type: 'image/webp', full: true });
  out.push({ name: 'avif', bytes: makeAvif(), type: 'image/avif' });
  return out;
}

test('P1 prefix rules: list metadata from the minimal prefix equals the full parse', async () => {
  for (const c of await cases()) {
    const expected = fullMeta(c.bytes, c.type);
    assert.ok(expected.width > 0, `${c.name} has dimensions`);
    let n = 12, verdict;
    while ((verdict = assessPrefix(c.bytes.subarray(0, n))).state === 'more') n = Math.max(verdict.need, n + 1);
    if (c.full) { assert.equal(verdict.state, 'full', c.name); continue; }
    assert.equal(verdict.state, 'done', c.name);
    assert.ok(n < c.bytes.length, `${c.name}: prefix ${n} < ${c.bytes.length}`);
    const buf = prepareListPrefix(c.bytes.subarray(0, n));
    const got = toListMetadata({ exif: extractExif(buf), imageInfo: parseImageInfo(buf, c.type),
      fetchInfo: { contentType: c.type, contentLength: String(c.bytes.length), lastModified: '' } });
    assert.deepEqual(got, expected, c.name);
    if (c.type === 'image/jpeg') {
      // JPEG header fields all precede SOS: the whole imageInfo/EXIF is identical.
      assert.deepEqual(parseImageInfo(buf, c.type), parseImageInfo(ab(c.bytes), c.type), c.name);
      assert.deepEqual(extractExif(buf), extractExif(ab(c.bytes)), c.name);
    }
  }
});

test('P1 SW listOnly: Range 206 and 200-stream-cancel give the full-parse list metadata with far fewer bytes', async () => {
  for (const c of await cases()) {
    const expected = fullMeta(c.bytes, c.type);
    for (const mode of [{ range: true }, { range: false }, { range: false, lengthHeader: false }]) {
      const server = makeServer(c.bytes, { ...mode, contentType: c.type });
      const { listener } = await loadServiceWorker({ fetch: server.fetch });
      const res = await listRequest(listener, `https://img.test/${c.name}`);
      const label = `${c.name} ${JSON.stringify(mode)}`;
      assert.equal(res.fetchInfo.ok, true, label);
      assert.equal(res.fetchInfo.listOnly, true, label);
      const meta = toListMetadata(res);
      if (mode.lengthHeader === false && res.fetchInfo.partial) {
        // Size is unknown without Content-Length/Content-Range; everything else matches.
        assert.equal(meta.fileSize, 0, label);
        assert.deepEqual({ ...meta, fileSize: expected.fileSize }, expected, label);
      } else {
        assert.deepEqual(meta, expected, label);
      }
      if (!c.full) assert.ok(server.stats.bytesServed <= Math.max(140000, c.bytes.length / 2), `${label}: served ${server.stats.bytesServed} of ${c.bytes.length}`);
    }
  }
});

test('P1 prefix results are cached under a separate key; details still fetch the full body', async () => {
  const bytes = await readFile(FIXTURE_DIR + 'photo-a.jpg');
  const server = makeServer(bytes);
  const { listener, ctx } = await loadServiceWorker({ fetch: server.fetch });
  const url = 'https://img.test/a.jpg';
  await listRequest(listener, url);
  await listRequest(listener, url);
  assert.equal(server.stats.requests, 1, 'second list request served from the list cache');
  assert.deepEqual(server.stats.ranges, ['bytes=0-65535']);
  const detail = await new Promise((r) => listener({ type: 'GET_IMAGE_METADATA', url, includeDataUrl: true }, {}, r));
  assert.equal(server.stats.requests, 2, 'details never reuse the prefix entry');
  assert.equal(Buffer.from(detail.imageDataUrl.split(',')[1], 'base64').length, bytes.length);
  assert.equal(detail.fetchInfo.listOnly, undefined);
  const keys = vm.runInContext('[...metadataCache.keys()]', ctx);
  assert.equal(keys.filter((k) => k.startsWith('list:')).length, 1);
  assert.equal(keys.length, 2);
  // With a full entry cached, list requests reuse it instead of fetching again.
  vm.runInContext('for (const k of [...metadataCache.keys()]) if (k.startsWith("list:")) removeMetadataEntry(k);', ctx);
  await listRequest(listener, url);
  assert.equal(server.stats.requests, 2);
});

test('P1 a 64 KiB+ JPEG header grows the Range window by declared segment lengths', async () => {
  const bytes = makeBigHeaderJpeg(await readFile(FIXTURE_DIR + 'photo-b.jpg'));
  const server = makeServer(bytes);
  const { listener } = await loadServiceWorker({ fetch: server.fetch });
  const res = await listRequest(listener, 'https://img.test/icc.jpg');
  assert.equal(server.stats.ranges.length, 2);
  assert.match(server.stats.ranges[1], /^bytes=65536-/);
  assert.equal(res.fetchInfo.contentLength, String(bytes.length));
  assert.deepEqual(toListMetadata(res), fullMeta(bytes, 'image/jpeg'));
});

test('P1 TIFF/unknown and WebP with EXIF/XMP fall back to a full body; HTTP errors stay errors', async () => {
  const tiff = Buffer.alloc(200000); tiff.write('II'); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8); tiff.writeUInt16LE(0x100, 10); tiff.writeUInt16LE(4, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt32LE(640, 18);
  const server = makeServer(tiff, { contentType: 'image/tiff' });
  const { listener } = await loadServiceWorker({ fetch: server.fetch });
  const res = await listRequest(listener, 'https://img.test/a.tif');
  assert.equal(res.exif.ImageWidth, 640);
  assert.equal(res.fetchInfo.partial, false);
  assert.equal(res.fetchInfo.contentLength, String(tiff.length));
  const { listener: l2 } = await loadServiceWorker({ fetch: async () => new Response('nope', { status: 404 }) });
  const err = await listRequest(l2, 'https://img.test/missing.jpg');
  assert.equal(err.fetchInfo.ok, false); assert.equal(err.fetchInfo.status, 404);
});

test('P1 a 200 response advertising more than 64 MiB still yields list metadata from its header', async () => {
  const head = await readFile(FIXTURE_DIR + 'photo-b.jpg');
  let served = 0;
  const fetch = async () => new Response(new ReadableStream({
    pull(c) { const part = head.subarray(served, served + 4096); served += part.length; if (part.length) c.enqueue(new Uint8Array(part)); else c.close(); }
  }, { highWaterMark: 0 }), { headers: { 'content-type': 'image/jpeg', 'content-length': String(100 * 1024 * 1024) } });
  const { listener } = await loadServiceWorker({ fetch });
  const res = await listRequest(listener, 'https://img.test/huge.jpg');
  assert.equal(res.fetchInfo.contentLength, String(100 * 1024 * 1024));
  assert.equal(res.imageInfo.width, fullMeta(head, 'image/jpeg').width);
  assert.ok(served < 64 * 1024);
});
