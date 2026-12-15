'use strict';
// Round 4 (scopes-clip): histogram inner inset, clipping statistics and
// indicators, clipping preview mode.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCOPES = fs.readFileSync(path.join(__dirname, '../modules/scopes.js'), 'utf8');

function loadHistogram({ clientWidth = 256, clientHeight = 90, fullscreen = false } = {}) {
  let now = 0, id = 0;
  const raf = new Map();
  const paths = [];
  const ctx = new Proxy({
    moveTo: (x, y) => paths.push(['M', x, y]),
    lineTo: (x, y) => paths.push(['L', x, y]),
    quadraticCurveTo: (cx, cy, x, y) => paths.push(['Q', cx, cy, x, y])
  }, { get: (o, k) => (k in o ? o[k] : () => {}) });
  const context = vm.createContext({
    performance: { now: () => now },
    requestAnimationFrame: fn => { raf.set(++id, fn); return id; },
    cancelAnimationFrame: key => raf.delete(key),
    setTimeout: () => 1, clearTimeout() {},
    window: {}, document: { createElement: () => ({ width: 1, height: 1, getContext: () => ctx }) }
  });
  vm.runInContext(SCOPES.replace('global.ImageMetaScopes = {',
    'global.testScopes = { drawHistogramFromPixels, renderScope, bindClipIndicators, clearScopeCanvas }; global.ImageMetaScopes = {'), context);
  const canvas = { width: 1, height: 1, clientWidth, clientHeight, isConnected: true, style: {},
    dataset: fullscreen ? { imvFullscreen: '1', imvFullscreenScale: '2' } : {},
    classList: { add() {}, remove() {} }, getContext: () => ctx, dispatchEvent() {} };
  return { context, api: context.testScopes, scopes: context.ImageMetaScopes, canvas, paths, raf,
    frame(t) { now = t; const pending = [...raf.values()]; raf.clear(); pending.forEach(fn => fn(t)); } };
}
module.exports = { loadHistogram };

// Item 3 -------------------------------------------------------------------
test('histogram curve is inset so bins 0 and 255 sit beside the border, peaks below the top', () => {
  for (const fullscreen of [false, true]) {
    const h = loadHistogram({ fullscreen });
    // Half black, half white: tallest possible peaks exactly at bins 0 and 255.
    // (Several pixels: maxBin is floored at 1, so a 2-pixel image would not reach full height.)
    const px = new Uint8ClampedArray(64 * 4);
    for (let i = 0; i < px.length; i += 4) { const v = i < px.length / 2 ? 0 : 255; px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255; }
    h.api.drawHistogramFromPixels(px, h.canvas, null);
    const { width, height } = h.canvas;
    const scale = fullscreen ? 2 : 1;
    const xs = [], ys = [];
    for (const cmd of h.paths) {
      for (let i = 1; i < cmd.length; i += 2) { xs.push(cmd[i]); ys.push(cmd[i + 1]); }
    }
    assert.equal(Math.min(...xs), 6 * scale, 'left inset');
    assert.equal(Math.max(...xs), width - 1 - 6 * scale, 'right inset');
    assert.ok(Math.min(...ys) >= 12 * scale - 1e-9, `top inset (min y ${Math.min(...ys)})`);
    assert.equal(Math.min(...ys), height - (height - 12 * scale - 1), 'the tallest bin reaches the inset top exactly');
  }
});

// Item 1 -------------------------------------------------------------------
function bins(fill) {
  const out = { r: new Array(256).fill(0), g: new Array(256).fill(0), b: new Array(256).fill(0), w: new Array(256).fill(0) };
  fill(out);
  return out;
}

test('clipping stats count bins <=1 and >=254 per channel and luma', () => {
  const { scopes } = loadHistogram();
  const b = bins((o) => {
    o.r[0] = 10; o.r[1] = 5; o.r[2] = 1000; o.r[254] = 20; o.r[255] = 1;
    o.g[128] = 1000; o.g[253] = 36;
    o.b[255] = 30;
    o.w[1] = 2; o.w[255] = 23;
  });
  const stats = scopes.computeClippingStats(b, 1000);
  assert.deepEqual({ ...stats.shadows }, { r: 1.5, g: 0, b: 0, w: 0.2 });
  assert.deepEqual({ ...stats.highlights }, { r: 2.1, g: 0, b: 3, w: 2.3 });
  const zero = scopes.computeClippingStats(b, 0);
  assert.equal(zero.highlights.r, 0, 'no pixels: no division by zero');
});

test('clip indicator tooltip, threshold and colour', () => {
  const { scopes } = loadHistogram();
  const hi = scopes.describeClipSide('highlights', { r: 2.1, g: 0.4, b: 3.0, w: 2.3 });
  assert.equal(hi.title, 'Highlights clipped: 2.3% (R 2.1%, G 0.4%, B 3.0%)');
  assert.equal(hi.lit, true);
  assert.equal(hi.color, 'rgb(255, 255, 255)', 'all three channels over 0.1%: white');
  const red = scopes.describeClipSide('shadows', { r: 0.5, g: 0.1, b: 0, w: 0 });
  assert.equal(red.lit, true);
  assert.equal(red.color, 'rgb(255, 72, 72)', 'only red over the threshold (0.1% exactly is not)');
  assert.equal(red.title, 'Shadows clipped: 0.0% (R 0.5%, G 0.1%, B 0.0%)');
  const off = scopes.describeClipSide('shadows', { r: 0.1, g: 0.04, b: 0, w: 0.1 });
  assert.equal(off.lit, false);
  assert.equal(off.color, '');
  assert.match(off.title, /G <0\.1%/);
  const luma = scopes.describeClipSide('highlights', { r: 0, g: 0, b: 0, w: 0.5 });
  assert.deepEqual([luma.lit, luma.color], [true, 'rgb(255, 255, 255)']);
});

function fakeIndicator() {
  const classes = new Set(), props = {}, attrs = {};
  return {
    hidden: true, title: '', classes, props, attrs,
    classList: { toggle(c, on) { if (on) classes.add(c); else classes.delete(c); }, remove(c) { classes.delete(c); } },
    style: { setProperty(k, v) { props[k] = v; } },
    setAttribute(k, v) { attrs[k] = v; }
  };
}
function solid(v, n = 64) {
  const px = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < px.length; i += 4) { px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255; }
  return px;
}

test('indicators update only when the histogram morph settles, never mid-morph', () => {
  const h = loadHistogram();
  const els = { shadows: fakeIndicator(), highlights: fakeIndicator() };
  h.api.bindClipIndicators(h.canvas, els);
  h.api.drawHistogramFromPixels(solid(0), h.canvas, null);
  assert.equal(els.shadows.hidden, false);
  assert.ok(els.shadows.classes.has('is-lit'));
  assert.ok(!els.highlights.classes.has('is-lit'));
  const shadowTitle = els.shadows.title;
  assert.equal(shadowTitle, 'Shadows clipped: 100.0% (R 100.0%, G 100.0%, B 100.0%)');

  // Morph to an all-white image: the previous state stays during every frame.
  h.api.drawHistogramFromPixels(solid(255), h.canvas, null, true);
  for (const t of [0, 50, 200, 399]) {
    if (t) h.frame(t);
    assert.ok(els.shadows.classes.has('is-lit'), `shadows still lit at ${t} ms`);
    assert.ok(!els.highlights.classes.has('is-lit'), `highlights not yet lit at ${t} ms`);
    assert.equal(els.shadows.title, shadowTitle);
  }
  h.frame(400);
  assert.equal(h.raf.size, 0);
  assert.ok(!els.shadows.classes.has('is-lit'));
  assert.ok(els.highlights.classes.has('is-lit'));
  assert.equal(els.highlights.props['--imv-clip-color'], 'rgb(255, 255, 255)');

  // An interrupted morph never applies its stats; the replacement's settle does.
  h.api.drawHistogramFromPixels(solid(0), h.canvas, null, true);
  h.frame(500);
  h.api.drawHistogramFromPixels(solid(128), h.canvas, null, true);
  h.frame(700);
  assert.ok(els.highlights.classes.has('is-lit'), 'interrupted morph to black did not apply');
  h.frame(900);
  assert.ok(!els.highlights.classes.has('is-lit'));
  assert.ok(!els.shadows.classes.has('is-lit'));
  assert.equal(els.highlights.hidden, false, 'unlit indicators stay visible (dim)');
});

test('indicators hide for waveform/vectorscope and when pixels are unavailable', () => {
  const h = loadHistogram();
  const els = { shadows: fakeIndicator(), highlights: fakeIndicator() };
  h.api.bindClipIndicators(h.canvas, els);
  h.api.drawHistogramFromPixels(solid(0), h.canvas, null);
  assert.equal(els.shadows.hidden, false);
  h.api.renderScope('waveform', { data: solid(0, 4), sampleW: 2, sampleH: 2 }, h.canvas, null, false);
  assert.equal(els.shadows.hidden, true);
  assert.equal(els.highlights.hidden, true);
  h.api.drawHistogramFromPixels(solid(0), h.canvas, null);
  h.api.clearScopeCanvas(h.canvas);
  assert.equal(els.shadows.hidden, true);
});

// Item 2 -------------------------------------------------------------------
function loadPreview(pixels, w, h) {
  let output = null;
  const readCtx = { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(pixels) }) };
  const context = vm.createContext({ document: { createElement: () => ({ getContext: () => readCtx }) } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../modules/preview-modes.js'), 'utf8'), context);
  const api = context.ImageMetaPreviewModes;
  const canvas = { getContext: () => ({ clearRect() {}, drawImage() {}, putImageData(img) { output = img.data; } }) };
  return { api, render() { const ok = api.renderToCanvas({ naturalWidth: w, naturalHeight: h }, canvas); return { ok, output }; } };
}

test('clipping preview paints blown red and crushed blue, leaves the rest untouched', () => {
  const px = [
    255, 10, 10, 255,   // R blown
    10, 254, 10, 200,   // G at threshold, alpha kept
    10, 10, 253, 255,   // just below: untouched
    1, 1, 1, 255,       // crushed
    0, 0, 2, 255,       // one channel above: untouched
    0, 0, 0, 0,         // transparent black: painted, alpha stays 0
    120, 130, 140, 255  // midtone
  ];
  const f = loadPreview(px, 7, 1);
  f.api.setMode('clipping');
  assert.equal(f.api.getMode(), 'clipping');
  assert.equal(f.api.getModeLabel(), 'Clipping');
  const { ok, output } = f.render();
  assert.equal(ok, true);
  assert.deepEqual([...output], [
    255, 0, 0, 255,
    255, 0, 0, 200,
    10, 10, 253, 255,
    0, 80, 255, 255,
    0, 0, 2, 255,
    0, 80, 255, 0,
    120, 130, 140, 255
  ]);
  assert.deepEqual([...f.api.applyClippingOverlay(new Uint8ClampedArray(px))], [2, 2]);
});

test('clipping mode gets a toolbar button, so the preview shortcut cycle includes it', () => {
  const made = [];
  const el = (tag) => {
    const node = { tag, children: [], classList: { toggle() {}, remove() {} }, style: { setProperty() {} },
      setAttribute() {}, addEventListener() {}, appendChild(c) { this.children.push(c); return c; },
      querySelectorAll: () => [] };
    made.push(node);
    return node;
  };
  const f = loadPreview([], 1, 1);
  f.api.createControls({ createElement: el }, null, () => {});
  const labels = made.filter((n) => /imv-preview-mode-btn/.test(n.className || '')).map((n) => n.textContent);
  assert.deepEqual(labels, ['Normal', 'False Color', 'Focus Peaking', 'Alpha', 'Clipping']);
});
