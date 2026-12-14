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
  'renderScope, attachScopeSwitcher, sampleImagePixels, sampleImageRows }; global.ImageMetaScopes = {';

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
    getContext() { const self = this; return { clearRect() {}, setTransform() {}, drawImage(src) { self.draws.push(src); } }; }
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

// R1 ---------------------------------------------------------------------
function scopeSwitcherHarness({ readable = true, hint = '' } = {}) {
  const events = [], ops = [], timers = new Map();
  let id = 0;
  const securityError = Object.assign(new Error('tainted'), { name: 'SecurityError' });
  const ctx = new Proxy({
    clearRect: (...a) => ops.push(['clearRect', ...a]),
    fillRect(...a) { ops.push(['fillRect', this.fillStyle, ...a]); },
    drawImage: () => ops.push(['drawImage'])
  }, { get: (o, k) => (k in o ? o[k] : () => {}) });
  const sampler = { width: 1, height: 1, getContext: () => ({
    drawImage() {}, getImageData() { if (!h.readable) throw securityError; return { data: new Uint8ClampedArray([200, 100, 50, 255]) }; }
  }) };
  const context = vm.createContext({
    performance: { now: () => 0 }, requestAnimationFrame: () => ++id, cancelAnimationFrame() {},
    setTimeout: (fn) => { timers.set(++id, fn); return id; }, clearTimeout: k => timers.delete(k),
    CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts.detail; } },
    window: {}, document: { createElement: () => sampler }
  });
  vm.runInContext(SCOPES.replace('global.ImageMetaScopes = {', EXPOSE), context);
  const listeners = {};
  const preview = { isConnected: true, complete: true, naturalWidth: 1, naturalHeight: 1, src: 'https://cdn.test/b.jpg',
    dataset: { imvPixelsHint: hint }, addEventListener(type, fn) { (listeners[type] ||= []).push(fn); } };
  const classes = new Set();
  const canvas = { width: 640, height: 240, clientWidth: 256, clientHeight: 90, isConnected: true, dataset: {}, style: {},
    classList: { add: c => classes.add(c), remove: c => classes.delete(c) }, getContext: () => ctx,
    dispatchEvent: e => events.push(e.detail) };
  const note = { textContent: '', hidden: true };
  const h = { readable, events, ops, timers, preview, canvas, note, classes, listeners, api: context.testScopes };
  h.rerender = context.testScopes.attachScopeSwitcher(preview, { querySelectorAll: () => [] }, canvas, note, null, null, null, null, true);
  return h;
}

test('unreadable pixels clear the carried frame and show a visible reason (R1)', () => {
  const h = scopeSwitcherHarness({ readable: false, hint: 'served as application/octet-stream' });
  h.rerender(true);
  assert.equal(h.note.hidden, false);
  assert.equal(h.note.textContent, 'Pixels unavailable: cross-origin image (served as application/octet-stream)');
  assert.deepEqual(h.ops.slice(0, 2), [['clearRect', 0, 0, 640, 240], ['fillRect', '#1b1e22', 0, 0, 640, 240]],
    'the previous image\'s carried pixels are painted over at the same size');
  assert.equal(h.canvas.dataset.imvPixels, 'unavailable');
  assert.ok(h.classes.has('is-pixels-unavailable'), 'stale frame is dimmed');
  assert.deepEqual({ ...h.events.at(-1) }, { scope: 'histogram', animate: false, quality: 'none', unavailable: true });
  assert.equal(h.timers.size, 0, 'no HQ refinement of an unreadable image');
});

test('preview load failure (404/CSP) marks the scope unavailable even after a carried frame (R1)', () => {
  const h = scopeSwitcherHarness({ hint: 'HTTP 404' });
  h.listeners.error.forEach(fn => fn());
  assert.equal(h.note.textContent, 'Pixels unavailable: image failed to load (HTTP 404)');
  assert.equal(h.events.at(-1).unavailable, true);
  assert.ok(h.ops.some(op => op[0] === 'fillRect'));
});

test('a readable image after an unavailable one hides the note and renders normally (R1)', () => {
  const h = scopeSwitcherHarness({ readable: false });
  h.rerender(false);
  assert.equal(h.note.hidden, false);
  h.readable = true;
  h.rerender(false);
  assert.equal(h.note.hidden, true);
  assert.equal(h.note.textContent, '');
  assert.equal(h.canvas.dataset.imvPixels, undefined);
  assert.ok(!h.classes.has('is-pixels-unavailable'));
  assert.equal(h.events.at(-1).unavailable, false);
  assert.equal(h.events.at(-1).quality, 'hq');
});

test('scope card owns a hidden status note element (R1)', () => {
  const made = [];
  const el = tag => { const e = { tag, children: [], dataset: {}, style: {}, attributes: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute(k, v) { this.attributes[k] = v; }, removeAttribute() {}, addEventListener() {}, appendChild(c) { this.children.push(c); return c; },
    querySelectorAll: () => [], getContext: () => null }; made.push(e); return e; };
  const h = loadScopes({ document: { createElement: el, addEventListener() {}, removeEventListener() {} } });
  const card = h.scopes.createScopeCard({ createElement: el }, { getURL: p => p },
    { complete: false, naturalWidth: 0, dataset: {}, addEventListener() {} });
  const note = card.children.find(c => c.className === 'imv-scope-note');
  assert.ok(note, 'note element exists');
  assert.equal(note.hidden, true);
  assert.equal(note.attributes.role, 'status');
});

test('pixel preview modes on a tainted image show the real image instead of a stale frame (R1)', () => {
  const draws = [];
  const readCtx = { drawImage() {}, getImageData() { throw Object.assign(new Error('x'), { name: 'SecurityError' }); } };
  const context = vm.createContext({ document: { createElement: () => ({ getContext: () => readCtx }) } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../modules/preview-modes.js'), 'utf8')
    .replace('    createControls,', '    setModeForTest: m => selectedPreviewMode = m,\n    createControls,'), context);
  const api = context.ImageMetaPreviewModes;
  const source = { naturalWidth: 4, naturalHeight: 2 };
  const canvas = { getContext: () => ({ clearRect() {}, drawImage: (s, ...a) => draws.push([s, ...a]), putImageData() { throw Error('no'); } }) };
  for (const mode of ['falseColor', 'peaking', 'alpha']) {
    api.setModeForTest(mode);
    draws.length = 0;
    assert.equal(api.renderToCanvas(source, canvas), false);
    assert.equal(api.getLastRenderError(), 'cross-origin image');
    assert.deepEqual(draws, [[source, 0, 0, 4, 2]]);
  }
  api.setModeForTest('normal');
  assert.equal(api.renderToCanvas(source, canvas), true);
  assert.equal(api.getLastRenderError(), '');
});

test('missing inline pixel copy is explained by fetch status, type, size or blob (R1)', () => {
  const { run } = setupContent();
  const d = (src, fetchInfo, imageDataUrl = '') => run(`describeMissingPixelCopy(${JSON.stringify({ src })}, ${JSON.stringify({ fetchInfo, imageDataUrl })})`);
  assert.equal(d('https://a.test/x.jpg', { ok: true, contentType: 'image/jpeg' }, 'data:image/jpeg;base64,AA'), '');
  assert.equal(d('https://a.test/x.jpg', { ok: false, status: 404 }), 'HTTP 404');
  assert.equal(d('https://a.test/x', { ok: true, contentType: 'application/octet-stream' }), 'served as application/octet-stream');
  assert.equal(d('https://a.test/x.jpg', { ok: true, contentType: 'image/jpeg', contentLength: String(13 * 1024 * 1024) }), 'larger than 12 MiB');
  assert.equal(d('blob:https://a.test/1', { error: 'TypeError: Failed to fetch' }), 'blob: URL not readable by the extension');
  assert.equal(d('https://a.test/x.jpg', { error: 'TypeError: Failed to fetch' }), 'fetch failed');
  assert.equal(d('https://a.test/x.jpg', { ok: true, contentType: 'image/jpeg' }), '');
});

// R5 / P4 ----------------------------------------------------------------
function listenerTarget(name) {
  const live = new Set();
  return { name, live, addEventListener(type, fn, opts) {
    const entry = { type, fn }; live.add(entry);
    opts?.signal?.addEventListener('abort', () => live.delete(entry));
  }, removeEventListener(type, fn) { for (const e of live) if (e.type === type && e.fn === fn) live.delete(e); },
  dispatch(type, event) { for (const e of [...live]) if (e.type === type) e.fn(event); } };
}
function cardDom(overlayRoot) {
  const el = tag => {
    const listeners = {};
    const e = { tag, children: [], dataset: {}, style: {}, attributes: {}, isConnected: true, hidden: false,
      classList: { set: new Set(), add(...c) { c.forEach(x => this.set.add(x)); }, remove(...c) { c.forEach(x => this.set.delete(x)); },
        toggle(c, on) { if (on ?? !this.set.has(c)) this.set.add(c); else this.set.delete(c); }, contains(c) { return this.set.has(c); } },
      setAttribute(k, v) { this.attributes[k] = String(v); }, removeAttribute(k) { delete this.attributes[k]; },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); }, fire(type, ev = {}) { (listeners[type] || []).forEach(fn => fn({ stopPropagation() {}, ...ev })); },
      appendChild(c) { c.parent = this; this.children.push(c); return c; }, querySelectorAll: () => [], getContext: () => null,
      contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false; },
      closest(sel) { return sel === '#imv-overlay-root' && this.isConnected ? overlayRoot : null; } };
    return e;
  };
  return { createElement: el };
}

test('detached scope cards leave no document listeners; outside-click only while settings are open (R5)', () => {
  const documentTarget = listenerTarget('document');
  const overlayRoot = listenerTarget('overlay');
  const dom = cardDom(overlayRoot);
  const h = loadScopes({ AbortController, document: Object.assign(documentTarget, dom) });
  const cards = [];
  for (let i = 0; i < 50; i += 1) {
    const card = h.scopes.createScopeCard(dom, { getURL: p => p }, { complete: false, naturalWidth: 0, dataset: {}, addEventListener() {} });
    cards.push(card);
  }
  assert.equal(documentTarget.live.size, 0, 'no per-card document listener');
  assert.equal(overlayRoot.live.size, 0, 'closed settings panels register nothing');

  const settingsBtn = c => c.children[0].children.find(b => b.classList.contains('imv-scope-settings-btn'));
  const panel = c => c.children.find(x => x.className === 'imv-scope-settings');
  settingsBtn(cards[0]).fire('click');
  assert.ok(panel(cards[0]).classList.contains('is-open'));
  assert.equal(overlayRoot.live.size, 1);
  overlayRoot.dispatch('pointerdown', { target: panel(cards[0]) });
  assert.ok(panel(cards[0]).classList.contains('is-open'), 'clicks inside the panel keep it open');
  overlayRoot.dispatch('pointerdown', { target: {} });
  assert.ok(!panel(cards[0]).classList.contains('is-open'), 'outside click closes');
  assert.equal(overlayRoot.live.size, 0, 'listener removed on close');

  settingsBtn(cards[1]).fire('click');
  settingsBtn(cards[1]).fire('click');
  assert.equal(overlayRoot.live.size, 0, 'toggle-close removes the listener');

  // Navigation detaches a card with its panel still open: dispose() on overlay close releases it.
  settingsBtn(cards[2]).fire('click');
  assert.equal(overlayRoot.live.size, 1);
  cards[2].isConnected = false;
  h.scopes.dispose();
  assert.equal(overlayRoot.live.size, 0);
});

test('dispose clears the scope frame cache and last frames, and disposes the GPU backend (P4)', () => {
  let gpuDisposed = 0;
  const h = loadScopes({ ImageMetaScopeGpu: { dispose() { gpuDisposed += 1; } } });
  const pixels = new Uint8ClampedArray(23 * 13 * 4).fill(128);
  h.canvas.dataset.imvSourceKey = 'https://example.test/a.jpg';
  let strokes = 0;
  h.ctx.stroke = () => { strokes += 1; };
  h.api.drawWaveformFromPixels(pixels, 23, 13, h.canvas, null, 1.35, 1);
  const first = strokes;
  assert.ok(first > 0);
  h.api.drawWaveformFromPixels(pixels, 23, 13, h.canvas, null, 1.35, 1);
  assert.equal(strokes, first, 'second render comes from the frame cache');
  h.scopes.dispose();
  assert.equal(gpuDisposed, 1);
  h.api.drawWaveformFromPixels(pixels, 23, 13, h.canvas, null, 1.35, 1);
  assert.ok(strokes > first, 'cache was cleared by dispose');
  assert.doesNotThrow(() => loadScopes().scopes.dispose(), 'dispose without a GPU backend');
});

test('GPU dispose drops context, buffers and CPU arrays; next render re-initializes (P4)', () => {
  const calls = [];
  const makeGl = () => ({
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, ARRAY_BUFFER: 3, DYNAMIC_DRAW: 4, COLOR_BUFFER_BIT: 5, FLOAT: 6, TRIANGLES: 7, BLEND: 8, DITHER: 9, ONE: 1, ONE_MINUS_SRC_ALPHA: 10,
    isContextLost: () => false, createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true,
    createProgram: () => ({ program: true }), attachShader() {}, linkProgram() {}, getProgramParameter: () => true, deleteShader() {},
    createBuffer: () => ({ buffer: true }), getUniformLocation: () => ({}), getAttribLocation: (p, n) => ['a_rgb', 'b_rgb', 'corner'].indexOf(n),
    viewport() {}, clearColor() {}, clear() {}, bindBuffer() {}, bufferData() {}, bufferSubData() {}, useProgram() {}, enableVertexAttribArray() {},
    vertexAttribPointer() {}, uniform2f() {}, uniform1f() {}, disable() {}, enable() {}, blendFunc() {}, drawArrays() {},
    deleteBuffer: b => calls.push(['deleteBuffer', b]), deleteProgram: p => calls.push(['deleteProgram', p]),
    getExtension: n => (n === 'WEBGL_lose_context' ? { loseContext: () => calls.push(['loseContext']) } : null)
  });
  let created = 0;
  const context = vm.createContext({ Float32Array, Float64Array, Math, Number,
    document: { createElement: () => { created += 1; return { width: 0, height: 0, addEventListener() {}, getContext: () => makeGl() }; } } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../modules/scope-gpu.js'), 'utf8'), context);
  const gpu = context.ImageMetaScopeGpu;
  const px = new Uint8ClampedArray(64 * 8 * 4).fill(90);
  const opts = { width: 64, height: 64, xMin: 2, xMax: 60, yMin: 2, yMax: 60 };
  const canvas = gpu.renderVectorscopeTrace(px, 64, 8, opts);
  assert.ok(canvas);
  gpu.dispose();
  assert.deepEqual(calls.map(c => c[0]), ['deleteBuffer', 'deleteProgram', 'loseContext']);
  assert.equal(canvas.width, 1, 'backing store released');
  assert.ok(gpu.renderVectorscopeTrace(px, 64, 8, opts));
  assert.equal(created, 2, 'a fresh context is created after dispose');
  assert.doesNotThrow(() => { gpu.dispose(); gpu.dispose(); });
});

test('closing the overlay disposes scope and GPU state (R5/P4 hook)', async () => {
  let disposed = 0;
  const { run } = setupContent({ ImageMetaScopes: { dispose() { disposed += 1; } } });
  run(`overlayRoot = { classList: { remove() {}, add() {} }, parentNode: null }; panelEl = null; closeOverlay();`);
  await new Promise(resolve => setTimeout(resolve, 360));
  assert.equal(disposed, 1);
  assert.equal(run('overlayRoot'), null);
});

// P12 --------------------------------------------------------------------
test('fullscreen scope redraws on scope-rendered and during transitions only, not every idle frame (P12)', () => {
  const raf = new Map(); let id = 0, now = 0, animating = false;
  const resize = listenerTarget('window');
  const { run } = setupContent({
    performance: { now: () => now },
    requestAnimationFrame: fn => { raf.set(++id, fn); return id; }, cancelAnimationFrame: k => raf.delete(k),
    AbortController,
    ImageMetaScopes: { isAnimating: () => animating, dispose() {} },
    window: Object.assign(resize, { location: { href: 'https://example.test/' }, innerWidth: 1000, innerHeight: 800 })
  });
  const frame = () => { now += 16; const pending = [...raf.values()]; raf.clear(); pending.forEach(fn => fn(now)); };
  run(`overlayRoot = document.createElement('div');
       var card = document.createElement('div'); card.className = 'imv-scope-card';
       var src = document.createElement('canvas'); src.width = 600; src.height = 300; src.clientWidth = 300; src.clientHeight = 150;
       src.closest = () => card; card.appendChild(src);
       toggleFullscreenScope(src);
       var view = fullscreenImageOverlayEl.querySelector('.imv-fullscreen-scope'); view.draws.length = 0;`);
  const copies = () => run('view.draws.length');
  frame(); // the initial kick's single frame
  const base = copies();
  for (let i = 0; i < 300; i += 1) frame();
  assert.equal(copies(), base, 'idle fullscreen view must not copy the canvas every frame');
  assert.equal(raf.size, 0, 'no animation frame loop while idle');

  animating = true;
  run(`kickFullscreenScopeMirror(src)`);
  assert.equal(copies(), base + 1, 'scope-rendered copies immediately');
  for (let i = 0; i < 24; i += 1) frame();
  assert.equal(copies(), base + 1 + 24, 'every frame of a running transition is mirrored');
  animating = false;
  frame(); // final transition frame is still copied, then the loop stops
  assert.equal(copies(), base + 26);
  for (let i = 0; i < 100; i += 1) frame();
  assert.equal(copies(), base + 26);
  assert.equal(raf.size, 0);

  resize.dispatch('resize', {});
  assert.equal(copies(), base + 27, 'window resize refits once');
  run('closeFullscreenImage()');
  assert.equal(resize.live.size, 0, 'resize listener removed on close');
});

// P8 ---------------------------------------------------------------------
const crypto = require('node:crypto');
const { renderer, syntheticPixels } = require('./scopes-benchmark.cjs');

// A sampling canvas backed by a known full-resolution sample, counting bytes read.
function rowReadbackHarness(full, w, h) {
  const reads = [];
  const sampler = { width: 1, height: 1, getContext: () => ({
    drawImage() {},
    getImageData(x, y, rw, rh) {
      reads.push([x, y, rw, rh]);
      const out = new Uint8ClampedArray(rw * rh * 4);
      for (let r = 0; r < rh; r += 1) out.set(full.subarray(((y + r) * w + x) * 4, ((y + r) * w + x + rw) * 4), r * rw * 4);
      return { data: out };
    }
  }) };
  const h2 = loadScopes({ document: { createElement: () => sampler } });
  return { api: h2.api, context: h2.context, reads, image: { naturalWidth: w, naturalHeight: h } };
}

function rowSample(full, w, h) {
  const r = rowReadbackHarness(full, w, h);
  return r.api.sampleImageRows(r.image, 'hq');
}

test('row-only readback reproduces every pixel the traces read, at a fraction of the bytes (P8)', () => {
  for (const [w, h] of [[23, 13], [1901, 191], [2800, 1800], [1200, 800], [97, 400], [5, 1]]) {
    const full = syntheticPixels(w, h);
    const r = rowReadbackHarness(full, w, h);
    const s = r.api.sampleImageRows(r.image, 'hq');
    const bytes = r.reads.reduce((n, [, , rw, rh]) => n + rw * rh * 4, 0);
    assert.equal(bytes, s.data.length);
    const used = new Set();
    const ws = Math.max(1, Math.floor(h / 90)), vs = Math.max(1, Math.floor(h / 80));
    for (let gy = -2; gy < Math.ceil(h / ws) + 2; gy += 1) used.add(Math.max(0, Math.min(h - 1, gy * ws)));
    for (let y = 0; y < h; y += vs) used.add(y);
    for (const y of used) {
      const slot = s.rowSlots ? s.rowSlots[y] : y;
      assert.ok(slot >= 0, `row ${y} must be read`);
      assert.ok(Buffer.from(s.data.subarray(slot * w * 4, (slot + 1) * w * 4)).equals(Buffer.from(full.subarray(y * w * 4, (y + 1) * w * 4))), `row ${y} bytes`);
    }
    if (w === 2800) {
      // Legacy read the whole 19.2 MiB sample; the traces need ~170 rows.
      assert.ok(full.length / bytes > 10, `expected >10x less readback, got ${(full.length / bytes).toFixed(1)}x`);
      console.log(`HQ 2800x1800 trace readback: ${(bytes / 1048576).toFixed(2)} MiB vs ${(full.length / 1048576).toFixed(2)} MiB`);
    }
  }
});

for (const scope of ['waveform', 'vectorscope']) {
  test(`${scope} CPU trace from row-only readback is identical to the full readback (P8)`, () => {
    for (const [w, h] of [[23, 13], [1901, 191], [2800, 1800], [1200, 800], [97, 400]]) {
      const full = syntheticPixels(w, h);
      const s = rowSample(full, w, h);
      const run = (pixels, rowSlots) => {
        const r = renderer(SCOPES, { record: true });
        const fn = scope === 'waveform' ? 'drawWaveformFromPixels' : 'drawVectorscopeFromPixels';
        if (scope === 'waveform') r.context.testScopes[fn](pixels, w, h, r.canvas, null, 1.35, 1, 32, false, rowSlots);
        else r.context.testScopes[fn](pixels, w, h, r.canvas, null, 1.35, 1, false, rowSlots);
        return crypto.createHash('sha256').update(JSON.stringify(r.commands)).digest('hex');
      };
      assert.equal(run(s.data, s.rowSlots), run(full, null), `${scope} ${w}x${h}`);
    }
  });
}

test('histogram uses the fast sample and traces use row-only samples in the scope switcher (P8)', () => {
  const calls = [];
  const sampler = { width: 1, height: 1, getContext: () => ({ drawImage() {},
    getImageData(x, y, w, h) { calls.push([sampler.width, sampler.height, y, h]); return { data: new Uint8ClampedArray(w * h * 4).fill(100) }; } }) };
  const timers = new Map(); let id = 0;
  const h = loadScopes({ document: { createElement: () => sampler },
    setTimeout: fn => { timers.set(++id, fn); return id; }, clearTimeout: k => timers.delete(k) });
  const buttons = ['histogram', 'waveform'].map(scope => ({ dataset: { scope }, classList: { toggle() {} },
    addEventListener(t, fn) { this.click = fn; } }));
  const preview = { isConnected: true, complete: true, naturalWidth: 4000, naturalHeight: 3000, dataset: {}, addEventListener() {} };
  const events = [];
  h.canvas.dispatchEvent = e => events.push(e.detail);
  h.scopes.setScopeType('histogram');
  const rerender = h.api.attachScopeSwitcher(preview, { querySelectorAll: () => buttons }, h.canvas, null, null, null, null, null, true);
  rerender(false);
  assert.deepEqual(calls, [[1131, 849, 0, 849]], 'histogram: one full read of the fast (1200 px class) sample');
  assert.equal(events.at(-1).quality, 'hq');
  calls.length = 0;
  buttons[1].click();
  // As before: once an image has rendered, a scope switch renders HQ directly (blended).
  assert.ok(calls.length > 1 && calls.every(c => c[0] === 2592), 'waveform: row reads of the HQ sample');
  assert.ok(calls.reduce((n, c) => n + c[3], 0) < 1944 / 4);
  assert.deepEqual({ ...events.at(-1) }, { scope: 'waveform', animate: true, quality: 'hq', unavailable: false });
  calls.length = 0;
  rerender(false);
  assert.equal(calls.length, 0, 'trace sample is reused for re-renders (sliders, fullscreen exit)');

  // A new image's first animated waveform frame uses fast rows, then HQ rows.
  const fresh = loadScopes({ document: { createElement: () => sampler },
    setTimeout: fn => { timers.set(++id, fn); return id; }, clearTimeout: k => timers.delete(k) });
  timers.clear(); calls.length = 0;
  fresh.scopes.setScopeType('waveform');
  fresh.canvas.width = 0; // nothing carried: no blend RAF for the refinement to wait on
  const r2 = fresh.api.attachScopeSwitcher(preview, { querySelectorAll: () => [] }, fresh.canvas, null, null, null, null, null, true);
  r2(true);
  assert.ok(calls.length > 1 && calls.every(c => c[0] === 1131), 'first frame: fast rows');
  calls.length = 0;
  [...timers.values()].forEach(fn => fn());
  assert.ok(calls.length > 1 && calls.every(c => c[0] === 2592), 'refinement: HQ rows');
  calls.length = 0;
  buttons[0].click();
  assert.equal(calls.length, 0, 'switching back to the histogram reuses its sample');
});

// Recording fake WebGL: captures the per-vertex attribute stream as drawn.
function recordingGl({ instanced }) {
  const buffers = []; let bound = null; const attribs = {}; const divisors = {}; const draws = [];
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, ARRAY_BUFFER: 3, DYNAMIC_DRAW: 4, STATIC_DRAW: 11, COLOR_BUFFER_BIT: 5, FLOAT: 6, TRIANGLES: 7,
    BLEND: 8, DITHER: 9, ONE: 1, ONE_MINUS_SRC_ALPHA: 10,
    isContextLost: () => false, createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true,
    createProgram: () => ({}), attachShader() {}, linkProgram() {}, getProgramParameter: () => true, deleteShader() {},
    createBuffer() { const b = { data: new Float32Array(0) }; buffers.push(b); return b; },
    bindBuffer(_, b) { bound = b; },
    bufferData(_, sizeOrData) { bound.data = typeof sizeOrData === 'number' ? new Float32Array(sizeOrData / 4) : new Float32Array(sizeOrData); },
    bufferSubData(_, offset, data) { bound.data.set(data, offset / 4); },
    getUniformLocation: (p, n) => n, uniform2f() {}, uniform1f() {},
    getAttribLocation: (p, n) => ['a_rgb', 'b_rgb', 'corner'].indexOf(n),
    enableVertexAttribArray() {},
    vertexAttribPointer(loc, size, type, norm, stride, offset) { attribs[loc] = { buffer: bound, size, stride: stride / 4, offset: offset / 4 }; },
    viewport() {}, clearColor() {}, clear() {}, useProgram() {}, disable() {}, enable() {}, blendFunc() {},
    drawArrays(mode, first, count) { draws.push(expand(count, 1)); },
    deleteBuffer() {}, deleteProgram() {},
    getExtension(name) {
      if (name === 'ANGLE_instanced_arrays' && instanced) return {
        vertexAttribDivisorANGLE(loc, d) { divisors[loc] = d; },
        drawArraysInstancedANGLE(mode, first, count, instances) { draws.push(expand(count, instances)); }
      };
      return null;
    }
  };
  function expand(count, instances) {
    const out = [];
    for (let i = 0; i < instances; i += 1) for (let v = 0; v < count; v += 1) {
      for (const loc of [0, 1, 2]) {
        const a = attribs[loc], index = divisors[loc] ? i : (instances > 1 || divisors[0] ? v : i * count + v);
        for (let k = 0; k < a.size; k += 1) out.push(a.buffer.data[index * a.stride + a.offset + k]);
      }
    }
    return out;
  }
  return { gl, draws };
}
function loadGpu(file, glFactory) {
  let rec;
  const context = vm.createContext({ Float32Array, Float64Array, Int32Array, Math, Number, Error,
    document: { createElement: () => ({ width: 0, height: 0, addEventListener() {}, getContext() { rec = glFactory(); return rec.gl; } }) } });
  vm.runInContext(fs.readFileSync(file, 'utf8'), context);
  return { gpu: context.ImageMetaScopeGpu, draws: () => rec.draws };
}

for (const kind of ['waveform', 'vectorscope']) {
  test(`GPU ${kind} vertex stream matches the legacy backend, instanced and fallback, full and row-only (P8)`, () => {
    for (const [w, h] of [[23, 13], [1901, 191], [2800, 1800], [5, 1]]) {
      const full = syntheticPixels(w, h);
      const rows = rowSample(full, w, h);
      const opts = kind === 'waveform'
        ? { width: 384, height: 135, plotLeft: 45, plotWidth: 338, traceBrightness: 1.35, renderScale: 1.5 }
        : { width: 320, height: 320, xMin: 12, xMax: 307, yMin: 12, yMax: 307, traceBrightness: 1.35, uiScale: 1 };
      const fn = kind === 'waveform' ? 'renderWaveformTrace' : 'renderVectorscopeTrace';
      const legacy = loadGpu(path.join(LEGACY, 'scope-gpu.js'), () => recordingGl({ instanced: false }));
      assert.ok(legacy.gpu[fn](full, w, h, opts));
      const reference = legacy.draws()[0];
      for (const instanced of [true, false]) {
        for (const [pixels, rowSlots] of [[full, null], [rows.data, rows.rowSlots]]) {
          const current = loadGpu(path.join(__dirname, '../modules/scope-gpu.js'), () => recordingGl({ instanced }));
          assert.ok(current.gpu[fn](pixels, w, h, rowSlots ? { ...opts, rowSlots } : opts));
          const stream = current.draws()[0];
          assert.equal(stream.length, reference.length, `${kind} ${w}x${h} instanced=${instanced} rows=${!!rowSlots}`);
          assert.ok(stream.every((v, i) => v === reference[i] || (Number.isNaN(v) && Number.isNaN(reference[i]))),
            `${kind} ${w}x${h} instanced=${instanced} rows=${!!rowSlots}: identical vertex stream`);
        }
      }
    }
  });
}

test('GPU upload per render is one compact segment record with instancing (P8)', () => {
  let uploaded = 0;
  const factory = () => { const r = recordingGl({ instanced: true }); const sub = r.gl.bufferSubData; r.gl.bufferSubData = (t, o, d) => { uploaded += d.byteLength; sub(t, o, d); }; return r; };
  const { gpu } = loadGpu(path.join(__dirname, '../modules/scope-gpu.js'), factory);
  const w = 2800, h = 1800, full = syntheticPixels(w, h), rows = rowSample(full, w, h);
  gpu.renderWaveformTrace(rows.data, w, h, { width: 384, height: 135, plotLeft: 45, plotWidth: 338, rowSlots: rows.rowSlots });
  const segments = Math.ceil(h / 20) * (Math.ceil(w / 3) - 1);
  assert.equal(uploaded, segments * 6 * 4, 'six floats per segment (legacy: 48)');
});

test('invalid rowSlots or a short compact buffer fall back to null, never a wrong trace (P8)', () => {
  const { gpu } = loadGpu(path.join(__dirname, '../modules/scope-gpu.js'), () => recordingGl({ instanced: true }));
  const w = 100, h = 200, full = syntheticPixels(w, h), rows = rowSample(full, w, h);
  const o = { width: 64, height: 64, plotLeft: 4, plotWidth: 58 };
  assert.equal(gpu.renderWaveformTrace(rows.data.subarray(0, w * 4), w, h, { ...o, rowSlots: rows.rowSlots }), null);
  assert.equal(gpu.renderWaveformTrace(rows.data, w, h, { ...o, rowSlots: new Int32Array(3) }), null);
  assert.equal(gpu.renderWaveformTrace(rows.data, w, h, o), null, 'compact data without rowSlots is too short');
});
