const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function harness() {
  let now = 0, id = 0;
  const raf = new Map(), timers = new Map();
  const context = {
    performance: { now: () => now },
    requestAnimationFrame: fn => { raf.set(++id, fn); return id; },
    cancelAnimationFrame: key => raf.delete(key),
    setTimeout: (fn, delay) => { timers.set(++id, { fn, at: now + delay }); return id; },
    clearTimeout: key => timers.delete(key),
    document: { documentElement: null }, window: {},
    CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts.detail; } }
  };
  vm.createContext(context);
  const source = fs.readFileSync(require.resolve('../modules/scopes.js'), 'utf8');
  vm.runInContext(source.replace('global.ImageMetaScopes = {',
    'global.testScopes = { animateScopeImageBlend, drawHistogramFromPixels, attachScopeSwitcher, renderScope }; global.ImageMetaScopes = {'), context);
  const paths = [], puts = [];
  const ctx = new Proxy({
    createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: image => puts.push([...image.data]),
    moveTo: (x, y) => paths.push([x, y])
  }, { get: (obj, key) => key in obj ? obj[key] : () => {} });
  const canvas = { width: 1, height: 1, clientWidth: 256, clientHeight: 90, isConnected: true,
    getContext: () => ctx, dataset: {}, style: {}, classList: { add() {}, remove() {} }, dispatchEvent() {} };
  return { api: context.testScopes, document: context.document, raf, timers, canvas, ctx, paths, puts,
    frame(t) { now = t; const pending = [...raf.values()]; raf.clear(); pending.forEach(fn => fn(t)); },
    time(t) { now = t; for (const [key, value] of [...timers]) if (value.at <= t) { timers.delete(key); value.fn(); } }
  };
}
const image = value => ({ width: 1, height: 1, data: new Uint8ClampedArray(4).fill(value) });

test('image interpolation owns exactly one RAF and finishes at 400ms', () => {
  const h = harness();
  h.api.animateScopeImageBlend(h.canvas, h.ctx, image(0), image(100));
  assert.equal(h.raf.size, 1);
  assert.equal(h.puts.at(-1)[0], 0);
  h.frame(200);
  assert.equal(h.puts.at(-1)[0], 50);
  assert.equal(h.raf.size, 1);
  h.frame(400);
  assert.equal(h.puts.at(-1)[0], 100);
  assert.equal(h.raf.size, 0);
});

test('canceled queued callback cannot revive or overwrite a replacement', () => {
  const h = harness();
  h.api.animateScopeImageBlend(h.canvas, h.ctx, image(0), image(100));
  const stale = [...h.raf.values()][0];
  h.api.animateScopeImageBlend(h.canvas, h.ctx, image(30), image(200));
  const count = h.puts.length;
  stale(200);
  assert.equal(h.puts.length, count);
  assert.equal(h.raf.size, 1);
});

test('disconnected and resized blend canvases stop without drawing', () => {
  for (const mutate of [c => { c.isConnected = false; }, c => { c.width = 2; }]) {
    const h = harness();
    h.api.animateScopeImageBlend(h.canvas, h.ctx, image(0), image(100));
    mutate(h.canvas);
    h.frame(200);
    assert.equal(h.puts.length, 1);
    assert.equal(h.raf.size, 0);
  }
});

test('histogram morphs actual spline geometry and resumes from visible shape', () => {
  const h = harness();
  const black = new Uint8ClampedArray([0, 0, 0, 255]);
  const white = new Uint8ClampedArray([255, 255, 255, 255]);
  h.api.drawHistogramFromPixels(black, h.canvas, null);
  h.paths.length = 0;
  h.api.drawHistogramFromPixels(white, h.canvas, null, true);
  const initial = h.paths.slice(); h.paths.length = 0;
  assert.equal(h.raf.size, 1);
  h.frame(200);
  const middle = h.paths.slice(); h.paths.length = 0;
  assert.notDeepEqual(middle, initial);
  h.api.drawHistogramFromPixels(black, h.canvas, null, true);
  assert.deepEqual(h.paths, middle);
  assert.equal(h.raf.size, 1);
  h.frame(600);
  assert.equal(h.raf.size, 0);
});

test('HQ refinement waits for final morph RAF even when timer runs first', () => {
  const h = harness();
  const black = new Uint8ClampedArray([0, 0, 0, 255]);
  h.api.drawHistogramFromPixels(black, h.canvas, null);
  // Sampling uses a deterministic single pixel fake canvas.
  const sampling = { width: 1, height: 1, getContext: () => ({
    drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) })
  }) };
  h.document.createElement = () => sampling;
  const events = [];
  h.canvas.dispatchEvent = event => events.push(event.detail);
  const preview = { isConnected: true, complete: true, naturalWidth: 1, naturalHeight: 1, addEventListener() {} };
  h.api.attachScopeSwitcher(preview, { querySelectorAll: () => [] }, h.canvas, null);
  assert.equal(events.length, 1);
  h.time(180);
  assert.equal(events.length, 1);
  h.time(400);
  assert.equal(events.length, 1);
  h.frame(400);
  h.time(416);
  assert.equal(events.length, 2);
  assert.equal(events[1].quality, 'hq');
});


test('histogram callbacks stop on disconnect and cannot overwrite a switched scope', () => {
  for (const disconnect of [true, false]) {
    const h = harness();
    const black = new Uint8ClampedArray([0, 0, 0, 255]);
    h.api.drawHistogramFromPixels(black, h.canvas, null);
    h.api.drawHistogramFromPixels(new Uint8ClampedArray([255, 255, 255, 255]), h.canvas, null, true);
    const stale = [...h.raf.values()][0];
    if (disconnect) h.canvas.isConnected = false;
    else h.api.renderScope('histogram', { data: black }, h.canvas, null, false);
    h.paths.length = 0;
    stale(200);
    assert.equal(h.paths.length, 0);
    // A real RAF scheduler removes the executing callback before invoking it.
    h.frame(300);
    assert.equal(h.raf.size, 0);
  }
});
