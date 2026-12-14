// Regression tests for hostile/truncated inputs to the image parsers (R12, R13, R14, R22, P11).
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { parseImageInfo } from '../modules/image-parsers/index.js';
import { extractExif } from '../modules/exif.js';

const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const timed = (fn) => { const t = performance.now(); const out = fn(); return { out, ms: performance.now() - t }; };

// TIFF whose `entries` IFD0 entries all point at the same `count` SHORTs (audit probe exif-bomb-max/tiff-bomb).
function tiffBomb(entries, count, firstTag = 0x1000) {
  const buf = Buffer.alloc(Math.max(8 + 2 + entries * 12 + 4, count * 2));
  buf.write('II'); buf.writeUInt16LE(42, 2); buf.writeUInt32LE(8, 4); buf.writeUInt16LE(entries, 8);
  for (let i = 0; i < entries; i += 1) {
    const e = 10 + i * 12;
    buf.writeUInt16LE(firstTag + i, e); buf.writeUInt16LE(3, e + 2); buf.writeUInt32LE(count, e + 4); buf.writeUInt32LE(0, e + 8);
  }
  return buf;
}
function jpegWithApp1(payload) {
  const app1 = Buffer.from([0xff, 0xe1, 0, 0]); app1.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, payload, Buffer.from([0xff, 0xd9])]);
}

test('R12: 60 KB EXIF bomb JPEG stays small and fast', () => {
  const jpg = jpegWithApp1(Buffer.concat([Buffer.from('Exif\0\0'), tiffBomb(5000, 12000)]));
  assert.ok(jpg.length < 65536);
  const { out, ms } = timed(() => extractExif(ab(jpg)));
  const json = JSON.stringify(out);
  assert.ok(ms < 100, `extractExif took ${ms} ms`);
  assert.ok(json.length < 1e6, `JSON is ${json.length} chars`);
  assert.ok(out._truncated.summarizedValues > 0);
  assert.ok(out._truncated.skippedEntries > 0);
  // Summarized values keep their count and first items.
  const summarized = Object.values(out).find((v) => v && v.truncated);
  assert.equal(summarized.count, 12000);
  assert.equal(summarized.first.length, 8);
});

test('R12: 128 KiB TIFF bomb is bounded in both parsers', () => {
  const tif = ab(tiffBomb(1000, 65536, 0x3000));
  const exif = timed(() => extractExif(tif));
  assert.ok(exif.ms < 100, `extractExif took ${exif.ms} ms`);
  assert.ok(JSON.stringify(exif.out).length < 1e6);
  const info = timed(() => parseImageInfo(tif, 'image/tiff'));
  assert.ok(info.ms < 50, `parseTiffInfo took ${info.ms} ms`);
  assert.equal(info.out.format, 'tiff');
});

test('R12: honest large values within the budget are kept in full', () => {
  // 20 000 StripOffsets LONGs (80 KB of real data) must not be summarized.
  const count = 20000;
  const buf = Buffer.alloc(8 + 2 + 12 + 4 + count * 4);
  buf.write('II'); buf.writeUInt16LE(42, 2); buf.writeUInt32LE(8, 4); buf.writeUInt16LE(1, 8);
  buf.writeUInt16LE(0x0111, 10); buf.writeUInt16LE(4, 12); buf.writeUInt32LE(count, 14); buf.writeUInt32LE(26, 18);
  for (let i = 0; i < count; i += 1) buf.writeUInt32LE(i * 1000, 26 + i * 4);
  const exif = extractExif(ab(buf));
  assert.equal(exif.Tag_111.length, count);
  assert.equal(exif.Tag_111[count - 1], (count - 1) * 1000);
  assert.equal(exif._truncated, undefined);
});

// TIFF with an Exif IFD holding the given UNDEFINED (type 7) entries: [[tag, Buffer], ...].
function tiffWithUndefined(entries) {
  const ifd0Len = 2 + 12 + 4;
  const exifStart = 8 + ifd0Len;
  const exifLen = 2 + entries.length * 12 + 4;
  let dataOffset = exifStart + exifLen;
  const head = Buffer.alloc(dataOffset);
  head.write('II'); head.writeUInt16LE(42, 2); head.writeUInt32LE(8, 4);
  head.writeUInt16LE(1, 8); head.writeUInt16LE(0x8769, 10); head.writeUInt16LE(4, 12);
  head.writeUInt32LE(1, 14); head.writeUInt32LE(exifStart, 18);
  head.writeUInt16LE(entries.length, exifStart);
  const data = [];
  entries.forEach(([tag, bytes], i) => {
    const e = exifStart + 2 + i * 12;
    head.writeUInt16LE(tag, e); head.writeUInt16LE(7, e + 2); head.writeUInt32LE(bytes.length, e + 4);
    if (bytes.length <= 4) bytes.copy(head, e + 8);
    else { head.writeUInt32LE(dataOffset, e + 8); data.push(bytes); dataOffset += bytes.length; }
  });
  return Buffer.concat([head, ...data]);
}

test('P11: MakerNote becomes a lossless hex string, text-like UNDEFINED tags stay readable', () => {
  const maker = Buffer.alloc(40000);
  for (let i = 0; i < maker.length; i += 1) maker[i] = (i * 131 + 7) & 0xff;
  const comment = Buffer.concat([Buffer.from('ASCII\0\0\0Hello comment'), Buffer.alloc(240)]);
  const small = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const exif = extractExif(ab(tiffWithUndefined([
    [0x9000, Buffer.from('0232')], [0x9101, Buffer.from([1, 2, 3, 0])], [0x9286, comment],
    [0x927c, maker], [0xc4a5, small]
  ])));
  assert.deepEqual(exif.ExifVersion, [48, 50, 51, 50]);
  assert.deepEqual(exif.ComponentsConfiguration, [1, 2, 3, 0]);
  assert.deepEqual(exif.UserComment, [...comment]);
  assert.deepEqual(exif.Tag_c4a5, [...small]);
  assert.equal(exif.MakerNote.bytes, 40000);
  assert.ok(Buffer.from(exif.MakerNote.hex, 'hex').equals(maker));
  const pretty = JSON.stringify(exif, null, 2);
  assert.ok(pretty.length < 90000, `Raw EXIF card text is ${pretty.length} chars`);
  assert.ok(pretty.split('\n').length < 400);
});
