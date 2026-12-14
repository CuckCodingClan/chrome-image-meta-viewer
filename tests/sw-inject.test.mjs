// R9: toolbar/context-menu clicks re-inject content scripts into tabs left without one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadServiceWorker } from './sw-harness.mjs';

function setup({ failFirst = true, injectFails = false, runFunc = false } = {}) {
  const calls = [];
  let live = !failFirst;
  const chrome = {
    tabs: { sendMessage: async (tabId, msg) => {
      calls.push(['send', tabId, msg.type]);
      if (!live) throw new Error('Could not establish connection. Receiving end does not exist.');
      return { ok: true };
    } },
    scripting: {
      insertCSS: async ({ target, files }) => { calls.push(['css', target.tabId, files]); },
      executeScript: async ({ target, files, func }) => {
        calls.push(func ? ['clean', target.tabId] : ['js', target.tabId, files]);
        if (injectFails) throw new Error('Cannot access a chrome:// URL');
        if (func) { if (runFunc) func(); return; }
        live = true;
      }
    }
  };
  return { chrome, calls };
}

test('R9 action click injects manifest content scripts and retries when no receiver exists', async () => {
  const { chrome, calls } = setup();
  const w = await loadServiceWorker({ fetch: async () => {}, chrome });
  await w.listeners.action({ id: 5 });
  const cs = w.manifest.content_scripts[0];
  // The overlay CSS lives in its shadow root (R10): nothing is injected into the page.
  assert.equal(cs.css, undefined);
  assert.deepEqual(calls, [
    ['send', 5, 'TOGGLE_IMAGE_META_OVERLAY'],
    ['clean', 5],
    ['js', 5, cs.js],
    ['send', 5, 'TOGGLE_IMAGE_META_OVERLAY']
  ]);
  assert.ok(w.manifest.permissions.includes('scripting'));
});

test('R9 context menu retries after injection; live tabs are not re-injected; blocked pages do not throw', async () => {
  const a = setup();
  const w = await loadServiceWorker({ fetch: async () => {}, chrome: a.chrome });
  await w.listeners.contextMenu({ menuItemId: 'imv-open-image-metadata', srcUrl: 'https://x.test/a.png' }, { id: 9 });
  assert.deepEqual(a.calls.map((c) => c[0]), ['send', 'clean', 'js', 'send']);

  const b = setup({ failFirst: false });
  const w2 = await loadServiceWorker({ fetch: async () => {}, chrome: b.chrome });
  await w2.listeners.action({ id: 1 });
  assert.deepEqual(b.calls.map((c) => c[0]), ['send']);

  const c = setup({ injectFails: true });
  const w3 = await loadServiceWorker({ fetch: async () => {}, chrome: c.chrome, globals: { console: { ...console, warn() {} } } });
  await assert.doesNotReject(w3.listeners.action({ id: 2 }));
  assert.deepEqual(c.calls.map((x) => x[0]), ['send', 'clean']);
});


test('R9 re-injection first removes overlays left by the orphaned previous script', async () => {
  const removed = [];
  const stale = [{ remove() { removed.push('a'); } }, { remove() { removed.push('b'); } }];
  const document = { querySelectorAll: (sel) => (sel.includes('#imv-overlay-host') ? stale : []) };
  const { chrome, calls } = setup({ runFunc: true });
  const w = await loadServiceWorker({ fetch: async () => {}, chrome, globals: { document } });
  await w.listeners.action({ id: 3 });
  assert.deepEqual(removed, ['a', 'b']);
  assert.deepEqual(calls.map((c) => c[0]), ['send', 'clean', 'js', 'send']);
});
