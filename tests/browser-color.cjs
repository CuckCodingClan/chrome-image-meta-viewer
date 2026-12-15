// Browser check : colour sort via the service worker,
// blob: images, and the analysis card. Measures base vs branch on 50 generated
// 3000x2000 JPEGs: time from choosing "Avg Brightness" until the list order is
// stable, and the bytes moved over extension IPC by the content script.
// Usage: node tests/browser-color.cjs [baselineExtensionDir]
const { createRequire } = require('node:module');
const { chromium } = createRequire(process.env.PLAYWRIGHT_PACKAGE || require('node:path').join(process.cwd(),'package.json'))('playwright');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const assert = require('node:assert/strict');

const COUNT = 50;
const EXT_NAME = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'manifest.json'), 'utf8')).name;

async function makeFixtures(root) {
  const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'imv-color-gen-'));
  const context = await chromium.launchPersistentContext(profile, { headless: true, channel: 'chromium' });
  try {
    const page = await context.newPage();
    const jpegs = await page.evaluate((count) => {
      const noise = document.createElement('canvas'); noise.width = 3000; noise.height = 2000;
      const nx = noise.getContext('2d'); const id = nx.createImageData(3000, 2000);
      let s = 9; for (let i = 0; i < id.data.length; i += 4) { s = (s * 1103515245 + 12345) >>> 0; const v = s >>> 24; id.data.set([v, v, v, 255], i); }
      nx.putImageData(id, 0, 0);
      const out = [];
      for (let i = 0; i < count; i++) {
        const c = document.createElement('canvas'); c.width = 3000; c.height = 2000; const x = c.getContext('2d');
        x.fillStyle = `hsl(${(i * 137) % 360} ${30 + (i * 13) % 60}% ${15 + (i * 29) % 70}%)`; x.fillRect(0, 0, 3000, 2000);
        x.globalAlpha = 0.18; x.drawImage(noise, 0, 0); x.globalAlpha = 1;
        out.push(c.toDataURL('image/jpeg', 0.9).split(',')[1]);
      }
      return out;
    }, COUNT);
    return jpegs.map((b) => Buffer.from(b, 'base64'));
  } finally { await context.close(); fs.rmSync(profile, { recursive: true, force: true }); }
}

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="#3366cc"/><circle cx="150" cy="100" r="60" fill="#ffcc00"/></svg>';

async function runOnce(root, label, jpegs) {
  const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'imv-color-'));
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const m = req.url.match(/^\/img(\d+)\.jpg$/);
    if (m) { res.setHeader('Content-Type', 'image/jpeg'); res.end(jpegs[Number(m[1])]); return; }
    if (req.url === '/shape.svg') { res.setHeader('Content-Type', 'image/svg+xml'); res.end(svg); return; }
    res.setHeader('Content-Type', 'text/html');
    res.end(`<html><body>${jpegs.map((_, i) => `<img width="60" height="40" src="/img${i}.jpg">`).join('')}<img width="60" src="/shape.svg">
<script>const c=document.createElement('canvas');c.width=640;c.height=480;const x=c.getContext('2d');x.fillStyle='#c03030';x.fillRect(0,0,640,480);
c.toBlob(b=>{const i=document.createElement('img');i.id='blobimg';i.width=60;i.src=URL.createObjectURL(b);document.body.appendChild(i)},'image/png');</script></body></html>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, { headless: true, channel: 'chromium',
      args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`] });
    const page = await context.newPage(); const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    const cdp = await context.newCDPSession(page); const contexts = [];
    cdp.on('Runtime.executionContextCreated', (e) => contexts.push(e.context));
    await cdp.send('Runtime.enable');
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await page.goto(base + '/');
    await page.waitForFunction(() => document.getElementById('blobimg')?.complete);
    const inContent = async (expression) => {
      const ctx = contexts.filter((c) => c.name === EXT_NAME && c.auxData?.frameId).pop();
      if (!ctx) throw new Error('content-script world not found');
      const r = await cdp.send('Runtime.evaluate', { contextId: ctx.id, expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
      return r.result.value;
    };
    const open = () => worker.evaluate(async () => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url?.startsWith('http://127.0.0.1:'));
      return chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_IMAGE_META_OVERLAY' });
    });
    await open();
    await page.locator('#imv-overlay-root .imv-item').first().waitFor();
    // Count IPC bytes from here on (content script -> worker requests and replies).
    await inContent(`(() => { const orig = chrome.runtime.sendMessage.bind(chrome.runtime); globalThis.__ipc = { bytes: 0, byType: {} };
      chrome.runtime.sendMessage = async (msg) => { const reply = await orig(msg); const n = JSON.stringify(msg).length + JSON.stringify(reply ?? null).length;
        __ipc.bytes += n; const t = __ipc.byType[msg.type] ||= { calls: 0, bytes: 0 }; t.calls++; t.bytes += n; return reply; }; return true; })()`);
    await page.waitForTimeout(4000); // list hydration settles
    await inContent(`(() => { __ipc.bytes = 0; __ipc.byType = {}; return true; })()`);

    const order = () => page.evaluate(() => [...document.getElementById('imv-overlay-host').shadowRoot.querySelectorAll('.imv-item')].map((r) => r.dataset.srcAbs.split('/').pop()).join(','));
    const start = Date.now();
    await page.locator('.imv-list-sort-select').selectOption('brightness');
    let last = await order(), lastChange = Date.now();
    while (Date.now() - lastChange < 4000 && Date.now() - start < 240000) {
      await page.waitForTimeout(100);
      const now = await order();
      if (now !== last) { last = now; lastChange = Date.now(); }
    }
    const stableMs = lastChange - start;
    const ipc = await inContent('JSON.parse(JSON.stringify(__ipc))');
    const result = { label, stableMs, ipcBytes: ipc.bytes, ipcByType: ipc.byType, order: last.split(',') };

    if (label === 'branch') {
      // Parity in the real browser: worker stats vs page-side decode of the same file.
      result.parity = await inContent(`(async () => { const out = []; for (const i of [0, 7, 21, 33, 49]) {
        const url = '${base}/img' + i + '.jpg'; const sw = await chrome.runtime.sendMessage({ type: 'GET_IMAGE_COLOR_STATS', url });
        const pg = await computeColorStatsFromSource(url); out.push({ i, sw: [sw.brightness, sw.saturation, sw.hue], page: [pg.brightness, pg.saturation, pg.hue] }); } return out; })()`);
      result.svgFallback = await inContent(`chrome.runtime.sendMessage({ type: 'GET_IMAGE_COLOR_STATS', url: '${base}/shape.svg' })`);
      result.svgStats = await inContent(`getColorStatsForImage('${base}/shape.svg')`);
      result.blobStats = await inContent(`getColorStatsForImage(document.getElementById('blobimg').src)`);
      // blob: image details: metadata, preview and analysis card.
      await page.locator('.imv-item[data-src-abs^="blob:"]').dispatchEvent('click');
      await page.waitForFunction(() => /640/.test(document.getElementById('imv-overlay-host').shadowRoot.querySelector('.imv-details')?.textContent || ''), null, { timeout: 20000 });
      await page.waitForFunction(() => document.getElementById('imv-overlay-host').shadowRoot.querySelector('.imv-palette-coverage'), null, { timeout: 20000 });
      result.blobDetail = await page.evaluate(() => { const r = document.getElementById('imv-overlay-host').shadowRoot;
        return { labels: [...r.querySelectorAll('.imv-analysis-grid-label')].map((n) => n.textContent),
          swatches: [...r.querySelectorAll('.imv-palette-swatch')].map((n) => n.title),
          pixelsNote: r.querySelector('.imv-preview-note')?.textContent || '', previewSrc: r.querySelector('.imv-preview-source')?.src.slice(0, 5) }; });
      if (process.env.SCREENSHOT_PATH) await page.locator('.imv-section-card', { hasText: 'Image Analysis' }).screenshot({ path: process.env.SCREENSHOT_PATH });
    }
    result.errors = errors;
    return result;
  } finally {
    if (context) await context.close();
    await new Promise((r) => server.close(r));
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

(async () => {
  const branch = path.resolve(__dirname, '..');
  const baseline = process.argv[2];
  const jpegs = await makeFixtures(branch);
  const totalMB = jpegs.reduce((a, b) => a + b.length, 0) / 1048576;
  console.log(`fixtures: ${COUNT} JPEG 3000x2000, ${totalMB.toFixed(1)} MiB total`);
  const runs = [];
  if (baseline) runs.push(await runOnce(baseline, 'base', jpegs));
  runs.push(await runOnce(branch, 'branch', jpegs));
  for (const r of runs) {
    console.log(`${r.label}: order stable after ${r.stableMs} ms, IPC ${(r.ipcBytes / 1048576).toFixed(2)} MiB`, JSON.stringify(r.ipcByType));
    assert.deepEqual(r.errors, []);
  }
  const b = runs.find((r) => r.label === 'branch');
  for (const p of b.parity) console.log(`parity img${p.i}: worker ${p.sw.map((v) => v.toFixed(2)).join('/')} page ${p.page.map((v) => v.toFixed(2)).join('/')}`);
  for (const p of b.parity) {
    assert.ok(Math.abs(p.sw[0] - p.page[0]) < 1.5 && Math.abs(p.sw[1] - p.page[1]) < 1.5, `parity img${p.i}`);
  }
  console.log('svg worker reply:', JSON.stringify(b.svgFallback), 'svg stats via fallback:', JSON.stringify(b.svgStats));
  assert.ok(b.svgFallback.error && b.svgStats.brightness > 0);
  console.log('blob stats:', JSON.stringify(b.blobStats));
  assert.ok(b.blobStats.brightness > 0);
  console.log('blob detail:', JSON.stringify(b.blobDetail));
  assert.ok(b.blobDetail.labels.includes('Tonal Range') && b.blobDetail.swatches.length > 0);
  assert.equal(b.blobDetail.previewSrc, 'blob:');
  const base = runs.find((r) => r.label === 'base');
  if (base) {
    const moved = base.order.filter((name, i) => b.order[i] !== name).length;
    console.log(`order differences base vs branch: ${moved} of ${base.order.length} positions`);
  }
  console.log('PASS browser-color');
})().catch((e) => { console.error(e); process.exitCode = 1; });
