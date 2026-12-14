'use strict';
// Round 2 scope/preview fixes: theme scoping, stale-frame handling, disposal,
// readback size, fullscreen mirror. Browser parity is covered by gpu-*.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCOPES = fs.readFileSync(path.join(__dirname, '../modules/scopes.js'), 'utf8');
const EXPOSE = 'global.testScopes = { drawHistogramFromPixels, drawWaveformFromPixels, drawVectorscopeFromPixels, ' +
  'renderScope, attachScopeSwitcher, sampleImagePixels }; global.ImageMetaScopes = {';

function loadScopes(extra = {}) {
  const fills = [];
  const ctx = new Proxy({ fillRect() { fills.push(this.fillStyle); } }, { get: (o, k) => (k in o ? o[k] : () => {}) });
  const context = vm.createContext({
    performance: { now: () => 0 }, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    setTimeout: () => 1, clearTimeout() {},
    CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
    window: {}, document: { createElement: () => ({ width: 1, height: 1, getContext: () => ctx }) },
    ...extra
  });
  vm.runInContext(SCOPES.replace('global.ImageMetaScopes = {', EXPOSE), context);
  const canvas = { width: 1, height: 1, clientWidth: 256, clientHeight: 90, isConnected: true, dataset: {}, style: {},
    classList: { add() {}, remove() {} }, getContext: () => ctx, dispatchEvent() {} };
  return { context, api: context.testScopes, scopes: context.ImageMetaScopes, canvas, ctx, fills };
}
module.exports = { loadScopes };

// P14 --------------------------------------------------------------------
test('theme variables are declared on the overlay root, not on the page :root', () => {
  const css = fs.readFileSync(path.join(__dirname, '../content.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/(^|[\s,}]):root\b/.test(css), 'content.css must not style the page :root');
  const block = css.match(/#imv-overlay-root\s*\{([^}]*)\}/)[1];
  const declared = block.match(/--imv-[\w-]+(?=\s*:)/g) || [];
  assert.equal(declared.length, 15);
  const used = new Set(css.match(/var\((--imv-color-[\w-]+)/g).map(s => s.slice(4)));
  for (const name of used) assert.ok(declared.includes(name), `${name} must be defined on the overlay root`);
});

test('scope background is read from the overlay root once, with a default when absent', () => {
  let reads = 0;
  const root = { id: 'imv-overlay-root' };
  const h = loadScopes({
    window: { getComputedStyle(el) { assert.equal(el, root); reads++; return { getPropertyValue: () => ' #123456 ' }; } }
  });
  h.canvas.closest = sel => (sel === '#imv-overlay-root' ? root : null);
  const px = new Uint8ClampedArray([10, 20, 30, 255]);
  h.api.drawHistogramFromPixels(px, h.canvas, null);
  h.api.drawHistogramFromPixels(px, h.canvas, null);
  assert.equal(h.fills[0], '#123456');
  assert.equal(reads, 1, 'theme must be cached per overlay root (no style flush per render)');

  const none = loadScopes({ window: { getComputedStyle() { throw Error('page root must not be read'); } } });
  none.api.drawHistogramFromPixels(px, none.canvas, null);
  assert.equal(none.fills[0], '#1b1e22');

  const empty = loadScopes({ window: { getComputedStyle: () => ({ getPropertyValue: () => '' }) } });
  empty.canvas.closest = () => ({});
  empty.api.drawHistogramFromPixels(px, empty.canvas, null);
  assert.equal(empty.fills[0], '#1b1e22');
});

// P13 --------------------------------------------------------------------
test('backdrop animates opacity only and keeps one static blur', () => {
  const css = fs.readFileSync(path.join(__dirname, '../content.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]*\.imv-backdrop[^{}]*)\{([^}]*)\}/g)];
  assert.ok(rules.length >= 1);
  const blurs = new Set();
  for (const [, , body] of rules) {
    const transition = body.match(/transition:\s*([^;]*)/);
    if (transition) assert.ok(!/filter/.test(transition[1]), 'backdrop-filter must not be transitioned');
    for (const m of body.matchAll(/backdrop-filter:\s*([^;]*)/g)) blurs.add(m[1].trim());
  }
  assert.deepEqual([...blurs], ['blur(6px)'], 'only the base rule sets the (static) blur');
});
