// Content-side colour/analysis tests (sw-color round 4).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadContent, tick } = require('./content-harness.cjs');

test('P5 list colour stats come from the worker message and never enter the detail cache', async () => {
  const sent = [];
  const { run } = loadContent({
    sendMessage: async (msg) => { sent.push(msg); return { brightness: 40, saturation: 20, hue: 100, sampleWidth: 96 }; }
  });
  const stats = await run(`getColorStatsForImage('https://example.test/a.jpg')`);
  assert.deepEqual({ ...stats }, { brightness: 40, saturation: 20, hue: 100 });
  assert.deepEqual(sent.map((m) => m.type), ['GET_IMAGE_COLOR_STATS']);
  assert.equal(run('detailMetadataCache.size'), 0);
  await run(`getColorStatsForImage('https://example.test/a.jpg')`);
  assert.equal(sent.length, 1, 'cached per image');
});

test('P5 worker error falls back to the data-URL path, still outside the detail cache', async () => {
  const sent = [];
  const { run } = loadContent({
    sendMessage: async (msg) => {
      sent.push(msg);
      if (msg.type === 'GET_IMAGE_COLOR_STATS') return { error: 'SVG is decoded page-side.' };
      return { fetchInfo: { ok: true }, imageDataUrl: 'data:image/svg+xml;base64,AAAA' };
    }
  });
  run(`var decoded = []; computeColorStatsFromSource = async (src) => { decoded.push(src); return { brightness: 1, saturation: 2, hue: -1 }; }`);
  const stats = await run(`getColorStatsForImage('https://example.test/a.svg')`);
  assert.equal(stats.brightness, 1);
  assert.deepEqual(sent.map((m) => m.type), ['GET_IMAGE_COLOR_STATS', 'GET_IMAGE_METADATA']);
  assert.equal(sent[1].includeDataUrl, true);
  assert.deepEqual([...run('decoded')], ['data:image/svg+xml;base64,AAAA']);
  assert.equal(run('detailMetadataCache.size'), 0);
});

test('P5 blob: and data: images are decoded page-side without any worker message', async () => {
  const sent = [];
  const { run } = loadContent({ sendMessage: async (msg) => { sent.push(msg); return {}; } });
  run(`var decoded = []; computeColorStatsFromSource = async (src) => { decoded.push(src); return { brightness: 5, saturation: 0, hue: -1 }; }`);
  await run(`getColorStatsForImage('blob:https://example.test/1')`);
  await run(`getColorStatsForImage('data:image/png;base64,AAAA')`);
  await tick();
  assert.equal(sent.length, 0);
  assert.equal(run('decoded.length'), 2);
});

test('a type first seen after the initial render (blob: PNG) is not left filtered out', () => {
  const { run } = loadContent();
  run(`resetAllTypeFilters(); refreshFilterButtons(new Map([['jpeg', 3]]));`);
  assert.equal(run(`listTypeFilters.has('png')`), false);
  run(`refreshFilterButtons(new Map([['jpeg', 3], ['png', 1]]));`);
  assert.equal(run(`listTypeFilters.has('png')`), true);
  // A type the user switched off stays off when it is present.
  run(`listTypeFilters.delete('png'); typeFiltersPrunedAsUnavailable.clear(); refreshFilterButtons(new Map([['jpeg', 3], ['png', 1]]));`);
  assert.equal(run(`listTypeFilters.has('png')`), false);
});
