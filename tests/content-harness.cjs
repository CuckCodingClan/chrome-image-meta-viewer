// Loads content.js with its list-side modules into a vm context on the fake DOM.
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { createDocument, FakeEvent } = require('./fake-dom.cjs');

const MODULES = ['modules/shared.js', 'modules/scanner.js', 'modules/prefs.js', 'modules/search-query.js',
  'modules/selection.js', 'modules/shortcuts.js', 'modules/overlay-host.js', 'modules/export-progress.js',
  'modules/color-stats.js',
  'modules/photo-fields.js', 'content.js'];

// options.sendMessage(msg) -> promise; options.storage -> chrome.storage.local-like; options.images -> scan result.
function loadContent(options = {}) {
  const document = options.document || createDocument();
  const timers = [];
  const context = vm.createContext({
    URL, URLSearchParams, console, Event: FakeEvent, Promise,
    // Overlay CSS fetch (modules/overlay-host.js); default: two tiny sheets.
    fetch: options.fetch || (async (url) => ({ ok: true, text: async () => `/* ${url} */` })),
    setTimeout: options.setTimeout || setTimeout, clearTimeout: options.clearTimeout || clearTimeout,
    requestAnimationFrame: options.requestAnimationFrame || ((fn) => setTimeout(fn, 0)),
    cancelAnimationFrame: () => {},
    performance: { now: () => Date.now() },
    navigator: { platform: 'Linux', userAgent: 'node' },
    document,
    getComputedStyle: () => ({ backgroundImage: 'none' }),
    window: { location: { href: 'https://example.test/' }, getSelection: () => null, open: options.windowOpen || (() => {}) },
    HTMLDocument: options.HTMLDocument,
    MutationObserver: options.MutationObserver,
    IntersectionObserver: options.IntersectionObserver,
    chrome: {
      runtime: {
        onMessage: { addListener(fn) { context.__onMessage = fn; } },
        getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: options.sendMessage || (() => new Promise(() => {}))
      },
      ...(options.storage ? { storage: { local: options.storage } } : {})
    }
  });
  context.globalThis = context;
  for (const file of MODULES) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
  }
  if (options.images) {
    vm.runInContext('collectImages = () => __images.slice()', context);
    context.__images = options.images;
  }
  const run = (code) => vm.runInContext(code, context);
  return { run, context, document, timers };
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

module.exports = { loadContent, tick };
