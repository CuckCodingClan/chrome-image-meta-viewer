// P5: colour stats move to the service worker. Parity with the old content-side
// formula, worker message behaviour, and the content-side fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { loadServiceWorker } from './sw-harness.mjs';

const require = createRequire(import.meta.url);
const ROOT = new URL('../', import.meta.url).pathname;

// The pre-P5 formula, taken verbatim from content.js at the round-4 base.
function legacyStats() {
  const src = execFileSync('git', ['show', '657defc:content.js'], { cwd: ROOT, encoding: 'utf8' });
  const hsv = src.slice(src.indexOf('function rgbToHsv'), src.indexOf('// Bound image decoding'));
  const start = src.indexOf('    let lumSum = 0;', src.indexOf('async function computeColorStatsFromSource'));
  const end = src.indexOf('  } catch {', start);
  const body = src.slice(start, end);
  const ctx = vm.createContext({ Math, EMPTY_COLOR_STATS: { brightness: -1, saturation: -1, hue: -1 } });
  vm.runInContext(`${hsv}\nfunction legacy(data) {\n${body}\n}`, ctx);
  return ctx.legacy;
}

function randomPixels(n, seed, alphaMode) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) >>> 0; return s >>> 24; };
  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rnd(); data[i + 1] = rnd(); data[i + 2] = rnd();
    data[i + 3] = alphaMode === 'mixed' ? (rnd() < 40 ? 0 : rnd()) : 255;
  }
  return data;
}

test('P5 shared colour stats equal the old content-side formula on the same pixels', () => {
  require('../modules/color-stats.js');
  const lib = globalThis.ImageMetaColorStats;
  const legacy = legacyStats();
  const cases = [
    randomPixels(96 * 64, 1, 'opaque'),
    randomPixels(96 * 64, 2, 'mixed'),
    new Uint8ClampedArray([128, 128, 128, 255, 0, 0, 0, 255]), // greys only: hue -1
    new Uint8ClampedArray([255, 0, 0, 0]) // fully transparent: empty
  ];
  for (const data of cases) {
    const a = lib.computeFromPixels(data);
    const b = legacy(data);
    for (const k of ['brightness', 'saturation', 'hue']) assert.ok(Math.abs(a[k] - b[k]) < 1e-9, `${k}: ${a[k]} vs ${b[k]}`);
  }
  assert.deepEqual(lib.sampleSize(3000, 2000), { width: 96, height: 64 });
  assert.deepEqual(lib.sampleSize(40, 30), { width: 40, height: 30 });
  assert.equal(lib.sampleSize(0, 10), null);
});

function fakeDecoder(log) {
  return {
    createImageBitmap: async (blob, options) => {
      log.push({ type: blob.type, size: blob.size, options });
      const width = options?.resizeWidth || 96;
      const height = options?.resizeHeight || Math.round(width * 2 / 3);
      return { width, height, close() { log.push('closed'); } };
    },
    OffscreenCanvas: class {
      constructor(w, h) { this.w = w; this.h = h; }
      getContext() {
        const { w, h } = this;
        return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(w * h * 4).fill(200).map((v, i) => (i % 4 === 0 ? 255 : v)) }) };
      }
    },
    Blob
  };
}

const PNG_3000x2000 = (() => {
  const b = new Uint8Array(64);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, 3000); new DataView(b.buffer).setUint32(20, 2000);
  b[24] = 8; b[25] = 6;
  return b;
})();

async function ask(listener, msg) {
  return new Promise((resolve) => listener(msg, { tab: { id: 1 }, documentId: 'd' }, resolve));
}

test('P5 GET_IMAGE_COLOR_STATS decodes a small bitmap in the worker and returns only numbers', async () => {
  const log = [];
  const fetches = [];
  const { listener, ctx } = await loadServiceWorker({
    fetch: async (url) => { fetches.push(url); return new Response(PNG_3000x2000, { headers: { 'content-type': 'image/png' } }); },
    globals: fakeDecoder(log)
  });
  const reply = await ask(listener, { type: 'GET_IMAGE_COLOR_STATS', url: 'https://x.test/a.png' });
  assert.equal(reply.error, undefined, String(reply.error));
  assert.equal(log[0].options.resizeWidth, 96);
  assert.equal(log[0].options.resizeQuality, 'low');
  assert.ok(log.includes('closed'));
  // Pixels (255,200,200): luma and HSV of that colour.
  const lum = (0.2126 * 255 + 0.7152 * 200 + 0.0722 * 200) / 255 * 100;
  assert.ok(Math.abs(reply.brightness - lum) < 1e-9);
  assert.ok(Math.abs(reply.saturation - (55 / 255) * 100) < 1e-9);
  assert.ok(Math.abs(reply.hue - 0) < 1e-9 || Math.abs(reply.hue - 360) < 1e-9);
  assert.equal(reply.imageDataUrl, undefined);
  // Never fills the metadata cache.
  assert.equal(vm.runInContext('metadataCache.size', ctx), 0);
  assert.equal(fetches.length, 1);
});

test('P5 colour stats reuse bytes of a cached detail request instead of refetching', async () => {
  let fetches = 0;
  const { listener } = await loadServiceWorker({
    fetch: async () => { fetches++; return new Response(PNG_3000x2000, { headers: { 'content-type': 'image/png' } }); },
    globals: fakeDecoder([])
  });
  await ask(listener, { type: 'GET_IMAGE_METADATA', url: 'https://x.test/a.png' });
  const reply = await ask(listener, { type: 'GET_IMAGE_COLOR_STATS', url: 'https://x.test/a.png' });
  assert.ok(Number.isFinite(reply.brightness));
  assert.equal(fetches, 1);
});

test('P5 worker refuses SVG, blob: and failed fetches so the page falls back', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>';
  const { listener } = await loadServiceWorker({
    fetch: async (url) => url.endsWith('404')
      ? new Response('no', { status: 404 })
      : new Response(svg, { headers: { 'content-type': 'image/svg+xml' } }),
    globals: fakeDecoder([])
  });
  for (const url of ['https://x.test/a.svg', 'blob:https://x.test/1234', 'https://x.test/404']) {
    const reply = await ask(listener, { type: 'GET_IMAGE_COLOR_STATS', url });
    assert.ok(reply.error, url);
  }
});
