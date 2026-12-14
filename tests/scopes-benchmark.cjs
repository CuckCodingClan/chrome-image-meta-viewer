'use strict';
// CPU benchmark of the actual shipped render functions, excluding Canvas2D
// rasterization/image decode/readback. GPU timings require the browser suite.
// node tests/scopes-benchmark.cjs [--baseline=/path/to/scopes-before.js]
const fs = require('node:fs');
const { performance } = require('node:perf_hooks');
const path = require('node:path');

function syntheticPixels(width, height) {
  const data = new Uint8ClampedArray(width * height * 4);
  let state = 0x12345678;
  for (let i = 0; i < data.length; i += 4) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    data[i] = state & 255; data[i + 1] = (state >>> 8) & 255;
    data[i + 2] = (state >>> 16) & 255; data[i + 3] = 255;
  }
  return data;
}

function renderer(source, { record = false, gpu = undefined, fullscreen = false } = {}) {
  const commands = [];
  let imageDataAllocations = 0;
  const noop = () => {};
  const ctx = {
    createImageData(w, h) { imageDataAllocations++; return { data: new Uint8ClampedArray(w * h * 4) }; },
    fillRect: noop, clearRect: noop, beginPath: noop, closePath: noop, fill: noop,
    save: noop, restore: noop, drawImage: (...args) => { if (record) commands.push(['drawImage', ...args]); },
    moveTo: noop, lineTo: noop, quadraticCurveTo: noop, arc: noop,
    strokeRect: noop, fillText: noop, stroke: noop
  };
  if (record) {
    for (const name of ['moveTo', 'lineTo', 'arc', 'strokeRect', 'fillText', 'quadraticCurveTo']) {
      ctx[name] = (...args) => commands.push([name, ...args]);
    }
    ctx.stroke = () => commands.push(['stroke', ctx.strokeStyle, ctx.lineWidth, ctx.lineCap, ctx.globalAlpha]);
  }
  const canvas = { width: 1, height: 1, clientWidth: 320, clientHeight: 200,
    isConnected: true, dataset: fullscreen ? { imvFullscreen: '1', imvFullscreenScale: '1.8' } : {},
    getContext: () => ctx };
  const context = { Math, Float32Array, Float64Array, Uint8ClampedArray, performance,
    requestAnimationFrame: () => 1, cancelAnimationFrame: noop, window: {},
    ImageMetaScopeGpu: gpu,
    document: { documentElement: null, createElement: () => ({ width: 1, height: 1, getContext: () => ({ drawImage: noop }) }) }
  };
  // Compile in this realm: vm context global lookups impose a large artificial
  // cost on tight pixel loops, unrelated to their execution in Chromium.
  const instrumented = source.replace('global.ImageMetaScopes = {',
    'global.testScopes = { drawWaveformFromPixels, drawVectorscopeFromPixels, drawHistogramFromPixels }; global.ImageMetaScopes = {');
  new Function('globalThis', 'document', 'window', 'requestAnimationFrame', 'cancelAnimationFrame', instrumented)(
    context, context.document, context.window, context.requestAnimationFrame, context.cancelAnimationFrame);
  return { canvas, commands, ctx, context, get imageDataAllocations() { return imageDataAllocations; },
    run(scope, pixels, w, h) {
      if (scope === 'histogram') context.testScopes.drawHistogramFromPixels(pixels, canvas, null);
      else context.testScopes[scope === 'waveform' ? 'drawWaveformFromPixels' : 'drawVectorscopeFromPixels'](pixels, w, h, canvas, null, 1.35, 1);
    } };
}
function median(values) { return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]; }
if (require.main === module) {
  const current = fs.readFileSync(path.join(__dirname, '../modules/scopes.js'), 'utf8');
  const baselineArg = process.argv.find(arg => arg.startsWith('--baseline='));
  const sources = baselineArg ? { before: fs.readFileSync(baselineArg.slice(11), 'utf8'), after: current } : { current };
  const w = 3840, h = 2561, pixels = syntheticPixels(w, h);
  const results = {};
  for (const scope of ['histogram', 'waveform', 'vectorscope']) {
    results[scope] = {};
    for (const [label, source] of Object.entries(sources)) {
      const r = renderer(source);
      for (let i = 0; i < 3; i++) r.run(scope, pixels, w, h);
      const samples = [];
      for (let i = 0; i < 9; i++) {
        const start = performance.now(); r.run(scope, pixels, w, h); samples.push(performance.now() - start);
      }
      results[scope][label] = { medianMs: Number(median(samples).toFixed(3)), samplesMs: samples.map(n => Number(n.toFixed(3))) };
    }
    if (baselineArg) results[scope].speedup = Number((results[scope].before.medianMs / results[scope].after.medianMs).toFixed(2));
  }
  console.log(JSON.stringify({ dimensions: [w, h], warmup: 3, iterations: 9, backend: 'Canvas2D CPU command submission (no rasterization)', results }, null, 2));
}
module.exports = { renderer, syntheticPixels };
