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
