// renderMetadata with the photographer-friendly details (modules/photo-fields.js) on the fake DOM.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadContent } = require('./content-harness.cjs');

const n = (v, max = 2, min = 0) => new Intl.NumberFormat(undefined, { maximumFractionDigits: max, minimumFractionDigits: min }).format(v);

function render(meta) {
  const { run, context } = loadContent();
  run('detailsEl = document.createElement("div"); document.body.appendChild(detailsEl)');
  context.__meta = meta;
  run(`renderMetadata({src:'https://example.test/photo.jpg',alt:''}, __meta)`);
  const all = (sel) => run(`detailsEl.querySelectorAll(${JSON.stringify(sel)})`);
  const sections = () => all('.imv-section-card').map((s) => ({
    el: s,
    title: s.querySelector('.imv-section-title')?.textContent || '',
    rows: s.querySelectorAll('.imv-kv-row').map((r) => ({
      el: r, key: r.dataset.key, label: r.querySelector('.imv-kv-key').textContent, value: r.querySelector('.imv-kv-value').textContent.replace(/\u00a0/g, ' ')
    }))
  }));
  return { run, all, sections, text: run('detailsEl.textContent') };
}

const rich = {
  fetchInfo: { ok: true, contentLength: 5242880, contentType: 'image/jpeg' },
  exif: {
    Make: 'Canon', Model: 'Canon EOS R5', LensSpecification: [24, 70, 2.8, 2.8], LensMake: 'Canon',
    ExposureTime: 0.004, FNumber: 2.8, ISOSpeedRatings: 400, ExposureBiasValue: 1 / 3, FocalLength: 35,
    FocalLengthIn35mmFilm: 52, ExposureProgram: 3, MeteringMode: 5, Flash: 16, WhiteBalance: 0, LightSource: 1,
    SceneCaptureType: 0, Contrast: 0, Saturation: 2, Sharpness: 1, DigitalZoomRatio: 1.5, ColorSpace: 1, Orientation: 6,
    DateTimeOriginal: '2024:05:01 10:20:30', OffsetTimeOriginal: '+02:00', SubSecTimeOriginal: '12',
    GPSDecimal: { lat: 48.2082, lon: 16.3738 }, GPSAltitude: 171.5, GPSAltitudeRef: 0, GPSImgDirection: 90, GPSImgDirectionRef: 'M',
    Copyright: 'Jane Doe', Artist: 'Jane Doe', PixelXDimension: 6000, PixelYDimension: 4000
  },
  imageInfo: {
    format: 'jpeg', width: 6000, height: 4000, bitDepth: 8, bitDepthPerChannel: 8, channels: 3, alpha: 'No',
    iccProfile: { description: 'Display P3', colorSpace: 'RGB', version: '4.0', deviceClass: 'mntr' },
    jpeg: { progressive: true, chromaSubsampling: '4:2:0', quality: 92, qualityApproximate: true },
    xmpFields: { title: 'Stephansdom', rating: 3, label: 'Red', keywords: 'vienna, cathedral', city: 'Vienna', country: 'Austria' },
    iptcFields: { keywords: 'Vienna, night' }
  }
};

test('rich metadata renders a summary card and grouped, readable sections', () => {
  const { sections, all, text } = render(rich);
  const list = sections();
  const titles = list.map((s) => s.title);
  for (const t of ['Summary', 'Image', 'Camera', 'Exposure', 'Color & Format', 'Location', 'Description & Rights', 'Raw EXIF', 'Raw XMP', 'Raw IPTC', 'Raw Fetch Info']) {
    assert.ok(titles.includes(t), `section ${t} in ${titles.join(' | ')}`);
  }
  assert.ok(titles.indexOf('Summary') < titles.indexOf('Camera'), 'summary first');
  assert.ok(titles.indexOf('Description & Rights') < titles.indexOf('Raw EXIF'), 'raw cards stay at the bottom');
  assert.ok(!titles.includes('Capture & EXIF') && !titles.includes('Image Technical'), 'old ad-hoc cards are gone');

  const summary = Object.fromEntries(list.find((s) => s.title === 'Summary').rows.map((r) => [r.label, r]));
  assert.equal(summary.Camera.value, `Canon EOS R5 · 24–70 mm f/${n(2.8, 1)}`);
  assert.equal(summary.Exposure.value, `1/250 s · f/${n(2.8, 1)} · ISO 400 · +${n(0.3, 1)} EV · 35 mm (52 mm eq.)`);
  assert.equal(summary.Captured.value, '2024-05-01 10:20:30.12 +02:00');
  assert.ok(summary.Location.value.startsWith(`${n(48.2082, 4, 4)}° N, ${n(16.3738, 4, 4)}° E · Vienna, Austria`));
  assert.ok(summary.Color.value.startsWith('Display P3 · 8-bit'));

  // Map link opens in a new tab; the row still copies plain coordinates.
  const link = summary.Location.el.querySelector('a');
  assert.equal(link.href, 'https://www.openstreetmap.org/?mlat=48.208200&mlon=16.373800#map=15/48.208200/16.373800');
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener');
  assert.equal(link.textContent, 'Open in map');
  assert.equal(summary.Location.el.dataset.copyValue, '48.208200, 16.373800');
  assert.ok(link.classList.contains('imv-link-value'), 'link clicks are not swallowed by row copy');

  const rowsOf = (title) => Object.fromEntries(list.find((s) => s.title === title).rows.map((r) => [r.label, r.value]));
  const exposure = rowsOf('Exposure');
  assert.equal(exposure['Exposure program'], 'Aperture priority');
  assert.equal(exposure.Metering, 'Multi-segment (matrix)');
  assert.equal(exposure.Flash, 'Did not fire (flash off)');
  assert.equal(exposure['White balance'], 'Auto');
  assert.equal(exposure['Light source'], 'Daylight');
  assert.equal(exposure.Saturation, 'High');
  assert.equal(exposure.Sharpness, 'Soft');
  assert.equal(exposure['Digital zoom'], `${n(1.5)}×`);
  const colour = rowsOf('Color & Format');
  assert.equal(colour.Orientation, 'Rotated 90° CW');
  assert.equal(colour['JPEG encoding'], 'Progressive, 4:2:0, quality ≈ 92');
  assert.equal(colour['Alpha channel'], 'No');
  assert.equal(colour['Profile details'], 'RGB display profile, v4.0');
  const location = rowsOf('Location');
  assert.equal(location.Altitude, `${n(171.5, 1)} m`);
  assert.equal(location.Direction, '90° magnetic');
  const image = rowsOf('Image');
  assert.equal(image.Megapixels, '24 MP');
  assert.equal(image.Dimensions, '6000 × 4000');
  const rights = list.find((s) => s.title === 'Description & Rights');
  const rating = rights.rows.find((r) => r.key === 'rating');
  assert.equal(rating.value, '★★★☆☆');
  const chips = rights.rows.find((r) => r.key === 'keywords').el.querySelectorAll('.imv-chip').map((c) => c.textContent);
  assert.deepEqual(chips, ['vienna', 'cathedral', 'night']);

  // Every rendered label outside the raw cards is readable (no camelCase).
  for (const s of list) for (const r of s.rows) assert.ok(!/[a-z][A-Z]/.test(r.label), `label "${r.label}" in ${s.title}`);
  assert.ok(!text.includes('No camera metadata'), 'no empty state for a camera file');
  assert.equal(all('.imv-no-camera-note').length, 0);
});

test('bare image shows one muted empty-state line instead of empty camera sections', () => {
  const { sections, all, text } = render({ fetchInfo: { ok: true }, exif: {}, imageInfo: { format: 'png', width: 10, height: 10, alpha: 'Yes', bitDepth: 8 } });
  const titles = sections().map((s) => s.title);
  assert.equal(all('.imv-no-camera-note').length, 1);
  assert.equal(all('.imv-no-camera-note')[0].textContent, 'No camera metadata in this file');
  assert.ok(all('.imv-no-camera-note')[0].classList.contains('imv-empty-note'), 'muted style');
  for (const t of ['Camera', 'Exposure', 'Location', 'Description & Rights']) assert.ok(!titles.includes(t), `no empty ${t} section`);
  assert.ok(!text.includes('No data available'));
  assert.ok(text.includes('Alpha channelYes'));
});

test('copy handler copies the row copy value (coordinates) instead of the displayed text', async () => {
  const { run } = render(rich);
  run(`window.setTimeout = () => 0; __copied = []; copyTextToClipboard = async (t) => { __copied.push(t); return true }`);
  run(`__row = detailsEl.querySelectorAll('.imv-kv-row').find((r) => r.dataset.key === 'location')`);
  await run(`onDetailsKvCopy({ type: 'click', defaultPrevented: false, target: __row.querySelector('.imv-kv-text') })`);
  assert.equal(run('JSON.stringify(__copied)'), '["48.208200, 16.373800"]');
  await run(`onDetailsKvCopy({ type: 'click', defaultPrevented: false, target: __row.querySelector('a') })`);
  assert.equal(run('__copied.length'), 1, 'clicking the map link does not copy');
});

test('numbers stay attached to their units when a value wraps', () => {
  const { sections } = render(rich);
  const summary = sections().find((x) => x.title === 'Summary');
  const row = summary.rows.find((r) => r.label === 'Exposure');
  const shown = row.el.querySelector('.imv-kv-value').textContent;
  assert.match(shown, /\d\u00a0mm/);
  assert.match(shown, /\(\d+\u00a0mm\u00a0eq\.\)/);
  assert.equal(row.el.dataset.copyValue.includes('\u00a0'), false, 'copied value keeps normal spaces');
});
