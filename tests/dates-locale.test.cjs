const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadContent, tick } = require('./content-harness.cjs');
require('../modules/shared.js');
const S = globalThis.ImageMetaShared;

const img = (i) => ({ src: `https://example.test/img-${i}.jpg`, alt: '', width: 0, height: 0, sourceKind: 'img' });
const okMeta = (msg) => ({ fetchInfo: { ok: true, contentType: 'image/jpeg' }, imageInfo: { format: 'jpeg', width: 100, height: 50 }, exif: {}, url: msg.url });

test('image count uses a proper plural', () => {
  assert.equal(S.formatImageCount(0), '0 images');
  assert.equal(S.formatImageCount(1), '1 image');
  assert.equal(S.formatImageCount(3), '3 images');
});

test('scan status line counts images without claiming which one is shown', async () => {
  for (const [images, expected] of [[[img(1)], 'Found 1 image.'], [[img(1), img(2), img(3)], 'Found 3 images.']]) {
    const { run } = loadContent({ images, sendMessage: async (msg) => okMeta(msg) });
    run('openOverlay()');
    await tick(20);
    assert.equal(run('statusEl.textContent'), expected);
    run(`scanNow(${JSON.stringify(images[images.length - 1].src)})`);
    await tick(20);
    assert.equal(run('statusEl.textContent'), expected, 'selected image: same neutral text');
  }
});

const localExpected = (http) => {
  const d = new Date(Date.parse(http));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

test('HTTP Last-Modified is formatted like EXIF dates in local time and marked as http', () => {
  const http = 'Mon, 01 Dec 2026 10:00:00 GMT';
  const list = S.toListMetadata({ fetchInfo: { lastModified: http }, exif: {} });
  assert.equal(list.date, localExpected(http));
  assert.match(list.date, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(list.dateSource, 'http');
  if (process.env.TZ === 'Europe/Vienna') assert.equal(list.date, '2026-12-01 11:00');
  assert.equal(S.formatHttpDate('not a date'), 'not a date');
  assert.equal(S.formatHttpDate(''), '');
});

test('date source: EXIF beats XMP beats HTTP; no date has no source', () => {
  const http = 'Mon, 01 Dec 2026 10:00:00 GMT';
  const exif = S.toListMetadata({ fetchInfo: { lastModified: http }, exif: { DateTimeOriginal: '2024:05:01 10:20:30' } });
  assert.equal(exif.date, '2024-05-01 10:20:30');
  assert.equal(exif.dateSource, 'exif');
  const xmp = S.toListMetadata({ fetchInfo: { lastModified: http }, exif: {}, imageInfo: { xmpFields: { dateCreated: '2023-07-04T18:30:00+02:00' } } });
  assert.equal(xmp.date, '2023-07-04 18:30');
  assert.equal(xmp.dateSource, 'xmp');
  const none = S.toListMetadata({ exif: {} });
  assert.equal(none.date, '');
  assert.equal(none.dateSource, '');
});

test('list card labels server dates as Modified and shows capture dates plain', () => {
  const { run } = loadContent();
  run(`globalThis.__row=createImageRow({src:'https://example.test/a.jpg'},false,{width:30,height:20,fileSize:1000})`);
  const dateText = () => run('__row.children[1].children[2].textContent');
  run(`__row.__imvAssignListMeta({width:30,height:20,date:'2026-12-01 11:00',dateSource:'http'})`);
  assert.equal(dateText(), 'Modified 2026-12-01 11:00');
  run(`__row.__imvAssignListMeta({width:30,height:20,date:'2024-05-01 10:20:30',dateSource:'exif'})`);
  assert.equal(dateText(), '2024-05-01 10:20:30');
});

test('detail view labels the date by origin and keeps the raw Last-Modified header', () => {
  const http = 'Mon, 01 Dec 2026 10:00:00 GMT';
  const render = (meta) => {
    const { run, context } = loadContent();
    run('detailsEl = document.createElement("div"); document.body.appendChild(detailsEl)');
    context.__meta = meta;
    run(`renderMetadata({src:'https://example.test/a.jpg',alt:''}, __meta)`);
    return run('detailsEl.textContent');
  };
  const server = render({ fetchInfo: { ok: true, lastModified: http }, exif: {}, imageInfo: { format: 'png', width: 10, height: 10 } });
  assert.match(server, new RegExp(`File modified \\(server\\)${localExpected(http)}`));
  assert.ok(!server.includes('Captured'));
  assert.ok(server.includes(http), 'raw header stays visible in Raw Fetch Info');
  const captured = render({ fetchInfo: { ok: true, lastModified: http }, exif: { DateTimeOriginal: '2024:05:01 10:20:30' }, imageInfo: { format: 'jpeg', width: 10, height: 10 } });
  assert.ok(captured.includes('Captured2024-05-01 10:20:30'));
  assert.ok(!captured.includes('File modified (server)'));
});
