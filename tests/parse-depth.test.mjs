// Deeper metadata parsing: XMP keywords/dates/rating, extra EXIF tags, ICC description, JPEG technical.
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { parseXmpFields } from '../modules/image-parsers/metadata-text.js';
import { extractExif } from '../modules/exif.js';
import { parseImageInfo } from '../modules/image-parsers/index.js';

const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const timed = (fn) => { const t = performance.now(); const out = fn(); return { out, ms: performance.now() - t }; };
const xmpDoc = (body, attrs = '') =>
  `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description rdf:about="" ${attrs}>${body}</rdf:Description></rdf:RDF></x:xmpmeta>`;

test('XMP keywords: every rdf:li of dc:subject Bag and Seq, deduped, plus lr:hierarchicalSubject', () => {
  const out = parseXmpFields(xmpDoc(
    '<dc:subject><rdf:Bag><rdf:li>beach</rdf:li><rdf:li>sunset</rdf:li><rdf:li>pier</rdf:li></rdf:Bag></dc:subject>'
    + '<dc:subject><rdf:Seq><rdf:li>sunset</rdf:li><rdf:li xml:lang="en">sea</rdf:li></rdf:Seq></dc:subject>'
    + '<lr:hierarchicalSubject><rdf:Bag><rdf:li>Places|Pier</rdf:li><rdf:li>Time|Evening</rdf:li></rdf:Bag></lr:hierarchicalSubject>'
    + '<dc:title><rdf:Alt><rdf:li>Not a keyword</rdf:li></rdf:Alt></dc:title>'));
  assert.equal(out.keywords, 'beach, sunset, pier, sea');
  assert.equal(out.hierarchicalSubject, 'Places|Pier, Time|Evening');
  assert.equal(out.title, 'Not a keyword');
});

test('XMP keywords: an empty subject does not swallow the title list, broken subjects stay bounded', () => {
  const out = parseXmpFields(xmpDoc('<dc:subject><rdf:Bag/></dc:subject><dc:title><rdf:Alt><rdf:li>T</rdf:li></rdf:Alt></dc:title>'));
  assert.equal(out.keywords, '');
  assert.equal(out.hierarchicalSubject, undefined);
  // Unclosed subject: items up to the next opener belong to it.
  const broken = parseXmpFields('<dc:subject><rdf:li>a</rdf:li><dc:subject><rdf:li>b</rdf:li>');
  assert.equal(broken.keywords, 'a, b');
});

test('XMP keywords stay linear on crafted openers', () => {
  for (const unit of ['<dc:subject>', '<dc:subject><rdf:li>', '<dc:subject><rdf:li>x', '<lr:hierarchicalSubject><rdf:li>']) {
    const xml = unit.repeat(Math.ceil((512 * 1024) / unit.length));
    const { ms } = timed(() => parseXmpFields(xml));
    assert.ok(ms < 300, `${unit} x 512 KiB took ${ms} ms`);
  }
  const many = '<dc:subject><rdf:Bag>' + Array.from({ length: 50000 }, (_, i) => `<rdf:li>k${i}</rdf:li>`).join('') + '</rdf:Bag></dc:subject>';
  const { out, ms } = timed(() => parseXmpFields(many));
  assert.ok(ms < 300, `50k keywords in one bag took ${ms} ms`);
  assert.ok(out.keywords.startsWith('k0, k1, ') && out.keywords.endsWith('k49999'));
});

test('XMP dates: attribute and element forms, capture date preference', () => {
  const attr = parseXmpFields(xmpDoc('', 'xmp:CreateDate="2024-05-01T10:20:30.45+02:00" xmp:ModifyDate=\'2024-06-02T08:00:00Z\''
    + ' exif:DateTimeOriginal="2024-05-01T10:20:30+02:00" xmp:Rating="4" xmp:Label="Red"'));
  assert.equal(attr.createDate, '2024-05-01T10:20:30.45+02:00');
  assert.equal(attr.modifyDate, '2024-06-02T08:00:00Z');
  assert.equal(attr.dateCreated, '2024-05-01T10:20:30+02:00');
  assert.equal(attr.rating, '4');
  assert.equal(attr.label, 'Red');
  const el = parseXmpFields(xmpDoc('<xmp:CreateDate>2023-01-02T03:04:05-05:00</xmp:CreateDate>'
    + '<xmp:ModifyDate>2023-02-03T04:05:06</xmp:ModifyDate>'
    + '<photoshop:DateCreated>2023-01-02T03:04:05.123-05:00</photoshop:DateCreated>'
    + '<exif:DateTimeOriginal>1999-01-01T00:00:00</exif:DateTimeOriginal><xmp:Rating>-1</xmp:Rating>'));
  assert.equal(el.createDate, '2023-01-02T03:04:05-05:00');
  assert.equal(el.modifyDate, '2023-02-03T04:05:06');
  assert.equal(el.dateCreated, '2023-01-02T03:04:05.123-05:00', 'photoshop:DateCreated wins over exif:DateTimeOriginal');
  assert.equal(el.rating, '-1');
  // Absent properties are omitted, not empty strings.
  assert.equal('createDate' in parseXmpFields(xmpDoc('')), false);
});

test('XMP dates feed list metadata with offsets and fractional seconds (EXIF > XMP > HTTP)', async () => {
  const vm = await import('node:vm');
  const fs = await import('node:fs');
  const ctx = vm.createContext({ console, Intl, Date });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(new URL('../modules/shared.js', import.meta.url), 'utf8'), ctx);
  const S = ctx.ImageMetaShared;
  assert.ok(S);
  const xmp = parseXmpFields(xmpDoc('<xmp:CreateDate>2024-05-01T10:20:30.5+02:00</xmp:CreateDate>'));
  const meta = S.toListMetadata({ exif: {}, imageInfo: { xmpFields: xmp }, fetchInfo: { lastModified: 'Mon, 01 Dec 2026 10:00:00 GMT' } });
  assert.equal(meta.date, '2024-05-01 10:20');
  assert.equal(meta.dateSource, 'xmp');
  const withExif = S.toListMetadata({ exif: { DateTimeOriginal: '2020:01:02 03:04:05' }, imageInfo: { xmpFields: xmp } });
  assert.equal(withExif.dateSource, 'exif');
});

test('XMP location, lens and serial fields; element names must match exactly', () => {
  const out = parseXmpFields(xmpDoc(
    '<photoshop:City>Vienna</photoshop:City><photoshop:State>Wien</photoshop:State><photoshop:Country>Austria</photoshop:Country>'
    + '<Iptc4xmpCore:Location>Stephansplatz</Iptc4xmpCore:Location>'
    + '<aux:LensInfo>24/1 105/1 0/0 0/0</aux:LensInfo><aux:Lens>RF24-105mm F4-7.1 IS STM</aux:Lens>',
    'aux:SerialNumber="0123456789" aux:LensSerialNumber="ABC"'));
  assert.equal(out.city, 'Vienna');
  assert.equal(out.state, 'Wien');
  assert.equal(out.country, 'Austria');
  assert.equal(out.location, 'Stephansplatz');
  assert.equal(out.lens, 'RF24-105mm F4-7.1 IS STM');
  assert.equal(out.cameraSerialNumber, '0123456789');
  assert.equal(out.lensSerialNumber, 'ABC');
  assert.equal(parseXmpFields(xmpDoc('<aux:LensInfo>x</aux:LensInfo><aux:Lens/>')).lens, undefined);
});

test('XMP simple properties stay linear on crafted openers', () => {
  for (const unit of ['<xmp:CreateDate>', '<aux:Lens', '<photoshop:City>x']) {
    const xml = unit.repeat(Math.ceil((512 * 1024) / unit.length));
    const { ms } = timed(() => parseXmpFields(xml));
    assert.ok(ms < 300, `${unit} x 512 KiB took ${ms} ms`);
  }
});

// Little-endian TIFF from IFD entry lists. Entry: [tag, type, values] (type 2 = ASCII string,
// 3 = SHORT[], 4 = LONG[], 5 = RATIONAL [[num, den], ...], 10 = SRATIONAL). `ifds` = { ifd0, exif, gps }.
function buildTiff({ ifd0 = [], exif = [], gps = [] }) {
  const size = { 2: 1, 3: 2, 4: 4, 5: 8, 10: 8 };
  const count = (t, v) => (t === 2 ? v.length + 1 : v.length);
  const ifdBytes = (entries) => 2 + entries.length * 12 + 4;
  const extraBytes = (entries) => entries.reduce((n, [, t, v]) => {
    const len = size[t] * count(t, v); return n + (len > 4 ? len + (len % 2) : 0);
  }, 0);
  const all = [ifd0.concat(exif.length ? [[0x8769, 4, [0]]] : [], gps.length ? [[0x8825, 4, [0]]] : []), exif, gps];
  const total = 8 + all.reduce((n, e) => n + (e.length ? ifdBytes(e) + extraBytes(e) : 0), 0);
  const b = Buffer.alloc(total);
  b.write('II'); b.writeUInt16LE(42, 2); b.writeUInt32LE(8, 4);
  let pos = 8;
  const offsets = [];
  const writeIfd = (entries) => {
    const start = pos; offsets.push(start);
    entries.sort((a, c) => a[0] - c[0]);
    b.writeUInt16LE(entries.length, pos);
    let extra = pos + ifdBytes(entries);
    entries.forEach(([tag, type, v], i) => {
      const e = pos + 2 + i * 12, len = size[type] * count(type, v);
      b.writeUInt16LE(tag, e); b.writeUInt16LE(type, e + 2); b.writeUInt32LE(count(type, v), e + 4);
      let at = e + 8;
      if (len > 4) { b.writeUInt32LE(extra, e + 8); at = extra; extra += len + (len % 2); }
      if (type === 2) b.write(v, at, 'latin1');
      else v.forEach((x, k) => {
        if (type === 3) b.writeUInt16LE(x, at + k * 2);
        else if (type === 4) b.writeUInt32LE(x, at + k * 4);
        else if (type === 5) { b.writeUInt32LE(x[0], at + k * 8); b.writeUInt32LE(x[1], at + k * 8 + 4); }
        else { b.writeInt32LE(x[0], at + k * 8); b.writeInt32LE(x[1], at + k * 8 + 4); }
      });
    });
    pos = extra;
    return start;
  };
  const ifd0Start = writeIfd(all[0]);
  const patch = (tag, value) => {
    const n = b.readUInt16LE(ifd0Start);
    for (let i = 0; i < n; i++) if (b.readUInt16LE(ifd0Start + 2 + i * 12) === tag) b.writeUInt32LE(value, ifd0Start + 2 + i * 12 + 8);
  };
  if (exif.length) patch(0x8769, writeIfd(exif));
  if (gps.length) patch(0x8825, writeIfd(gps));
  return b;
}

test('EXIF photographer tags: offsets, sub-seconds, zoom, contrast/saturation/sharpness, focal plane, GPS direction/speed', () => {
  const tiff = buildTiff({
    ifd0: [[0x010f, 2, 'Canon']],
    exif: [
      [0x920a, 5, [[50, 1]]], [0xa405, 3, [80]], [0x9204, 10, [[-2, 3]]],
      [0x9010, 2, '+01:00'], [0x9011, 2, '+02:00'], [0x9291, 2, '45'],
      [0xa404, 5, [[3, 2]]], [0xa408, 3, [1]], [0xa409, 3, [2]], [0xa40a, 3, [0]], [0xa217, 3, [2]],
      [0xa20e, 5, [[6000000, 1417]]], [0xa20f, 5, [[4000000, 945]]], [0xa210, 3, [2]]
    ],
    gps: [
      [0x0001, 2, 'S'], [0x0002, 5, [[33, 1], [51, 1], [3600, 100]]],
      [0x0003, 2, 'W'], [0x0004, 5, [[151, 1], [12, 1], [0, 1]]],
      [0x0005, 3, [1]], [0x0006, 5, [[25, 2]]],
      [0x0010, 2, 'T'], [0x0011, 5, [[27150, 100]]], [0x000c, 2, 'K'], [0x000d, 5, [[12, 1]]]
    ]
  });
  const exif = extractExif(ab(tiff));
  assert.equal(exif.Make, 'Canon');
  assert.equal(exif.FocalLengthIn35mmFilm, 80);
  assert.equal(exif.ExposureBiasValue, -2 / 3);
  assert.equal(exif.OffsetTime, '+01:00');
  assert.equal(exif.OffsetTimeOriginal, '+02:00');
  assert.equal(exif.SubSecTimeOriginal, '45');
  assert.equal(exif.DigitalZoomRatio, 1.5);
  assert.equal(exif.Contrast, 1);
  assert.equal(exif.Saturation, 2);
  assert.equal(exif.Sharpness, 0);
  assert.equal(exif.SensingMethod, 2);
  assert.equal(exif.FocalPlaneResolutionUnit, 2);
  assert.ok(Math.abs(exif.FocalPlaneXResolution - 6000000 / 1417) < 1e-9);
  assert.equal(exif.GPS.GPSImgDirectionRef, 'T');
  assert.equal(exif.GPS.GPSImgDirection, 271.5);
  assert.equal(exif.GPS.GPSSpeedRef, 'K');
  assert.equal(exif.GPS.GPSSpeed, 12);
  // Signed decimal degrees (S/W negative) and signed altitude (ref 1 = below sea level).
  assert.equal(exif.GPSDecimal.latitude, -(33 + 51 / 60 + 36 / 3600));
  assert.equal(exif.GPSDecimal.longitude, -(151 + 12 / 60));
  assert.equal(exif.GPSDecimal.altitude, -12.5);
  // FocalLengthIn35mmFilm present: crop factor from it.
  assert.equal(exif.CropFactor, 1.6);
  assert.equal(exif.CropFactorSource, '35mm');
  assert.equal(exif.FocalLength35mmEquivalent, 80);
});

test('EXIF crop factor falls back to focal plane resolution and pixel dimensions', () => {
  // APS-C sensor 23.5 x 15.6 mm, 6000 x 4000 px; resolution in pixels per inch.
  const exif = extractExif(ab(buildTiff({ exif: [
    [0x920a, 5, [[35, 1]]], [0xa002, 4, [6000]], [0xa003, 4, [4000]],
    [0xa20e, 5, [[6000 * 254, 235]]], [0xa20f, 5, [[4000 * 254, 156]]], [0xa210, 3, [2]]
  ] })));
  assert.equal(exif.CropFactorSource, 'focalPlane');
  assert.ok(Math.abs(exif.CropFactor - 1.53) <= 0.01, String(exif.CropFactor));
  assert.equal(exif.FocalLength35mmEquivalent, Math.round(35 * exif.CropFactor));
  // Unit cm, full frame 36 x 24 mm.
  const ff = extractExif(ab(buildTiff({ exif: [
    [0xa002, 4, [3600]], [0xa003, 4, [2400]], [0xa20e, 5, [[1000, 1]]], [0xa20f, 5, [[1000, 1]]], [0xa210, 3, [3]]
  ] })));
  assert.equal(ff.CropFactor, 1);
  assert.equal(ff.FocalLength35mmEquivalent, undefined);
  // Nothing to derive from.
  assert.equal(extractExif(ab(buildTiff({ exif: [[0x920a, 5, [[35, 1]]]] }))).CropFactor, undefined);
});

// ---------- ICC ----------
import { deflateSync } from 'node:zlib';
import { parseIccProfile, addAsyncColorProfile, inflateZlib } from '../modules/image-parsers/icc.js';
import { parseWebpInfo } from '../modules/image-parsers/webp.js';
import { parseAvifHeifInfo } from '../modules/image-parsers/avif-heif.js';

function descV2(text) {
  const t = Buffer.alloc(12 + text.length + 1 + 4 + 4 + 3 + 67); t.write('desc'); t.writeUInt32BE(text.length + 1, 8); t.write(text, 12, 'latin1');
  return t;
}
function mluc(records) {
  const head = Buffer.alloc(16 + records.length * 12); head.write('mluc'); head.writeUInt32BE(records.length, 8); head.writeUInt32BE(12, 12);
  const strings = [];
  let off = head.length;
  records.forEach(([lang, country, text], i) => {
    const s = Buffer.from(text, 'utf16le').swap16();
    const r = 16 + i * 12; head.write(lang, r); head.write(country, r + 2); head.writeUInt32BE(s.length, r + 4); head.writeUInt32BE(off, r + 8);
    strings.push(s); off += s.length;
  });
  return Buffer.concat([head, ...strings]);
}
// Minimal ICC profile: 128-byte header, tag table with a 'cprt' filler and the 'desc' tag, optional padding.
function iccProfile({ version = [2, 0x10], cls = 'mntr', space = 'RGB ', desc, pad = 0 }) {
  const filler = Buffer.from('text\0\0\0\0(c)\0');
  const table = Buffer.alloc(4 + 2 * 12);
  const tagStart = 128 + table.length;
  table.writeUInt32BE(2);
  table.write('cprt', 4); table.writeUInt32BE(tagStart, 8); table.writeUInt32BE(filler.length, 12);
  table.write('desc', 16); table.writeUInt32BE(tagStart + filler.length, 20); table.writeUInt32BE(desc.length, 24);
  const header = Buffer.alloc(128);
  header[8] = version[0]; header[9] = version[1]; header.write(cls, 12); header.write(space, 16); header.write('XYZ ', 20); header.write('acsp', 36);
  const out = Buffer.concat([header, table, filler, desc, Buffer.alloc(pad)]);
  out.writeUInt32BE(out.length, 0);
  return out;
}
const app2 = (seq, total, data) => {
  const payload = Buffer.concat([Buffer.from('ICC_PROFILE\0'), Buffer.from([seq, total]), data]);
  const h = Buffer.from([0xff, 0xe2, 0, 0]); h.writeUInt16BE(payload.length + 2, 2); return Buffer.concat([h, payload]);
};
const SOF0 = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 2, 0, 3, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
const jpegOf = (...segments) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...segments, SOF0, Buffer.from([0xff, 0xd9])]);

test('ICC: v2 textDescription and v4 mluc descriptions, header fields', () => {
  assert.deepEqual(parseIccProfile(iccProfile({ desc: descV2('sRGB IEC61966-2.1') })),
    { description: 'sRGB IEC61966-2.1', colorSpace: 'RGB', version: '2.1.0', deviceClass: 'Display' });
  const v4 = parseIccProfile(iccProfile({ version: [4, 0x30], cls: 'spac', space: 'GRAY', desc: mluc([['de', 'DE', 'Anzeige P3'], ['en', 'US', 'Display P3']]) }));
  assert.deepEqual(v4, { description: 'Display P3', colorSpace: 'GRAY', version: '4.3.0', deviceClass: 'Color space' });
  assert.equal(parseIccProfile(iccProfile({ desc: mluc([['fr', 'FR', 'Profil']]) })).description, 'Profil');
  assert.equal(parseIccProfile(Buffer.alloc(200)), null, 'no acsp magic');
  // Lying sizes and offsets never throw.
  const bad = iccProfile({ desc: descV2('x') }); bad.writeUInt32BE(0xffffffff, 128 + 4 + 12 + 4); bad.writeUInt32BE(0xfffffff0, 128);
  assert.doesNotThrow(() => parseIccProfile(bad));
});

test('ICC: JPEG APP2 multi-segment profile is reassembled in sequence order', () => {
  const profile = iccProfile({ pad: 300, desc: mluc([['en', 'US', 'Split Profile']]) });
  // Move the desc tag behind the split point so it only reads after reassembly.
  const tagOff = profile.readUInt32BE(128 + 4 + 12 + 4);
  const desc = profile.subarray(tagOff, tagOff + profile.readUInt32BE(128 + 4 + 12 + 8));
  const moved = Buffer.concat([profile.subarray(0, tagOff), Buffer.alloc(desc.length + 300), desc]);
  moved.writeUInt32BE(tagOff + desc.length + 300, 128 + 4 + 12 + 4);
  const a = moved.subarray(0, 200), b = moved.subarray(200, 400), c = moved.subarray(400);
  const info = parseImageInfo(ab(jpegOf(app2(3, 3, c), app2(1, 3, a), app2(2, 3, b))), 'image/jpeg');
  assert.equal(info.colorProfile, 'Yes');
  assert.equal(info.colorProfileName, 'Split Profile');
  assert.deepEqual(info.iccProfile, { description: 'Split Profile', colorSpace: 'RGB', version: '2.1.0', deviceClass: 'Display' });
  // Missing middle chunk: header still parses, description beyond the gap is empty.
  const gap = parseImageInfo(ab(jpegOf(app2(1, 3, a), app2(3, 3, c))), 'image/jpeg');
  assert.equal(gap.iccProfile.description, '');
  assert.equal(gap.colorProfileName, undefined);
});

test('ICC: WebP ICCP chunk and AVIF colr prof', () => {
  const profile = iccProfile({ desc: descV2('Adobe RGB (1998)') });
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.write(type); h.writeUInt32LE(data.length, 4); return Buffer.concat([h, data, Buffer.alloc(data.length % 2)]); };
  const vp8x = Buffer.alloc(10); vp8x[0] = 0x20;
  const body = Buffer.concat([Buffer.from('WEBP'), chunk('VP8X', vp8x), chunk('ICCP', profile)]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), body]); webp.writeUInt32LE(body.length, 4);
  const w = parseWebpInfo(new DataView(ab(webp)));
  assert.equal(w.colorProfile, 'Yes');
  assert.equal(w.iccProfile.description, 'Adobe RGB (1998)');
  assert.equal(w.colorProfileName, 'Adobe RGB (1998)');
  const box = (t, d) => { const o = Buffer.alloc(8 + d.length); o.writeUInt32BE(o.length); o.write(t, 4); d.copy(o, 8); return o; };
  const avif = Buffer.concat([box('ftyp', Buffer.from('avif\0\0\0\0avifmif1')), box('meta', Buffer.concat([Buffer.alloc(4),
    box('iprp', box('ipco', box('colr', Buffer.concat([Buffer.from('prof'), profile]))))]))]);
  const a = parseAvifHeifInfo(ab(avif));
  assert.equal(a.colorProfile, 'Yes');
  assert.equal(a.iccProfile.description, 'Adobe RGB (1998)');
});

function pngOf(chunks) {
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length); h.write(type, 4); return Buffer.concat([h, data, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1); ihdr.writeUInt32BE(1, 4); ihdr[8] = 16; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
    ...chunks.map(([t, d]) => chunk(t, d)), chunk('IDAT', Buffer.alloc(4)), chunk('IEND', Buffer.alloc(0))]);
}

test('ICC: PNG iCCP is inflated asynchronously; sRGB/gAMA/cHRM give colorProfileHint', async () => {
  const profile = iccProfile({ version: [4, 0x20], desc: mluc([['en', 'US', 'Display P3']]) });
  const png = pngOf([['iCCP', Buffer.concat([Buffer.from('ICC Profile\0\0'), deflateSync(profile)])]]);
  const info = parseImageInfo(ab(png), 'image/png');
  assert.equal(info.colorProfile, 'Yes');
  assert.equal(info.colorProfileName, 'ICC Profile', 'sync name stays the iCCP chunk name');
  assert.equal(info.bitDepthPerChannel, 16);
  assert.equal(info.iccProfile, undefined, 'sync parse leaves iccProfile to the async step');
  await addAsyncColorProfile(ab(png), info);
  assert.deepEqual(info.iccProfile, { description: 'Display P3', colorSpace: 'RGB', version: '4.2.0', deviceClass: 'Display' });
  // Corrupt zlib: no iccProfile, no throw.
  const broken = pngOf([['iCCP', Buffer.concat([Buffer.from('x\0\0'), Buffer.from([0x78, 0x9c, 1, 2, 3, 4])])]]);
  const bInfo = parseImageInfo(ab(broken), 'image/png');
  await addAsyncColorProfile(ab(broken), bInfo);
  assert.equal(bInfo.iccProfile, undefined);
  // Inflation stops at the limit (zip bomb).
  const bomb = deflateSync(Buffer.alloc(32 * 1024 * 1024));
  const t = performance.now();
  const inflated = await inflateZlib(bomb, 1024 * 1024);
  assert.equal(inflated.length, 1024 * 1024);
  assert.ok(performance.now() - t < 2000);

  const hint = (chunks) => parseImageInfo(ab(pngOf(chunks)), 'image/png').colorProfileHint;
  const u32s = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32BE(x, i * 4)); return b; };
  assert.equal(hint([['sRGB', Buffer.from([0])]]), 'sRGB');
  assert.equal(hint([['gAMA', u32s(45455)], ['cHRM', u32s(31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000)]]), 'sRGB (gAMA/cHRM)');
  assert.equal(hint([['gAMA', u32s(45455)], ['cHRM', u32s(31270, 32900, 68000, 32000, 26500, 69000, 15000, 6000)]]), 'Display P3 primaries, gamma 2.2');
  assert.equal(hint([['gAMA', u32s(55556)]]), 'Gamma 1.8');
  assert.equal(hint([]), undefined);
});

test('ICC: service worker details response carries the inflated PNG profile', async () => {
  const { loadServiceWorker } = await import('./sw-harness.mjs');
  const profile = iccProfile({ desc: descV2('Wide Gamut') });
  const png = pngOf([['iCCP', Buffer.concat([Buffer.from('p\0\0'), deflateSync(profile)])]]);
  const fetch = async () => new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
  const { listener } = await loadServiceWorker({ fetch, globals: { Response, ReadableStream } });
  const meta = await new Promise((resolve) => listener({ type: 'GET_IMAGE_METADATA', url: 'https://example.test/p.png' }, {}, resolve));
  assert.equal(meta.imageInfo.iccProfile.description, 'Wide Gamut');
});

test('ICC: truncated and mutated profiles in JPEG never throw', () => {
  const base = jpegOf(app2(1, 1, iccProfile({ desc: mluc([['en', 'US', 'Fuzz']]) })));
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 400; i++) {
    const b = Buffer.from(base.subarray(0, i < 200 ? Math.floor(rnd() * base.length) : base.length));
    if (i >= 200) for (let k = 0; k < 4; k++) b[6 + Math.floor(rnd() * (b.length - 6))] = Math.floor(rnd() * 256);
    assert.doesNotThrow(() => parseImageInfo(ab(b), 'image/jpeg'));
    assert.doesNotThrow(() => parseIccProfile(b.subarray(20)));
  }
});

// ---------- JPEG technical ----------
import { estimateJpegQuality, ZIGZAG_TO_NATURAL } from '../modules/image-parsers/jpeg.js';

const STD_L = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const STD_C = [17, 18, 24, 47, ...Array(4).fill(99), 18, 21, 26, 66, ...Array(4).fill(99), 24, 26, 56, ...Array(5).fill(99), 47, 66, ...Array(45).fill(99)];
const ijg = (std, q) => { const s = q < 50 ? Math.floor(5000 / q) : 200 - q * 2; return std.map((v) => Math.min(255, Math.max(1, Math.floor((v * s + 50) / 100)))); };
// DQT segment with 8-bit tables given in natural order (written in zigzag order).
function dqt(tables) {
  const body = [];
  for (const [id, natural] of tables) { body.push(id); for (let k = 0; k < 64; k++) body.push(natural[ZIGZAG_TO_NATURAL[k]]); }
  const h = Buffer.from([0xff, 0xdb, 0, 0]); h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, Buffer.from(body)]);
}
// SOFn with components [id, h, v, qTable].
function sof(marker, comps) {
  const body = [8, 0, 16, 0, 16, comps.length, ...comps.flatMap(([id, h, v, q]) => [id, (h << 4) | v, q])];
  const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, Buffer.from(body)]);
}
const jpegInfo = (...segs) => parseImageInfo(ab(Buffer.concat([Buffer.from([0xff, 0xd8]), ...segs, Buffer.from([0xff, 0xd9])])), 'image/jpeg');

test('JPEG: progressive flag and chroma subsampling from SOF sampling factors', () => {
  const tables = dqt([[0, ijg(STD_L, 80)], [1, ijg(STD_C, 80)]]);
  const ycc = (h, v) => [[1, h, v, 0], [2, 1, 1, 1], [3, 1, 1, 1]];
  assert.deepEqual(jpegInfo(tables, sof(0xc2, ycc(2, 2))).jpeg, { progressive: true, chromaSubsampling: '4:2:0', quality: 80, qualityApproximate: false });
  assert.equal(jpegInfo(tables, sof(0xc0, ycc(2, 1))).jpeg.chromaSubsampling, '4:2:2');
  assert.equal(jpegInfo(tables, sof(0xc0, ycc(1, 1))).jpeg.chromaSubsampling, '4:4:4');
  assert.equal(jpegInfo(tables, sof(0xc0, ycc(1, 1))).jpeg.progressive, false);
  assert.equal(jpegInfo(tables, sof(0xc0, ycc(4, 1))).jpeg.chromaSubsampling, '4:1:1');
  assert.equal(jpegInfo(tables, sof(0xc0, [[1, 1, 1, 0]])).jpeg.chromaSubsampling, 'Grayscale');
  // Lossless JPEG: no quality estimate.
  assert.equal(jpegInfo(tables, sof(0xc3, ycc(1, 1))).jpeg.quality, undefined);
  // No DQT at all.
  assert.deepEqual(jpegInfo(sof(0xc0, ycc(2, 2))).jpeg, { progressive: false, chromaSubsampling: '4:2:0' });
});

test('JPEG quality: exact IJG tables for every quality, approximate for custom tables', () => {
  for (let q = 1; q <= 100; q++) {
    assert.deepEqual(estimateJpegQuality(ijg(STD_L, q), ijg(STD_C, q)), { quality: q, approximate: false }, `q${q}`);
  }
  // Luma from one quality, chroma from another (not a libjpeg output): approximate.
  const mixed = estimateJpegQuality(ijg(STD_L, 90), ijg(STD_C, 60));
  assert.equal(mixed.approximate, true);
  assert.ok(Math.abs(mixed.quality - 90) <= 1);
  // Camera-style flat table of 2s: high quality, approximate.
  const flat = estimateJpegQuality(Array(64).fill(2), null);
  assert.equal(flat.approximate, true);
  assert.ok(flat.quality >= 95, String(flat.quality));
  assert.equal(estimateJpegQuality(Array(64).fill(255), null).quality, 1);
  assert.equal(estimateJpegQuality(null), null);
});

test('JPEG technical fields on real libjpeg output (Pillow): q75 progressive 4:2:0 and custom web_high tables', () => {
  const q75 = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wgARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAL/xAAUAQEAAAAAAAAAAAAAAAAAAAAF/9oADAMBAAIQAxAAAAGQYx//xAAUEAEAAAAAAAAAAAAAAAAAAAAg/9oACAEBAAEFAh//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/AX//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/AX//xAAUEAEAAAAAAAAAAAAAAAAAAAAg/9oACAEBAAY/Ah//xAAUEAEAAAAAAAAAAAAAAAAAAAAg/9oACAEBAAE/IR//2gAMAwEAAgADAAAAEAv/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EH//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EH//xAAUEAEAAAAAAAAAAAAAAAAAAAAg/9oACAEBAAE/EB//2Q==', 'base64');
  assert.deepEqual(parseImageInfo(ab(q75), 'image/jpeg').jpeg, { progressive: true, chromaSubsampling: '4:2:0', quality: 75, qualityApproximate: false });
  const web = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBAQFBAYFBQYJBgUGCQsIBgYICwwKCgsKCgwQDAwMDAwMEAwODxAPDgwTExQUExMcGxsbHB8fHx8fHx8fHx//2wBDAQcHBw0MDRgQEBgaFREVGh8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx//wAARCAAQABADAREAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCKvjz74KACgAoA/9k=', 'base64');
  const info = parseImageInfo(ab(web), 'image/jpeg');
  assert.equal(info.jpeg.chromaSubsampling, '4:4:4');
  assert.equal(info.jpeg.qualityApproximate, true);
  assert.ok(info.jpeg.quality >= 80 && info.jpeg.quality <= 92, String(info.jpeg.quality));
});

test('PNG bit depth per channel comes from IHDR', () => {
  assert.equal(parseImageInfo(ab(pngOf([])), 'image/png').bitDepthPerChannel, 16);
});

test('EXIF text tags: UTF-8 bytes decode as UTF-8, other high bytes as Latin-1', () => {
  const utf8AsLatin1 = (s) => Buffer.from(s, 'utf8').toString('latin1');
  const exif = extractExif(ab(buildTiff({ ifd0: [
    [0x8298, 2, utf8AsLatin1('© 2026 Jörg Müller')],
    [0x013b, 2, 'Fran\u00e7ois'],
    [0x010f, 2, 'Canon']
  ] })));
  assert.equal(exif.Copyright, '© 2026 Jörg Müller');
  assert.equal(exif.Artist, 'François');
  assert.equal(exif.Make, 'Canon');
});
