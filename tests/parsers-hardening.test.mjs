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

function pngWithChunks(chunks) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type, data) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length); head.write(type, 4);
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([sig, chunk('IHDR', ihdr), ...chunks.map(([t, d]) => chunk(t, d)), chunk('IEND', Buffer.alloc(0))]);
}
const itxtXmp = (xml) => Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0\0\0\0'), Buffer.from(xml)]);

test('R13: crafted XMP openers parse in linear time', async () => {
  const { parseXmpFields } = await import('../modules/image-parsers/metadata-text.js');
  for (const unit of ['<dc:title>', '<crs:Exposure2012 ', '<dc:subject>', '<![CDATA[', '<']) {
    const xml = unit.repeat(Math.ceil((512 * 1024) / unit.length));
    const { ms } = timed(() => parseXmpFields(xml));
    assert.ok(ms < 200, `${unit} x 512 KiB took ${ms} ms`);
  }
  const unique = Array.from({ length: 40000 }, (_, i) => `<dc:subject><rdf:li>k${i}</rdf:li>`).join('');
  const { out, ms } = timed(() => parseXmpFields(unique));
  assert.ok(ms < 200, `40k unique keywords took ${ms} ms`);
  assert.ok(out.keywords.endsWith('k39999'));
  const png = pngWithChunks([['iTXt', itxtXmp('<dc:title>'.repeat(26000))]]);
  const info = timed(() => parseImageInfo(ab(png), 'image/png'));
  assert.ok(info.ms < 100, `PNG with 254 KiB crafted XMP took ${info.ms} ms`);
  assert.equal(info.out.xmp, 'Yes');
});

test('R13: real-world 5 MiB Photoshop XMP still parses completely', async () => {
  const head = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description crs:Exposure2012="+0.35" crs:Contrast2012="+10">'
    + '<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Title &amp; <![CDATA[more]]></rdf:li></rdf:Alt></dc:title>'
    + '<photoshop:DocumentAncestors><rdf:Bag>';
  const li = '<rdf:li>xmp.did:0123456789abcdef0123456789abcdef</rdf:li>';
  // Fields placed after 5 MiB of ancestors must still be found.
  const tail = '</rdf:Bag></photoshop:DocumentAncestors><dc:subject><rdf:Bag><rdf:li>late</rdf:li><rdf:li>keyword</rdf:li></rdf:Bag></dc:subject>'
    + '<crs:ToneCurveName2012>Linear</crs:ToneCurveName2012></rdf:Description></rdf:RDF></x:xmpmeta>';
  const xml = head + li.repeat(Math.floor((5 * 1048576) / li.length)) + tail;
  for (const [label, bytes] of [['png', pngWithChunks([['iTXt', itxtXmp(xml)]])], ['webp', (() => {
    const data = Buffer.from(xml); const pad = data.length % 2;
    const out = Buffer.alloc(12 + 8 + data.length + pad + 18);
    out.write('RIFF'); out.writeUInt32LE(out.length - 8, 4); out.write('WEBP', 8);
    out.write('XMP ', 12); out.writeUInt32LE(data.length, 16); data.copy(out, 20);
    const vp8x = 20 + data.length + pad; out.write('VP8X', vp8x); out.writeUInt32LE(10, vp8x + 4);
    return out;
  })()]]) {
    const { out, ms } = timed(() => parseImageInfo(ab(bytes), `image/${label}`));
    assert.ok(ms < 1000, `${label} took ${ms} ms`);
    assert.equal(out.xmpFields.title, 'Title &amp; more', label);
    // Existing semantics: the first rdf:li of each dc:subject (unchanged by the linear rewrite).
    assert.equal(out.xmpFields.keywords, 'late', label);
    assert.equal(out.xmpFields.develop.toneCurveName, 'Linear', label);
    assert.equal(out.xmpFields.develop.exposure, '0.35', label);
  }
});

test('R13: XMP text per file is capped across chunks', async () => {
  const { createXmpBudget, parseXmpWithBudget, MAX_XMP_CHARS_PER_FILE } = await import('../modules/image-parsers/metadata-text.js');
  assert.ok(MAX_XMP_CHARS_PER_FILE >= 8 * 1048576, 'real Photoshop XMP must fit');
  const budget = createXmpBudget(100);
  assert.equal(parseXmpWithBudget('<dc:title><rdf:li>a</rdf:li></dc:title>', budget).title, 'a');
  assert.equal(parseXmpWithBudget(' '.repeat(80) + '<dc:title><rdf:li>b</rdf:li></dc:title>', budget).title, '');
  assert.deepEqual(parseXmpWithBudget('<dc:title><rdf:li>c</rdf:li></dc:title>', budget), {});
});

// Seeds from audit/probes/fuzz-throws.mjs plus AVIF; truncations and seeded byte flips must never throw.
const fuzzSeeds = {
  gif: Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0, 0x80, 0, 0]), Buffer.alloc(6),
    Buffer.from([0x21, 0xf9, 4, 0, 10, 0, 0, 0, 0x21, 0xff, 11]), Buffer.from('NETSCAPE2.0'), Buffer.from([3, 1, 0, 0, 0]),
    Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 1, 0, 0x3b])]),
  bmp: (() => { const b = Buffer.alloc(58); b.write('BM'); b.writeUInt32LE(40, 14); b.writeInt32LE(1, 18); b.writeInt32LE(1, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); return b; })(),
  ico: (() => { const b = Buffer.alloc(22 + 40); b.writeUInt16LE(1, 2); b.writeUInt16LE(1, 4); b[6] = 16; b[7] = 16; b.writeUInt16LE(32, 12); b.writeUInt32LE(40, 14); b.writeUInt32LE(22, 18); b.writeUInt32LE(40, 22); return b; })(),
  webp: (() => { const b = Buffer.alloc(40); b.write('RIFF'); b.writeUInt32LE(32, 4); b.write('WEBPVP8X', 8); b.writeUInt32LE(10, 16); return b; })(),
  png: pngWithChunks([['iTXt', itxtXmp('<dc:title><rdf:li>t</rdf:li></dc:title>')]]),
  jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, 0, 72, 0, 72, 0, 0,
    0xff, 0xdb, 0, 67, 0, ...Array(64).fill(1), 0xff, 0xc0, 0, 17, 8, 0, 1, 0, 1, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]),
  tiff: tiffWithUndefined([[0x9000, Buffer.from('0232')], [0x927c, Buffer.alloc(80, 7)]]),
  avif: (() => { const box = (t, d) => { const o = Buffer.alloc(8 + d.length); o.writeUInt32BE(o.length); o.write(t, 4); d.copy(o, 8); return o; };
    return Buffer.concat([box('ftyp', Buffer.from('avif\0\0\0\0avifmif1')), box('meta', Buffer.concat([Buffer.alloc(4),
      box('iprp', box('ipco', Buffer.concat([box('ispe', Buffer.from([0, 0, 0, 0, 0, 0, 0, 9, 0, 0, 0, 8])), box('pixi', Buffer.from([0, 0, 0, 0, 3, 8, 8, 8]))])))]))]); })()
};

test('R14: truncated and mutated files never make a parser throw', () => {
  let seed = 1;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const failures = [];
  for (const [fmt, base] of Object.entries(fuzzSeeds)) {
    const tryOne = (buf, how) => {
      for (const [name, fn] of [['parseImageInfo', () => parseImageInfo(ab(buf), `image/${fmt}`)], ['extractExif', () => extractExif(ab(buf))]]) {
        try {
          const out = fn();
          if (out && out._error) failures.push(`${fmt} ${how} ${name}: ${out._error}`);
        } catch (e) { failures.push(`${fmt} ${how} ${name}: ${e.message}`); }
      }
    };
    for (let len = 0; len <= base.length; len += 1) tryOne(base.subarray(0, len), `truncate@${len}`);
    for (let i = 0; i < 1500; i += 1) {
      const b = Buffer.from(base);
      for (let k = 0; k < 3; k += 1) b[Math.floor(rnd() * b.length)] = Math.floor(rnd() * 256);
      tryOne(rnd() < 0.5 ? b.subarray(0, Math.floor(rnd() * b.length)) : b, `mutate#${i}`);
    }
  }
  assert.deepEqual(failures.slice(0, 5), []);
});

test('R14: the audit GIF/BMP truncation cases return partial info', () => {
  const gif = Buffer.alloc(14); gif.write('GIF89a'); gif.writeUInt16LE(3, 6); gif.writeUInt16LE(2, 8); gif[13] = 0x21;
  assert.equal(parseImageInfo(ab(gif), 'image/gif').width, 3);
  const gif10 = Buffer.alloc(10); gif10.write('GIF89a');
  assert.deepEqual(parseImageInfo(ab(gif10), 'image/gif'), { format: 'gif', compression: 'LZW' });
  const bmp = Buffer.alloc(30); bmp.write('BM'); bmp.writeUInt32LE(16, 14); bmp.writeInt32LE(5, 18); bmp.writeInt32LE(-4, 22); bmp.writeUInt16LE(24, 28);
  const info = parseImageInfo(ab(bmp), 'image/bmp');
  assert.equal(info.width, 5); assert.equal(info.height, 4); assert.equal(info.compression, 'BI_RGB'); assert.equal(info._error, undefined);
});

test('R22: AVIF ftyp with a huge declared size is clamped', async () => {
  const { parseAvifHeifInfo } = await import('../modules/image-parsers/avif-heif.js');
  const bytes = Buffer.alloc(32 * 1048576);
  bytes.writeUInt32BE(0xffffffff, 0); bytes.write('ftypavif', 4);
  const { out, ms } = timed(() => parseAvifHeifInfo(ab(bytes)));
  assert.ok(ms < 100, `took ${ms} ms`);
  assert.equal(out.format, 'avif');
});
