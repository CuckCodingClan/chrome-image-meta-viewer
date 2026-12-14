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

// P7 ---------------------------------------------------------------------
const LEGACY = path.join(__dirname, 'fixtures/legacy-8f9a828');
function loadPreviewModes(file, mode, pixels) {
  let output = null;
  const readCtx = { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(pixels) }) };
  const context = vm.createContext({ document: { createElement: () => ({ getContext: () => readCtx }) } });
  const source = fs.readFileSync(file, 'utf8').replace('    createControls,', `    setModeForTest: m => selectedPreviewMode = m,\n    exposedFalseColor: typeof getFalseColorRgb === 'function' ? getFalseColorRgb : null,\n    createControls,`);
  vm.runInContext(source, context);
  const api = context.ImageMetaPreviewModes;
  api.setModeForTest(mode);
  const canvas = { getContext: () => ({ clearRect() {}, drawImage() {}, putImageData(img) { output = img.data; } }) };
  return { api, render(w, h) { api.renderToCanvas({ naturalWidth: w, naturalHeight: h }, canvas); return output; } };
}

test('false colour with hoisted stops is identical to the legacy per-pixel function', () => {
  const legacy = loadPreviewModes(path.join(LEGACY, 'preview-modes.js'), 'falseColor', []).api.exposedFalseColor;
  const current = loadPreviewModes(path.join(__dirname, '../modules/preview-modes.js'), 'falseColor', []).api.exposedFalseColor;
  const probes = [-1, 0, 1, 2, NaN, undefined, '0.5'];
  for (let i = 0; i <= 200000; i += 1) probes.push(i / 200000);
  for (let r = 0; r < 256; r += 1) for (let g = 0; g < 256; g += 5) probes.push((0.2126 * r + 0.7152 * g + 0.0722 * ((r * 7 + g) & 255)) / 255);
  let mismatches = 0;
  for (const v of probes) {
    const a = legacy(v), b = current(v);
    if (a.r !== b.r || a.g !== b.g || a.b !== b.b) mismatches += 1;
  }
  assert.equal(mismatches, 0);

  const w = 97, h = 61, pixels = new Uint8ClampedArray(w * h * 4);
  let s = 0x9e3779b9;
  for (let i = 0; i < pixels.length; i += 1) { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; pixels[i] = s & 255; }
  const before = loadPreviewModes(path.join(LEGACY, 'preview-modes.js'), 'falseColor', pixels).render(w, h);
  const after = loadPreviewModes(path.join(__dirname, '../modules/preview-modes.js'), 'falseColor', pixels).render(w, h);
  assert.deepEqual([...after], [...before]);
});

// Content-script harness (same vm pattern as tests/content.test.cjs) with a tiny fake DOM.
function fakeElement(tag) {
  const el = {
    tagName: tag.toUpperCase(), children: [], dataset: {}, style: {}, attributes: {}, listeners: {},
    width: 0, height: 0, isConnected: true, parentNode: null,
    classList: { set: new Set(), add(...c) { c.forEach(x => this.set.add(x)); }, remove(...c) { c.forEach(x => this.set.delete(x)); },
      contains(c) { return this.set.has(c); }, toggle(c, on) { if (on ?? !this.set.has(c)) this.set.add(c); else this.set.delete(c); } },
    set className(v) { this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); },
    get className() { return [...this.classList.set].join(' '); },
    setAttribute(k, v) { this.attributes[k] = String(v); }, getAttribute(k) { return this.attributes[k] ?? null; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(c => c !== this); this.parentNode = null; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const cls = sel.replace(/^\./, ''); const out = [];
      const walk = n => n.children.forEach(c => { if (c.classList.contains(cls)) out.push(c); walk(c); });
      walk(this); return out;
    },
    toDataURL() { throw new Error('toDataURL must not be called (sync PNG encode / tainted canvas)'); },
    draws: [],
    getContext() { const self = this; return { clearRect() {}, drawImage(src) { self.draws.push(src); } }; }
  };
  return el;
}
function setupContent(extra = {}) {
  const document = { createElement: fakeElement, addEventListener() {}, removeEventListener() {} };
  const context = vm.createContext({ URL, console, setTimeout, clearTimeout, document,
    window: { location: { href: 'https://example.test/' }, innerWidth: 1000, innerHeight: 800 },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    chrome: { runtime: { onMessage: { addListener() {} }, getURL: p => p } }, ...extra });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../modules/shared.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../content.js'), 'utf8'), context);
  return { run: code => vm.runInContext(code, context), context, document };
}
module.exports.setupContent = setupContent;
module.exports.fakeElement = fakeElement;

test('fullscreen preview copies the preview canvas instead of a synchronous PNG data URL', () => {
  const { run } = setupContent();
  run(`overlayRoot = document.createElement('div'); detailsEl = document.createElement('div');
       var src = document.createElement('canvas'); src.width = 2400; src.height = 1600; src.className = 'imv-preview-canvas';
       detailsEl.appendChild(src);
       toggleFullscreenImage(src, 'Photo (False Color)');`);
  const r = run(`(() => { const fs = fullscreenImageOverlayEl; const view = fs.querySelector('.imv-fullscreen-image');
    return { key: fs.dataset.fullscreenKey, tag: view.tagName, w: view.width, h: view.height, copied: view.draws[0] === src,
      label: view.getAttribute('aria-label') }; })()`);
  assert.deepEqual({ ...r }, { key: 'image', tag: 'CANVAS', w: 2400, h: 1600, copied: true, label: 'Photo (False Color)' });
  // A re-render of the preview (mode change, next image) refreshes the open view.
  run(`src.width = 800; src.height = 600; refreshFullscreenImageFromCanvas(src, 'Next');`);
  assert.equal(run(`fullscreenImageOverlayEl.querySelector('.imv-fullscreen-image').width`), 800);
  run(`toggleFullscreenImage(src, 'x')`);
  assert.equal(run('fullscreenImageOverlayEl'), null, 'second toggle closes');
});
