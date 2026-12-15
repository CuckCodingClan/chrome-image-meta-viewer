// Loads service_worker.js into a vm context for unit tests. The worker's ES imports are
// resolved by importing the real modules here and injecting their exports as globals, so
// tests may still replace any imported function with `vm.runInContext('name = ...')`.
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const ROOT = new URL('../', import.meta.url);

export async function loadServiceWorker({ fetch, globals = {}, chrome = {} } = {}) {
  const raw = await readFile(new URL('service_worker.js', ROOT), 'utf8');
  const injected = {};
  for (const m of raw.matchAll(/^import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["'];?\s*$/gm)) {
    const mod = await import(new URL(m[2], ROOT).href);
    for (const name of m[1].split(',').map((s) => s.trim()).filter(Boolean)) injected[name] = mod[name];
  }
  const source = raw.replace(/^import .*;\r?\n/gm, '');
  const listeners = {};
  const event = (name) => ({ addListener(fn) { listeners[name] = fn; } });
  const manifest = JSON.parse(await readFile(new URL('manifest.json', ROOT), 'utf8'));
  const chromeApi = {
    runtime: { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message'),
      getManifest: () => manifest, getPlatformInfo: async () => ({}) },
    contextMenus: { onClicked: event('contextMenu'), removeAll() {}, create() {} },
    action: { onClicked: event('action') },
    tabs: { sendMessage: async () => {} },
    ...chrome
  };
  const ctx = vm.createContext({
    TextEncoder, TextDecoder, Uint8Array, Uint32Array, ArrayBuffer, DataView, URL, AbortController, Headers,
    setTimeout, clearTimeout, setInterval, clearInterval, btoa, atob, console, Date, Promise,
    ...injected, fetch, chrome: chromeApi, ...globals
  });
  // Side-effect imports (classic scripts attaching to globalThis) run in the context first.
  ctx.globalThis = ctx;
  for (const m of raw.matchAll(/^import\s*["']([^"']+)["'];?\s*$/gm)) {
    vm.runInContext(await readFile(new URL(m[1], ROOT), 'utf8'), ctx);
  }
  vm.runInContext(source, ctx);
  return { ctx, listener: listeners.message, listeners, chrome: chromeApi, manifest };
}

// Minimal ZIP reader used to validate archives in tests (local headers + central directory).
export function readZip(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = buf.length - 22;
  if (buf.readUInt32LE(eocd) !== 0x06054b50) throw new Error('no EOCD');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  let p = buf.readUInt32LE(eocd + 16);
  if (p + cdSize !== eocd) throw new Error('central directory size/offset mismatch');
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`bad central header ${i}`);
    const size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`bad local header ${name}`);
    const lname = buf.readUInt16LE(local + 26), lextra = buf.readUInt16LE(local + 28);
    if (buf.subarray(local + 30, local + 30 + lname).toString('utf8') !== name) throw new Error('name mismatch');
    const start = local + 30 + lname + lextra;
    entries.push({ name, data: buf.subarray(start, start + size), crc: buf.readUInt32LE(p + 16) });
    p += 46 + nameLen + extra + comment;
  }
  return entries;
}
