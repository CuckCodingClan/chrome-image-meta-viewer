let overlayRoot = null;
// Shadow host (child of <html>), its open shadow root and the top-layer
// <dialog> that holds overlayRoot (modules/overlay-host.js, R10).
let overlayHost = null;
let overlayShadow = null;
let overlayLayer = null;
let listEl = null;
let listItemsEl = null;
let sortSelectEl = null;
let sortDirectionBtnEl = null;
let filterBarEl = null;
let searchInputEl = null;
let searchModeSelectEl = null;
let showVariantsToggleEl = null;
let detailsEl = null;
let panelEl = null;
let statusEl = null;
let lastScannedImages = [];
let overlayKeyHandler = null;
let overlayClosing = false;
let fullscreenImageOverlayEl = null;
let selectedImageSrc = "";
let wheelSwitchLockedUntil = 0;
let activeMetadataRequestId = 0;
let listRenderToken = 0;
let listHydrationToken = 0;
let listColorHydrationToken = 0;
let listSortKey = "fileName";
// "default" (the key's natural direction), "asc" or "desc"; see compareListItems.
let listSortDirection = "default";
let listSearchQuery = "";
let listSearchMode = "metadata";
const FILTER_TYPES = ["jpeg", "png", "svg", "webp", "gif", "avif", "heif", "jxl", "bmp", "tiff", "ico"];
const previewModes = globalThis.ImageMetaPreviewModes;
// One shared collator: localeCompare(…, options) builds a new one per call.
const listCollator = new Intl.Collator(undefined, { sensitivity: "base" });
const listTypeFilters = new Set(FILTER_TYPES);
const FILTER_LABELS = {
  jpeg: "JPEG",
  png: "PNG",
  svg: "SVG",
  webp: "WEBP",
  gif: "GIF",
  avif: "AVIF",
  heif: "HEIF",
  jxl: "JXL",
  bmp: "BMP",
  tiff: "TIFF",
  ico: "ICO"
};
const filterButtons = new Map();
let availableFilterTypes = new Set();
let showImageVariants = false;
let visibleListImages = [];
const LIST_META_CACHE_MIN = 512;
const LIST_META_CACHE_MAX = 5000;
const LIST_META_FAILURE_TTL_MS = 60000;
const LIST_SEARCH_DEBOUNCE_MS = 120;
let listSearchDebounceTimer = null;
// While rows hydrate, re-sort / re-filter at most this often.
const LIST_REFRESH_INTERVAL_MS = 250;
let listRefreshTimer = null;
// Row elements by canonical src, reused across renders and rescans.
const listRowsByKey = new Map();
let listRowObserver = null;
const imageMetaCache = globalThis.ImageMetaShared.createBoundedCache(LIST_META_CACHE_MIN);
const imageMetaInflight = new Map();
const listMetaFailures = globalThis.ImageMetaShared.createExpiringSet(LIST_META_FAILURE_TTL_MS, LIST_META_CACHE_MAX);
const imageColorStatsCache = globalThis.ImageMetaShared.createBoundedCache(LIST_META_CACHE_MIN);
const imageColorStatsInflight = new Map();
const imageAnalysisCache = globalThis.ImageMetaShared.createBoundedCache(128);
const shared = globalThis.ImageMetaShared;
const metadataQueue = shared.createTaskQueue(4);
const colorAnalysisQueue = shared.createTaskQueue(2);
// Keep a small byte-bounded hot-detail cache to avoid repeated extension IPC,
// base64 serialization and metadata hydration when revisiting nearby images.
const detailMetadataCache = new Map();
const detailMetadataInflight = new Map();
let detailMetadataCacheBytes = 0;
const DETAIL_METADATA_CACHE_BYTES = 24 * 1024 * 1024;
// blob: images (R16/R22). The service worker cannot fetch a page's blob: URLs,
// but this content script can (same document). The bytes go to the worker as
// base64 (extension messages are JSON) and come back in the GET_IMAGE_METADATA
// shape. The preview keeps using the blob: URL itself, so no data URL is made.
const PAGE_BYTES_LIMIT = 32 * 1024 * 1024;
function isBlobUrl(urlText) {
  return /^blob:/i.test(String(urlText || ""));
}

function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  const parts = [];
  for (let i = 0; i < bytes.length; i += 49152) {
    parts.push(btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + 49152))));
  }
  return parts.join("");
}

// -> { base64, contentType, size } or throws with a readable reason.
async function readPageBlob(urlText, limit = PAGE_BYTES_LIMIT) {
  let res;
  try {
    res = await fetch(urlText);
  } catch {
    throw new Error("blob: URL could not be read (revoked or from another document)");
  }
  const blob = await res.blob();
  if (blob.size > limit) throw new Error(`blob: image larger than ${Math.round(limit / 1048576)} MiB`);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { base64: bytesToBase64(bytes), contentType: blob.type || "", size: bytes.byteLength };
}

async function requestBlobMetadata(urlText) {
  try {
    const page = await readPageBlob(urlText);
    return await chrome.runtime.sendMessage({ type: "PARSE_IMAGE_BYTES", url: urlText,
      base64: page.base64, contentType: page.contentType });
  } catch (error) {
    return { url: urlText, headers: {}, fetchInfo: { error: String(error?.message || error) },
      exif: {}, imageInfo: {}, imageDataUrl: "" };
  }
}

function requestImageMetadata(message, priority = false) {
  const key = safeAbsoluteUrl(message.url);
  const cached = detailMetadataCache.get(key);
  if (cached && cached.expires > Date.now()) {
    detailMetadataCache.delete(key);
    detailMetadataCache.set(key, cached);
    return Promise.resolve(message.includeDataUrl ? cached.meta : { ...cached.meta, imageDataUrl: "" });
  }
  if (cached) {
    detailMetadataCache.delete(key);
    detailMetadataCacheBytes -= cached.bytes;
  }
  const inflightKey = `${key}::${Boolean(message.includeDataUrl)}`;
  if (detailMetadataInflight.has(inflightKey)) return detailMetadataInflight.get(inflightKey);
  // state.started tells clearQueuedListWork() which requests are only queued.
  const state = { started: false };
  const request = metadataQueue.run(() => {
    state.started = true;
    return isBlobUrl(message.url) ? requestBlobMetadata(message.url) : chrome.runtime.sendMessage(message);
  }, priority, inflightKey).then((meta) => {
    if (message.includeDataUrl && meta?.fetchInfo?.ok === true && !meta.error &&
        !/(?:^|,)\s*(?:no-store|no-cache)\b/i.test(String(meta.headers?.["cache-control"] || ""))) {
      const bytes = JSON.stringify(meta).length * 2;
      if (bytes <= DETAIL_METADATA_CACHE_BYTES) {
        const previous = detailMetadataCache.get(key);
        if (previous) { detailMetadataCache.delete(key); detailMetadataCacheBytes -= previous.bytes; }
        detailMetadataCache.set(key, { meta, bytes, expires: Date.now() + 60000 });
        detailMetadataCacheBytes += bytes;
        while (detailMetadataCache.size > 32 || detailMetadataCacheBytes > DETAIL_METADATA_CACHE_BYTES) {
          const oldest = detailMetadataCache.keys().next().value;
          detailMetadataCacheBytes -= detailMetadataCache.get(oldest).bytes;
          detailMetadataCache.delete(oldest);
        }
      }
    }
    return meta;
  }).finally(() => {
    if (detailMetadataInflight.get(inflightKey) === request) detailMetadataInflight.delete(inflightKey);
  });
  detailMetadataInflight.set(inflightKey, request);
  request.imvState = state;
  return request;
}
const scopes = globalThis.ImageMetaScopes;
const EMPTY_LIST_META = { date: "", copyright: "", fileType: "", width: 0, height: 0, fileSize: 0 };
const EMPTY_COLOR_STATS = { brightness: -1, saturation: -1, hue: -1 };
const scanner = globalThis.ImageMetaScanner;

function collectImages() {
  if (!scanner?.collectImages) return [];
  return scanner.collectImages(document, window.location.href);
}

function safeAbsoluteUrl(urlText) {
  try {
    return new URL(urlText, window.location.href).href;
  } catch {
    return urlText;
  }
}

// Every URL a page <img> can render: currentSrc, src, all srcset candidates and
// its <picture><source> candidates, absolutized against the element's document.
function getRenderableUrlsForImgElement(imgEl) {
  const base = imgEl.ownerDocument?.baseURI || window.location.href;
  const out = new Set();
  const add = (value) => {
    const text = String(value || "").trim();
    if (!text) return;
    try { out.add(new URL(text, base).href); } catch { /* ignore invalid */ }
  };
  add(imgEl.currentSrc);
  add(imgEl.src);
  const parse = scanner?.parseSrcset || (() => []);
  const srcsetOf = (el) => {
    for (const name of ["srcset", "data-srcset", "data-lazy-srcset", "data-original-set"]) {
      for (const candidate of parse(el.getAttribute?.(name) || "")) add(candidate.url);
    }
  };
  srcsetOf(imgEl);
  for (const name of ["data-src", "data-lazy-src", "data-original"]) add(imgEl.getAttribute?.(name));
  const parent = imgEl.parentElement;
  if (parent && String(parent.tagName || "").toLowerCase() === "picture") {
    for (const source of parent.querySelectorAll?.("source") || []) {
      srcsetOf(source);
      add(source.getAttribute?.("src"));
    }
  }
  return out;
}

// Finds the scan entry for a context-menu srcUrl. The scanner keeps the largest
// srcset/variant candidate, so the clicked (rendered) URL is matched against
// exact URLs, then variant group keys, then every candidate of the <img> that
// rendered it.
function findImageBySrc(images, srcUrl) {
  const target = safeAbsoluteUrl(srcUrl);
  const exact = images.find((img) => safeAbsoluteUrl(img.src) === target) ||
    images.find((img) => img.src === srcUrl);
  if (exact) return exact;
  const groupKeyOf = (url) => scanner?.getNormalizedImageGroupKey?.(url, window.location.href) || safeAbsoluteUrl(url);
  const targetGroup = groupKeyOf(target);
  const byGroup = images.find((img) => groupKeyOf(img.src) === targetGroup);
  if (byGroup) return byGroup;
  let pageImages = [];
  try { pageImages = Array.from(document.querySelectorAll?.("img") || []); } catch { pageImages = []; }
  for (const imgEl of pageImages) {
    if (imgEl.closest?.("#imv-overlay-root")) continue;
    const urls = getRenderableUrlsForImgElement(imgEl);
    if (!urls.has(target)) continue;
    const groups = new Set(Array.from(urls, groupKeyOf));
    const match = images.find((img) => urls.has(safeAbsoluteUrl(img.src))) ||
      images.find((img) => groups.has(groupKeyOf(img.src)));
    if (match) return match;
  }
  return null;
}

function hasCrossOriginFrames() {
  try {
    for (const frame of document.querySelectorAll?.("iframe, frame") || []) {
      try {
        if (!frame.contentDocument) return true;
      } catch {
        return true;
      }
    }
  } catch { /* ignore */ }
  return false;
}

function getFileName(urlText) {
  return shared.getFileName(urlText, window.location.href);
}

function isUnknownFileName(name) {
  return !name || name === "(image)";
}

function getDisplayName(urlText) {
  const name = getFileName(urlText);
  if (!isUnknownFileName(name)) return name;
  try {
    const u = new URL(urlText, window.location.href);
    if (u.hostname) return `[${u.hostname}]`;
  } catch {
    // ignore
  }
  return "Unknown image";
}

function getSourceHost(urlText) {
  try {
    const u = new URL(urlText, window.location.href);
    return u.host || u.hostname || "";
  } catch {
    return "";
  }
}

function toListMetadata(meta) {
  return shared.toListMetadata(meta);
}

async function getListMetadataForImage(srcUrl) {
  const key = safeAbsoluteUrl(srcUrl);

  if (imageMetaCache.has(key)) return imageMetaCache.get(key);
  if (imageMetaInflight.has(key)) return imageMetaInflight.get(key);
  // Recently failed: answer from the negative cache instead of refetching on
  // every keystroke, sort or filter change.
  if (listMetaFailures.has(key)) return { ...EMPTY_LIST_META };

  const request = requestImageMetadata({ type: "GET_IMAGE_METADATA", url: srcUrl, listOnly: true });
  const promise = request
    .then((meta) => {
      if (meta?.error || meta?.fetchInfo?.error || meta?.fetchInfo?.ok === false) {
        throw new Error(meta?.error || meta?.fetchInfo?.error || "Image fetch failed");
      }
      const listMeta = toListMetadata(meta || {});
      imageMetaCache.set(key, listMeta);
      if (imageMetaInflight.get(key) === promise) imageMetaInflight.delete(key);
      return listMeta;
    })
    .catch((error) => {
      const empty = { ...EMPTY_LIST_META };
      if (imageMetaInflight.get(key) === promise) imageMetaInflight.delete(key);
      // Cancellation (close/rescan) is not a failure. Real failures are cached
      // briefly so they are retried after the TTL or an explicit rescan.
      if (error?.name !== "AbortError") listMetaFailures.add(key);
      return empty;
    });

  promise.imvState = request.imvState;
  imageMetaInflight.set(key, promise);
  return promise;
}

function getCachedListMetadataForImage(srcUrl) {
  const key = safeAbsoluteUrl(srcUrl);
  return imageMetaCache.get(key) || EMPTY_LIST_META;
}

// List metadata is ~1 KB per image: size the cache to the scan so a large page
// never evicts rows it still shows (which used to refetch them on every render).
function sizeListMetaCache(scannedCount) {
  const wanted = Math.max(LIST_META_CACHE_MIN, Math.min(LIST_META_CACHE_MAX, Math.ceil((Number(scannedCount) || 0) * 1.25)));
  if (imageMetaCache.limit !== wanted) imageMetaCache.resize(wanted);
  if (imageColorStatsCache.limit !== wanted) imageColorStatsCache.resize(wanted);
}

// Known = cached metadata or a recent failure; known rows are never re-requested
// by search, sort or filter changes.
function isListMetaKnown(key) {
  return imageMetaCache.has(key) || listMetaFailures.has(key);
}

// Drops queued (not yet started) list work, e.g. on rescan or close. The
// in-flight maps are pruned synchronously too: the rejected promises settle
// later, and a new scan must not pick them up as "already requested".
function clearQueuedListWork() {
  metadataQueue.clear();
  colorAnalysisQueue.clear();
  for (const map of [detailMetadataInflight, imageMetaInflight, imageColorStatsInflight]) {
    for (const [key, pending] of Array.from(map)) {
      if (!pending?.imvState?.started) map.delete(key);
    }
  }
}

function isColorSortKey(value) {
  return value === "brightness" || value === "saturation" || value === "hue";
}

function getCachedColorStatsForImage(srcUrl) {
  const key = safeAbsoluteUrl(srcUrl);
  return imageColorStatsCache.get(key) || EMPTY_COLOR_STATS;
}

function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

// Bound image decoding waits so an unresponsive resource cannot stall hydration.
function loadAnalysisImage(sourceUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    if (!String(sourceUrl || "").startsWith("data:")) img.crossOrigin = "anonymous";
    const finish = (error) => {
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      if (error) { img.removeAttribute("src"); reject(error); }
      else resolve(img);
    };
    const timer = setTimeout(() => finish(new Error("image load timed out")), 15000);
    img.onload = () => finish();
    img.onerror = () => finish(new Error("image load failed"));
    img.src = sourceUrl;
  });
}

// Page-side decode (fallback path): SVG, blob:/data: images and anything the
// service worker could not decode. Same formula as the worker
// (modules/color-stats.js), on a 96 px sample.
async function computeColorStatsFromSource(sourceUrl) {
  const lib = globalThis.ImageMetaColorStats;
  if (!lib) return { ...EMPTY_COLOR_STATS };
  try {
    const img = await loadAnalysisImage(sourceUrl);
    const size = lib.sampleSize(img.naturalWidth, img.naturalHeight);
    if (!size) return { ...EMPTY_COLOR_STATS };
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { ...EMPTY_COLOR_STATS };
    ctx.drawImage(img, 0, 0, size.width, size.height);
    return lib.computeFromPixels(ctx.getImageData(0, 0, size.width, size.height).data);
  } catch {
    return { ...EMPTY_COLOR_STATS };
  }
}

function isPageOnlyUrl(urlText) {
  return /^(?:blob|data):/i.test(String(urlText || ""));
}

// Colour stats for the list sort. http(s) images: the service worker decodes a
// small bitmap and answers with three numbers (P5). Fallback (SVG, decode
// errors): the old full data-URL path. Neither answer goes into the detail cache.
async function requestColorStats(srcUrl) {
  if (isPageOnlyUrl(srcUrl)) return computeColorStatsFromSource(srcUrl);
  let reply = null;
  try {
    reply = await chrome.runtime.sendMessage({ type: "GET_IMAGE_COLOR_STATS", url: srcUrl });
  } catch {
    reply = null;
  }
  if (reply && !reply.error && Number.isFinite(reply.brightness)) {
    return { brightness: reply.brightness, saturation: reply.saturation, hue: reply.hue };
  }
  const meta = await chrome.runtime.sendMessage({ type: "GET_IMAGE_METADATA", url: srcUrl, includeDataUrl: true });
  return computeColorStatsFromSource(meta?.imageDataUrl || srcUrl);
}

async function getColorStatsForImage(srcUrl) {
  const key = safeAbsoluteUrl(srcUrl);
  if (imageColorStatsCache.has(key)) return imageColorStatsCache.get(key);
  if (imageColorStatsInflight.has(key)) return imageColorStatsInflight.get(key);

  const state = { started: false };
  const promise = colorAnalysisQueue.run(() => {
    state.started = true;
    return requestColorStats(srcUrl);
  })
    .then((stats) => {
      imageColorStatsCache.set(key, stats || { ...EMPTY_COLOR_STATS });
      if (imageColorStatsInflight.get(key) === promise) imageColorStatsInflight.delete(key);
      return imageColorStatsCache.get(key);
    })
    .catch(() => {
      const empty = { ...EMPTY_COLOR_STATS };
      // A retry after reopening should be allowed.
      if (imageColorStatsInflight.get(key) === promise) imageColorStatsInflight.delete(key);
      return empty;
    });

  promise.imvState = state;
  imageColorStatsInflight.set(key, promise);
  return promise;
}

function toPositiveNumber(value) {
  return Math.max(0, Number(value) || 0);
}

function compareFileNames(aName, bName) {
  return listCollator.compare(aName, bName);
}

const COMMON_ASPECT_RATIOS = [
  [1, 1], [5, 4], [4, 3], [3, 2], [16, 10], [16, 9], [2, 1], [21, 9], [3, 1], [4, 1]
];

function greatestCommonDivisor(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) [x, y] = [y, x % y];
  return x;
}

// Landscape-first ratio text: common ratios within 1% ("3:2", portrait "2:3"),
// else the gcd-reduced "W:H" when both terms are <= 50, else "2.37:1" / "1:2.37".
function formatAspectRatio(width, height) {
  const w = toPositiveNumber(width);
  const h = toPositiveNumber(height);
  if (!w || !h) return "";
  const portrait = h > w;
  const ratio = Math.max(w, h) / Math.min(w, h);
  let best = null;
  for (const [a, b] of COMMON_ASPECT_RATIOS) {
    const error = Math.abs(ratio / (a / b) - 1);
    if (error <= 0.01 && (!best || error < best.error)) best = { a, b, error };
  }
  if (best) return portrait ? `${best.b}:${best.a}` : `${best.a}:${best.b}`;
  if (Number.isInteger(w) && Number.isInteger(h)) {
    const divisor = greatestCommonDivisor(w, h);
    const rw = w / divisor;
    const rh = h / divisor;
    if (rw <= 50 && rh <= 50) return `${rw}:${rh}`;
  }
  const decimal = shared.formatNumber(ratio, 2);
  return portrait ? `1:${decimal}` : `${decimal}:1`;
}

function formatFileSize(bytes) {
  const size = Number(bytes) || 0;
  if (!Number.isFinite(size) || size <= 0) return "";
  if (size < 1024) return `${Math.round(size)} B`;
  const kb = size / 1024;
  if (kb < 1024) return `${shared.formatNumber(kb, 1, 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${shared.formatNumber(mb, 2, 2)} MB`;
  const gb = mb / 1024;
  return `${shared.formatNumber(gb, 2, 2)} GB`;
}

// Display labels for key/value rows. Data keys (row data-key, copy, tests) stay
// the raw camelCase names; only the visible key text is relabelled. Keys not
// listed are humanized ("bitDepthPerChannel" -> "Bit depth per channel");
// keys that already read as labels ("Captured", "XMP Title") stay as they are.
const KV_LABELS = {
  fileName: "File name",
  alt: "Alt text",
  host: "Host",
  sourceUrl: "Source URL",
  dimensions: "Dimensions",
  aspectRatio: "Aspect ratio",
  format: "Format",
  width: "Width",
  height: "Height",
  animationDurationMs: "Animation duration (ms)",
  yCbCrPositioning: "YCbCr positioning",
  jpegSubsampling: "JPEG subsampling"
};
const KV_LABEL_ACRONYMS = new Set(["url", "dpi", "exif", "xmp", "iptc", "icc", "gps", "jpeg", "png", "id", "iso", "rgb", "hdr"]);

function humanizeKey(key) {
  const text = String(key ?? "");
  if (!/^[a-z][a-zA-Z0-9]*$/.test(text)) return text;
  const words = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(" ")
    .map((word) => (KV_LABEL_ACRONYMS.has(word.toLowerCase()) ? word.toUpperCase() : word.toLowerCase()));
  const first = words[0];
  if (first && first !== first.toUpperCase()) words[0] = first.charAt(0).toUpperCase() + first.slice(1);
  return words.join(" ");
}

function getKvLabel(key) {
  return Object.prototype.hasOwnProperty.call(KV_LABELS, key) ? KV_LABELS[key] : humanizeKey(key);
}

// Long single-line values are ellipsized in CSS; the full text shows on hover.
const KV_FULL_TEXT_ON_HOVER = new Set(["fileName", "host", "sourceUrl"]);

function applyKvLabels(root) {
  for (const row of root?.querySelectorAll?.(".imv-kv-row") || []) {
    const keyEl = row.querySelector(".imv-kv-key");
    if (!keyEl || keyEl.dataset.labelled) continue;
    const key = row.dataset.key || keyEl.textContent;
    keyEl.textContent = getKvLabel(key);
    keyEl.dataset.labelled = "1";
    const valueEl = row.querySelector(".imv-kv-value");
    if (valueEl && !valueEl.title && KV_FULL_TEXT_ON_HOVER.has(key)) valueEl.title = valueEl.textContent;
  }
}

function createKeyValueSection(title, entries) {
  const card = shared.createKeyValueSection(document, title, entries, "imv-");
  applyKvLabels(card);
  return card;
}

// One key/value row from a photo-fields row descriptor { key, label, value, copyValue, link, chips, title }.
// data-key keeps the stable field key; data-copy-value is what click-to-copy puts on the clipboard.
function createPhotoRow(item) {
  const row = document.createElement("div");
  row.className = "imv-kv-row";
  row.dataset.key = item.key;
  row.dataset.copyValue = item.copyValue || item.value;
  const keyEl = document.createElement("div");
  keyEl.className = "imv-kv-key";
  keyEl.textContent = item.label;
  const valueEl = document.createElement("div");
  valueEl.className = "imv-kv-value";
  if (item.chips?.length) {
    valueEl.classList.add("imv-chip-list");
    for (const word of item.chips) {
      const chip = document.createElement("span");
      chip.className = "imv-chip";
      chip.textContent = word;
      valueEl.appendChild(chip);
    }
  } else {
    const text = document.createElement("span");
    text.className = "imv-kv-text";
    text.textContent = item.value;
    valueEl.appendChild(text);
  }
  if (item.title) {
    valueEl.title = item.title;
    valueEl.setAttribute("aria-label", `${item.value} (${item.title})`);
  }
  if (item.link?.href) {
    const link = document.createElement("a");
    // imv-link-value: the row's click-to-copy handler leaves link clicks alone.
    link.className = "imv-map-link imv-link-value";
    link.href = item.link.href;
    link.target = "_blank";
    link.rel = "noopener";
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener");
    link.textContent = item.link.text || "Open";
    valueEl.appendChild(link);
  }
  row.appendChild(keyEl);
  row.appendChild(valueEl);
  return row;
}

function createPhotoSection(title, rows, className) {
  const card = document.createElement("section");
  card.className = "imv-section-card";
  if (className) card.classList.add(className);
  const heading = document.createElement("h3");
  heading.className = "imv-section-title";
  heading.textContent = title;
  card.appendChild(heading);
  const list = document.createElement("div");
  list.className = "imv-kv-list";
  for (const item of rows) list.appendChild(createPhotoRow(item));
  card.appendChild(list);
  return card;
}

// Compact summary at the top of the details; a file without camera EXIF gets one muted line
// instead of empty camera/exposure sections. Returns null when there is nothing to show.
function createPhotoSummaryCard(details) {
  if (!details.summary.length && details.hasCameraData) return null;
  const card = document.createElement("section");
  card.className = "imv-section-card imv-photo-summary";
  const heading = document.createElement("h3");
  heading.className = "imv-section-title";
  heading.textContent = "Summary";
  card.appendChild(heading);
  if (!details.hasCameraData) {
    const note = document.createElement("div");
    note.className = "imv-empty-note imv-no-camera-note";
    note.textContent = "No camera metadata in this file";
    card.appendChild(note);
  }
  if (details.summary.length) {
    const list = document.createElement("div");
    list.className = "imv-kv-list";
    for (const item of details.summary) list.appendChild(createPhotoRow(item));
    card.appendChild(list);
  }
  return card;
}

function formatPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return `${shared.formatNumber(n, 1)}%`;
}

function formatHueDegrees(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return "";
  return `${Math.round(n)}deg`;
}

function formatRangePercent(minValue, maxValue) {
  const min = Number(minValue);
  const max = Number(maxValue);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return "";
  return `${Math.round(min)}-${Math.round(max)}%`;
}

function describeColorBalance(redPercent, greenPercent, bluePercent) {
  const r = Number(redPercent);
  const g = Number(greenPercent);
  const b = Number(bluePercent);
  if (![r, g, b].every((value) => Number.isFinite(value))) return "";
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  if (spread < 3) return "Neutral";
  if (r > g + 2 && r > b + 2) return "Warm";
  if (b > r + 2 && b > g + 2) return "Cool";
  if (g > r + 2 && g > b + 2) return "Green Cast";
  if (r > g && b > g) return "Magenta Cast";
  if (r > b && g > b) return "Yellow Bias";
  if (b > r && g > r) return "Cyan Bias";
  return "Mixed";
}

function createInlineKeyValueList(entries) {
  const list = document.createElement("div");
  list.className = "imv-kv-list";
  for (const [key, value] of Object.entries(entries || {})) {
    if (value == null || value === "") continue;
    const row = document.createElement("div");
    row.className = "imv-kv-row";

    const keyEl = document.createElement("div");
    keyEl.className = "imv-kv-key";
    keyEl.textContent = key;

    const valueEl = document.createElement("div");
    valueEl.className = "imv-kv-value";
    valueEl.textContent = value;

    row.appendChild(keyEl);
    row.appendChild(valueEl);
    list.appendChild(row);
  }
  applyKvLabels(list);
  markCopyableKvRows(list);
  return list.childElementCount ? list : null;
}

function createRawMetadataSection(title, value) {
  if (!value || typeof value !== "object") return null;
  const keys = Object.keys(value);
  if (!keys.length) return null;

  const card = document.createElement("section");
  card.className = "imv-section-card";

  const heading = document.createElement("h3");
  heading.className = "imv-section-title";
  heading.textContent = title;
  card.appendChild(heading);

  const pre = document.createElement("pre");
  pre.className = "imv-raw-metadata";
  pre.textContent = JSON.stringify(value, null, 2);
  card.appendChild(pre);

  return card;
}

function createImageAnalysisCard() {
  const card = document.createElement("section");
  card.className = "imv-section-card";

  const heading = document.createElement("h3");
  heading.className = "imv-section-title";
  heading.textContent = "Image Analysis";
  card.appendChild(heading);

  const body = document.createElement("div");
  body.className = "imv-analysis-body";
  const note = document.createElement("div");
  note.className = "imv-empty-note";
  note.textContent = "Analyzing image pixels...";
  body.appendChild(note);
  card.appendChild(body);

  return { card, body };
}

function renderImageAnalysisCard(target, analysis) {
  if (!target) return;
  target.innerHTML = "";

  if (!analysis) {
    const note = document.createElement("div");
    note.className = "imv-empty-note";
    note.textContent = "Image analysis is not available for this file.";
    target.appendChild(note);
    return;
  }

  const overviewList = createInlineKeyValueList({
    "Transparency": analysis.hasAlpha ? "Yes" : "No",
    "Fully Transparent": analysis.hasAlpha ? formatPercent(analysis.transparentPercent) : "",
    "Partially Transparent": analysis.hasAlpha ? formatPercent(analysis.translucentPercent) : "",
    "Fully Opaque": analysis.hasAlpha ? formatPercent(analysis.opaquePercent) : "",
    "Avg Brightness": formatPercent(analysis.brightness),
    "Avg Saturation": formatPercent(analysis.saturation),
    "Avg Hue": formatHueDegrees(analysis.hue),
    "Luma Range": formatRangePercent(analysis.lumaMinPercent, analysis.lumaMaxPercent),
    "Shadow Area": formatPercent(analysis.shadowPercent),
    "Highlight Area": formatPercent(analysis.highlightPercent),
    "Black Clip": formatPercent(analysis.blackClipPercent),
    "White Clip": formatPercent(analysis.whiteClipPercent)
  });
  if (overviewList) target.appendChild(overviewList);

  appendAnalysisGrid(target, "Structure", [
    { label: "Contrast", value: formatPercent(analysis.contrastPercent),
      title: "RMS contrast: standard deviation of luma (Rec. 709), as % of full scale." },
    { label: "Tonal Range", value: formatPercent(analysis.tonalRangePercent),
      title: "Spread between the 1st and 99th luma percentile, as % of full scale (the darkest and brightest 1% are ignored)." },
    { label: "Edge Density", value: formatPercent(analysis.edgeDensityPercent),
      title: `Share of neighbouring pixels on a ${ANALYSIS_SAMPLE_EDGE} px sample whose largest R, G or B step (|dx| + |dy|) is at least ${globalThis.ImageMetaColorStats.EDGE_THRESHOLD} of 255.` }
  ]);

  const avgTitle = "Average channel value of the visible pixels (alpha-weighted), as % of 255.";
  const peakTitle = "Highest channel value of any visible pixel, as % of 255.";
  appendAnalysisGrid(target, "Channels", [
    { label: "Color Balance", value: analysis.colorBalance || "", wide: true,
      title: "From the average R, G and B: Neutral when they differ by less than 3 points; otherwise the channel(s) that lead by more than 2 points." },
    { label: "Avg Red", value: formatPercent(analysis.redAveragePercent), title: avgTitle },
    { label: "Avg Green", value: formatPercent(analysis.greenAveragePercent), title: avgTitle },
    { label: "Avg Blue", value: formatPercent(analysis.blueAveragePercent), title: avgTitle },
    { label: "Peak Red", value: formatPercent(analysis.redPeakPercent), title: peakTitle },
    { label: "Peak Green", value: formatPercent(analysis.greenPeakPercent), title: peakTitle },
    { label: "Peak Blue", value: formatPercent(analysis.bluePeakPercent), title: peakTitle }
  ]);

  if (Array.isArray(analysis.dominantColors) && analysis.dominantColors.length) {
    const paletteHeading = document.createElement("div");
    paletteHeading.className = "imv-analysis-subtitle";
    paletteHeading.textContent = "Dominant Colors";
    target.appendChild(paletteHeading);

    const palette = document.createElement("div");
    palette.className = "imv-analysis-palette";
    for (const color of analysis.dominantColors) {
      const coverage = formatPercent(color.coveragePercent);
      const idleTitle = `${color.hex}${coverage ? `, ${coverage} of the image` : ""} (average colour of these pixels). Click to copy.`;
      const swatch = document.createElement("button");
      swatch.className = "imv-palette-swatch";
      swatch.type = "button";
      swatch.style.background = color.hex;
      swatch.style.color = getReadableTextColor(color.hex);
      swatch.style.flexDirection = "column";
      swatch.style.alignItems = "flex-start";
      swatch.style.justifyContent = "flex-end";
      swatch.title = idleTitle;
      swatch.setAttribute("aria-label", `Copy color ${color.hex}${coverage ? `, ${coverage}` : ""}`);

      const label = document.createElement("span");
      label.className = "imv-palette-label";
      label.textContent = color.hex;
      swatch.appendChild(label);
      if (coverage) {
        const share = document.createElement("span");
        share.className = "imv-palette-label imv-palette-coverage";
        share.style.fontWeight = "500";
        share.style.opacity = "0.85";
        share.textContent = coverage;
        swatch.appendChild(share);
      }

      swatch.addEventListener("click", async () => {
        const copied = await copyTextToClipboard(color.hex);
        const message = copied ? `Copied ${color.hex}` : `Could not copy ${color.hex}`;
        swatch.title = message;
        setStatusMessage(message);
        window.setTimeout(() => {
          if (!swatch.isConnected) return;
          swatch.title = idleTitle;
        }, 1200);
      });

      palette.appendChild(swatch);
    }
    target.appendChild(palette);
  }
}

// One titled grid of analysis metrics; `title` is the hover explanation and
// `wide` spans the whole row.
function appendAnalysisGrid(target, heading, entries) {
  const grid = document.createElement("div");
  grid.className = "imv-analysis-grid";
  for (const entry of entries) {
    if (!entry.value) continue;
    const item = document.createElement("div");
    item.className = "imv-analysis-grid-item";
    if (entry.title) item.title = entry.title;
    if (entry.wide) item.style.gridColumn = "1 / -1";

    const label = document.createElement("div");
    label.className = "imv-analysis-grid-label";
    label.textContent = entry.label;

    const value = document.createElement("div");
    value.className = "imv-analysis-grid-value";
    value.textContent = entry.value;

    item.appendChild(label);
    item.appendChild(value);
    grid.appendChild(item);
  }
  if (!grid.childElementCount) return;
  const subtitle = document.createElement("div");
  subtitle.className = "imv-analysis-subtitle";
  subtitle.textContent = heading;
  target.appendChild(subtitle);
  target.appendChild(grid);
}

async function copyTextToClipboard(text) {
  const value = String(text || "").trim();
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {}

  try {
    const input = document.createElement("textarea");
    input.value = value;
    input.setAttribute("readonly", "");
    input.style.position = "fixed";
    input.style.opacity = "0";
    // Inside the overlay when open: the page behind the modal top layer is inert,
    // so a textarea in <body> could not take focus.
    const container = overlayRoot || document.body || document.documentElement;
    const previousFocus = overlayShadow?.activeElement || null;
    container.appendChild(input);
    input.focus();
    input.select();
    const copied = document.execCommand("copy");
    input.remove();
    try { previousFocus?.focus?.({ preventScroll: true }); } catch { /* ignore */ }
    return Boolean(copied);
  } catch {
    return false;
  }
}

function getReadableTextColor(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!match) return "#F3F7FB";
  const value = match[1];
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance > 0.58 ? "#15171A" : "#F3F7FB";
}

function analyzePixelSourceData(data, width = 0, height = 0) {
  if (!data || !data.length) return null;

  const sampleWidth = Math.max(0, Number(width) || 0);
  const sampleHeight = Math.max(0, Number(height) || 0);
  let visiblePixels = 0;
  let alphaWeightSum = 0;
  let transparentPixels = 0;
  let translucentPixels = 0;
  let opaquePixels = 0;
  let lumSum = 0;
  let lumSqSum = 0;
  let satSum = 0;
  let hueX = 0;
  let hueY = 0;
  let hueWeight = 0;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let rPeak = 0;
  let gPeak = 0;
  let bPeak = 0;
  let lumaMin = 255;
  let lumaMax = 0;
  let shadowPixels = 0;
  let highlightPixels = 0;
  let blackClipPixels = 0;
  let whiteClipPixels = 0;
  const colorLib = globalThis.ImageMetaColorStats;
  const buckets = colorLib.createColorBuckets();
  const lumaHistogram = new Uint32Array(256);

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a <= 0) {
      transparentPixels += 1;
      continue;
    }

    visiblePixels += 1;
    if (a >= 250) opaquePixels += 1;
    else translucentPixels += 1;

    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const alphaWeight = a / 255;
    alphaWeightSum += alphaWeight;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const hsv = rgbToHsv(r, g, b);

    lumaHistogram[Math.min(255, Math.round(lum))] += 1;
    rSum += r * alphaWeight;
    gSum += g * alphaWeight;
    bSum += b * alphaWeight;
    rPeak = Math.max(rPeak, r);
    gPeak = Math.max(gPeak, g);
    bPeak = Math.max(bPeak, b);
    lumaMin = Math.min(lumaMin, lum);
    lumaMax = Math.max(lumaMax, lum);
    if (lum <= 64) shadowPixels += 1;
    if (lum >= 192) highlightPixels += 1;
    if (lum <= 8) blackClipPixels += 1;
    if (lum >= 247) whiteClipPixels += 1;

    lumSum += lum * alphaWeight;
    lumSqSum += lum * lum * alphaWeight;
    satSum += hsv.s * alphaWeight;
    if (hsv.s > 0.01) {
      const rad = (hsv.h * Math.PI) / 180;
      const weight = hsv.s * alphaWeight;
      hueX += Math.cos(rad) * weight;
      hueY += Math.sin(rad) * weight;
      hueWeight += weight;
    }

    buckets.add(r, g, b, alphaWeight);
  }

  const totalPixels = visiblePixels + transparentPixels;
  if (!totalPixels) return null;

  const edgeDensityPercent = colorLib.edgeDensityPercent(data, sampleWidth, sampleHeight);
  // 1st and 99th luma percentiles of the visible pixels (Tonal Range = their spread).
  const lumaPercentile = (fraction) => {
    const target = Math.max(1, Math.ceil(visiblePixels * fraction));
    let seen = 0;
    for (let v = 0; v < 256; v += 1) {
      seen += lumaHistogram[v];
      if (seen >= target) return v;
    }
    return 255;
  };
  const lumaP1 = visiblePixels ? lumaPercentile(0.01) : 0;
  const lumaP99 = visiblePixels ? lumaPercentile(0.99) : 0;

  let hue = -1;
  if (hueWeight > 0) {
    const deg = (Math.atan2(hueY, hueX) * 180) / Math.PI;
    hue = (deg + 360) % 360;
  }

  const dominantColors = colorLib.summarizeColorBuckets(buckets);

  const avgLum = visiblePixels ? lumSum / alphaWeightSum : 0;
  const lumVariance = visiblePixels ? Math.max(0, lumSqSum / alphaWeightSum - avgLum * avgLum) : 0;
  const redAveragePercent = visiblePixels ? (rSum / alphaWeightSum / 255) * 100 : -1;
  const greenAveragePercent = visiblePixels ? (gSum / alphaWeightSum / 255) * 100 : -1;
  const blueAveragePercent = visiblePixels ? (bSum / alphaWeightSum / 255) * 100 : -1;

  return {
    visiblePixels,
    hasAlpha: transparentPixels > 0 || translucentPixels > 0,
    transparentPercent: (transparentPixels / totalPixels) * 100,
    translucentPercent: (translucentPixels / totalPixels) * 100,
    opaquePercent: (opaquePixels / totalPixels) * 100,
    brightness: visiblePixels ? (lumSum / alphaWeightSum / 255) * 100 : -1,
    saturation: visiblePixels ? (satSum / alphaWeightSum) * 100 : -1,
    hue,
    contrastPercent: Math.sqrt(lumVariance) / 255 * 100,
    tonalRangePercent: visiblePixels ? ((lumaP99 - lumaP1) / 255) * 100 : -1,
    edgeDensityPercent,
    colorBalance: describeColorBalance(redAveragePercent, greenAveragePercent, blueAveragePercent),
    lumaMinPercent: visiblePixels ? (lumaMin / 255) * 100 : -1,
    lumaMaxPercent: visiblePixels ? (lumaMax / 255) * 100 : -1,
    shadowPercent: visiblePixels ? (shadowPixels / visiblePixels) * 100 : -1,
    highlightPercent: visiblePixels ? (highlightPixels / visiblePixels) * 100 : -1,
    blackClipPercent: visiblePixels ? (blackClipPixels / visiblePixels) * 100 : -1,
    whiteClipPercent: visiblePixels ? (whiteClipPixels / visiblePixels) * 100 : -1,
    redAveragePercent,
    greenAveragePercent,
    blueAveragePercent,
    redPeakPercent: (rPeak / 255) * 100,
    greenPeakPercent: (gPeak / 255) * 100,
    bluePeakPercent: (bPeak / 255) * 100,
    dominantColors
  };
}

const ANALYSIS_SAMPLE_EDGE = 256;
function computeImageAnalysisFromImage(img) {
  try {
    if (!img.naturalWidth || !img.naturalHeight) return null;
    // 256 px with high-quality (area-averaging) smoothing: the default bilinear
    // downscale point-samples a 3000 px image and skips thin lines, so edges vanish.
    const size = globalThis.ImageMetaColorStats.sampleSize(img.naturalWidth, img.naturalHeight, ANALYSIS_SAMPLE_EDGE);
    if (!size) return null;
    const { width: w, height: h } = size;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, w, h);
    return analyzePixelSourceData(ctx.getImageData(0, 0, w, h).data, w, h);
  } catch {
    return null;
  }
}

function queueImageAnalysis(target, previewImage, sourceUrl) {
  if (!target) return;
  const sourceKey = safeAbsoluteUrl(sourceUrl);
  target.dataset.analysisSource = sourceKey;
  const run = () => {
    if (!target.isConnected || target.dataset.analysisSource !== sourceKey) return;
    const cached = imageAnalysisCache.get(sourceKey);
    let analysis = cached?.expires > Date.now() ? cached.analysis : null;
    if (!analysis) {
      // Reuse the already-decoded preview instead of allocating/loading a
      // second full-resolution Image solely for a 96px analysis sample.
      analysis = computeImageAnalysisFromImage(previewImage);
      if (analysis) imageAnalysisCache.set(sourceKey, { analysis, expires: Date.now() + 60000 });
    }
    renderImageAnalysisCard(target, analysis);
  };
  const schedule = () => {
    if (window.requestIdleCallback) window.requestIdleCallback(run, { timeout: 250 });
    else setTimeout(run, 0);
  };
  if (previewImage.complete && previewImage.naturalWidth > 0) schedule();
  else {
    previewImage.addEventListener("load", schedule, { once: true });
    previewImage.addEventListener("error", () => {
      if (target.isConnected) renderImageAnalysisCard(target, null);
    }, { once: true });
  }
}

function selectAdjacentImage(step) {
  const source = visibleListImages.length ? visibleListImages : lastScannedImages;
  if (!source.length) return false;
  const selectedAbsolute = selectedImageSrc ? safeAbsoluteUrl(selectedImageSrc) : "";
  let idx = source.findIndex((x) => safeAbsoluteUrl(x.src) === selectedAbsolute);
  if (idx < 0) idx = 0;

  const nextIdx = Math.max(0, Math.min(source.length - 1, idx + step));
  if (nextIdx === idx) return false;

  const nextImage = source[nextIdx];
  updateSelectedRow(nextImage.src);
  loadAndShowMetadata(nextImage);
  return true;
}

function onDetailWheelSwitch(event) {
  if (!overlayRoot || !lastScannedImages.length) return;
  if (Math.abs(event.deltaY) < 1) return;

  const now = performance.now();
  if (now < wheelSwitchLockedUntil) {
    event.preventDefault();
    return;
  }

  const step = event.deltaY > 0 ? 1 : -1;
  const moved = selectAdjacentImage(step);
  if (moved) {
    wheelSwitchLockedUntil = now + 140;
    event.preventDefault();
  }
}

function attachDetailWheelSwitch(targets) {
  for (const el of targets) {
    if (!el) continue;
    el.addEventListener("wheel", onDetailWheelSwitch, { passive: false });
  }
}

function setStatusMessage(message) {
  if (!statusEl) return;
  const text = String(message || '').trim();
  statusEl.textContent = text;
  statusEl.style.display = text ? '' : 'none';
}

function createFullscreenScopeButton(scope, title, iconName, fallbackText) {
  const btn = document.createElement("button");
  btn.className = "imv-scope-btn";
  btn.type = "button";
  btn.dataset.scope = scope;
  btn.title = title;
  btn.setAttribute("aria-label", title);

  const icon = document.createElement("img");
  icon.className = "imv-scope-icon";
  icon.src = chrome.runtime.getURL(`icons/${iconName}`);
  icon.alt = "";
  icon.addEventListener("error", () => {
    icon.remove();
    btn.textContent = fallbackText;
    btn.classList.add("imv-scope-btn-fallback");
  });
  btn.appendChild(icon);
  return btn;
}

function getScopeButtonsForCanvas(scopeCanvas) {
  const card = scopeCanvas?.closest?.(".imv-scope-card");
  if (!card) return [];
  return Array.from(card.querySelectorAll(".imv-scope-btn[data-scope]"));
}

function getActiveScopeForCanvas(scopeCanvas) {
  const buttons = getScopeButtonsForCanvas(scopeCanvas);
  const active = buttons.find((btn) => btn.classList.contains("is-active"));
  return active?.dataset?.scope || "histogram";
}

function updateFullscreenScopeControls() {
  if (!fullscreenImageOverlayEl || fullscreenImageOverlayEl.dataset.fullscreenKey !== "scope") return;
  const controls = fullscreenImageOverlayEl.querySelector(".imv-fullscreen-scope-controls");
  if (!controls) return;
  const sourceCanvas = fullscreenImageOverlayEl.__sourceScopeCanvas;
  const activeScope = getActiveScopeForCanvas(sourceCanvas);
  const buttons = Array.from(controls.querySelectorAll(".imv-scope-btn[data-scope]"));
  for (const btn of buttons) {
    btn.classList.toggle("is-active", btn.dataset.scope === activeScope);
  }
}

function requestFullscreenScopeChange(scopeType) {
  if (!fullscreenImageOverlayEl || fullscreenImageOverlayEl.dataset.fullscreenKey !== "scope") return;
  const sourceCanvas = fullscreenImageOverlayEl.__sourceScopeCanvas;
  if (!sourceCanvas) return;
  const sourceButtons = getScopeButtonsForCanvas(sourceCanvas);
  const target = sourceButtons.find((btn) => btn.dataset.scope === scopeType);
  if (target) {
    target.click();
    updateFullscreenScopeControls();
  }
}
const SCOPE_SHORTCUT_ORDER = ["histogram", "waveform", "vectorscope"];

// True for nodes in the overlay's shadow tree and for the host itself (events
// from inside the shadow root are retargeted to the host at document level).
function isOverlayNode(node) {
  if (!node) return false;
  if (overlayHost && (node === overlayHost || overlayHost.contains?.(node))) return true;
  if (overlayRoot && overlayRoot.contains?.(node)) return true;
  return Boolean(overlayShadow && node.getRootNode?.() === overlayShadow);
}

// The real event origin: composedPath()[0] sees through the shadow boundary,
// event.target at a document listener is only the host.
function eventOrigin(event) {
  try {
    const path = event?.composedPath?.();
    if (path && path.length) return path[0];
  } catch { /* ignore */ }
  return event?.target || null;
}

function isTypingTarget(target) {
  const el = target && target.nodeType === 1 ? target : null;
  if (!el) return false;
  const tag = String(el.tagName || "").toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || Boolean(el.isContentEditable);
}

function getCurrentScopeCanvas() {
  if (fullscreenImageOverlayEl?.dataset?.fullscreenKey === "scope" && fullscreenImageOverlayEl.__sourceScopeCanvas) {
    return fullscreenImageOverlayEl.__sourceScopeCanvas;
  }
  return detailsEl?.querySelector?.(".imv-scope-canvas") || null;
}

function requestScopeChange(scopeType) {
  const scopeCanvas = getCurrentScopeCanvas();
  if (!scopeCanvas) return false;
  const buttons = getScopeButtonsForCanvas(scopeCanvas);
  const target = buttons.find((btn) => btn.dataset.scope === scopeType);
  if (!target) return false;
  target.click();
  updateFullscreenScopeControls();
  return true;
}

function cycleScope(step) {
  const scopeCanvas = getCurrentScopeCanvas();
  if (!scopeCanvas) return false;
  const activeScope = getActiveScopeForCanvas(scopeCanvas);
  const currentIndex = Math.max(0, SCOPE_SHORTCUT_ORDER.indexOf(activeScope));
  const nextIndex = (currentIndex + step + SCOPE_SHORTCUT_ORDER.length) % SCOPE_SHORTCUT_ORDER.length;
  return requestScopeChange(SCOPE_SHORTCUT_ORDER[nextIndex]);
}

function closeFullscreenImage() {
  if (!fullscreenImageOverlayEl) return;
  const isScope = fullscreenImageOverlayEl.dataset.fullscreenKey === "scope";
  const sourceScopeCanvas = isScope ? fullscreenImageOverlayEl.__sourceScopeCanvas : null;
  const mirrorRafId = fullscreenImageOverlayEl.__mirrorRafId || 0;
  if (mirrorRafId) {
    cancelAnimationFrame(mirrorRafId);
  }
  fullscreenImageOverlayEl.__resizeController?.abort();
  fullscreenImageOverlayEl.remove();
  fullscreenImageOverlayEl = null;
  if (sourceScopeCanvas && sourceScopeCanvas.isConnected) {
    sourceScopeCanvas.dataset.imvFullscreen = "0";
    delete sourceScopeCanvas.dataset.imvFullscreenScale;
    const rerender = sourceScopeCanvas.__imvRerenderScope;
    if (typeof rerender === "function") {
      rerender(false);
    }
  }
}

function refreshFullscreenScopeFromCanvas(scopeCanvas) {
  if (!fullscreenImageOverlayEl || fullscreenImageOverlayEl.dataset.fullscreenKey !== "scope") return;
  if (!scopeCanvas) return;
  if (fullscreenImageOverlayEl.__sourceScopeCanvas && fullscreenImageOverlayEl.__sourceScopeCanvas !== scopeCanvas) {
    return;
  }
  const target = fullscreenImageOverlayEl.querySelector(".imv-fullscreen-scope");
  if (!target) return;

  const srcW = Math.max(1, scopeCanvas.width || Math.round(scopeCanvas.clientWidth || 1));
  const srcH = Math.max(1, scopeCanvas.height || Math.round(scopeCanvas.clientHeight || 1));
  if (target.width !== srcW) target.width = srcW;
  if (target.height !== srcH) target.height = srcH;
  const fitScale = Math.min((window.innerWidth * 0.96) / srcW, (window.innerHeight * 0.96) / srcH);
  const fittedScale = Number.isFinite(fitScale) && fitScale > 0 ? fitScale : 1;
  const cssW = `${Math.max(1, Math.round(srcW * fittedScale))}px`;
  const cssH = `${Math.max(1, Math.round(srcH * fittedScale))}px`;
  if (target.style.width !== cssW) target.style.width = cssW;
  if (target.style.height !== cssH) target.style.height = cssH;
  const ctx = target.getContext("2d");
  if (ctx) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, srcW, srcH);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(scopeCanvas, 0, 0, srcW, srcH);
  }
}

// The fullscreen scope mirrors the source canvas only when it changes: once per
// imv-scope-rendered, then every frame only while a scope transition runs
// (histogram morph or waveform/vectorscope blend). An idle view does no work.
const FULLSCREEN_MIRROR_MAX_MS = 2000;
function kickFullscreenScopeMirror(scopeCanvas) {
  const fs = fullscreenImageOverlayEl;
  if (!fs || fs.dataset.fullscreenKey !== "scope") return;
  if (scopeCanvas && fs.__sourceScopeCanvas && fs.__sourceScopeCanvas !== scopeCanvas) return;
  refreshFullscreenScopeFromCanvas(fs.__sourceScopeCanvas);
  if (fs.__mirrorRafId) return; // A running loop already follows the transition.
  const startedAt = performance.now();
  const isAnimating = (source) => (typeof scopes?.isAnimating === "function"
    ? scopes.isAnimating(source)
    : performance.now() - startedAt < 450);
  const tick = () => {
    fs.__mirrorRafId = 0;
    if (fullscreenImageOverlayEl !== fs) return;
    const source = fs.__sourceScopeCanvas;
    if (!source || !source.isConnected) return;
    // Scope animation frames were requested before this one, so this copies
    // the frame they just drew, including the final one.
    refreshFullscreenScopeFromCanvas(source);
    if (isAnimating(source) && performance.now() - startedAt < FULLSCREEN_MIRROR_MAX_MS) {
      fs.__mirrorRafId = requestAnimationFrame(tick);
    }
  };
  fs.__mirrorRafId = requestAnimationFrame(tick);
}

function onFullscreenScopeResize() {
  const fs = fullscreenImageOverlayEl;
  if (!fs || fs.dataset.fullscreenKey !== "scope") return;
  refreshFullscreenScopeFromCanvas(fs.__sourceScopeCanvas);
}

function applyFullscreenScopeMode(scopeCanvas, animate = false, forceRerender = true) {
  if (!scopeCanvas || !fullscreenImageOverlayEl) return false;
  if (fullscreenImageOverlayEl.dataset.fullscreenKey !== "scope") return false;
  const scaleText = fullscreenImageOverlayEl.dataset.scopeScale || "";
  const scale = Number(scaleText);
  const hadFullscreen = scopeCanvas.dataset.imvFullscreen === "1";
  const prevScale = Number(scopeCanvas.dataset.imvFullscreenScale || "");
  const hasScale = Number.isFinite(scale) && scale > 1;
  const needsScaleUpdate = hasScale
    ? Math.abs(prevScale - scale) > 0.001
    : Boolean(scopeCanvas.dataset.imvFullscreenScale);
  const needsModeUpdate = !hadFullscreen || needsScaleUpdate;
  scopeCanvas.dataset.imvFullscreen = "1";
  if (hasScale) {
    scopeCanvas.dataset.imvFullscreenScale = String(scale);
  } else {
    delete scopeCanvas.dataset.imvFullscreenScale;
  }
  // Important: switch fullscreen mirror source before rerender dispatches scope events.
  fullscreenImageOverlayEl.__sourceScopeCanvas = scopeCanvas;
  updateFullscreenScopeControls();
  const rerender = scopeCanvas.__imvRerenderScope;
  if (forceRerender && needsModeUpdate && typeof rerender === "function") {
    rerender(Boolean(animate));
  } else {
    refreshFullscreenScopeFromCanvas(scopeCanvas);
  }
  return needsModeUpdate;
}

function syncFullscreenOverlay(imgSrc, imgAlt, scopeCanvas) {
  if (!fullscreenImageOverlayEl) return;
  const key = fullscreenImageOverlayEl.dataset.fullscreenKey || "image";
  if (key === "image") {
    refreshFullscreenImageFromCanvas(detailsEl?.querySelector?.(".imv-preview-canvas"), imgAlt);
    return;
  }
  if (key === "scope") {
    refreshFullscreenScopeFromCanvas(scopeCanvas);
    updateFullscreenScopeControls();
  }
}

// Copies the rendered preview canvas into the fullscreen view. A canvas copy is a
// cheap GPU blit and also works for tainted (cross-origin) canvases, where
// toDataURL would throw; a synchronous PNG encode of a 2400 px canvas is avoided.
function copyCanvasInto(source, target) {
  if (!source || !target) return false;
  const w = Math.max(1, source.width || 1);
  const h = Math.max(1, source.height || 1);
  if (target.width !== w) target.width = w;
  if (target.height !== h) target.height = h;
  const ctx = target.getContext("2d");
  if (!ctx) return false;
  ctx.clearRect(0, 0, w, h);
  try { ctx.drawImage(source, 0, 0); } catch { return false; }
  return true;
}

function refreshFullscreenImageFromCanvas(previewCanvas, altText) {
  if (!fullscreenImageOverlayEl || fullscreenImageOverlayEl.dataset.fullscreenKey !== "image") return;
  if (!previewCanvas) return;
  const target = fullscreenImageOverlayEl.querySelector(".imv-fullscreen-image");
  if (!target) return;
  copyCanvasInto(previewCanvas, target);
  if (altText) target.setAttribute("aria-label", altText);
}

function toggleFullscreenImage(previewCanvas, altText = "Image preview") {
  if (fullscreenImageOverlayEl && fullscreenImageOverlayEl.dataset.fullscreenKey === "image") {
    closeFullscreenImage();
    return;
  }

  closeFullscreenImage();
  if (!overlayRoot || !previewCanvas) return;

  const fs = document.createElement("div");
  fs.className = "imv-fullscreen-image-overlay";
  fs.dataset.fullscreenKey = "image";

  const img = document.createElement("canvas");
  img.className = "imv-fullscreen-image";
  img.setAttribute("role", "img");
  img.setAttribute("aria-label", altText || "Image preview");
  copyCanvasInto(previewCanvas, img);
  fs.appendChild(img);

  fs.addEventListener("click", closeFullscreenImage);
  fs.addEventListener("wheel", onDetailWheelSwitch, { passive: false });
  img.addEventListener("click", (event) => {
    event.stopPropagation();
    closeFullscreenImage();
  });
  img.addEventListener("wheel", onDetailWheelSwitch, { passive: false });

  overlayRoot.appendChild(fs);
  fullscreenImageOverlayEl = fs;
}

function toggleFullscreenScope(scopeCanvas) {
  if (!scopeCanvas || !overlayRoot) return;
  const nextKey = "scope";

  if (
    fullscreenImageOverlayEl &&
    fullscreenImageOverlayEl.dataset.fullscreenKey === nextKey
  ) {
    closeFullscreenImage();
    return;
  }

  closeFullscreenImage();
  scopeCanvas.dataset.imvFullscreen = "1";
  const srcW = Math.max(1, scopeCanvas.clientWidth || scopeCanvas.width || 1);
  const srcH = Math.max(1, scopeCanvas.clientHeight || scopeCanvas.height || 1);
  const viewportScale = Math.min((window.innerWidth * 0.96) / srcW, (window.innerHeight * 0.96) / srcH);
  const clampedScale = Math.max(1, Math.min(6, Number.isFinite(viewportScale) ? viewportScale : 1));
  scopeCanvas.dataset.imvFullscreenScale = String(clampedScale);
  const rerenderScope = scopeCanvas.__imvRerenderScope;
  if (typeof rerenderScope === "function") {
    rerenderScope(false);
  }

  const fs = document.createElement("div");
  fs.className = "imv-fullscreen-image-overlay";
  fs.dataset.fullscreenKey = nextKey;
  fs.dataset.scopeScale = String(clampedScale);
  fs.__sourceScopeCanvas = scopeCanvas;

  const controls = document.createElement("div");
  controls.className = "imv-scope-controls imv-fullscreen-scope-controls";
  const hBtn = createFullscreenScopeButton("histogram", "Histogram", "histogram.svg", "H");
  const wBtn = createFullscreenScopeButton("waveform", "Waveform", "waveform.svg", "W");
  const vBtn = createFullscreenScopeButton("vectorscope", "Vectorscope", "vector.svg", "V");
  controls.appendChild(hBtn);
  controls.appendChild(wBtn);
  controls.appendChild(vBtn);
  controls.addEventListener("click", (event) => event.stopPropagation());
  for (const btn of [hBtn, wBtn, vBtn]) {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      requestFullscreenScopeChange(btn.dataset.scope || "histogram");
    });
  }
  fs.appendChild(controls);

  const canvas = document.createElement("canvas");
  canvas.className = "imv-fullscreen-scope";
  const fullW = Math.max(1, scopeCanvas.width || Math.round(scopeCanvas.clientWidth || 1));
  const fullH = Math.max(1, scopeCanvas.height || Math.round(scopeCanvas.clientHeight || 1));
  canvas.width = fullW;
  canvas.height = fullH;
  const fitScale = Math.min((window.innerWidth * 0.96) / fullW, (window.innerHeight * 0.96) / fullH);
  const fittedScale = Number.isFinite(fitScale) && fitScale > 0 ? fitScale : 1;
  canvas.style.width = `${Math.max(1, Math.round(fullW * fittedScale))}px`;
  canvas.style.height = `${Math.max(1, Math.round(fullH * fittedScale))}px`;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.drawImage(scopeCanvas, 0, 0, fullW, fullH);
  }
  fs.appendChild(canvas);

  fs.addEventListener("click", closeFullscreenImage);
  fs.addEventListener("wheel", onDetailWheelSwitch, { passive: false });
  canvas.addEventListener("click", (event) => {
    event.stopPropagation();
    closeFullscreenImage();
  });
  canvas.addEventListener("wheel", onDetailWheelSwitch, { passive: false });

  overlayRoot.appendChild(fs);
  fullscreenImageOverlayEl = fs;
  updateFullscreenScopeControls();
  if (typeof AbortController === "function") {
    fs.__resizeController = new AbortController();
    window.addEventListener("resize", onFullscreenScopeResize, { signal: fs.__resizeController.signal });
  }
  kickFullscreenScopeMirror(scopeCanvas);
}

function syncPreviewHeightToSide(previewImage, sideColumn) {
  if (!previewImage || !sideColumn) return;

  const apply = () => {
    if (!previewImage.isConnected || !sideColumn.isConnected) return;
    if (window.matchMedia && window.matchMedia("(max-width: 940px)").matches) {
      previewImage.style.height = "";
      return;
    }
    const children = Array.from(sideColumn.children);
    const style = window.getComputedStyle ? window.getComputedStyle(sideColumn) : null;
    const rowGap = style ? Number.parseFloat(style.rowGap || style.gap || "0") || 0 : 0;
    let sideHeight = 0;
    for (const child of children) {
      sideHeight += child.getBoundingClientRect().height;
    }
    if (children.length > 1) {
      sideHeight += rowGap * (children.length - 1);
    }
    sideHeight = Math.round(sideHeight);
    if (sideHeight > 0) {
      previewImage.style.height = `${sideHeight}px`;
    }
  };

  requestAnimationFrame(() => requestAnimationFrame(apply));
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(() => apply());
    ro.observe(sideColumn);
    const stop = () => ro.disconnect();
    previewImage.addEventListener("load", apply);
    previewImage.addEventListener("error", stop, { once: true });
  }
}

function setButtonIcon(buttonEl, iconName, fallbackText) {
  const icon = document.createElement("img");
  icon.className = "imv-btn-glyph";
  icon.src = chrome.runtime.getURL(`icons/${iconName}`);
  icon.alt = "";
  icon.addEventListener("error", () => {
    icon.remove();
    buttonEl.textContent = fallbackText;
  });
  buttonEl.textContent = "";
  buttonEl.appendChild(icon);
}

function normalizeListType(fileType, srcUrl) {
  const raw = String(fileType || "").toLowerCase();
  if (raw.includes("jpeg") || raw.includes("jpg")) return "jpeg";
  if (raw.includes("png")) return "png";
  if (raw.includes("svg")) return "svg";
  if (raw.includes("webp")) return "webp";
  if (raw.includes("gif")) return "gif";
  if (raw.includes("avif")) return "avif";
  if (raw.includes("heif") || raw.includes("heic")) return "heif";
  if (raw.includes("jxl") || raw.includes("jpegxl")) return "jxl";
  if (raw.includes("bmp") || raw.includes("bitmap")) return "bmp";
  if (raw.includes("tiff") || raw.includes("tif")) return "tiff";
  if (raw.includes("icon") || raw.includes("ico") || raw.includes("x-icon")) return "ico";
  const lowerName = getFileName(srcUrl).toLowerCase();
  if (lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg")) return "jpeg";
  if (lowerName.endsWith(".png")) return "png";
  if (lowerName.endsWith(".svg")) return "svg";
  if (lowerName.endsWith(".webp")) return "webp";
  if (lowerName.endsWith(".gif")) return "gif";
  if (lowerName.endsWith(".avif")) return "avif";
  if (lowerName.endsWith(".heif") || lowerName.endsWith(".heic")) return "heif";
  if (lowerName.endsWith(".jxl")) return "jxl";
  if (lowerName.endsWith(".bmp")) return "bmp";
  if (lowerName.endsWith(".tif") || lowerName.endsWith(".tiff")) return "tiff";
  if (lowerName.endsWith(".ico")) return "ico";
  return "";
}

function parseDateValue(dateText) {
  if (!dateText) return 0;
  const ts = Date.parse(dateText);
  return Number.isFinite(ts) ? ts : 0;
}

function getAspectRatioValue(width, height) {
  const w = toPositiveNumber(width);
  const h = toPositiveNumber(height);
  if (!w || !h) return 0;
  const longEdge = Math.max(w, h);
  const shortEdge = Math.min(w, h);
  if (!shortEdge) return 0;
  return longEdge / shortEdge;
}

// Natural direction per sort key; the direction toggle (listSortDirection
// "asc"/"desc") overrides it, "default" keeps it. Rows without a value for the
// key (unknown name, size, date, copyright, colour stats) stay at the end in
// both directions.
const SORT_NATURAL_DIRECTIONS = {
  fileName: "asc",
  fileSize: "desc",
  longEdge: "desc",
  aspectRatio: "desc",
  brightness: "desc",
  saturation: "desc",
  hue: "asc",
  date: "desc",
  copyright: "asc"
};

function getNaturalSortDirection(key) {
  return SORT_NATURAL_DIRECTIONS[key] || "asc";
}

function getEffectiveSortDirection(key = listSortKey, direction = listSortDirection) {
  return direction === "asc" || direction === "desc" ? direction : getNaturalSortDirection(key);
}

// Sort value of an item for the current key: a number or string, or null when unknown.
function getListSortValue(item, key) {
  const meta = item.listMeta || {};
  if (key === "fileSize") return toPositiveNumber(meta.fileSize) || null;
  if (key === "longEdge") return Math.max(toPositiveNumber(meta.width), toPositiveNumber(meta.height)) || null;
  if (key === "aspectRatio") return getAspectRatioValue(meta.width, meta.height) || null;
  if (key === "date") return parseDateValue(meta.date) || null;
  if (key === "copyright") {
    const text = String(meta.copyright || "");
    return text.trim() === "" ? null : text;
  }
  if (key === "brightness" || key === "saturation" || key === "hue") {
    const value = Number(item.colorStats?.[key] ?? -1);
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  return null;
}

function compareListItems(a, b) {
  const aUnknown = isUnknownFileName(a.fileName);
  const bUnknown = isUnknownFileName(b.fileName);
  if (aUnknown !== bUnknown) return aUnknown ? 1 : -1;
  const sign = getEffectiveSortDirection() === "desc" ? -1 : 1;
  if (listSortKey === "fileName" || !(listSortKey in SORT_NATURAL_DIRECTIONS)) {
    return sign * compareFileNames(a.fileName, b.fileName);
  }
  const aValue = getListSortValue(a, listSortKey);
  const bValue = getListSortValue(b, listSortKey);
  if ((aValue === null) !== (bValue === null)) return aValue === null ? 1 : -1;
  if (aValue !== null && aValue !== bValue) {
    const c = typeof aValue === "string" ? listCollator.compare(aValue, bValue) : aValue - bValue;
    if (c !== 0) return sign * c;
  }
  return compareFileNames(a.fileName, b.fileName);
}

// Flips the current direction. Flipping back to the key's natural direction
// stores "default" again, so a later key change keeps natural defaults.
function nextSortDirection(key, direction) {
  const effective = getEffectiveSortDirection(key, direction);
  const flipped = effective === "asc" ? "desc" : "asc";
  return flipped === getNaturalSortDirection(key) ? "default" : flipped;
}

function updateSortDirectionButton() {
  if (!sortDirectionBtnEl) return;
  const descending = getEffectiveSortDirection() === "desc";
  sortDirectionBtnEl.textContent = descending ? "\u2193" : "\u2191";
  sortDirectionBtnEl.dataset.direction = descending ? "desc" : "asc";
  const label = descending ? "Sorted descending; click for ascending (Shift+S)" : "Sorted ascending; click for descending (Shift+S)";
  sortDirectionBtnEl.title = label;
  sortDirectionBtnEl.setAttribute("aria-label", descending ? "Sort descending" : "Sort ascending");
}

function reverseListSort() {
  listSortDirection = nextSortDirection(listSortKey, listSortDirection);
  updateSortDirectionButton();
  if (listEl) renderList(lastScannedImages, selectedImageSrc);
  schedulePrefsSave();
  return getEffectiveSortDirection();
}

function applyListSortAndFilter(items) {
  const selectedAvailableCount = Array.from(availableFilterTypes).filter((t) => listTypeFilters.has(t)).length;
  const filterActive = availableFilterTypes.size > 0 && selectedAvailableCount < availableFilterTypes.size;
  const query = listSearchQuery.trim().toLowerCase();
  const searchTerms = query ? globalThis.ImageMetaSearchQuery.parse(query) : [];
  const filtered = items.filter((item) => {
    if (filterActive) {
      const t = item.normalizedType;
      if (!t || !listTypeFilters.has(t)) return false;
    }

    if (!query) return true;
    return globalThis.ImageMetaSearchQuery.match(searchTerms, item, listSearchMode);
  });
  filtered.sort(compareListItems);
  return filtered;
}

// The scanner only reports things the page renders as images, so a row is kept
// unless it is proven not to be one: the fetch returned a non-image content type
// AND the bytes carried no image signature (no parsed format). Extension-less
// URLs (/_next/image, Unsplash, avatars), blob: URLs and rows whose metadata is
// still loading or failed to load stay visible.
function shouldKeepListItem(item) {
  if (item.normalizedType) return true;
  const fileType = String(item.listMeta?.fileType || "").toLowerCase();
  if (!fileType || fileType.startsWith("image/")) return true;
  const src = String(item.img?.src || "").toLowerCase();
  // Some hosts return non-image content-types to extension fetches.
  // Keep entries that still look like real image URLs.
  if (src.startsWith("data:image/")) return true;
  if (/\.(png|jpe?g|gif|webp|svg|avif|heic|heif|jxl|bmp|tiff?|ico)([?#].*)?$/.test(src)) return true;
  return false;
}

function resetAllTypeFilters() {
  listTypeFilters.clear();
  typeFiltersPrunedAsUnavailable.clear();
  for (const key of FILTER_TYPES) listTypeFilters.add(key);
}

// Types dropped from the active filters only because the page had none of them
// yet. When metadata later reveals such a type (blob: and extension-less URLs),
// it comes back on instead of hiding those rows; types the user switched off stay off.
const typeFiltersPrunedAsUnavailable = new Set();
function refreshFilterButtons(counts) {
  availableFilterTypes = new Set();
  for (const key of FILTER_TYPES) {
    const count = counts.get(key) || 0;
    if (count > 0) availableFilterTypes.add(key);
  }

  for (const key of FILTER_TYPES) {
    if (!availableFilterTypes.has(key)) {
      if (listTypeFilters.delete(key)) typeFiltersPrunedAsUnavailable.add(key);
    } else if (typeFiltersPrunedAsUnavailable.delete(key)) {
      listTypeFilters.add(key);
    }
  }
  if (!Array.from(availableFilterTypes).some((key) => listTypeFilters.has(key))) {
    for (const key of availableFilterTypes) listTypeFilters.add(key);
  }

  for (const [key, btn] of filterButtons.entries()) {
    const count = counts.get(key) || 0;
    if (count <= 0) {
      btn.style.display = "none";
      continue;
    }
    btn.style.display = "";
    btn.textContent = `${FILTER_LABELS[key]} (${count})`;
    btn.classList.toggle("is-active", listTypeFilters.has(key));
  }
}

function carryCanvasFrame(previous, next) {
  if (!previous || !next || !previous.width || !previous.height) return;
  // Keep the visible frame while the next image decodes; its scope renderer
  // will then morph/blend from this frame instead of exposing a blank canvas.
  try {
    next.width = previous.width;
    next.height = previous.height;
    next.getContext("2d", { willReadFrequently: false })?.drawImage(previous, 0, 0);
  } catch { /* A tainted/unavailable previous canvas must not block navigation. */ }
}

// Why the inline (same-origin) copy is missing, so a pixel failure can say more
// than "cross-origin". Mirrors the service worker's inline rules (image/*, <=12 MiB).
const PIXELS_INLINE_LIMIT_BYTES = 12 * 1024 * 1024;
function describeMissingPixelCopy(img, meta) {
  if (meta?.imageDataUrl) return "";
  const info = meta?.fetchInfo || {};
  const src = String(img?.src || "");
  // Page-side blob reads report their own reason ("blob: URL could not be read ...").
  if (info.error) {
    if (!src.startsWith("blob:")) return "fetch failed";
    return /^blob:/i.test(String(info.error)) ? String(info.error) : "blob: URL not readable by the extension";
  }
  if (info.ok === false) return info.status ? `HTTP ${info.status}` : "fetch failed";
  const type = String(info.contentType || "").toLowerCase();
  if (type && !type.startsWith("image/")) return `served as ${type.split(";")[0].trim()}`;
  const length = Number(info.contentLength || 0);
  if (length > PIXELS_INLINE_LIMIT_BYTES) return "larger than 12 MiB";
  return "";
}

function setDetailNote(noteEl, text) {
  if (!noteEl) return;
  noteEl.textContent = text || "";
  noteEl.hidden = !text;
}

function clearStaleCanvas(canvas) {
  try {
    canvas.getContext("2d", { willReadFrequently: false })?.clearRect(0, 0, canvas.width, canvas.height);
  } catch { /* An unavailable context leaves nothing to clear. */ }
}

function renderMetadata(img, meta) {
  const previousScopeCanvas = detailsEl.querySelector(".imv-scope-canvas");
  const previousPreviewCanvas = detailsEl.querySelector(".imv-preview-canvas");
  detailsEl.innerHTML = "";

  const layout = document.createElement("div");
  layout.className = "imv-detail-layout";

  const previewCard = document.createElement("section");
  previewCard.className = "imv-preview-card";

  const exif = meta.exif || {};
  const imageInfo = meta.imageInfo || {};
  const resolvedWidth = Number(imageInfo.width || exif.ImageWidth || exif.PixelXDimension || img.width || 0) || 0;
  const resolvedHeight = Number(imageInfo.height || exif.ImageLength || exif.PixelYDimension || img.height || 0) || 0;
  const previewSrc = meta.imageDataUrl || img.src;

  const preview = document.createElement("img");
  preview.className = "imv-preview-source";
  preview.dataset.imvSourceKey = img.src;
  preview.dataset.imvNoCache = /(?:^|,)\s*(?:no-store|no-cache)\b/i.test(String(meta.headers?.["cache-control"] || "")) ? "1" : "0";
  preview.dataset.imvPixelsHint = describeMissingPixelCopy(img, meta);
  preview.src = previewSrc;
  preview.alt = img.alt || "Image preview";

  const previewContent = document.createElement("div");
  previewContent.className = "imv-preview-content";

  const previewMedia = document.createElement("div");
  previewMedia.className = "imv-preview-media";
  const previewCanvas = document.createElement("canvas");
  previewCanvas.className = "imv-preview-canvas";
  carryCanvasFrame(previousPreviewCanvas, previewCanvas);
  previewCanvas.title = "Click to open full screen";
  const previewNote = document.createElement("div");
  previewNote.className = "imv-preview-note";
  previewNote.setAttribute("role", "status");
  previewNote.hidden = true;
  let previewFailed = false;
  const applyPreviewMode = () => {
    if (previewFailed) return;
    const ok = previewModes?.renderToCanvas?.(preview, previewCanvas);
    const mode = previewModes?.getMode?.() || "normal";
    previewMedia.classList.toggle("is-alpha-mode", previewModes?.isAlphaMode?.() || false);
    const renderError = previewModes?.getLastRenderError?.() || "";
    previewCanvas.classList.remove("is-stale");
    if (!ok) {
      if (renderError) {
        const hint = preview.dataset.imvPixelsHint;
        setDetailNote(previewNote, `${previewModes?.getModeLabel?.() || "Preview mode"} unavailable: ${renderError}${hint ? ` (${hint})` : ""}. Showing the normal image.`);
        previewCanvas.dataset.previewMode = "normal";
        refreshFullscreenImageFromCanvas(previewCanvas, preview.alt);
      }
      return;
    }
    setDetailNote(previewNote, "");
    previewCanvas.dataset.previewMode = mode;
    refreshFullscreenImageFromCanvas(previewCanvas, `${preview.alt} (${previewModes?.getModeLabel?.() || "Normal"})`);
  };
  preview.addEventListener("load", applyPreviewMode);
  preview.addEventListener("error", () => {
    // Drop the carried frame of the previous image; it must not pose as this one.
    previewFailed = true;
    clearStaleCanvas(previewCanvas);
    previewCanvas.classList.add("is-stale");
    delete previewCanvas.dataset.previewMode;
    const hint = preview.dataset.imvPixelsHint;
    setDetailNote(previewNote, `Preview unavailable: image failed to load${hint ? ` (${hint})` : ""}`);
    refreshFullscreenImageFromCanvas(previewCanvas, preview.alt);
  });
  const previewModeControls = previewModes?.createControls?.(document, chrome.runtime, () => applyPreviewMode()) || document.createElement("div");
  previewCanvas.addEventListener("click", () => {
    toggleFullscreenImage(previewCanvas, `${preview.alt} (${previewModes?.getModeLabel?.() || "Normal"})`);
  });
  previewMedia.appendChild(previewCanvas);
  previewMedia.appendChild(previewNote);
  previewMedia.appendChild(previewModeControls);
  previewMedia.appendChild(preview);
  previewContent.appendChild(previewMedia);

  const scopeColumn = document.createElement("div");
  scopeColumn.className = "imv-preview-side";
  const createdScopeCard = scopes?.createScopeCard(document, chrome.runtime, preview);
  if (createdScopeCard) {
    scopeColumn.appendChild(createdScopeCard);
  }
  const photoFields = globalThis.ImageMetaPhotoFields;
  const photoDetails = photoFields.buildPhotoDetails(meta);
  const summaryCard = createPhotoSummaryCard(photoDetails);
  if (summaryCard) scopeColumn.appendChild(summaryCard);

  // Capture time lives in the summary; the Image card only names a server date as such.
  const detailDate = shared.toListMetadata(meta);
  const imageRows = [
    { key: "fileName", label: "File name", value: getFileName(img.src) },
    { key: "alt", label: "Alt text", value: img.alt || "" },
    { key: "host", label: "Host", value: getSourceHost(img.src) },
    { key: "sourceUrl", label: "Source URL", value: img.src },
    { key: "dimensions", label: "Dimensions", value: resolvedWidth && resolvedHeight ? `${resolvedWidth} × ${resolvedHeight}` : "" },
    { key: "megapixels", label: "Megapixels", value: photoFields.formatMegapixels(resolvedWidth, resolvedHeight) },
    { key: "aspectRatio", label: "Aspect ratio", value: formatAspectRatio(resolvedWidth, resolvedHeight) },
    { key: "fileSize", label: "File size", value: formatFileSize(meta.fetchInfo?.contentLength) },
    { key: "fileModified", label: "File modified (server)", value: detailDate.dateSource === "http" ? detailDate.date : "" }
  ].filter((row) => row.value);
  const imageSection = createPhotoSection("Image", imageRows, "imv-image-section");
  const hostValueEl = imageSection.querySelector('.imv-kv-row[data-key="host"] .imv-kv-value');
  const sourceUrlValueEl = imageSection.querySelector('.imv-kv-row[data-key="sourceUrl"] .imv-kv-value');
  let sourceOrigin = "";
  try {
    sourceOrigin = new URL(img.src, window.location.href).origin || "";
  } catch {
    sourceOrigin = "";
  }
  if (hostValueEl && sourceOrigin) {
    hostValueEl.classList.add("imv-link-value");
    hostValueEl.title = sourceOrigin;
    hostValueEl.setAttribute("role", "link");
    hostValueEl.tabIndex = 0;
    const openHostUrl = () => window.open(sourceOrigin, "_blank", "noopener,noreferrer");
    hostValueEl.addEventListener("click", openHostUrl);
    hostValueEl.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      openHostUrl();
    });
  }
  if (sourceUrlValueEl) {
    sourceUrlValueEl.classList.add("imv-link-value");
    sourceUrlValueEl.title = img.src;
    sourceUrlValueEl.setAttribute("role", "link");
    sourceUrlValueEl.tabIndex = 0;
    const openSourceUrl = () => window.open(img.src, "_blank", "noopener,noreferrer");
    sourceUrlValueEl.addEventListener("click", openSourceUrl);
    sourceUrlValueEl.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      openSourceUrl();
    });
  }
  scopeColumn.appendChild(imageSection);

  const stack = document.createElement("div");
  stack.className = "imv-section-stack";

  for (const section of photoDetails.sections) {
    stack.appendChild(createPhotoSection(section.title, section.rows, `imv-photo-${section.id}`));
  }

  const analysisCard = createImageAnalysisCard();
  stack.appendChild(analysisCard.card);
  queueImageAnalysis(analysisCard.body, preview, img.src);

  const rawExifCard = createRawMetadataSection("Raw EXIF", exif);
  if (rawExifCard) stack.appendChild(rawExifCard);

  const rawXmpCard = createRawMetadataSection("Raw XMP", imageInfo.xmpFields);
  if (rawXmpCard) stack.appendChild(rawXmpCard);

  const rawIptcCard = createRawMetadataSection("Raw IPTC", imageInfo.iptcFields);
  if (rawIptcCard) stack.appendChild(rawIptcCard);

  const rawFetchCard = createRawMetadataSection("Raw Fetch Info", meta.fetchInfo);
  if (rawFetchCard) stack.appendChild(rawFetchCard);

  scopeColumn.appendChild(stack);
  previewContent.appendChild(scopeColumn);
  const scopeCanvas = createdScopeCard?.querySelector(".imv-scope-canvas");
  if (scopeCanvas) {
    carryCanvasFrame(previousScopeCanvas, scopeCanvas);
    applyFullscreenScopeMode(scopeCanvas, false, false);
    scopeCanvas.title = "Click to open full screen";
    scopeCanvas.style.cursor = "zoom-in";
    scopeCanvas.addEventListener("click", () => toggleFullscreenScope(scopeCanvas));
    scopeCanvas.addEventListener("imv-scope-rendered", () => {
      updateFullscreenScopeControls();
      kickFullscreenScopeMirror(scopeCanvas);
    });
  }
  syncFullscreenOverlay(preview.src, preview.alt, scopeCanvas);
  attachDetailWheelSwitch([previewCanvas, createdScopeCard, scopeCanvas]);

  previewCard.appendChild(previewContent);
  layout.appendChild(previewCard);
  // After assembly: marking the still-empty layout used to leave every detail row uncopyable.
  markCopyableKvRows(layout);
  detailsEl.appendChild(layout);
}

async function loadAndShowMetadata(img) {
  if (!detailsEl) return;
  const requestId = ++activeMetadataRequestId;
  const hasExistingContent = detailsEl.childElementCount > 0;
  if (!hasExistingContent) {
    detailsEl.textContent = "Loading metadata...";
  } else {
    detailsEl.classList.add("imv-details-loading");
  }
  try {
    const meta = await requestImageMetadata({
      type: "GET_IMAGE_METADATA",
      url: img.src,
      includeDataUrl: true
    }, true);
    if (requestId !== activeMetadataRequestId || !detailsEl) return;
    renderMetadata(img, meta || {});
  } catch (e) {
    if (requestId !== activeMetadataRequestId || !detailsEl) return;
    if (!hasExistingContent) {
      detailsEl.textContent = `Failed to load metadata: ${String(e)}`;
    } else {
      setStatusMessage(`Failed to load metadata: ${String(e)}`);
    }
  } finally {
    if (requestId === activeMetadataRequestId && detailsEl) {
      detailsEl.classList.remove("imv-details-loading");
    }
  }
}

function getImageVariantSizeScore(item) {
  const width = Number(item?.listMeta?.width || item?.img?.width || 0) || 0;
  const height = Number(item?.listMeta?.height || item?.img?.height || 0) || 0;
  const hintedArea = width * height;
  return hintedArea > 0 ? hintedArea : Math.max(width, height);
}

// URL-derived list keys, computed once per scanned image entry (a rescan makes
// new entries) instead of on every render.
const listItemKeysByImage = new WeakMap();
function getListItemKeys(img) {
  let keys = listItemKeysByImage.get(img);
  if (!keys) {
    keys = {
      srcAbs: safeAbsoluteUrl(img.src),
      fileName: getFileName(img.src),
      groupKey: getImageVariantGroupKey({ img }),
      urlType: normalizeListType("", img.src)
    };
    if (img && typeof img === "object") listItemKeysByImage.set(img, keys);
  }
  return keys;
}

function getImageVariantGroupKey(item) {
  // A basename is not an identity: unrelated directories/hosts often use image.jpg.
  // Only query-sized variants of the same resource are grouped conservatively.
  try {
    const url = new URL(item.img.src, window.location.href);
    if (!/^https?:$/.test(url.protocol)) return url.href;
    for (const key of [...url.searchParams.keys()]) {
      if (/^(w|h|width|height|size|quality|q|dpr|fit|format|fm)$/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.href;
  } catch {
    return String(item?.img?.src || "");
  }
}

function buildVisibleImageItems(imageItems, selectedAbsolute) {
  if (showImageVariants) {
    return {
      items: imageItems,
      selectedRowSrc: selectedAbsolute || ""
    };
  }

  const grouped = new Map();
  const selectedGroupBySrc = new Map();
  for (const item of imageItems) {
    const groupKey = item.groupKey ?? getImageVariantGroupKey(item);
    const srcAbs = item.srcAbs ?? safeAbsoluteUrl(item.img.src);
    if (srcAbs) selectedGroupBySrc.set(srcAbs, groupKey);
    const existing = grouped.get(groupKey);
    if (!existing) {
      grouped.set(groupKey, { representative: item, variants: [item] });
      continue;
    }
    existing.variants.push(item);
    if (getImageVariantSizeScore(item) > getImageVariantSizeScore(existing.representative)) {
      existing.representative = item;
    }
  }

  const visible = [];
  let selectedRowSrc = selectedAbsolute || "";
  for (const item of imageItems) {
    const groupKey = item.groupKey ?? getImageVariantGroupKey(item);
    const entry = grouped.get(groupKey);
    if (!entry || entry.representative !== item) continue;
    const variantCount = entry.variants.length;
    visible.push({
      ...item,
      variantCount,
      variantGroupKey: groupKey,
      variants: entry.variants
    });
  }

  if (selectedAbsolute) {
    const selectedGroupKey = selectedGroupBySrc.get(selectedAbsolute);
    if (selectedGroupKey) {
      const selectedEntry = grouped.get(selectedGroupKey);
      const representative = selectedEntry?.representative;
      const representativeSrc = representative?.img?.src ? (representative.srcAbs ?? safeAbsoluteUrl(representative.img.src)) : "";
      if (representativeSrc) selectedRowSrc = representativeSrc;
    }
  }

  return {
    items: visible,
    selectedRowSrc
  };
}

function createImageRow(img, isSelected, preloadedListMeta = null, variantCount = 1) {
  const row = document.createElement("div");
  row.className = `imv-item${isSelected ? " imv-item-selected" : ""}`;
  row.dataset.srcAbs = safeAbsoluteUrl(img.src);

  const thumb = document.createElement("img");
  thumb.className = "imv-thumb";
  thumb.loading = "lazy";
  thumb.decoding = "async";
  thumb.setAttribute("fetchpriority", "low");
  // A smaller rendition the page already uses (smallest srcset candidate or
  // currentSrc) when the scanner saw one; the row still analyses img.src.
  thumb.src = img.thumbSrc || img.src;

  const meta = document.createElement("div");
  meta.className = "imv-meta";

  const fileNameEl = document.createElement("div");
  fileNameEl.className = "imv-url";
  fileNameEl.title = img.src;
  fileNameEl.textContent = getDisplayName(img.src);

  const size = document.createElement("div");
  size.textContent = "Resolution: loading...";

  const dateEl = document.createElement("div");
  dateEl.className = "imv-submeta";
  dateEl.textContent = "Date: loading...";

  const variantEl = document.createElement("div");
  variantEl.className = "imv-submeta imv-variant-note";
  variantEl.textContent = variantCount > 1 ? `${variantCount} variants grouped` : "";
  variantEl.style.display = variantCount > 1 ? "" : "none";

  const fileSizeEl = document.createElement("div");
  fileSizeEl.className = "imv-submeta";
  fileSizeEl.textContent = "Size: loading...";

  const copyrightEl = document.createElement("div");
  copyrightEl.className = "imv-submeta";
  copyrightEl.textContent = "";
  copyrightEl.style.display = "none";

  meta.appendChild(fileNameEl);
  meta.appendChild(size);
  meta.appendChild(dateEl);
  meta.appendChild(variantEl);
  meta.appendChild(fileSizeEl);
  meta.appendChild(copyrightEl);
  row.appendChild(thumb);
  row.appendChild(meta);

  row.addEventListener("mousedown", (event) => {
    if (event.shiftKey) event.preventDefault(); // no text selection on Shift+click ranges
  });
  row.addEventListener("click", (event) => {
    if (handleListRowSelectionClick(event, img)) return;
    updateSelectedRow(img.src);
    loadAndShowMetadata(img);
  });

  const assignListMeta = (listMeta) => {
    const aspect = formatAspectRatio(listMeta.width, listMeta.height);
    const resolution =
      listMeta.width && listMeta.height
        ? `${listMeta.width} x ${listMeta.height}${aspect ? ` (${aspect})` : ""}`
        : "Unknown";
    const fileSizeText = formatFileSize(listMeta.fileSize);
    size.textContent = resolution;
    const httpDate = listMeta.dateSource === "http";
    dateEl.textContent = listMeta.date ? (httpDate ? `Modified ${listMeta.date}` : listMeta.date) : "";
    dateEl.title = httpDate ? "File modified (server Last-Modified header), not the capture date" : "";
    dateEl.style.display = listMeta.date ? "" : "none";
    fileSizeEl.textContent = fileSizeText ? `Size: ${fileSizeText}` : "Size: -";
    if (listMeta.copyright) {
      copyrightEl.style.display = "";
      copyrightEl.textContent = `Copyright: ${listMeta.copyright}`;
    } else {
      copyrightEl.style.display = "none";
      copyrightEl.textContent = "";
    }
  };

  row.__imvAssignListMeta = assignListMeta;
  row.__imvVariantEl = variantEl;
  if (preloadedListMeta) {
    assignListMeta(preloadedListMeta);
  } else {
    const key = row.dataset.srcAbs;
    getListMetadataForImage(img.src).then((listMeta) => {
      // A cancelled request (close/rescan) leaves the row on "loading...".
      if (isListMetaKnown(key)) assignListMeta(listMeta);
    });
  }

  return row;
}

function renderList(images, selectedSrc, hydrate = true) {
  const selectedAbsolute = selectedSrc ? safeAbsoluteUrl(selectedSrc) : null;
  if (!listItemsEl) return;
  const token = ++listRenderToken;

  const items = images.map((img) => {
    const keys = getListItemKeys(img);
    const listMeta = imageMetaCache.get(keys.srcAbs) || EMPTY_LIST_META;
    return {
      img,
      listMeta,
      colorStats: imageColorStatsCache.get(keys.srcAbs) || EMPTY_COLOR_STATS,
      fileName: keys.fileName,
      srcAbs: keys.srcAbs,
      groupKey: keys.groupKey,
      normalizedType: listMeta.fileType ? normalizeListType(listMeta.fileType, img.src) : keys.urlType
    };
  });

  const imageItems = items.filter(shouldKeepListItem);

  const counts = new Map(FILTER_TYPES.map((key) => [key, 0]));
  for (const item of imageItems) {
    if (!item.normalizedType) continue;
    counts.set(item.normalizedType, (counts.get(item.normalizedType) || 0) + 1);
  }
  refreshFilterButtons(counts);

  const filteredItems = applyListSortAndFilter(imageItems);
  const visibleState = buildVisibleImageItems(filteredItems, selectedAbsolute);
  const visibleItems = visibleState.items;
  const selectedRowSrc = visibleState.selectedRowSrc;
  visibleListImages = visibleItems.map((x) => x.img);
  const fragment = document.createDocumentFragment();
  if (!visibleItems.length) {
    visibleListImages = [];
    const empty = document.createElement("div");
    empty.className = "imv-empty-note";
    empty.textContent = listSearchQuery ? "No images match current filters and search." : "No images match current filters.";
    fragment.appendChild(empty);
    // Still hydrate: metadata may reveal a matching type or search field.
  }

  for (const item of visibleItems) {
    const src = item.srcAbs;
    const isSelected = Boolean(selectedRowSrc && src === selectedRowSrc);
    // Unknown rows get null and keep "loading..." until their own request
    // resolves; known rows (cached or recently failed) show their values.
    const knownMeta = getKnownListMetadata(src);
    let row = listRowsByKey.get(src);
    if (!row) {
      row = createImageRow(item.img, isSelected, knownMeta, item.variantCount || 1);
      listRowsByKey.set(src, row);
      listRowObserver?.observe?.(row);
    } else if (knownMeta) {
      row.__imvAssignListMeta?.(knownMeta);
    }
    row.classList.toggle("imv-item-selected", isSelected);
    const variant = row.__imvVariantEl || row.querySelector(".imv-variant-note");
    const variantCount = item.variantCount || 1;
    variant.textContent = variantCount > 1 ? `${variantCount} variants grouped` : "";
    variant.style.display = variantCount > 1 ? "" : "none";
    fragment.appendChild(row);
  }

  listItemsEl.replaceChildren(fragment);
  syncListSelectionUi();
  if (!hydrate) return;
  startListHydration(images, visibleItems);
}

// Metadata for a row that is settled: cached values, or the empty placeholder
// for a recent failure. null means "still unknown" (row shows loading...).
function getKnownListMetadata(key) {
  if (imageMetaCache.has(key)) return imageMetaCache.get(key);
  if (listMetaFailures.has(key)) return EMPTY_LIST_META;
  return null;
}

// Requests metadata for every unknown image: rows on screen first (in list
// order), then filtered-out images and hidden variants. Each answer updates
// its own row at once; re-sorting and filter counts follow at most every
// LIST_REFRESH_INTERVAL_MS.
function startListHydration(images, visibleItems) {
  listHydrationToken += 1;
  listColorHydrationToken += 1;
  const ordered = [];
  const seen = new Set();
  for (const img of [...visibleItems.map((item) => item.img), ...images]) {
    const key = getListItemKeys(img).srcAbs;
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push({ img, key });
  }
  for (const { img, key } of ordered) {
    if (isListMetaKnown(key)) continue;
    getListMetadataForImage(img.src).then((listMeta) => {
      // Not known after settling = cancelled (close/rescan): leave the row alone.
      if (!isListMetaKnown(key)) return;
      listRowsByKey.get(key)?.__imvAssignListMeta?.(listMeta);
      scheduleListRefresh();
    });
  }
  if (!isColorSortKey(listSortKey)) return;
  for (const { img, key } of ordered) {
    if (imageColorStatsCache.has(key)) continue;
    getColorStatsForImage(img.src).then(() => {
      if (imageColorStatsCache.has(key)) scheduleListRefresh();
    });
  }
}

function scheduleListRefresh() {
  if (listRefreshTimer || !overlayRoot || overlayClosing) return;
  listRefreshTimer = setTimeout(() => {
    listRefreshTimer = null;
    if (!overlayRoot || overlayClosing || !listItemsEl) return;
    renderList(lastScannedImages, selectedImageSrc, false);
  }, LIST_REFRESH_INTERVAL_MS);
}

function cancelListRefresh() {
  if (listRefreshTimer) clearTimeout(listRefreshTimer);
  listRefreshTimer = null;
}

function resetListRows() {
  listRowsByKey.clear();
  listRowObserver?.disconnect?.();
}

// Rows scrolling into view jump the hydration queue.
function createListRowObserver(rootEl) {
  if (typeof IntersectionObserver !== "function") return null;
  try {
    return new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const key = entry.target?.dataset?.srcAbs;
        if (key && !isListMetaKnown(key)) metadataQueue.promote(`${key}::false`);
      }
    }, { root: rootEl, rootMargin: "200px 0px" });
  } catch {
    return null;
  }
}

function updateSelectedRow(selectedSrc) {
  if (!listItemsEl) return;
  const selectedAbsolute = selectedSrc ? safeAbsoluteUrl(selectedSrc) : "";
  selectedImageSrc = selectedAbsolute;
  const rows = Array.from(listItemsEl.querySelectorAll(".imv-item"));
  let selectedRow = null;
  for (const row of rows) {
    const isSelected = row.dataset.srcAbs === selectedAbsolute;
    row.classList.toggle("imv-item-selected", isSelected);
    if (isSelected) selectedRow = row;
  }

  if (!selectedRow || !listItemsEl) return;
  const topPadding = 8;
  const bottomPadding = 8;
  const listRect = listItemsEl.getBoundingClientRect();
  const rowRect = selectedRow.getBoundingClientRect();
  const overshootTop = rowRect.top - listRect.top - topPadding;
  const overshootBottom = rowRect.bottom - listRect.bottom + bottomPadding;

  if (overshootTop < 0) {
    listItemsEl.scrollTop = Math.max(0, listItemsEl.scrollTop + overshootTop);
  } else if (overshootBottom > 0) {
    listItemsEl.scrollTop = Math.max(0, listItemsEl.scrollTop + overshootBottom);
  }
}

// The worker cannot fetch blob: images, so their bytes travel with the export
// request (bounded by the 16 MiB archive limit). Unreadable blobs are sent
// as-is and the worker reports them as failed.
const EXPORT_PAGE_BYTES_LIMIT = 16 * 1024 * 1024;
async function attachPageBytesForExport(exportImages) {
  let budget = EXPORT_PAGE_BYTES_LIMIT;
  const out = [];
  for (const image of exportImages) {
    if (!isBlobUrl(image?.src) || budget <= 0) { out.push(image); continue; }
    try {
      const page = await readPageBlob(image.src, budget);
      budget -= page.size;
      out.push({ ...image, pageBytesBase64: page.base64, pageContentType: page.contentType });
    } catch {
      out.push(image);
    }
  }
  return out;
}

let zipExportInFlight = false;
const exportProgress = globalThis.ImageMetaExportProgress?.createController(); // button progress (modules/export-progress.js)

// Sends one DOWNLOAD_IMAGES_ZIP at a time; a second request while one runs is
// refused with a status message instead of starting another export.
async function runZipExport(exportImages, label) {
  if (zipExportInFlight) {
    setStatusMessage("Export already running.");
    return false;
  }
  zipExportInFlight = true;
  setStatusMessage(`Preparing ZIP for ${exportImages.length} ${label} image(s)...`);
  exportProgress?.begin(exportImages.length);
  try {
    // Only await when there are blob: images: the plain path sends synchronously.
    const images = exportImages.some((image) => isBlobUrl(image?.src))
      ? await attachPageBytesForExport(exportImages) : exportImages;
    const result = await chrome.runtime.sendMessage({ type: "DOWNLOAD_IMAGES_ZIP", images });
    setStatusMessage(globalThis.ImageMetaExportProgress.formatOutcome(result, exportImages.length));
  } catch (e) {
    setStatusMessage(`ZIP export failed: ${String(e)}`);
  } finally {
    zipExportInFlight = false;
    exportProgress?.end();
  }
  return true;
}

async function downloadAllImages() {
  if (!lastScannedImages.length) {
    setStatusMessage("No images to export. Scan the page first.");
    return;
  }

  if (!visibleListImages.length) {
    setStatusMessage("No visible images to export. Adjust filters or search first.");
    return;
  }

  await runZipExport(visibleListImages.slice(), "visible");
}

// --- List multi-select and bulk actions (logic in modules/selection.js) ---
const listSelection = globalThis.ImageMetaSelection;
let listMultiSelection = { selected: new Set(), anchor: "" };
let selectionBarEl = null;

function getVisibleListKeys() {
  return visibleListImages.map((img) => safeAbsoluteUrl(img.src));
}

function getSelectedListImages() {
  const byKey = new Map(visibleListImages.map((img) => [safeAbsoluteUrl(img.src), img]));
  return listSelection.inOrder(listMultiSelection.selected, getVisibleListKeys()).map((key) => byKey.get(key)).filter(Boolean);
}

function clearListSelection() {
  listMultiSelection = { selected: new Set(), anchor: "" };
  syncListSelectionUi();
}

// Prunes rows that are no longer visible, then refreshes row highlight and bar.
function syncListSelectionUi() {
  listMultiSelection.selected = listSelection.prune(listMultiSelection.selected, getVisibleListKeys());
  const selected = listMultiSelection.selected;
  if (listItemsEl) {
    for (const row of listItemsEl.querySelectorAll(".imv-item")) {
      row.classList.toggle("imv-item-multi", selected.has(row.dataset.srcAbs));
    }
  }
  if (!selectionBarEl) return;
  selectionBarEl.hidden = selected.size < 2;
  const countEl = selectionBarEl.querySelector(".imv-selection-count");
  if (countEl) countEl.textContent = `${selected.size} selected`;
}

// Returns true when the click was a Ctrl/Cmd/Shift selection click (no detail change).
function handleListRowSelectionClick(event, img) {
  const result = listSelection.applyClick(listMultiSelection, {
    key: safeAbsoluteUrl(img.src),
    ctrl: event.ctrlKey || event.metaKey,
    shift: event.shiftKey,
    currentKey: selectedImageSrc,
    orderedKeys: getVisibleListKeys()
  });
  listMultiSelection = { selected: result.selected, anchor: result.anchor };
  syncListSelectionUi();
  return !result.plain;
}

function selectAllVisibleListRows() {
  const keys = getVisibleListKeys();
  listMultiSelection = { selected: listSelection.selectAll(keys), anchor: listMultiSelection.anchor || keys[0] || "" };
  syncListSelectionUi();
}

async function downloadSelectedImages() {
  const exportImages = getSelectedListImages();
  if (!exportImages.length) return;
  await runZipExport(exportImages, "selected");
}

async function copySelectedUrls() {
  const urls = getSelectedListImages().map((img) => safeAbsoluteUrl(img.src));
  if (!urls.length) return;
  const copied = await copyTextToClipboard(urls.join("\n"));
  setStatusMessage(copied ? `Copied ${urls.length} URL(s).` : "Could not copy URLs.");
}

async function copySelectedMetadata() {
  const images = getSelectedListImages();
  if (!images.length) return;
  setStatusMessage(`Collecting metadata for ${images.length} image(s)...`);
  const rows = await Promise.all(images.map(async (img) => {
    const url = safeAbsoluteUrl(img.src);
    const listMeta = await getListMetadataForImage(img.src);
    return { url, ...(listMeta || EMPTY_LIST_META) };
  }));
  const copied = await copyTextToClipboard(JSON.stringify(rows, null, 2));
  setStatusMessage(copied ? `Copied metadata for ${rows.length} image(s).` : "Could not copy metadata.");
}

function createSelectionBar() {
  selectionBarEl = document.createElement("div");
  selectionBarEl.className = "imv-selection-bar";
  selectionBarEl.hidden = true;
  const countEl = document.createElement("span");
  countEl.className = "imv-selection-count";
  selectionBarEl.appendChild(countEl);
  const actions = [
    ["Download", "Download selected images as ZIP", downloadSelectedImages],
    ["Copy URLs", "Copy selected image URLs", copySelectedUrls],
    ["Copy metadata", "Copy selected image metadata as JSON", copySelectedMetadata],
    ["Clear", "Clear selection", clearListSelection]
  ];
  for (const [label, title, handler] of actions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "imv-btn imv-selection-btn";
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener("click", () => handler());
    if (handler === downloadSelectedImages) exportProgress?.track(btn);
    selectionBarEl.appendChild(btn);
  }
  return selectionBarEl;
}

function onListSelectAllKey(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || String(event.key).toLowerCase() !== "a") return;
  if (isTypingTarget(event.target)) return;
  event.preventDefault();
  event.stopPropagation();
  selectAllVisibleListRows();
}

// --- Details quick-copy: click (or Enter/Space on) a key/value row copies its value ---
function markCopyableKvRows(root) {
  if (!root) return;
  for (const row of root.querySelectorAll(".imv-kv-row")) {
    if (row.dataset.imvCopy) continue;
    row.dataset.imvCopy = "1";
    row.classList.add("imv-kv-copyable");
    row.tabIndex = 0;
    row.title = "Click to copy value";
  }
}

async function onDetailsKvCopy(event) {
  if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
  if (event.defaultPrevented) return;
  const row = event.target?.closest?.(".imv-kv-copyable");
  if (!row || !detailsEl?.contains(row)) return;
  // Host/source URL values keep their open-link behaviour.
  if (event.target.closest(".imv-link-value")) return;
  if (event.type === "click") {
    // Chrome reports a selection inside a shadow root via the root's getSelection().
    const sel = overlayShadow?.getSelection?.() || window.getSelection?.();
    if (sel && !sel.isCollapsed && row.contains(sel.anchorNode)) return;
  } else {
    event.preventDefault();
  }
  const key = row.querySelector(".imv-kv-key")?.textContent || "";
  // Photo rows carry the exact copy text (e.g. "48.208200, 16.373800" for a Location row with a map link).
  const value = row.dataset.copyValue ?? (row.querySelector(".imv-kv-value")?.textContent || "");
  const copied = await copyTextToClipboard(value);
  setStatusMessage(copied ? `Copied ${key || "value"}` : `Could not copy ${key || "value"}`);
  if (!copied) return;
  row.classList.add("imv-kv-copied");
  window.setTimeout(() => row.classList.remove("imv-kv-copied"), 1200);
}

function scanNow(selectedSrc) {
  if (!overlayRoot || overlayClosing || !detailsEl) return;
  activeMetadataRequestId += 1;
  listMultiSelection = { selected: new Set(), anchor: "" };
  // A rescan starts over: drop the previous scan's queued work and retry
  // images that failed before.
  clearQueuedListWork();
  listMetaFailures.clear();
  cancelListRefresh();
  // Rows hold their scan entry (alt, size hints), so a rescan builds fresh ones.
  resetListRows();
  setStatusMessage("Scanning...");
  const images = collectImages();
  lastScannedImages = images;
  sizeListMetaCache(images.length);
  selectedImageSrc = selectedSrc ? safeAbsoluteUrl(selectedSrc) : "";
  renderList(images, selectedImageSrc);

  if (selectedSrc) {
    const selected = findImageBySrc(images, selectedSrc);
    if (selected) {
      if (safeAbsoluteUrl(selected.src) !== selectedImageSrc) updateSelectedRow(selected.src);
      loadAndShowMetadata(selected);
      setStatusMessage(`Found ${shared.formatImageCount(images.length)}.`);
      return;
    }
    // Not in the DOM scan (cross-origin frame, image removed since the click,
    // unusual markup). The service worker can still fetch it: list it first and
    // show its metadata, with a message that says why it was added.
    const target = safeAbsoluteUrl(selectedSrc);
    if (/^(https?:|data:image\/|blob:)/i.test(target)) {
      const entry = { src: target, alt: "", width: 0, height: 0, sourceKind: "context-menu" };
      lastScannedImages = [entry, ...images];
      sizeListMetaCache(lastScannedImages.length);
      renderList(lastScannedImages, target);
      updateSelectedRow(target);
      loadAndShowMetadata(entry);
      setStatusMessage(hasCrossOriginFrames()
        ? `Found ${shared.formatImageCount(images.length)}. The clicked image is likely inside a cross-origin frame the page scan cannot read; showing it on its own.`
        : `Found ${shared.formatImageCount(images.length)}. The clicked image was not in the page scan; showing it on its own.`);
      return;
    }
    detailsEl.textContent = hasCrossOriginFrames()
      ? "The clicked image is inside a cross-origin frame that the page scan cannot read."
      : "Selected image was not found in the current DOM scan.";
  } else {
    const firstVisible = visibleListImages[0] || null;
    if (firstVisible) {
      updateSelectedRow(firstVisible.src);
      loadAndShowMetadata(firstVisible);
      setStatusMessage(`Found ${shared.formatImageCount(images.length)}.`);
      return;
    }
    detailsEl.textContent = "No images found on this page.";
  }

  setStatusMessage(`Found ${shared.formatImageCount(images.length)}. Click one to view metadata.`);
}

// Set while the close animation runs; calling it removes the overlay at once.
let finishPendingClose = null;
let overlayDetachObserver = null;

// The overlay host is a <div> appended to <html>; it only renders in HTML
// documents (an SVG or XML document as documentElement would not show it).
function canHostOverlay() {
  const root = document.documentElement;
  if (!root) return false;
  const ns = root.namespaceURI;
  if (ns && ns !== "http://www.w3.org/1999/xhtml") return false;
  return String(root.tagName || "").toLowerCase() === "html";
}

// The page removed the overlay (SPA re-render, hydration, document.open):
// tear everything down so keys reach the page again and the next toggle opens.
function handleOverlayDetached() {
  if (!overlayRoot || overlayRoot.isConnected) return false;
  closeOverlay();
  finishPendingClose?.();
  return true;
}

function watchOverlayDetach() {
  overlayDetachObserver?.disconnect?.();
  overlayDetachObserver = null;
  if (typeof MutationObserver !== "function" || !document.documentElement) return;
  try {
    overlayDetachObserver = new MutationObserver(() => {
      if (overlayRoot && !overlayRoot.isConnected) handleOverlayDetached();
    });
    overlayDetachObserver.observe(document.documentElement, { childList: true });
  } catch {
    overlayDetachObserver = null;
  }
}
// A toolbar toggle while prefs are still loading cancels the pending open.
let imvPrefsOpenCancelled = false;

function closeOverlay() {
  if (!overlayRoot || overlayClosing) return;

  closeFullscreenImage();
  if (imvPrefsLoaded) {
    imvPrefsSaver?.flush();
  } else if (imvPrefsOpenSnapshot) {
    // Prefs still loading: remember the user's state; applyLatePrefs merges it.
    imvPrefsCloseSnapshot = snapshotUserPrefs();
  }
  clearQueuedListWork();
  cancelListRefresh();
  exportProgress?.end(); // re-enable Download buttons; later progress messages are ignored
  if (listSearchDebounceTimer) {
    clearTimeout(listSearchDebounceTimer);
    listSearchDebounceTimer = null;
  }
  // Invalidate pending work immediately, not after the closing animation.
  activeMetadataRequestId += 1;
  listRenderToken += 1;
  listHydrationToken += 1;
  listColorHydrationToken += 1;
  overlayClosing = true;
  const rootToRemove = overlayRoot;
  const hostToRemove = overlayHost;
  rootToRemove.classList.remove("is-open");
  rootToRemove.classList.add("is-closing");
  const panelToRemove = panelEl;
  // Leave the top layer now so the page is interactive again during the fade
  // (the layer keeps display:block, so the animation still shows).
  globalThis.ImageMetaOverlayHost?.leaveTopLayer?.(hostToRemove, overlayLayer);

  const finalizeClose = () => {
    if (rootToRemove.parentNode) rootToRemove.remove();
    if (hostToRemove?.parentNode) hostToRemove.remove();
    if (overlayRoot === rootToRemove) {
      scopes?.dispose?.(); // Release scope frame cache, last frames and WebGL state (R5/P4).
      overlayRoot = null;
      overlayHost = null;
      overlayShadow = null;
      overlayLayer = null;
      listEl = null;
      listItemsEl = null;
      sortSelectEl = null;
      sortDirectionBtnEl = null;
      filterBarEl = null;
      searchInputEl = null;
      searchModeSelectEl = null;
      showVariantsToggleEl = null;
      filterButtons.clear();
      availableFilterTypes = new Set();
      visibleListImages = [];
      resetListRows();
      listRowObserver = null;
      listMultiSelection = { selected: new Set(), anchor: "" };
      selectionBarEl = null;
      detailsEl = null;
      statusEl = null;
      panelEl = null;
      listRenderToken += 1;
      listHydrationToken += 1;
      listSearchQuery = "";
      listSearchMode = "metadata";
      overlayClosing = false;
    }
  };

  let finalized = false;
  const finishOnce = () => {
    if (finalized) return;
    finalized = true;
    if (finishPendingClose === finishOnce) finishPendingClose = null;
    finalizeClose();
  };
  finishPendingClose = finishOnce;

  if (panelToRemove) {
    panelToRemove.addEventListener("transitionend", finishOnce, { once: true });
  }
  setTimeout(finishOnce, 320);

  if (overlayKeyHandler) {
    document.removeEventListener("keydown", overlayKeyHandler, true);
    overlayKeyHandler = null;
  }
  overlayDetachObserver?.disconnect?.();
  overlayDetachObserver = null;
  restorePageFocus();
}

// Page element that had focus before the overlay opened; refocused on close.
let pageFocusBeforeOverlay = null;

// Takes focus away from the page (a focused page input would otherwise eat the
// shortcuts and receive j/k/arrow keystrokes) and puts it on the panel.
function rememberPageFocus() {
  const active = document.activeElement;
  if (active && active !== document.body && active !== document.documentElement && !isOverlayNode(active)) {
    pageFocusBeforeOverlay = active;
    try { active.blur?.(); } catch { /* ignore */ }
  }
}

function focusOverlayPanel() {
  rememberPageFocus();
  if (!panelEl) return;
  panelEl.tabIndex = -1;
  try { panelEl.focus({ preventScroll: true }); } catch { /* ignore */ }
}

function restorePageFocus() {
  const previous = pageFocusBeforeOverlay;
  pageFocusBeforeOverlay = null;
  if (!previous?.isConnected) return;
  const active = document.activeElement;
  if (active && active !== document.body && active !== document.documentElement && !isOverlayNode(active)) return;
  try { previous.focus?.({ preventScroll: true }); } catch { /* ignore */ }
}

// Puts overlayRoot into an isolated host: open shadow root (page CSS cannot
// reach it), dir=ltr, and a modal <dialog> in the top layer (above page modals,
// fullscreen elements, html filter/transform). Without the host module the
// root is appended to <html> as before.
function mountOverlayRoot() {
  const hostApi = globalThis.ImageMetaOverlayHost;
  if (!hostApi) {
    document.documentElement.appendChild(overlayRoot);
    return;
  }
  // Remember the page focus before the modal layer moves focus into itself.
  rememberPageFocus();
  const fetchFn = typeof fetch === "function" ? fetch : null;
  const { host, shadow, layer } = hostApi.createOverlayHost(document, chrome.runtime, fetchFn);
  overlayHost = host;
  overlayShadow = shadow;
  overlayLayer = layer;
  // Escape is handled by the shortcut handler (help, search, fullscreen first).
  layer.addEventListener("cancel", (event) => event.preventDefault());
  // If the browser closes the dialog anyway, close the overlay properly.
  layer.addEventListener("close", () => {
    if (overlayLayer === layer && overlayRoot && !overlayClosing) closeOverlay();
  });
  layer.appendChild(overlayRoot);
  document.documentElement.appendChild(host);
  hostApi.showInTopLayer(host, layer);
}

function openOverlay(initialSelectedSrc) {
  if (!canHostOverlay()) return;
  overlayClosing = false;
  overlayRoot = document.createElement("div");
  overlayRoot.id = "imv-overlay-root";

  const backdrop = document.createElement("div");
  backdrop.className = "imv-backdrop";
  backdrop.addEventListener("click", closeOverlay);

  panelEl = document.createElement("section");
  panelEl.className = "imv-panel";

  const header = document.createElement("div");
  header.className = "imv-header";

  const title = document.createElement("h2");
  title.className = "imv-title";
  title.textContent = "Image Metadata Viewer";

  const headerMain = document.createElement("div");
  headerMain.className = "imv-header-main";

  const actions = document.createElement("div");
  actions.className = "imv-actions";

  statusEl = document.createElement("div");
  statusEl.className = "imv-status";
  statusEl.style.display = "none";

  const scanBtn = document.createElement("button");
  scanBtn.className = "imv-btn imv-btn-icon";
  scanBtn.title = "Rescan page";
  scanBtn.setAttribute("aria-label", "Rescan page");
  setButtonIcon(scanBtn, "reload.svg", "Scan");
  scanBtn.addEventListener("click", () => scanNow());

  const closeBtn = document.createElement("button");
  closeBtn.className = "imv-btn imv-btn-icon";
  closeBtn.title = "Close";
  closeBtn.setAttribute("aria-label", "Close");
  setButtonIcon(closeBtn, "close.svg", "Close");
  closeBtn.addEventListener("click", closeOverlay);

  actions.appendChild(scanBtn);
  actions.appendChild(closeBtn);
  headerMain.appendChild(title);
  headerMain.appendChild(statusEl);
  header.appendChild(headerMain);
  header.appendChild(actions);

  const body = document.createElement("div");
  body.className = "imv-body";

  listEl = document.createElement("div");
  listEl.className = "imv-list";

  const listControls = document.createElement("div");
  listControls.className = "imv-list-controls";

  const sortWrap = document.createElement("label");
  sortWrap.className = "imv-list-sort";
  const sortLabel = document.createElement("span");
  sortLabel.textContent = "Sort";
  sortSelectEl = document.createElement("select");
  sortSelectEl.className = "imv-list-sort-select";
  const sortOptions = [
    { value: "fileName", label: "File Name" },
    { value: "fileSize", label: "File Size" },
    { value: "longEdge", label: "Long Edge" },
      { value: "aspectRatio", label: "Aspect Ratio" },
      { value: "brightness", label: "Avg Brightness" },
      { value: "saturation", label: "Avg Saturation" },
      { value: "hue", label: "Avg Hue" },
      { value: "date", label: "Date" },
    { value: "copyright", label: "Copyright" }
  ];
  for (const opt of sortOptions) {
    const option = document.createElement("option");
    option.value = opt.value;
    option.textContent = opt.label;
    sortSelectEl.appendChild(option);
  }
  sortSelectEl.value = listSortKey;
  sortSelectEl.addEventListener("change", () => {
    listSortKey = sortSelectEl.value || "fileName";
    // A new key starts in its natural direction (names A-Z, sizes largest first).
    listSortDirection = "default";
    updateSortDirectionButton();
    renderList(lastScannedImages, selectedImageSrc);
  });
  sortDirectionBtnEl = document.createElement("button");
  sortDirectionBtnEl.type = "button";
  sortDirectionBtnEl.className = "imv-btn imv-list-sort-dir";
  sortDirectionBtnEl.addEventListener("click", (event) => {
    // The label wraps the button; keep the click from also focusing the select.
    event.preventDefault();
    reverseListSort();
  });
  updateSortDirectionButton();
  sortWrap.appendChild(sortLabel);
  sortWrap.appendChild(sortSelectEl);
  sortWrap.appendChild(sortDirectionBtnEl);

  const searchWrap = document.createElement("label");
  searchWrap.className = "imv-list-search";

  const searchRow = document.createElement("div");
  searchRow.className = "imv-list-search-row";

  searchInputEl = document.createElement("input");
  searchInputEl.className = "imv-list-search-input";
  searchInputEl.type = "search";
  searchInputEl.autocomplete = "off";
  searchInputEl.value = listSearchQuery;
  searchInputEl.setAttribute("aria-label", "Search image list");
  searchInputEl.title = globalThis.ImageMetaSearchQuery.FIELD_HELP;
  searchInputEl.addEventListener("input", () => {
    // Debounced: typing a word renders once, not once per keystroke. Rendering
    // never re-requests rows whose metadata is already known.
    if (listSearchDebounceTimer) clearTimeout(listSearchDebounceTimer);
    listSearchDebounceTimer = setTimeout(() => {
      listSearchDebounceTimer = null;
      if (!searchInputEl) return;
      listSearchQuery = String(searchInputEl.value || "").trim().toLowerCase();
      renderList(lastScannedImages, selectedImageSrc);
    }, LIST_SEARCH_DEBOUNCE_MS);
  });

  searchModeSelectEl = document.createElement("select");
  searchModeSelectEl.className = "imv-list-search-mode";
  searchModeSelectEl.setAttribute("aria-label", "Search mode");
  const metadataModeOption = document.createElement("option");
  metadataModeOption.value = "metadata";
  metadataModeOption.textContent = "All";
  const filenameModeOption = document.createElement("option");
  filenameModeOption.value = "filename";
  filenameModeOption.textContent = "Filename";
  const pathModeOption = document.createElement("option");
  pathModeOption.value = "path";
  pathModeOption.textContent = "Full Path";
  searchModeSelectEl.appendChild(metadataModeOption);
  searchModeSelectEl.appendChild(filenameModeOption);
  searchModeSelectEl.appendChild(pathModeOption);
  searchModeSelectEl.value = listSearchMode;

  const updateSearchPlaceholder = () => {
    if (!searchInputEl) return;
    if (listSearchMode === "path") {
      searchInputEl.placeholder = "Search full image URL...";
      return;
    }
    if (listSearchMode === "metadata") {
      // Short enough for the narrowest list; the full syntax is in the title tooltip.
      searchInputEl.placeholder = "Search \u00b7 e.g. iso>800";
      return;
    }
    searchInputEl.placeholder = "Search filename...";
  };

  searchModeSelectEl.addEventListener("change", () => {
    const mode = ["metadata", "filename", "path"].includes(searchModeSelectEl.value) ? searchModeSelectEl.value : "metadata";
    listSearchMode = mode;
    updateSearchPlaceholder();
    renderList(lastScannedImages, selectedImageSrc);
  });

  updateSearchPlaceholder();

  searchRow.appendChild(searchInputEl);
  searchRow.appendChild(searchModeSelectEl);
  searchWrap.appendChild(searchRow);

  const variantsToggleLabel = document.createElement("label");
  variantsToggleLabel.className = "imv-list-toggle";
  showVariantsToggleEl = document.createElement("input");
  showVariantsToggleEl.type = "checkbox";
  showVariantsToggleEl.checked = showImageVariants;
  showVariantsToggleEl.addEventListener("change", () => {
    showImageVariants = Boolean(showVariantsToggleEl.checked);
    renderList(lastScannedImages, selectedImageSrc);
  });
  const variantsToggleText = document.createElement("span");
  variantsToggleText.textContent = "Show smaller variants";
  variantsToggleLabel.appendChild(showVariantsToggleEl);
  variantsToggleLabel.appendChild(variantsToggleText);

  filterBarEl = document.createElement("div");
  filterBarEl.className = "imv-list-filters";

  const listActionRow = document.createElement("div");
  listActionRow.className = "imv-list-action-row";

  const downloadBtn = document.createElement("button");
  downloadBtn.className = "imv-btn imv-list-action-btn";
  downloadBtn.type = "button";
  downloadBtn.title = "Download all visible images as ZIP";
  downloadBtn.setAttribute("aria-label", "Download all visible images as ZIP");
  setButtonIcon(downloadBtn, "download-all.svg", "ZIP");
  downloadBtn.appendChild(document.createTextNode("Download All"));
  downloadBtn.addEventListener("click", downloadAllImages);
  exportProgress?.track(downloadBtn);
  listActionRow.appendChild(downloadBtn);

  filterButtons.clear();
  for (const key of FILTER_TYPES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "imv-filter-btn";
    btn.textContent = FILTER_LABELS[key];
    btn.dataset.filter = key;
    btn.classList.toggle("is-active", listTypeFilters.has(key));
    btn.style.display = "none";

    btn.addEventListener("click", (event) => {
      const ctrlMulti = event.ctrlKey || event.metaKey;
      if (ctrlMulti) {
        if (listTypeFilters.has(key)) {
          listTypeFilters.delete(key);
        } else {
          listTypeFilters.add(key);
        }
        if (!Array.from(availableFilterTypes).some((t) => listTypeFilters.has(t))) {
          for (const t of availableFilterTypes) listTypeFilters.add(t);
        }
      } else {
        listTypeFilters.clear();
        listTypeFilters.add(key);
      }
      typeFiltersPrunedAsUnavailable.clear(); // the user's choice from here on
      rememberTypeFilters(!ctrlMulti);
      renderList(lastScannedImages, selectedImageSrc);
    });

    btn.addEventListener("dblclick", (event) => {
      event.preventDefault();
      resetAllTypeFilters();
      rememberTypeFilters(false);
      renderList(lastScannedImages, selectedImageSrc);
    });
    filterButtons.set(key, btn);
    filterBarEl.appendChild(btn);
  }

  listItemsEl = document.createElement("div");
  listItemsEl.className = "imv-list-items";
  listRowObserver = createListRowObserver(listItemsEl);
  listControls.appendChild(sortWrap);
  listControls.appendChild(searchWrap);
  listControls.appendChild(variantsToggleLabel);
  listControls.appendChild(filterBarEl);
  listEl.appendChild(listControls);
  listEl.appendChild(listItemsEl);
  listEl.appendChild(createSelectionBar());
  listEl.appendChild(listActionRow);
  listItemsEl.tabIndex = 0;
  listEl.addEventListener("keydown", onListSelectAllKey);

  detailsEl = document.createElement("div");
  detailsEl.className = "imv-details";
  detailsEl.textContent = "Select an image to view metadata.";
  detailsEl.addEventListener("click", onDetailsKvCopy);
  detailsEl.addEventListener("keydown", onDetailsKvCopy);

  body.appendChild(listEl);
  body.appendChild(detailsEl);
  setupPrefsHooks(overlayRoot, body);

  panelEl.appendChild(header);
  panelEl.appendChild(body);

  panelEl.addEventListener("click", (event) => {
    event.stopPropagation();
  });

  overlayRoot.appendChild(backdrop);
  overlayRoot.appendChild(panelEl);
  mountOverlayRoot();
  watchOverlayDetach();
  focusOverlayPanel();
  requestAnimationFrame(() => {
    if (overlayRoot) overlayRoot.classList.add("is-open");
  });

  overlayKeyHandler = (event) => {
    if (handleOverlayDetached()) return;
    // composedPath()[0]: inside the shadow root event.target is only the host.
    const origin = eventOrigin(event);
    const insideOverlay = isOverlayNode(origin);
    const action = globalThis.ImageMetaShortcuts?.resolveShortcut?.({
      key: event.key,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      // Page inputs behind the backdrop never count as typing targets.
      typing: insideOverlay && isShortcutTypingTarget(origin)
    });
    // A page input behind the backdrop (focused again by the page) must not
    // receive typing while the overlay is open.
    const pageTyping = !insideOverlay && isShortcutTypingTarget(origin) &&
      !event.ctrlKey && !event.metaKey && !event.altKey;
    if (!action) {
      if (pageTyping) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (event.repeat && !globalThis.ImageMetaShortcuts?.isRepeatableAction?.(action)) {
      // Held key: swallow the repeats so they neither re-run the action nor
      // reach the page.
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (runShortcutAction(action, event) !== false || pageTyping) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  document.addEventListener("keydown", overlayKeyHandler, true);

  scanNow(initialSelectedSrc);
}

// --- Saved preferences (modules/prefs.js, chrome.storage.local "imvPrefs") ---
const imvPrefs = globalThis.ImageMetaPrefs || null;
const imvPrefsStorage = globalThis.chrome?.storage?.local || null;
const imvPrefsSaver = imvPrefs && imvPrefsStorage ? imvPrefs.createDebouncedSaver(imvPrefsStorage) : null;
const IMV_PREFS_LOAD_TIMEOUT_MS = 400;
let imvPrefsLoading = false;
let imvPrefsPendingSrc;
let savedTypeFilters = null;
let listColumnWidth = imvPrefs?.DEFAULTS?.listWidth || 340;
let savedSearchQueryText = null;
// False while a prefs load is pending: saves wait for it, so defaults never
// overwrite stored prefs.
let imvPrefsLoaded = true;
let imvPrefsSaveDeferred = false;
// What the user-facing state looked like when the overlay opened before prefs
// arrived; fields that differ later were changed by the user.
let imvPrefsOpenSnapshot = null;
let imvPrefsCloseSnapshot = null;

function collectPrefs() {
  return {
    listSortKey,
    listSortDirection,
    listSearchMode,
    listSearchQuery: searchInputEl ? String(searchInputEl.value || "") : listSearchQuery,
    listTypeFilters: savedTypeFilters || Array.from(listTypeFilters),
    showImageVariants,
    scopeType: scopes?.getScopeType?.(),
    previewMode: previewModes?.getMode?.(),
    listWidth: listColumnWidth
  };
}

// Raw prefs as the user set them; listTypeFilters is null until the user picks
// filters (the live set also shrinks to the types a page has).
function snapshotUserPrefs() {
  return { ...collectPrefs(), listTypeFilters: savedTypeFilters ? savedTypeFilters.slice() : null };
}

function schedulePrefsSave() {
  if (!imvPrefsSaver) return;
  if (!imvPrefsLoaded) {
    imvPrefsSaveDeferred = true;
    return;
  }
  imvPrefsSaver.schedule(collectPrefs);
}

function rememberTypeFilters(exclusive) {
  if (!imvPrefs) return;
  savedTypeFilters = imvPrefs.nextTypeFilters(savedTypeFilters, listTypeFilters, availableFilterTypes, exclusive);
}

function applyPrefsToState(prefs) {
  listSortKey = prefs.listSortKey;
  listSortDirection = prefs.listSortDirection || "default";
  listSearchMode = prefs.listSearchMode;
  listSearchQuery = prefs.listSearchQuery.trim().toLowerCase();
  savedSearchQueryText = prefs.listSearchQuery;
  listTypeFilters.clear();
  typeFiltersPrunedAsUnavailable.clear();
  for (const type of prefs.listTypeFilters) listTypeFilters.add(type);
  savedTypeFilters = prefs.listTypeFilters.slice();
  showImageVariants = prefs.showImageVariants;
  scopes?.setScopeType?.(prefs.scopeType);
  previewModes?.setMode?.(prefs.previewMode);
  listColumnWidth = prefs.listWidth;
}

function preloadOverlayStyles() {
  const hostApi = globalThis.ImageMetaOverlayHost;
  if (!hostApi || hostApi.getLoadedStyles()) return Promise.resolve(null);
  const fetchFn = typeof fetch === "function" ? fetch : null;
  return hostApi.loadOverlayStyles(chrome.runtime, fetchFn).catch(() => null);
}

// Loads prefs before the overlay is built so the first renderList already uses them.
function openOverlayWithPrefs(initialSelectedSrc) {
  if (!canHostOverlay()) return;
  if (!imvPrefsSaver) {
    if (globalThis.ImageMetaOverlayHost && !globalThis.ImageMetaOverlayHost.getLoadedStyles()) {
      preloadOverlayStyles().then(() => { if (!overlayRoot) openOverlay(initialSelectedSrc); });
      return;
    }
    openOverlay(initialSelectedSrc);
    return;
  }
  imvPrefsPendingSrc = initialSelectedSrc || imvPrefsPendingSrc;
  if (imvPrefsLoading) return;
  imvPrefsLoading = true;
  imvPrefsOpenCancelled = false;
  imvPrefsLoaded = false;
  imvPrefsSaveDeferred = false;
  imvPrefsOpenSnapshot = null;
  imvPrefsCloseSnapshot = null;
  const loading = imvPrefs.load(imvPrefsStorage);
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), IMV_PREFS_LOAD_TIMEOUT_MS));
  // The overlay CSS loads in parallel (first open only; cached afterwards), so
  // the first paint is styled. A failed load opens anyway.
  const styles = preloadOverlayStyles();
  // Prefs that arrived while the styles were still loading count as on time.
  let arrivedPrefs = null;
  loading.then((prefs) => { arrivedPrefs = prefs; }, () => {});
  Promise.all([Promise.race([loading, timeout]), styles]).then(([prefs]) => prefs || arrivedPrefs)
    .then((prefs) => {
      if (!prefs) {
        // Slow storage: open with current state now, apply prefs when they arrive.
        loading.then(applyLatePrefs).catch(() => {});
        return;
      }
      applyPrefsToState(prefs);
      imvPrefsSaver.markSaved(prefs);
      imvPrefsLoaded = true;
    })
    .catch(() => { imvPrefsLoaded = true; })
    .finally(() => {
      imvPrefsLoading = false;
      const src = imvPrefsPendingSrc;
      imvPrefsPendingSrc = undefined;
      if (imvPrefsOpenCancelled) {
        imvPrefsOpenCancelled = false;
        return;
      }
      if (!overlayRoot) openOverlay(src);
      if (!imvPrefsLoaded && overlayRoot) imvPrefsOpenSnapshot = snapshotUserPrefs();
    });
}

function applyLatePrefs(prefs) {
  const isOpen = Boolean(overlayRoot && !overlayClosing && listEl);
  const baseline = imvPrefsOpenSnapshot;
  const current = isOpen ? snapshotUserPrefs() : imvPrefsCloseSnapshot;
  const touched = baseline && current ? imvPrefs.changedFields(baseline, current) : [];
  const merged = touched.length ? imvPrefs.mergeLatePrefs(prefs, current, touched) : prefs;
  imvPrefsOpenSnapshot = null;
  imvPrefsCloseSnapshot = null;
  imvPrefsLoaded = true;
  imvPrefsSaver.markSaved(prefs);
  if (!isOpen) {
    // Closed before the prefs arrived: keep what the user changed meanwhile.
    if (touched.length) {
      imvPrefsSaver.schedule(merged);
      imvPrefsSaver.flush();
    }
    return;
  }
  const typedQuery = searchInputEl ? String(searchInputEl.value || "") : null;
  applyPrefsToState(merged);
  if (sortSelectEl) sortSelectEl.value = listSortKey;
  updateSortDirectionButton();
  if (searchModeSelectEl && searchModeSelectEl.value !== listSearchMode) {
    searchModeSelectEl.value = listSearchMode;
    searchModeSelectEl.dispatchEvent(new Event("change"));
  }
  const queryText = savedSearchQueryText ?? listSearchQuery;
  // Never rewrite the box while it holds what the user typed.
  if (searchInputEl && !touched.includes("listSearchQuery") && typedQuery !== queryText) searchInputEl.value = queryText;
  savedSearchQueryText = null;
  if (showVariantsToggleEl) showVariantsToggleEl.checked = showImageVariants;
  listEl.parentElement?.style.setProperty("--imv-list-width", `${listColumnWidth}px`);
  renderList(lastScannedImages, selectedImageSrc);
  if (touched.length || imvPrefsSaveDeferred) schedulePrefsSave();
  imvPrefsSaveDeferred = false;
}

function setupPrefsHooks(root, body) {
  body.style.setProperty("--imv-list-width", `${listColumnWidth}px`);
  // Show the query as typed; listSearchQuery holds the lowercased match form.
  if (searchInputEl && savedSearchQueryText !== null) searchInputEl.value = savedSearchQueryText;
  savedSearchQueryText = null;
  // Capture phase: the panel stops click propagation. State is read when the save timer fires.
  for (const type of ["click", "change", "input"]) {
    root.addEventListener(type, schedulePrefsSave, true);
  }

  const handle = document.createElement("div");
  handle.className = "imv-list-resizer";
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-label", "Resize image list");
  handle.title = "Drag to resize the list";
  let drag = null;
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag = { startX: event.clientX, startWidth: listColumnWidth };
    handle.setPointerCapture?.(event.pointerId);
    body.classList.add("is-resizing");
  });
  handle.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const clamp = imvPrefs?.clampListWidth || ((v) => Math.max(220, Math.min(640, Math.round(v))));
    listColumnWidth = clamp(drag.startWidth + event.clientX - drag.startX);
    body.style.setProperty("--imv-list-width", `${listColumnWidth}px`);
  });
  const endDrag = (event) => {
    if (!drag) return;
    drag = null;
    handle.releasePointerCapture?.(event.pointerId);
    body.classList.remove("is-resizing");
    schedulePrefsSave();
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
  body.appendChild(handle);
}

// Keyboard shortcuts: keys -> action names live in modules/shortcuts.js;
// this block maps action names to the existing overlay functions.
function isShortcutTypingTarget(target) {
  if (!isTypingTarget(target)) return false;
  const type = String(target.type || "").toLowerCase();
  return !(target.tagName === "INPUT" && ["checkbox", "radio", "button", "submit", "reset"].includes(type));
}

function getShortcutHelpEl() {
  return overlayRoot?.querySelector?.(".imv-shortcut-help") || null;
}

function toggleShortcutHelp() {
  const existing = getShortcutHelpEl();
  if (existing) {
    existing.remove();
    return;
  }
  if (!overlayRoot) return;
  const isMac = /Mac|iPhone|iPad/i.test(String(navigator.platform || navigator.userAgent || ""));
  const rows = globalThis.ImageMetaShortcuts?.getHelpRows?.(isMac) || [];
  const help = document.createElement("div");
  help.className = "imv-shortcut-help";
  help.setAttribute("role", "dialog");
  help.setAttribute("aria-label", "Keyboard shortcuts");
  const box = document.createElement("div");
  box.className = "imv-shortcut-help-box";
  const heading = document.createElement("h3");
  heading.textContent = "Keyboard shortcuts";
  box.appendChild(heading);
  const table = document.createElement("table");
  for (const row of rows) {
    const tr = document.createElement("tr");
    const keysCell = document.createElement("td");
    keysCell.className = "imv-shortcut-keys";
    row.keys.forEach((key, i) => {
      if (i) keysCell.appendChild(document.createTextNode(" / "));
      const kbd = document.createElement("kbd");
      kbd.textContent = key;
      keysCell.appendChild(kbd);
    });
    const descCell = document.createElement("td");
    descCell.textContent = row.description;
    tr.appendChild(keysCell);
    tr.appendChild(descCell);
    table.appendChild(tr);
  }
  box.appendChild(table);
  help.appendChild(box);
  help.addEventListener("click", () => help.remove());
  overlayRoot.appendChild(help);
}

function handleShortcutEscape(event) {
  const help = getShortcutHelpEl();
  if (help) {
    help.remove();
    return;
  }
  if (searchInputEl && eventOrigin(event) === searchInputEl) {
    if (searchInputEl.value) {
      searchInputEl.value = "";
      searchInputEl.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      searchInputEl.blur();
    }
    return;
  }
  if (fullscreenImageOverlayEl) {
    closeFullscreenImage();
    return;
  }
  closeOverlay();
}

function cyclePreviewModeShortcut(step) {
  const buttons = Array.from(detailsEl?.querySelectorAll?.(".imv-preview-mode-btn") || []);
  if (!buttons.length) return false;
  const current = Math.max(0, buttons.findIndex((btn) => btn.classList.contains("is-active")));
  const next = buttons[(current + step + buttons.length) % buttons.length];
  next.click();
  setStatusMessage(`Preview: ${next.textContent}`);
  return true;
}

function cycleSortShortcut() {
  if (!sortSelectEl || !sortSelectEl.options.length) return false;
  const options = Array.from(sortSelectEl.options);
  const current = Math.max(0, options.findIndex((opt) => opt.value === sortSelectEl.value));
  const next = options[(current + 1) % options.length];
  sortSelectEl.value = next.value;
  sortSelectEl.dispatchEvent(new Event("change", { bubbles: true }));
  setStatusMessage(`Sort: ${next.textContent}`);
  return true;
}

function reverseSortShortcut() {
  if (!sortSelectEl) return false;
  const direction = reverseListSort();
  setStatusMessage(`Sort: ${sortSelectEl.selectedOptions?.[0]?.textContent || listSortKey}, ${direction === "desc" ? "descending" : "ascending"}`);
  return true;
}

function toggleVariantsShortcut() {
  if (!showVariantsToggleEl) return false;
  showVariantsToggleEl.checked = !showVariantsToggleEl.checked;
  showVariantsToggleEl.dispatchEvent(new Event("change", { bubbles: true }));
  setStatusMessage(showVariantsToggleEl.checked ? "Showing smaller variants." : "Hiding smaller variants.");
  return true;
}

function toggleFullscreenImageShortcut() {
  if (fullscreenImageOverlayEl?.dataset?.fullscreenKey === "image") {
    closeFullscreenImage();
    return true;
  }
  const canvas = detailsEl?.querySelector?.(".imv-preview-canvas");
  if (!canvas) return false;
  canvas.click();
  return true;
}

function toggleFullscreenScopeShortcut() {
  if (fullscreenImageOverlayEl?.dataset?.fullscreenKey === "scope") {
    closeFullscreenImage();
    return true;
  }
  const scopeCanvas = getCurrentScopeCanvas();
  if (!scopeCanvas) return false;
  toggleFullscreenScope(scopeCanvas);
  return true;
}

function focusSearchShortcut() {
  if (!searchInputEl) return false;
  searchInputEl.focus();
  searchInputEl.select();
  return true;
}

function copyCurrentUrlShortcut() {
  if (!selectedImageSrc) return false;
  copyTextToClipboard(selectedImageSrc).then((ok) => {
    setStatusMessage(ok ? "Image URL copied." : "Could not copy image URL.");
  });
  return true;
}

function openCurrentImageShortcut() {
  if (!selectedImageSrc) return false;
  window.open(selectedImageSrc, "_blank", "noopener");
  return true;
}

// Returns false when the key had no effect, so the browser default still applies.
function runShortcutAction(action, event) {
  const PAGE = 10;
  const END = Number.MAX_SAFE_INTEGER;
  switch (action) {
    case "escape": handleShortcutEscape(event); return true;
    case "nextImage": selectAdjacentImage(1); return true;
    case "prevImage": selectAdjacentImage(-1); return true;
    case "firstImage": selectAdjacentImage(-END); return true;
    case "lastImage": selectAdjacentImage(END); return true;
    case "pageDown": selectAdjacentImage(PAGE); return true;
    case "pageUp": selectAdjacentImage(-PAGE); return true;
    case "scopeHistogram": return requestScopeChange("histogram");
    case "scopeWaveform": return requestScopeChange("waveform");
    case "scopeVectorscope": return requestScopeChange("vectorscope");
    case "nextScope": return cycleScope(1);
    case "prevScope": return cycleScope(-1);
    case "fullscreenImage": return toggleFullscreenImageShortcut();
    case "fullscreenScope": return toggleFullscreenScopeShortcut();
    case "nextPreviewMode": return cyclePreviewModeShortcut(1);
    case "prevPreviewMode": return cyclePreviewModeShortcut(-1);
    case "focusSearch": return focusSearchShortcut();
    case "toggleVariants": return toggleVariantsShortcut();
    case "cycleSort": return cycleSortShortcut();
    case "reverseSort": return reverseSortShortcut();
    case "openImage": return openCurrentImageShortcut();
    case "copyUrl": return copyCurrentUrlShortcut();
    case "downloadVisible": downloadAllImages(); return true;
    case "rescan": scanNow(); return true;
    case "toggleHelp": toggleShortcutHelp(); return true;
    default: return false;
  }
}

function toggleOverlay() {
  handleOverlayDetached();
  if (imvPrefsLoading && !overlayRoot) {
    // Second click while the first open still waits for prefs: cancel it
    // (a third click opens again).
    imvPrefsOpenCancelled = !imvPrefsOpenCancelled;
    return;
  }
  if (overlayRoot && overlayClosing) {
    // Click during the close animation: finish the close now and reopen.
    finishPendingClose?.();
    openOverlayWithPrefs();
    return;
  }
  if (overlayRoot) {
    closeOverlay();
    return;
  }
  openOverlayWithPrefs();
}

function openOverlayForImage(srcUrl) {
  if (!srcUrl) return;
  handleOverlayDetached();

  if (imvPrefsLoading && !overlayRoot) {
    imvPrefsOpenCancelled = false;
    imvPrefsPendingSrc = srcUrl;
    return;
  }
  if (overlayRoot && overlayClosing) {
    // The closing panel is about to lose detailsEl: replace it with a fresh one.
    finishPendingClose?.();
  }
  if (!overlayRoot) {
    openOverlayWithPrefs(srcUrl);
    return;
  }

  scanNow(srcUrl);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "IMV_EXPORT_PROGRESS") {
    if (overlayRoot && !overlayClosing) exportProgress?.progress(msg.done, msg.total);
    return;
  }
  if (msg?.type === "TOGGLE_IMAGE_META_OVERLAY") {
    toggleOverlay();
    sendResponse({ ok: true });
    return;
  }

  if (msg?.type === "OPEN_IMAGE_META_OVERLAY") {
    openOverlayForImage(msg.srcUrl);
    sendResponse({ ok: true });
  }
});








