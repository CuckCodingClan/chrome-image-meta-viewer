import { extractExif } from "./modules/exif.js";
import { parseImageInfo, addAsyncColorProfile } from "./modules/image-parsers/index.js";
import { assessPrefix, prepareListPrefix } from "./modules/prefix-rules.js";
import { makeEntryName, provisionalEntryName, sniffExportBody } from "./modules/export-names.js";
import "./modules/color-stats.js";

const IMAGE_MENU_ID = "imv-open-image-metadata";
const ZIP_PREFIX = "image-metadata-viewer";
const ZIP_MIME = "application/zip";
const MAX_INLINE_IMAGE_BYTES = 12 * 1024 * 1024;
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function ensureImageContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: IMAGE_MENU_ID,
      title: "View image metadata",
      contexts: ["image"]
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureImageContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  ensureImageContextMenu();
});

// R9: after an extension update/reload, tabs opened before it have no live content
// script, so sendMessage fails with "Receiving end does not exist". Inject the manifest's
// content scripts and CSS into that tab once, then retry. Pages where injection is not
// allowed (chrome://, the Web Store, PDF viewer) still fail; that error is logged only.
function isMissingReceiver(error) {
  return /Receiving end does not exist|Could not establish connection/i.test(String(error?.message || error));
}
// The tab may still show an overlay built by the orphaned script of the previous version.
// It no longer works and the new script cannot see it, so remove it first: the old
// script's detach observer then runs its own teardown (key handler, focus), and the click
// opens exactly one fresh overlay.
function removeStaleOverlays() {
  // Current versions render inside #imv-overlay-host (shadow root); older ones used #imv-overlay-root.
  for (const el of document.querySelectorAll("#imv-overlay-host, #imv-overlay-root")) el.remove();
}
async function injectContentScripts(tabId) {
  const scripts = chrome.runtime.getManifest().content_scripts || [];
  await chrome.scripting.executeScript({ target: { tabId }, func: removeStaleOverlays });
  for (const entry of scripts) {
    if (entry.css?.length) await chrome.scripting.insertCSS({ target: { tabId }, files: entry.css });
    if (entry.js?.length) await chrome.scripting.executeScript({ target: { tabId }, files: entry.js });
  }
}
async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    if (!isMissingReceiver(error) || !chrome.scripting) throw error;
    await injectContentScripts(tabId);
    return chrome.tabs.sendMessage(tabId, message);
  }
}

async function onActionClicked(tab) {
  if (!tab?.id) return;
  try {
    await sendToTab(tab.id, { type: "TOGGLE_IMAGE_META_OVERLAY" });
  } catch (error) {
    console.warn("Image Metadata Viewer is unavailable on this tab:", String(error));
  }
}

async function onContextMenuClicked(info, tab) {
  if (info.menuItemId !== IMAGE_MENU_ID || !info.srcUrl || !tab?.id) return;
  try {
    await sendToTab(tab.id, { type: "OPEN_IMAGE_META_OVERLAY", srcUrl: info.srcUrl });
  } catch (error) {
    console.warn("Image Metadata Viewer is unavailable on this tab:", String(error));
  }
}

chrome.action.onClicked.addListener(onActionClicked);
chrome.contextMenus.onClicked.addListener(onContextMenuClicked);
// Browser tests cannot click the toolbar button or a context menu item headlessly; they
// call the same handlers through this object (tests/browser-sw.cjs).
globalThis.imvClickHandlers = { onActionClicked, onContextMenuClicked };

function headersToObject(headers) {
  const obj = {};
  for (const [k, v] of headers.entries()) obj[k.toLowerCase()] = v;
  return obj;
}

// Reserve 12x archive size within a 192 MiB export working budget: retained
// input + ZIP copy, UTF-16 binary/base64 strings, data-URL/download copies and
// streaming/metadata overhead. This is deliberately conservative, not a heap guarantee.
const MAX_EXPORT_ZIP_BYTES = 16 * 1024 * 1024;
function exportLimitError(detail = "16 MiB total archive limit") {
  const error = new Error(`ZIP export exceeds the ${detail} (192 MiB working-memory budget). Export fewer images.`);
  error.code = "EXPORT_MEMORY_LIMIT";
  return error;
}
function checkExportSize(size) {
  if (!Number.isSafeInteger(size) || size > MAX_EXPORT_ZIP_BYTES) throw exportLimitError();
}
function zipEntrySize(name, dataSize) {
  return 76 + 2 * new TextEncoder().encode(name).length + dataSize;
}

// R16: the worker fetches with the extension's origin. Page-created blob: URLs belong to
// the page's origin/partition and cannot be read here, so report them clearly instead of
// a generic network error (reading them needs a page-side fetch in the content script).
// The Referer header is forbidden for fetch(); the worker can only set `referrer` to its
// own origin, so hotlink-protected hosts still see no page Referer.
const BLOB_UNSUPPORTED = "blob: URLs created by the page cannot be read by the extension service worker.";
// Options (export only): `signal` aborts from outside (export deadline/limit), `timeoutMs`
// bounds this one fetch, `onChunk(n)` may throw to stop a stream that breaks a shared budget.
async function fetchBytes(url, exportRemaining = Infinity, { signal, timeoutMs = 30000, onChunk } = {}) {
  const parsed = new URL(url);
  if (parsed.protocol === "blob:") throw new Error(BLOB_UNSUPPORTED);
  if (!["https:", "http:", "data:"].includes(parsed.protocol)) {
    throw new Error("Unsupported image URL protocol.");
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const onOuterAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener?.("abort", onOuterAbort);
  const maxBytes = 64 * 1024 * 1024;
  let reader;
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (Number(res.headers.get("content-length")) > exportRemaining) throw exportLimitError();
    if (Number(res.headers.get("content-length")) > maxBytes) {
      throw new Error("Image exceeds the 64 MiB fetch limit.");
    }
    if (!res.body) return { res, buf: new ArrayBuffer(0) };
    reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > exportRemaining) throw exportLimitError();
      if (size > maxBytes) throw new Error("Image exceeds the 64 MiB fetch limit.");
      onChunk?.(value.byteLength);
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { res, buf: bytes.buffer };
  } catch (error) {
    controller.abort();
    if (reader) await reader.cancel().catch(() => {});
    if (timedOut && error?.code !== "EXPORT_MEMORY_LIMIT") {
      throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onOuterAbort);
    reader?.releaseLock();
  }
}

// List rows only need header metadata. Ask for the first 64 KiB with a Range request;
// servers without Range support answer 200 and the stream is cancelled once the
// per-format rule (modules/prefix-rules.js) says the header is complete. Formats whose
// metadata may sit anywhere (TIFF, WebP with EXIF/XMP, unknown) fall back to a full fetch.
const LIST_PREFIX_BYTES = 64 * 1024;
const MAX_FETCH_BYTES = 64 * 1024 * 1024;

function parseContentRange(value) {
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i.exec(String(value || ""));
  if (!m) return null;
  return { start: Number(m[1]), end: Number(m[2]), total: m[3] === "*" ? null : Number(m[3]) };
}

class GrowBuffer {
  constructor(capacity = LIST_PREFIX_BYTES) { this.bytes = new Uint8Array(capacity); this.size = 0; }
  push(chunk) {
    const needed = this.size + chunk.byteLength;
    if (needed > MAX_FETCH_BYTES) throw new Error("Image exceeds the 64 MiB fetch limit.");
    if (needed > this.bytes.length) {
      const next = new Uint8Array(Math.min(MAX_FETCH_BYTES, Math.max(needed, this.bytes.length * 2)));
      next.set(this.bytes.subarray(0, this.size));
      this.bytes = next;
    }
    this.bytes.set(chunk, this.size);
    this.size = needed;
  }
  view() { return this.bytes.subarray(0, this.size); }
}

// Reads `reader` into `out` until assessPrefix says "done" (returns false: stream not
// finished) or the stream ends (returns true). `stopAt` bounds a ranged body.
async function readUntilEnough(reader, out, stopAt = Infinity) {
  let need = 12;
  let wantsFull = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return true;
    out.push(value);
    if (out.size >= stopAt) return false;
    if (!wantsFull && out.size >= need) {
      const verdict = assessPrefix(out.view());
      if (verdict.state === "done") return false;
      if (verdict.state === "full") wantsFull = true;
      else need = verdict.need;
    }
  }
}

function isIdentityEncoding(res) {
  const enc = String(res.headers.get("content-encoding") || "").trim().toLowerCase();
  return !enc || enc === "identity";
}

// Returns { res, buf, complete, total, partial }. `buf` holds at least the header bytes
// the parsers read for list metadata; `complete` means it is the whole body.
async function fetchListPrefix(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    const { res, buf } = await fetchBytes(url);
    return { res, buf, complete: true, total: null, partial: false };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  const readers = [];
  const open = async (range) => {
    const res = await fetch(url, { signal: controller.signal, headers: { Range: range } });
    const reader = res.body ? res.body.getReader() : null;
    if (reader) readers.push(reader);
    return { res, reader };
  };
  try {
    const out = new GrowBuffer();
    const first = await open(`bytes=0-${LIST_PREFIX_BYTES - 1}`);
    const res = first.res;
    const range = res.status === 206 ? parseContentRange(res.headers.get("content-range")) : null;

    if (res.status === 200 || (res.ok && res.status !== 206)) {
      // No Range support: stream and stop as soon as the header is complete (bodies over
      // 64 MiB only fail when the format needs the whole file; GrowBuffer enforces that).
      const complete = first.reader ? await readUntilEnough(first.reader, out) : true;
      return { res, buf: prepareListPrefix(out.view()), complete, total: null, partial: !complete };
    }
    if (!res.ok) return { res, buf: new ArrayBuffer(0), complete: true, total: null, partial: false };
    if (!range || range.start !== 0 || !isIdentityEncoding(res) || !first.reader) {
      return { ...(await fetchFullForList(url)), partial: false };
    }

    const total = range.total;
    await readUntilEnough(first.reader, out, range.end + 1);
    let complete = false;
    for (let round = 0; ; round += 1) {
      if (total != null && out.size >= total) { complete = true; break; }
      const verdict = assessPrefix(out.view());
      if (verdict.state === "done") break;
      if (verdict.state === "full" || round > 64 || total == null) {
        return { ...(await fetchFullForList(url)), partial: false };
      }
      // Grow the window to the bytes the declared segment/chunk/box lengths require.
      const end = Math.min(Math.max(verdict.need, out.size + LIST_PREFIX_BYTES), total) - 1;
      if (end + 1 > MAX_FETCH_BYTES) throw new Error("Image exceeds the 64 MiB fetch limit.");
      const next = await open(`bytes=${out.size}-${end}`);
      const nextRange = parseContentRange(next.res.headers.get("content-range"));
      if (next.res.status !== 206 || !nextRange || nextRange.start !== out.size ||
          nextRange.total !== total || !next.reader) {
        return { ...(await fetchFullForList(url)), partial: false };
      }
      await readUntilEnough(next.reader, out, nextRange.end + 1);
    }
    return { res, buf: prepareListPrefix(out.view()), complete, total, partial: !complete };
  } catch (error) {
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timer);
    for (const reader of readers) {
      await reader.cancel().catch(() => {});
      try { reader.releaseLock(); } catch { /* already released */ }
    }
  }
}

async function fetchFullForList(url) {
  const { res, buf } = await fetchBytes(url);
  return { res, buf, complete: true, total: null };
}

// Native toBase64 (Chrome 140+) when present; otherwise btoa per 48 KiB chunk. The chunk
// size is a multiple of 3, so per-chunk outputs carry no padding and join byte-identically.
const BASE64_CHUNK = 3 * 16384;
function arrayBufferToBase64(input) {
  const bytes = ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input);
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  const parts = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    parts.push(btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + BASE64_CHUNK))));
  }
  return parts.join("");
}

async function parseExifFromArrayBuffer(arrayBuffer) {
  try {
    return extractExif(arrayBuffer);
  } catch (e) {
    return { _error: String(e) };
  }
}

// A parser throw degrades to partial metadata instead of failing the whole response (R14).
function parseImageInfoSafe(arrayBuffer, contentType) {
  try {
    return parseImageInfo(arrayBuffer, contentType);
  } catch (e) {
    return { _error: String(e) };
  }
}

// Full parse for details and export: the sync parse plus async post-steps (PNG iCCP is
// deflate-compressed and needs DecompressionStream). A failing post-step keeps the sync result.
async function parseImageInfoFull(arrayBuffer, contentType) {
  const info = parseImageInfoSafe(arrayBuffer, contentType);
  try {
    await addAsyncColorProfile(arrayBuffer, info);
  } catch {
    // keep the sync result
  }
  return info;
}

function crc32(data) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function getDosDateTime(date) {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hour = date.getHours();
  const minute = date.getMinutes();
  const second = Math.floor(date.getSeconds() / 2);

  const dosTime = (hour << 11) | (minute << 5) | second;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function writeUint16(view, offset, value) {
  view.setUint16(offset, value & 0xffff, true);
}

function writeUint32(view, offset, value) {
  view.setUint32(offset, value >>> 0, true);
}

function normalizeMetadataValue(value) {
  if (value == null || value === "") return "";
  if (Array.isArray(value)) return value.map((entry) => normalizeMetadataValue(entry)).filter(Boolean).join(" | ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function escapeCsvCell(value) {
  // Quoting alone does not prevent spreadsheet formula execution.
  const raw = normalizeMetadataValue(value);
  const text = /^[\s]*[=+@-]/.test(raw) || /^[\t\r\n]/.test(raw) ? `'${raw}` : raw;
  if (!/[",\r\n]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

function buildMetadataSummaryRow(item) {
  const scan = item?.scan || {};
  const fetchInfo = item?.fetchInfo || {};
  const imageInfo = item?.imageInfo || {};
  const exif = item?.exif || {};
  const xmpFields = imageInfo?.xmpFields || {};
  const iptcFields = imageInfo?.iptcFields || {};
  return {
    index: item?.index || "",
    fileName: item?.fileName || "",
    url: item?.url || "",
    sourceKind: scan.sourceKind || "",
    scanWidth: scan.width || "",
    scanHeight: scan.height || "",
    alt: scan.alt || "",
    fetchOk: fetchInfo.ok,
    fetchStatus: fetchInfo.status || "",
    contentType: fetchInfo.contentType || "",
    contentLength: fetchInfo.contentLength || "",
    lastModified: fetchInfo.lastModified || "",
    format: imageInfo.format || "",
    width: imageInfo.width || exif.ImageWidth || exif.PixelXDimension || "",
    height: imageInfo.height || exif.ImageLength || exif.PixelYDimension || "",
    bitDepth: imageInfo.bitDepth || exif.BitsPerSample || "",
    make: exif.Make || "",
    model: exif.Model || "",
    lensModel: exif.LensModel || "",
    software: exif.Software || "",
    dateTimeOriginal: exif.DateTimeOriginal || exif.DateTimeDigitized || exif.DateTime || "",
    artist: exif.Artist || xmpFields.creator || iptcFields.creator || "",
    copyright: exif.Copyright || xmpFields.rights || iptcFields.rights || "",
    title: xmpFields.title || iptcFields.title || "",
    description: xmpFields.description || iptcFields.description || "",
    creator: xmpFields.creator || iptcFields.creator || "",
    rights: xmpFields.rights || iptcFields.rights || "",
    keywords: xmpFields.keywords || iptcFields.keywords || "",
    error: item?.error || ""
  };
}

function buildMetadataCsv(rows) {
  const headers = [
    'index',
    'fileName',
    'url',
    'sourceKind',
    'scanWidth',
    'scanHeight',
    'alt',
    'fetchOk',
    'fetchStatus',
    'contentType',
    'contentLength',
    'lastModified',
    'format',
    'width',
    'height',
    'bitDepth',
    'make',
    'model',
    'lensModel',
    'software',
    'dateTimeOriginal',
    'artist',
    'copyright',
    'title',
    'description',
    'creator',
    'rights',
    'keywords',
    'error'
  ];
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((key) => escapeCsvCell(row[key])).join(','));
  }
  return lines.join('\r\n');
}

function buildZip(entries) {
  checkExportSize(22 + entries.reduce((sum, entry) => sum + zipEntrySize(entry.name, entry.data.byteLength), 0));
  const encoder = new TextEncoder();
  const now = getDosDateTime(new Date());
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(localHeader.buffer);

    writeUint32(localView, 0, 0x04034b50);
    writeUint16(localView, 4, 20);
    writeUint16(localView, 6, 0x0800);
    writeUint16(localView, 8, 0);
    writeUint16(localView, 10, now.dosTime);
    writeUint16(localView, 12, now.dosDate);
    writeUint32(localView, 14, crc);
    writeUint32(localView, 18, data.length);
    writeUint32(localView, 22, data.length);
    writeUint16(localView, 26, nameBytes.length);
    writeUint16(localView, 28, 0);
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(centralHeader.buffer);
    writeUint32(centralView, 0, 0x02014b50);
    writeUint16(centralView, 4, 20);
    writeUint16(centralView, 6, 20);
    writeUint16(centralView, 8, 0x0800);
    writeUint16(centralView, 10, 0);
    writeUint16(centralView, 12, now.dosTime);
    writeUint16(centralView, 14, now.dosDate);
    writeUint32(centralView, 16, crc);
    writeUint32(centralView, 20, data.length);
    writeUint32(centralView, 24, data.length);
    writeUint16(centralView, 28, nameBytes.length);
    writeUint16(centralView, 30, 0);
    writeUint16(centralView, 32, 0);
    writeUint16(centralView, 34, 0);
    writeUint16(centralView, 36, 0);
    writeUint32(centralView, 38, 0);
    writeUint32(centralView, 42, offset);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, data);
    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  writeUint32(endView, 0, 0x06054b50);
  writeUint16(endView, 4, 0);
  writeUint16(endView, 6, 0);
  writeUint16(endView, 8, entries.length);
  writeUint16(endView, 10, entries.length);
  writeUint32(endView, 12, centralSize);
  writeUint32(endView, 16, offset);
  writeUint16(endView, 20, 0);

  const totalSize =
    localParts.reduce((sum, part) => sum + part.length, 0) +
    centralSize +
    end.length;
  const out = new Uint8Array(totalSize);
  let cursor = 0;

  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  out.set(end, cursor);
  return out;
}

// Short-lived worker-local LRU. Account for UTF-16 keys/JSON/base64 as well
// as original bytes; this is a retained-payload budget, not a JS heap guarantee.
// Never retain >12 MiB bodies or failure responses. Partition
// by document/tab so authenticated or blob results do not leak across callers.
const METADATA_CACHE_BYTES = 32 * 1024 * 1024;
const METADATA_CACHE_ENTRIES = 128;
const METADATA_CACHE_TTL = 60 * 1000;
const metadataCache = new Map();
const metadataInflight = new Map();
let metadataCacheBytes = 0;
function removeMetadataEntry(key) {
  const entry = metadataCache.get(key);
  if (entry) metadataCacheBytes -= entry.size;
  metadataCache.delete(key);
}
function trimMetadataCache() {
  while (metadataCacheBytes > METADATA_CACHE_BYTES || metadataCache.size > METADATA_CACHE_ENTRIES) {
    removeMetadataEntry(metadataCache.keys().next().value);
  }
}
async function loadMetadata(url) {
  const { res, buf } = await fetchBytes(url);
  const headers = headersToObject(res.headers);
  const fetchInfo = {
    ok: res.ok, status: res.status,
    contentType: headers['content-type'] || '',
    contentLength: headers['content-length'] || '',
    lastModified: headers['last-modified'] || ''
  };
  const exif = await parseExifFromArrayBuffer(buf);
  const imageInfo = await parseImageInfoFull(buf, fetchInfo.contentType);
  return { json: JSON.stringify({ url, headers, fetchInfo, exif, imageInfo }),
    // Larger images can reuse parsed metadata, but never keep their source bytes.
    buf: buf.byteLength <= MAX_INLINE_IMAGE_BYTES ? buf : null, contentType: String(fetchInfo.contentType).toLowerCase(),
    cacheable: res.ok && !exif?._error && !/(?:no-store|no-cache)/i.test(headers['cache-control'] || '') };
}
async function loadListMetadata(url) {
  const { res, buf, complete, total, partial } = await fetchListPrefix(url);
  const headers = headersToObject(res.headers);
  // A 206 Content-Length is the prefix length; the file size comes from Content-Range.
  const size = total ?? (res.status === 206 ? null : headers['content-length']);
  const fetchInfo = {
    ok: res.ok, status: res.status,
    contentType: headers['content-type'] || '',
    contentLength: size != null && size !== '' ? String(size) : (complete ? String(buf.byteLength) : ''),
    lastModified: headers['last-modified'] || '',
    listOnly: true, partial: Boolean(partial)
  };
  const exif = await parseExifFromArrayBuffer(buf);
  const imageInfo = parseImageInfoSafe(buf, fetchInfo.contentType);
  return { json: JSON.stringify({ url, headers, fetchInfo, exif, imageInfo }), buf: null,
    contentType: String(fetchInfo.contentType).toLowerCase(),
    cacheable: res.ok && !exif?._error && !/(?:no-store|no-cache)/i.test(headers['cache-control'] || '') };
}
function metadataScopeKey(url, sender) {
  const scope = JSON.stringify([sender?.tab?.id ?? null, sender?.documentId ?? sender?.origin ?? sender?.url ?? '']);
  // Do not retain giant data-URL keys (or their corresponding pending requests).
  return typeof url === 'string' && url.length <= 16384 ? `${scope}:${url}` : null;
}
function getFreshEntry(key) {
  let entry = key && metadataCache.get(key);
  if (entry && entry.expires <= Date.now()) { removeMetadataEntry(key); entry = null; }
  if (entry) { metadataCache.delete(key); metadataCache.set(key, entry); }
  return entry || null;
}
async function loadCached(key, loader) {
  const hit = getFreshEntry(key);
  if (hit) return hit;
  let pending = key && metadataInflight.get(key);
  if (!pending) {
    pending = loader().then(result => {
      const size = (key?.length || 0) * 2 + result.json.length * 2 + (result.buf?.byteLength || 0);
      const value = { ...result, size, expires: Date.now() + METADATA_CACHE_TTL, dataUrl: '' };
      if (key && result.cacheable && size <= METADATA_CACHE_BYTES) {
        removeMetadataEntry(key);
        metadataCache.set(key, value); metadataCacheBytes += size; trimMetadataCache();
      }
      return value;
    });
    if (key && metadataInflight.size < 32) {
      metadataInflight.set(key, pending);
      // Attach cleanup on both outcomes without leaving a rejected finally promise.
      const cleanup = () => { if (metadataInflight.get(key) === pending) metadataInflight.delete(key); };
      pending.then(cleanup, cleanup);
    }
  }
  return pending;
}
// List-only requests use a prefix fetch cached under its own "list:" key, so a prefix
// result never stands in for a full one. A full result (cached or in flight) is a
// superset and serves list requests directly.
async function getListMetadata(url, sender) {
  const key = metadataScopeKey(url, sender);
  const full = key && (getFreshEntry(key) || metadataInflight.get(key));
  const entry = full ? await full : await loadCached(key && `list:${key}`, () => loadListMetadata(url));
  const response = JSON.parse(entry.json);
  response.imageDataUrl = '';
  return response;
}
async function getMetadata(url, includeDataUrl, sender) {
  const key = metadataScopeKey(url, sender);
  const entry = await loadCached(key, () => loadMetadata(url));
  const response = JSON.parse(entry.json);
  response.imageDataUrl = '';
  if (includeDataUrl && entry.buf && response.fetchInfo.ok && entry.contentType.startsWith('image/') &&
      entry.buf.byteLength > 0 && entry.buf.byteLength <= MAX_INLINE_IMAGE_BYTES) {
    if (!entry.dataUrl) {
      entry.dataUrl = `data:${entry.contentType};base64,${arrayBufferToBase64(entry.buf)}`;
      if (key && metadataCache.get(key) === entry) {
        entry.size += entry.dataUrl.length * 2;
        metadataCacheBytes += entry.dataUrl.length * 2;
        trimMetadataCache();
      }
    }
    response.imageDataUrl = entry.dataUrl;
  }
  return response;
}

// Colour stats for the list's brightness/saturation/hue sort (P5). The worker decodes a
// small bitmap and answers with three numbers, instead of sending the whole image as a
// base64 data URL to the page for a full-resolution decode there. Uses cached bytes of
// a detail request when present but never adds to the metadata cache (a colour sort over
// hundreds of images would evict the hot details). Errors (SVG, blob:, undecodable)
// make the content script fall back to its page-side decode.
const COLOR_STATS_SVG = /svg/i;
async function decodeColorSample(blob, width, height) {
  const cs = globalThis.ImageMetaColorStats;
  const want = cs.sampleSize(width, height);
  // Resize while decoding when the header told us the size. Only the long edge is
  // given so the browser keeps the aspect ratio after EXIF orientation.
  const options = { resizeQuality: "low" };
  if (want && width >= height) options.resizeWidth = want.width;
  else if (want) options.resizeHeight = want.height;
  let bitmap = await createImageBitmap(blob, want ? options : undefined);
  try {
    const size = cs.sampleSize(bitmap.width, bitmap.height);
    if (!size) throw new Error("Image has no pixels.");
    const canvas = new OffscreenCanvas(size.width, size.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    return { data: ctx.getImageData(0, 0, size.width, size.height).data, ...size };
  } finally {
    bitmap.close?.();
    bitmap = null;
  }
}
async function getColorStats(url, sender) {
  const parsed = new URL(url);
  if (parsed.protocol === "blob:") throw new Error(BLOB_UNSUPPORTED);
  const key = metadataScopeKey(url, sender);
  const hit = key && getFreshEntry(key);
  let buf = hit?.buf || null;
  let contentType = hit?.contentType || "";
  if (!buf) {
    const fetched = await fetchBytes(url);
    if (!fetched.res.ok) throw new Error(`Fetch failed with status ${fetched.res.status}.`);
    buf = fetched.buf;
    contentType = String(fetched.res.headers.get("content-type") || "").toLowerCase();
  }
  const info = parseImageInfoSafe(buf, contentType);
  if (COLOR_STATS_SVG.test(contentType) || info?.format === "svg") {
    throw new Error("SVG is decoded page-side.");
  }
  const sample = await decodeColorSample(new Blob([buf], contentType ? { type: contentType } : undefined),
    Number(info?.width) || 0, Number(info?.height) || 0);
  const stats = globalThis.ImageMetaColorStats.computeFromPixels(sample.data);
  return { ...stats, sampleWidth: sample.width, sampleHeight: sample.height, sourceBytes: buf.byteLength };
}

// blob: images (R16/R22): the worker cannot fetch them, so the content script reads the
// bytes page-side and sends them here as base64. Answers in the GET_IMAGE_METADATA shape.
const MAX_PAGE_BYTES = 32 * 1024 * 1024;
function base64ToArrayBuffer(text) {
  const value = String(text || "");
  if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(value).buffer;
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
async function parsePageBytes(msg) {
  const buf = base64ToArrayBuffer(msg.base64);
  if (buf.byteLength > MAX_PAGE_BYTES) throw new Error("Image exceeds the 32 MiB page-side limit.");
  const contentType = String(msg.contentType || "");
  const headers = { "content-type": contentType, "content-length": String(buf.byteLength) };
  const fetchInfo = { ok: true, status: 200, contentType, contentLength: String(buf.byteLength),
    lastModified: "", pageFetched: true };
  const exif = await parseExifFromArrayBuffer(buf);
  const imageInfo = parseImageInfoSafe(buf, contentType);
  return { url: msg.url, headers, fetchInfo, exif, imageInfo, imageDataUrl: "" };
}
function pageBytesResponse(image, remaining) {
  const buf = base64ToArrayBuffer(image.pageBytesBase64);
  if (buf.byteLength > remaining) throw exportLimitError();
  const res = { ok: true, status: 200, headers: new Headers({ "content-type": String(image.pageContentType || "") }) };
  return { res, buf };
}

// ZIP export (R8, R15). One export at a time. Images are fetched four at a time with a
// 30 s limit per image and an overall deadline: what finished by then is packed and the
// rest is reported as failed, so the export finishes well inside the MV3 limit of five
// minutes per event. Progress goes to the requesting tab as
// { type: "IMV_EXPORT_PROGRESS", done, total }. A cheap extension API call every 20 s
// resets the 30 s idle timer (any event or extension API call does, Chrome 110+), and no
// single fetch may wait longer than 30 s for its response.
const EXPORT_LIMITS = { concurrency: 4, itemTimeoutMs: 30000, deadlineMs: 4 * 60 * 1000, keepAliveMs: 20000 };
const ENTRY_NAME_RESERVE = 100; // UTF-8 bytes; entry names are capped to this (R21)
let exportRunning = false;

function sendExportProgress(tabId, done, total) {
  if (tabId == null || !chrome.tabs?.sendMessage) return;
  try {
    const sent = chrome.tabs.sendMessage(tabId, { type: "IMV_EXPORT_PROGRESS", done, total });
    sent?.catch?.(() => {}); // tab closed or navigated: progress is best effort
  } catch {
    // ignore
  }
}

async function runZipExport(images, tabId) {
  const total = images.length;
  const results = new Array(total);
  const reserve = zipEntrySize("x".repeat(ENTRY_NAME_RESERVE), 0);
  let committed = 22; // end-of-central-directory record + finished bodies
  let streaming = 0;
  let done = 0;
  let next = 0;
  let deadlineHit = false;
  let fatal = null;
  const stop = new AbortController();
  const deadline = setTimeout(() => { deadlineHit = true; stop.abort(); }, EXPORT_LIMITS.deadlineMs);
  const keepAlive = setInterval(() => { chrome.runtime.getPlatformInfo?.().catch?.(() => {}); }, EXPORT_LIMITS.keepAliveMs);
  const deadlineError = () => `Export time limit (${Math.round(EXPORT_LIMITS.deadlineMs / 1000)} s) reached before this image finished.`;

  const fetchOne = async (i) => {
    const image = images[i] || {};
    const src = image.src;
    const item = { src, image };
    results[i] = item;
    if (!src) { item.error = "Missing image URL."; return; }
    if (stop.signal.aborted) { item.error = fatal ? String(fatal) : deadlineError(); return; }
    let mine = 0;
    committed += reserve;
    try {
      const remaining = MAX_EXPORT_ZIP_BYTES - committed - streaming;
      if (remaining < 0) throw exportLimitError();
      // blob: images arrive with their bytes read page-side by the content script.
      const { res, buf } = typeof image.pageBytesBase64 === "string"
        ? pageBytesResponse(image, remaining)
        : await fetchBytes(src, remaining, {
        signal: stop.signal,
        timeoutMs: EXPORT_LIMITS.itemTimeoutMs,
        onChunk: (n) => {
          mine += n; streaming += n;
          if (committed + streaming > MAX_EXPORT_ZIP_BYTES) throw exportLimitError();
        }
      });
      item.fetchInfo = {
        ok: res.ok,
        status: res.status,
        contentType: res.headers.get("content-type") || "",
        contentLength: res.headers.get("content-length") || "",
        lastModified: res.headers.get("last-modified") || ""
      };
      if (!res.ok) { item.error = `Fetch failed with status ${res.status}.`; return; }
      // R16: never pack an HTML login wall or soft-404 as an image.
      const sniff = sniffExportBody(new Uint8Array(buf), item.fetchInfo.contentType);
      if (!sniff.ok) { item.error = sniff.reason; return; }
      item.sniff = sniff;
      item.buf = buf;
      committed += buf.byteLength;
      checkExportSize(committed);
    } catch (e) {
      if (e?.code === "EXPORT_MEMORY_LIMIT") {
        fatal = fatal || e;
        stop.abort();
      }
      item.error = e?.code === "EXPORT_MEMORY_LIMIT" ? String(e)
        : (stop.signal.aborted && deadlineHit ? deadlineError() : String(e));
    } finally {
      streaming -= mine;
      if (!item.buf) committed -= reserve;
      done += 1;
      sendExportProgress(tabId, done, total);
    }
  };

  try {
    sendExportProgress(tabId, 0, total);
    const worker = async () => {
      while (next < total) await fetchOne(next++);
    };
    await Promise.all(Array.from({ length: Math.min(EXPORT_LIMITS.concurrency, total) }, worker));
  } finally {
    clearTimeout(deadline);
    clearInterval(keepAlive);
  }
  if (fatal) throw fatal;

  // Assemble in the original order so names and rows are deterministic.
  let packed = 0;
  let failed = 0;
  const failureReasons = []; // per failed item, in order (bounded), for the overlay status line
  const entries = [];
  let archiveSize = 22;
  const metadataRows = [];
  let metadataTextBytes = 0;
  const usedNames = new Set(["metadata/summary.json", "metadata/summary.csv"]);
  for (let i = 0; i < total; i += 1) {
    const { src, image, fetchInfo, sniff, buf, error } = results[i];
    const fileName = buf ? makeEntryName(src, i, sniff.ext, usedNames) : provisionalEntryName(src || "", i);
    const metadataItem = {
      index: i + 1,
      fileName,
      url: src || "",
      scan: { alt: image.alt || "", width: image.width || 0, height: image.height || 0, sourceKind: image.sourceKind || "" }
    };
    if (fetchInfo) metadataItem.fetchInfo = fetchInfo;
    if (buf) {
      metadataItem.exif = await parseExifFromArrayBuffer(buf);
      metadataItem.imageInfo = await parseImageInfoFull(buf, fetchInfo.contentType);
      archiveSize += zipEntrySize(fileName, buf.byteLength);
      checkExportSize(archiveSize);
      entries.push({ name: fileName, data: new Uint8Array(buf) });
      packed += 1;
    } else {
      metadataItem.error = error || "Unknown error.";
      failed += 1;
      if (failureReasons.length < 500) failureReasons.push(String(metadataItem.error).slice(0, 200));
    }
    const row = buildMetadataSummaryRow(metadataItem);
    // Bound retained summaries too, including failed/missing-URL rows.
    // Six bytes/code unit reserves UTF-8 plus JSON/CSV escaping overhead.
    metadataTextBytes += JSON.stringify(row).length * 6;
    if (metadataTextBytes > 1024 * 1024) throw exportLimitError("1 MiB metadata working limit");
    metadataRows.push(row);
  }

  if (!entries.length) {
    return { started: 0, failed, total, error: "No images could be fetched.", failureReasons };
  }

  const textEncoder = new TextEncoder();
  const summaryJson = {
    generatedAt: new Date().toISOString(),
    totalRequested: total,
    exportedImages: packed,
    failedImages: failed,
    items: metadataRows
  };
  for (const [name, text] of [
    ['metadata/summary.json', JSON.stringify(summaryJson, null, 2)],
    ['metadata/summary.csv', buildMetadataCsv(metadataRows)]
  ]) {
    // UTF-8 needs at least one byte per UTF-16 code unit. Reject clearly
    // oversized text before allocating its encoded copy, then check exact bytes.
    checkExportSize(archiveSize + zipEntrySize(name, text.length));
    const data = textEncoder.encode(text);
    archiveSize += zipEntrySize(name, data.byteLength);
    checkExportSize(archiveSize);
    entries.push({ name, data });
  }

  const zipBytes = buildZip(entries);
  const zipDataUrl = `data:${ZIP_MIME};base64,${arrayBufferToBase64(zipBytes)}`;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  try {
    await chrome.downloads.download({
      url: zipDataUrl,
      filename: `${ZIP_PREFIX}-${stamp}.zip`,
      conflictAction: "uniquify",
      saveAs: true
    });
    return { started: packed, failed, total, zipped: true, metadataIncluded: true, timedOut: deadlineHit, failureReasons };
  } catch (e) {
    return { started: 0, failed: total, total, error: String(e) };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!["GET_IMAGE_METADATA", "DOWNLOAD_IMAGES_ZIP", "GET_IMAGE_COLOR_STATS", "PARSE_IMAGE_BYTES"].includes(msg?.type)) return false;
  (async () => {
    try {
    if (msg?.type === "GET_IMAGE_COLOR_STATS") {
      try {
        sendResponse(await getColorStats(msg.url, _sender));
      } catch (e) {
        sendResponse({ error: String(e?.message || e) });
      }
      return;
    }
    if (msg?.type === "PARSE_IMAGE_BYTES") {
      try {
        sendResponse(await parsePageBytes(msg));
      } catch (e) {
        sendResponse({ url: msg.url, headers: {}, fetchInfo: { error: String(e) }, exif: {}, imageInfo: {}, imageDataUrl: '' });
      }
      return;
    }
    if (msg?.type === "GET_IMAGE_METADATA") {
      const url = msg.url;
      const includeDataUrl = Boolean(msg.includeDataUrl);

      try {
        // listOnly: header-only prefix fetch for list rows (never with a data URL).
        sendResponse(msg.listOnly && !includeDataUrl
          ? await getListMetadata(url, _sender)
          : await getMetadata(url, includeDataUrl, _sender));
      } catch (e) {
        sendResponse({ url, headers: {}, fetchInfo: { error: String(e) }, exif: {}, imageInfo: {}, imageDataUrl: '' });
      }
      return;
    }

    if (msg?.type === "DOWNLOAD_IMAGES_ZIP") {
      // R8: one export at a time; a second request is rejected, not queued.
      if (exportRunning) {
        sendResponse({ started: 0, failed: 0, total: Array.isArray(msg.images) ? msg.images.length : 0,
          error: "Export already running", code: "EXPORT_BUSY" });
        return;
      }
      exportRunning = true;
      try {
        sendResponse(await runZipExport(Array.isArray(msg.images) ? msg.images : [], _sender?.tab?.id));
      } finally {
        exportRunning = false;
      }
    }
  } catch (e) {
    console.error('Image Metadata Viewer message handler failed:', e);
    try {
      sendResponse({ error: String(e) });
    } catch {
      // Ignore response delivery issues.
    }
  }
  })();

  return true;
});




