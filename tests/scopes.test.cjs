const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { renderer, syntheticPixels } = require('./scopes-benchmark.cjs');

// Captured from the pre-optimization renderer (9c2a250): every line endpoint,
// RGB/alpha stroke style, width, cap, guide and label, in original draw order.
// Irregular dimensions exercise floor-based sampling and all clamped halo taps.
const traceFixtures = [
  ['waveform', 23, 13, 902, '36dc15ab7b598efc92e3887be4c17da13879886d97ef62d9f69fb2f1ef47a40e'],
  ['vectorscope', 23, 13, 877, '20ae5a1a40c3b1ebe76014463bd394f588835901ce623b3ec03bada5c173090a'],
  ['waveform', 1901, 191, 273644, 'f30a96389c1bdbd5dac85539bc96965b159708e10ae6493d13b065e95a6fda6a'],
  ['vectorscope', 1901, 191, 78067, '5a74065d44c6c206837ed80cbea76963e921194842ea0f4863a0a8bb7cc2256c']
];
for (const [scope, w, h, count, digest] of traceFixtures) {
  test(`${scope} preserves exact legacy trace math and density at ${w}x${h}`, () => {
    const source = fs.readFileSync(require.resolve('../modules/scopes.js'), 'utf8');
    const r = renderer(source, { record: true });
    r.run(scope, syntheticPixels(w, h), w, h);
    assert.equal(r.commands.length, count);
    assert.equal(crypto.createHash('sha256').update(JSON.stringify(r.commands)).digest('hex'), digest);
    assert.equal(r.imageDataAllocations, 0, 'line-only scopes must not allocate an unused density bitmap');
  });
}

test('vectorscope GPU receives full sample and precise geometry; guides remain on CPU', () => {
  const source = fs.readFileSync(require.resolve('../modules/scopes.js'), 'utf8');
  const pixels = syntheticPixels(23, 13), gpuCanvas = { gpu: true };
  let args;
  const r = renderer(source, { record: true, gpu: { renderVectorscopeTrace(...values) { args = values; return gpuCanvas; } } });
  r.run('vectorscope', pixels, 23, 13);
  assert.equal(args[0], pixels);
  assert.deepEqual(args.slice(1, 3), [23, 13]);
  assert.deepEqual(args[3], { width: 320, height: 320, xMin: 12, xMax: 307, yMin: 12, yMax: 307, traceBrightness: 1.35, uiScale: 1 });
  assert.equal(r.commands[0][0], 'drawImage');
  assert.equal(r.commands[0][1], gpuCanvas);
  assert.equal(r.commands.filter(c => c[0] === 'strokeRect').length, 6);
  assert.equal(r.commands.filter(c => c[0] === 'stroke').length, 2, 'only guide circle and crosshair; no duplicate CPU trace');
});

test('vectorscope missing, null and throwing GPU backends retain identical CPU fallback', () => {
  const source = fs.readFileSync(require.resolve('../modules/scopes.js'), 'utf8');
  const pixels = syntheticPixels(23, 13);
  const reference = renderer(source, { record: true });
  reference.run('vectorscope', pixels, 23, 13);
  for (const gpu of [{}, { renderVectorscopeTrace: () => null }, { renderVectorscopeTrace() { throw new Error('context lost'); } }]) {
    const r = renderer(source, { record: true, gpu });
    r.run('vectorscope', pixels, 23, 13);
    assert.deepEqual(r.commands, reference.commands);
  }
});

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
  const paths = [], puts = [], draws = [], offscreens = [];
  const ctx = new Proxy({
    createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: image => puts.push([...image.data]),
    getImageData: (x, y, width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
    globalAlpha: 1, globalCompositeOperation: 'source-over',
    save() { this.saved = [this.globalAlpha, this.globalCompositeOperation]; },
    restore() { [this.globalAlpha, this.globalCompositeOperation] = this.saved; },
    drawImage(source, ...args) { draws.push({ source, args, alpha: this.globalAlpha, operation: this.globalCompositeOperation }); },
    moveTo: (x, y) => paths.push([x, y])
  }, { get: (obj, key) => key in obj ? obj[key] : () => {} });
  const canvas = { width: 1, height: 1, clientWidth: 256, clientHeight: 90, isConnected: true,
    getContext: () => ctx, dataset: {}, style: {}, classList: { add() {}, remove() {} }, dispatchEvent() {} };
  context.document.createElement = () => {
    const frame = { width: 1, height: 1, copies: [] };
    frame.getContext = () => ({
      drawImage: (source, ...args) => frame.copies.push({ source, args, width: source.width, height: source.height }),
      getImageData: () => ({ data: new Uint8ClampedArray([255, 0, 0, 255]) })
    });
    offscreens.push(frame);
    return frame;
  };
  return { api: context.testScopes, document: context.document, raf, timers, canvas, ctx, paths, puts, draws, offscreens,
    frame(t) { now = t; const pending = [...raf.values()]; raf.clear(); pending.forEach(fn => fn(t)); },
    time(t) { now = t; for (const [key, value] of [...timers]) if (value.at <= t) { timers.delete(key); value.fn(); } }
  };
}
const image = value => ({ width: 1, height: 1, value });

test('Canvas2D blend owns one RAF, preserves cubic easing and exact destination at 400ms', () => {
  const h = harness(), from = image(0), to = image(100);
  h.ctx.globalAlpha = 0.7;
  h.api.animateScopeImageBlend(h.canvas, h.ctx, from, to);
  assert.equal(h.raf.size, 1);
  assert.equal(h.draws.at(-1).source, from);
  assert.equal(h.draws.at(-1).operation, 'copy');
  assert.equal(h.draws.at(-1).alpha, 1);
  h.frame(100);
  assert.equal(h.draws.at(-1).source, to);
  assert.equal(h.draws.at(-1).operation, 'source-over');
  assert.equal(h.draws.at(-1).alpha, 0.0625);
  h.frame(200);
  assert.equal(h.draws.at(-1).alpha, 0.5);
  assert.equal(h.raf.size, 1);
  h.frame(400);
  assert.equal(h.draws.at(-1).source, to);
  assert.equal(h.draws.at(-1).operation, 'copy');
  assert.equal(h.draws.at(-1).alpha, 1);
  assert.equal(h.ctx.globalAlpha, 0.7);
  assert.equal(h.ctx.globalCompositeOperation, 'source-over');
  assert.equal(h.puts.length, 0, 'no per-frame ImageData writes');
  assert.equal(h.raf.size, 0);
});

test('canceled queued callback cannot revive or overwrite a replacement', () => {
  const h = harness();
  h.api.animateScopeImageBlend(h.canvas, h.ctx, image(0), image(100));
  const stale = [...h.raf.values()][0];
  h.api.animateScopeImageBlend(h.canvas, h.ctx, image(30), image(200));
  const count = h.draws.length;
  stale(200);
  assert.equal(h.draws.length, count);
  assert.equal(h.raf.size, 1);
});

test('disconnected and resized blend canvases stop without drawing', () => {
  for (const mutate of [c => { c.isConnected = false; }, c => { c.width = 2; }]) {
    const h = harness();
    h.api.animateScopeImageBlend(h.canvas, h.ctx, image(0), image(100));
    mutate(h.canvas);
    h.frame(200);
    assert.equal(h.draws.length, 1);
    assert.equal(h.raf.size, 0);
  }
});

for (const scope of ['waveform', 'vectorscope']) {
  test(`${scope} snapshots visible frame before resize and scales it throughout blend`, () => {
    const h = harness();
    const sample = { data: new Uint8ClampedArray([255, 0, 0, 255]), sampleW: 1, sampleH: 1 };
    h.api.renderScope(scope, sample, h.canvas, null, false);
    const oldWidth = h.canvas.width, oldHeight = h.canvas.height;
    h.canvas.clientWidth = 400; h.canvas.clientHeight = 220;
    h.draws.length = 0;
    h.api.renderScope(scope, sample, h.canvas, null, true);
    const source = h.draws.at(-1).source;
    assert.equal(source.width, oldWidth);
    assert.equal(source.height, oldHeight);
    assert.equal(source.copies[0].width, oldWidth, 'copied before backing store resize');
    assert.deepEqual(h.draws.at(-1).args, [0, 0, h.canvas.width, h.canvas.height]);
    assert.notEqual(h.canvas.width, oldWidth);
    const count = h.offscreens.length;
    h.frame(200);
    const visible = h.draws.at(-1);
    assert.equal(visible.alpha, 0.5);
    assert.equal(h.offscreens.length, count, 'no new source/target canvas per RAF');
    // Interrupt from the currently rendered canvas, not the cached destination.
    h.api.renderScope(scope, sample, h.canvas, null, true);
    assert.equal(h.draws.at(-1).source.copies[0].source, h.canvas);
    assert.equal(h.raf.size, 1);
    h.frame(600);
    assert.equal(h.raf.size, 0);
    assert.equal(h.draws.at(-1).source.width, h.canvas.width);
    assert.equal(h.draws.at(-1).operation, 'copy');
  });
}

for (const scope of ['waveform', 'vectorscope']) {
  test(`${scope} HQ waits for final RAF then blends refinement instead of snapping`, () => {
    const h = harness(), events = [];
    let click;
    const button = { dataset: { scope }, classList: { toggle() {} }, addEventListener(type, fn) { click = fn; } };
    const preview = { isConnected: true, complete: true, naturalWidth: 1, naturalHeight: 1, addEventListener() {} };
    h.canvas.dispatchEvent = event => events.push(event.detail);
    h.api.attachScopeSwitcher(preview, { querySelectorAll: () => [button] }, h.canvas, null, null, null, null, null, true);
    click();
    assert.equal(events[0].quality, 'fast');
    assert.equal(h.raf.size, 1);
    h.time(400);
    assert.equal(events.length, 1, 'HQ must not preempt final fast RAF');
    h.frame(400);
    h.time(416);
    assert.equal(events.length, 2);
    assert.equal(events[1].quality, 'hq');
    assert.equal(events[1].animate, true);
    assert.equal(h.draws.at(-1).operation, 'copy');
    assert.equal(h.raf.size, 1, 'HQ owns its own blend');
    h.frame(616);
    assert.equal(h.draws.at(-1).alpha, 0.5);
    h.frame(816);
    assert.equal(h.draws.at(-1).alpha, 1);
    assert.equal(h.draws.at(-1).operation, 'copy');
    assert.equal(h.raf.size, 0);
    assert.equal(h.timers.size, 0, 'refinement must not reschedule itself');
  });
}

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

for(const scope of ['waveform','vectorscope']){
 test(`${scope} caches rendered traces for warm navigation and invalidates size/privacy changes`,()=>{
  const source=fs.readFileSync(require.resolve('../modules/scopes.js'),'utf8');
  const r=renderer(source,{record:true}),pixels=syntheticPixels(23,13);
  r.canvas.dataset.imvSourceKey='https://example.test/image.jpg';
  r.run(scope,pixels,23,13);assert.ok(r.commands.some(c=>c[0]==='stroke'));
  r.commands.length=0;r.run(scope,pixels,23,13);
  assert.equal(r.commands.filter(c=>c[0]==='stroke').length,0,'Cached bitmap must avoid rebuilding trace/guide strokes');
  assert.ok(r.commands.some(c=>c[0]==='drawImage'));
  r.canvas.clientWidth=450;r.canvas.clientHeight=280;r.commands.length=0;r.run(scope,pixels,23,13);
  assert.ok(r.commands.some(c=>c[0]==='stroke'),'Changed dimensions need a fresh frame');
  r.canvas.dataset.imvNoCache='1';r.commands.length=0;r.run(scope,pixels,23,13);
  assert.ok(r.commands.some(c=>c[0]==='stroke'),'no-store frames must not be reused');
 });
}
