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
    'global.testScopes = { drawHistogramFromPixels, renderScope }; global.ImageMetaScopes = {'), context);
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
