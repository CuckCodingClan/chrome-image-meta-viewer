// Deeper metadata parsing: XMP keywords/dates/rating, extra EXIF tags, ICC description, JPEG technical.
import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { parseXmpFields } from '../modules/image-parsers/metadata-text.js';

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
