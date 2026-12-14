const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../modules/shared.js');
require('../modules/search-query.js');
const { parse, match, normalizeType } = globalThis.ImageMetaSearchQuery;
const { toListMetadata } = globalThis.ImageMetaShared;

function makeItem(src, meta, normalizedType) {
  const fileName = src.split('/').pop().split('?')[0];
  const listMeta = meta ? toListMetadata(meta) : { date: '', copyright: '', fileType: '', width: 0, height: 0, fileSize: 0 };
  return { img: { src }, fileName, listMeta, normalizedType: normalizedType || '' };
}

const canon = makeItem('https://photos.example.com/gallery/IMG_0001.jpg', {
  fetchInfo: { contentLength: '2621440', contentType: 'image/jpeg' },
  exif: {
    Make: 'Canon', Model: 'Canon EOS R5', LensModel: 'RF24-105mm F4 L IS USM', ISOSpeedRatings: 1600,
    FNumber: 2.8, ExposureTime: 0.004, FocalLength: 50, DateTimeOriginal: '2024:05:17 10:20:30',
    Artist: 'Jane Doe', Software: 'Adobe Lightroom', Copyright: 'Jane Doe 2024'
  },
  imageInfo: { format: 'jpeg', width: 6000, height: 4000, xmpFields: { title: 'Sunset Pier', keywords: 'beach, sunset' } }
}, 'jpeg');
const nikon = makeItem('https://cdn.other.net/a/b/DSC_9.tif', {
  fetchInfo: { contentLength: '512000', contentType: 'image/tiff' },
  exif: { Make: 'NIKON CORPORATION', Model: 'NIKON Z 6', ISOSpeedRatings: [200], FNumber: 8, ExposureTime: 1 / 320, FocalLength: 24, DateTime: '2023:12:01 08:00:00' },
  imageInfo: { format: 'tiff', width: 1600, height: 1200 }
}, 'tiff');
const icon = makeItem('https://photos.example.com/icons/logo.svg', {
  fetchInfo: { contentLength: '900', contentType: 'image/svg+xml' }, exif: {}, imageInfo: { format: 'svg', width: 64, height: 64 }
}, 'svg');
const pending = makeItem('https://photos.example.com/gallery/pending.jpg', null, 'jpeg');
const all = [canon, nikon, icon, pending];
const names = (q, mode = 'metadata') => all.filter((it) => match(parse(q), it, mode)).map((it) => it.fileName);

test('toListMetadata exposes separate exif fields from exif.js key names', () => {
  const m = canon.listMeta;
  assert.equal(m.make, 'Canon');
  assert.equal(m.model, 'Canon EOS R5');
  assert.equal(m.lens, 'RF24-105mm F4 L IS USM');
  assert.equal(m.iso, 1600);
  assert.equal(m.fNumber, 2.8);
  assert.equal(m.exposureTime, 0.004);
  assert.equal(m.focalLength, 50);
  assert.equal(m.title, 'Sunset Pier');
  assert.equal(m.keywords, 'beach, sunset');
  assert.equal(m.loaded, true);
  assert.equal(nikon.listMeta.iso, 200);
  assert.equal(m.fileSize, 2621440);
});

test('parse: terms, quotes, negation, fields, unknown fields', () => {
  assert.deepEqual(parse('foo "bar baz" -qux').map((t) => [t.type, t.value, t.negate]),
    [['text', 'foo', false], ['text', 'bar baz', false], ['text', 'qux', true]]);
  const [iso] = parse('ISO>800');
  assert.equal(iso.field, 'iso'); assert.equal(iso.op, '>'); assert.equal(iso.value.value, 800);
  assert.deepEqual(parse('foo:bar'), [{ type: 'text', value: 'foo:bar', negate: false }]);
  assert.equal(parse('exposure:1/250')[0].field, 'shutter');
  assert.equal(parse('w>10')[0].field, 'width');
  assert.equal(parse('format:jpg')[0].value, 'jpeg');
  assert.deepEqual(parse('iso> '), []);
  assert.equal(parse('iso>abc')[0].type, 'text');
  assert.equal(parse('size>2mb')[0].value.value, 2 * 1024 * 1024);
  const r = parse('focal:24..70')[0];
  assert.equal(r.op, 'range'); assert.equal(r.min.value, 24); assert.equal(r.max.value, 70);
});

test('free terms keep the per-mode behaviour', () => {
  assert.deepEqual(names('canon'), ['IMG_0001.jpg']);
  assert.deepEqual(names('6000x4000'), ['IMG_0001.jpg']);
  assert.deepEqual(names('example.com', 'path'), ['IMG_0001.jpg', 'logo.svg', 'pending.jpg']);
  assert.deepEqual(names('example.com', 'filename'), []);
  assert.deepEqual(names('img dsc', 'filename'), []);
  assert.deepEqual(names('"sunset pier"'), ['IMG_0001.jpg']);
  assert.deepEqual(names('-canon'), ['DSC_9.tif', 'logo.svg', 'pending.jpg']);
});

test('format aliases work as bare terms and type field', () => {
  assert.deepEqual(names('jpg'), ['IMG_0001.jpg', 'pending.jpg']);
  assert.deepEqual(names('tif'), ['DSC_9.tif']);
  assert.deepEqual(names('type:tif'), ['DSC_9.tif']);
  assert.deepEqual(names('format:svg+xml'), ['logo.svg']);
  assert.deepEqual(names('-type:jpeg'), ['DSC_9.tif', 'logo.svg']);
  assert.equal(normalizeType('image/heic'), 'heif');
});

test('text fields match substrings and are ANDed', () => {
  assert.deepEqual(names('camera:canon'), ['IMG_0001.jpg']);
  assert.deepEqual(names('camera:"nikon z"'), ['DSC_9.tif']);
  assert.deepEqual(names('make:nikon model:z'), ['DSC_9.tif']);
  assert.deepEqual(names('make:nikon model:eos'), []);
  assert.deepEqual(names('lens:rf24'), ['IMG_0001.jpg']);
  assert.deepEqual(names('artist:jane software:lightroom copyright:2024 title:sunset keywords:beach'), ['IMG_0001.jpg']);
  assert.deepEqual(names('host:cdn'), ['DSC_9.tif']);
  assert.deepEqual(names('url:/gallery/'), ['IMG_0001.jpg', 'pending.jpg']);
  assert.deepEqual(names('name:logo'), ['logo.svg']);
});

test('numeric comparisons and ranges', () => {
  assert.deepEqual(names('iso>800'), ['IMG_0001.jpg']);
  assert.deepEqual(names('iso<=200'), ['DSC_9.tif']);
  assert.deepEqual(names('iso=1600'), ['IMG_0001.jpg']);
  assert.deepEqual(names('iso:100..400'), ['DSC_9.tif']);
  assert.deepEqual(names('f<4'), ['IMG_0001.jpg']);
  assert.deepEqual(names('f:2.8'), ['IMG_0001.jpg']);
  assert.deepEqual(names('f>=8'), ['DSC_9.tif']);
  assert.deepEqual(names('focal:24..70'), ['IMG_0001.jpg', 'DSC_9.tif']);
  assert.deepEqual(names('focal:24mm'), ['DSC_9.tif']);
  assert.deepEqual(names('w>2000'), ['IMG_0001.jpg']);
  assert.deepEqual(names('h<100'), ['logo.svg']);
  assert.deepEqual(names('mp>=24'), ['IMG_0001.jpg']);
  assert.deepEqual(names('mp:1..3'), ['DSC_9.tif']);
  assert.deepEqual(names('size>2mb'), ['IMG_0001.jpg']);
  assert.deepEqual(names('size<1k'), ['logo.svg']);
  assert.deepEqual(names('size:500kb'), ['DSC_9.tif']);
  assert.deepEqual(names('size:100..600kb'), ['DSC_9.tif']);
});

test('shutter accepts fractions and decimals', () => {
  assert.deepEqual(names('shutter:1/250'), ['IMG_0001.jpg']);
  assert.deepEqual(names('shutter=0.004'), ['IMG_0001.jpg']);
  assert.deepEqual(names('exposure:1/320'), ['DSC_9.tif']);
  assert.deepEqual(names('shutter<1/300'), ['DSC_9.tif']);
  assert.deepEqual(names('shutter>=1/250'), ['IMG_0001.jpg']);
  assert.deepEqual(names('shutter:1/400..1/200'), ['IMG_0001.jpg', 'DSC_9.tif']);
});

test('date prefix, comparisons and ranges', () => {
  assert.deepEqual(names('date:2024'), ['IMG_0001.jpg']);
  assert.deepEqual(names('date:2024-05'), ['IMG_0001.jpg']);
  assert.deepEqual(names('date:2024-06'), []);
  assert.deepEqual(names('date<2024'), ['DSC_9.tif']);
  assert.deepEqual(names('date>=2023-12'), ['IMG_0001.jpg', 'DSC_9.tif']);
  assert.deepEqual(names('date:2023..2024-04'), ['DSC_9.tif']);
  const http = makeItem('https://x.test/h.png', { fetchInfo: { lastModified: 'Wed, 21 Oct 2015 07:28:00 GMT' }, exif: {}, imageInfo: { format: 'png' } }, 'png');
  assert.equal(match(parse('date:2015-10'), http), true);
});

test('field terms never match items whose metadata has not loaded', () => {
  assert.equal(match(parse('iso>0'), pending), false);
  assert.equal(match(parse('-iso>800'), pending), false);
  assert.equal(match(parse('camera:canon'), pending), false);
  assert.equal(match(parse('pending'), pending), true);
  assert.equal(match(parse('host:photos'), pending), true);
  assert.equal(match(parse('-iso>800'), nikon), true);
});
