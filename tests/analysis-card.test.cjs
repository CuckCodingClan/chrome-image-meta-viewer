// Analysis card honesty: dominant-colour averaging/merge and edge density.
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../modules/color-stats.js');
const lib = globalThis.ImageMetaColorStats;
const { loadContent } = require('./content-harness.cjs');

function image(width, height, paint) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [r, g, b, a = 255] = paint(x, y);
    data.set([r, g, b, a], (y * width + x) * 4);
  }
  return data;
}

// Area-average downscale (what the browser's high-quality smoothing approximates).
function boxDownscale(data, width, height, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor(x * width / w), x1 = Math.floor((x + 1) * width / w);
    const y0 = Math.floor(y * height / h), y1 = Math.floor((y + 1) * height / h);
    const sum = [0, 0, 0, 0]; let n = 0;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
      const i = (yy * width + xx) * 4; for (let c = 0; c < 4; c++) sum[c] += data[i + c]; n++;
    }
    out.set(sum.map((v) => Math.round(v / n)), (y * w + x) * 4);
  }
  return out;
}

// Default canvas downscale (bilinear from full size): samples, does not average.
function pointDownscale(data, width, height, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = Math.floor((x + 0.5) * width / w), sy = Math.floor((y + 0.5) * height / h);
    out.set(data.subarray((sy * width + sx) * 4, (sy * width + sx) * 4 + 4), (y * w + x) * 4);
  }
  return out;
}

// The pre-round-4 metric: luma gradient >= 44 on the sample.
function oldEdgeDensity(data, w, h) {
  const l = (i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  let e = 0, n = 0;
  for (let y = 1; y < h; y++) for (let x = 1; x < w; x++) {
    const i = (y * w + x) * 4;
    n++; if (Math.abs(l(i) - l(i - 4)) + Math.abs(l(i) - l(i - w * 4)) >= 44) e++;
  }
  return (e / n) * 100;
}

test('swatches report the average colour of their pixels, not the bucket centre', () => {
  const acc = lib.createColorBuckets();
  // All in the bucket centred at (96,160,128); real colours average to (101,150,121).
  acc.add(100, 150, 120); acc.add(102, 150, 122); acc.add(101, 150, 121);
  const [swatch] = lib.summarizeColorBuckets(acc);
  assert.equal(swatch.hex, '#659679');
  assert.equal(swatch.coveragePercent, 100);
});

test('near-duplicate swatches across a bucket border merge with weighted coverage', () => {
  const acc = lib.createColorBuckets();
  // 47 and 49 fall into different 32-step buckets but are 2 apart.
  for (let i = 0; i < 30; i++) acc.add(47, 47, 47);
  for (let i = 0; i < 10; i++) acc.add(49, 49, 49);
  for (let i = 0; i < 60; i++) acc.add(250, 10, 10);
  const swatches = lib.summarizeColorBuckets(acc);
  assert.equal(swatches.length, 2);
  assert.equal(swatches[0].hex, '#FA0A0A');
  assert.ok(Math.abs(swatches[0].coveragePercent - 60) < 1e-9);
  assert.equal(swatches[1].hex, '#303030'); // (47*30 + 49*10) / 40 = 47.5
  assert.ok(Math.abs(swatches[1].coveragePercent - 40) < 1e-9);
  // Distinct colours (distance >= 12) stay separate.
  const far = lib.createColorBuckets();
  far.add(40, 40, 40); far.add(60, 60, 60);
  assert.equal(lib.summarizeColorBuckets(far).length, 2);
});

test('edge density on a checkerboard counts every cell border and nothing else', () => {
  const w = 64, h = 64, cell = 8;
  const data = image(w, h, (x, y) => ((Math.floor(x / cell) + Math.floor(y / cell)) % 2 ? [255, 255, 255] : [0, 0, 0]));
  // Pairs (x,y) with x,y >= 1; an edge where x or y starts a cell.
  let expected = 0;
  for (let y = 1; y < h; y++) for (let x = 1; x < w; x++) if (x % cell === 0 || y % cell === 0) expected++;
  assert.ok(Math.abs(lib.edgeDensityPercent(data, w, h) - (expected / (63 * 63)) * 100) < 1e-9);
  const flat = image(w, h, () => [120, 120, 120]);
  assert.equal(lib.edgeDensityPercent(flat, w, h), 0);
});

test('edges between colours of equal luma are counted', () => {
  // Luma of (255,64,255) ~ 118 vs (0,165,0) ~ 118: the old luma metric saw nothing.
  const data = image(32, 32, (x) => (x < 16 ? [255, 64, 255] : [0, 165, 0]));
  assert.equal(oldEdgeDensity(data, 32, 32), 0);
  assert.ok(lib.edgeDensityPercent(data, 32, 32) > 3);
});

test('thin hard-edged circle outlines no longer vanish (old metric ~0%)', () => {
  // 3072x2048 drawing with 2 px outlines, like a 3000 px line-art page image.
  const W = 3072, H = 2048;
  const circles = [[600, 600, 400], [1800, 1000, 700], [2600, 500, 360], [1000, 1600, 300], [2400, 1700, 240]];
  const data = image(W, H, (x, y) => circles.some(([cx, cy, r]) => Math.abs(Math.hypot(x - cx, y - cy) - r) < 1) ? [0, 0, 0] : [255, 255, 255]);
  const oldValue = oldEdgeDensity(pointDownscale(data, W, H, 96, 64), 96, 64);
  const oldBoxValue = oldEdgeDensity(boxDownscale(data, W, H, 96, 64), 96, 64);
  const size = lib.sampleSize(W, H, 256);
  const now = boxDownscale(data, W, H, size.width, size.height);
  const newValue = lib.edgeDensityPercent(now, size.width, size.height);
  console.log(`circle outlines: old ${oldValue.toFixed(2)}% (96 px sampled), old metric on 96 px area-average ${oldBoxValue.toFixed(2)}%, new ${newValue.toFixed(2)}%`);
  // The reported 0.2% matches the old metric on an area-averaged 96 px sample: a 2 px
  // line becomes a ~16-level step, below the old luma threshold of 44.
  assert.ok(oldBoxValue < 0.5, `old ${oldBoxValue}`);
  assert.ok(newValue > 3 && newValue > oldValue, `new ${newValue}`);
});

test('analysis reports Tonal Range from the 1st/99th luma percentiles', () => {
  const { run } = loadContent();
  // 998 mid-grey pixels plus one black and one white outlier: min/max range is 100%,
  // the percentile spread ignores the outliers.
  const px = [];
  for (let i = 0; i < 998; i++) px.push(128, 128, 128, 255);
  px.push(0, 0, 0, 255, 255, 255, 255, 255);
  const result = run(`analyzePixelSourceData(new Uint8ClampedArray(${JSON.stringify(px)}), 40, 25)`);
  assert.equal(result.tonalRangePercent, 0);
  assert.equal(result.lumaMinPercent, 0);
  assert.ok(Math.abs(result.lumaMaxPercent - 100) < 1e-9);
  assert.equal(result.dominantColors[0].hex, '#808080');
  assert.ok(Math.abs(result.dominantColors[0].coveragePercent - 99.8) < 1e-9);
});

test('analysis card: tooltips, renamed labels, Color Balance under Channels, swatch coverage', () => {
  const { run, document } = loadContent();
  const target = document.createElement('div');
  run('globalThis.__target = null');
  const ctx = run('globalThis');
  ctx.__target = target;
  run(`renderImageAnalysisCard(__target, { hasAlpha: false, brightness: 50, saturation: 10, hue: 20,
    contrastPercent: 12, tonalRangePercent: 80, edgeDensityPercent: 7, colorBalance: 'Warm',
    redAveragePercent: 60, greenAveragePercent: 50, blueAveragePercent: 40,
    redPeakPercent: 100, greenPeakPercent: 90, bluePeakPercent: 80,
    dominantColors: [{ hex: '#112233', coveragePercent: 42.5 }] })`);
  const items = [];
  const walk = (node) => { for (const c of node.children || []) { items.push(c); walk(c); } };
  walk(target);
  const byClass = (cls) => items.filter((n) => String(n.className || '').split(' ').includes(cls));
  const labels = byClass('imv-analysis-grid-label').map((n) => n.textContent);
  assert.deepEqual(labels, ['Contrast', 'Tonal Range', 'Edge Density', 'Color Balance',
    'Avg Red', 'Avg Green', 'Avg Blue', 'Peak Red', 'Peak Green', 'Peak Blue']);
  for (const item of byClass('imv-analysis-grid-item')) assert.ok(item.title, 'every metric has a tooltip');
  assert.match(byClass('imv-analysis-grid-item')[1].title, /1st and 99th luma percentile/);
  const headings = byClass('imv-analysis-subtitle').map((n) => n.textContent);
  assert.deepEqual(headings, ['Structure', 'Channels', 'Dominant Colors']);
  const swatch = byClass('imv-palette-swatch')[0];
  assert.match(swatch.title, /#112233, 42[.,]5% of the image/);
  assert.equal(byClass('imv-palette-coverage')[0].textContent.replace(',', '.'), '42.5%');
});
