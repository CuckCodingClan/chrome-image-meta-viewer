let overlayRoot = null;
let listEl = null;
let listItemsEl = null;
let sortSelectEl = null;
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
let listSearchQuery = "";
let listSearchMode = "metadata";
let previewMode = "normal";
let previewPeakingColor = "yellow";
const FILTER_TYPES = ["jpeg", "png", "svg", "webp", "gif", "avif", "heif", "jxl", "bmp", "tiff", "ico"];
const PREVIEW_MODES = ["normal", "falseColor", "peaking", "alpha"];
const PREVIEW_PEAKING_COLORS = {
  yellow: { label: "Yellow", rgb: [255, 220, 20] },
  red: { label: "Red", rgb: [255, 72, 52] },
  green: { label: "Green", rgb: [90, 255, 80] },
  cyan: { label: "Cyan", rgb: [48, 220, 255] },
  magenta: { label: "Magenta", rgb: [232, 84, 255] },
  white: { label: "White", rgb: [255, 255, 255] }
};
const FILE_NAME_COMPARE_OPTIONS = { sensitivity: "base" };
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
const imageMetaCache = new Map();
const imageMetaInflight = new Map();
const imageColorStatsCache = new Map();
const imageColorStatsInflight = new Map();
const shared = globalThis.ImageMetaShared;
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

function findImageBySrc(images, srcUrl) {
  const target = safeAbsoluteUrl(srcUrl);
  return (
    images.find((img) => safeAbsoluteUrl(img.src) === target) ||
    images.find((img) => img.src === srcUrl) ||
    null
  );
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

  const promise = chrome.runtime
    .sendMessage({ type: "GET_IMAGE_METADATA", url: srcUrl })
    .then((meta) => {
      const listMeta = toListMetadata(meta || {});
      imageMetaCache.set(key, listMeta);
      imageMetaInflight.delete(key);
      return listMeta;
    })
    .catch(() => {
      const empty = { ...EMPTY_LIST_META };
      imageMetaCache.set(key, empty);
      imageMetaInflight.delete(key);
      return empty;
    });

  imageMetaInflight.set(key, promise);
  return promise;
}

function getCachedListMetadataForImage(srcUrl) {
  const key = safeAbsoluteUrl(srcUrl);
  return imageMetaCache.get(key) || EMPTY_LIST_META;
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

async function computeColorStatsFromSource(sourceUrl) {
  try {
    const img = new Image();
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    if (!String(sourceUrl || "").startsWith("data:")) img.crossOrigin = "anonymous";
    await new Promise((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("image load failed"));
      img.src = sourceUrl;
    });
    if (!img.naturalWidth || !img.naturalHeight) return { ...EMPTY_COLOR_STATS };
    const maxEdge = 96;
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { ...EMPTY_COLOR_STATS };
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;

    let lumSum = 0;
    let satSum = 0;
    let hueX = 0;
    let hueY = 0;
    let hueWeight = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a <= 0) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const hsv = rgbToHsv(r, g, b);
      lumSum += lum;
      satSum += hsv.s;
      if (hsv.s > 0.01) {
        const rad = (hsv.h * Math.PI) / 180;
        const wgt = hsv.s;
        hueX += Math.cos(rad) * wgt;
        hueY += Math.sin(rad) * wgt;
        hueWeight += wgt;
      }
      count += 1;
    }
    if (!count) return { ...EMPTY_COLOR_STATS };
    const brightness = (lumSum / count / 255) * 100;
    const saturation = (satSum / count) * 100;
    let hue = -1;
    if (hueWeight > 0) {
      const deg = (Math.atan2(hueY, hueX) * 180) / Math.PI;
      hue = (deg + 360) % 360;
    }
    return { brightness, saturation, hue };
  } catch {
    return { ...EMPTY_COLOR_STATS };
  }
}

async function getColorStatsForImage(srcUrl) {
  const key = safeAbsoluteUrl(srcUrl);
  if (imageColorStatsCache.has(key)) return imageColorStatsCache.get(key);
  if (imageColorStatsInflight.has(key)) return imageColorStatsInflight.get(key);

  const promise = chrome.runtime
    .sendMessage({ type: "GET_IMAGE_METADATA", url: srcUrl, includeDataUrl: true })
    .then((meta) => computeColorStatsFromSource(meta?.imageDataUrl || srcUrl))
    .then((stats) => {
      imageColorStatsCache.set(key, stats || { ...EMPTY_COLOR_STATS });
      imageColorStatsInflight.delete(key);
      return imageColorStatsCache.get(key);
    })
    .catch(() => {
      const empty = { ...EMPTY_COLOR_STATS };
      imageColorStatsCache.set(key, empty);
      imageColorStatsInflight.delete(key);
      return empty;
    });

  imageColorStatsInflight.set(key, promise);
  return promise;
}

function normalizeExifColorSpace(value) {
  return shared.normalizeExifColorSpace(value);
}

function normalizeExifCompression(value) {
  return shared.normalizeExifCompression(value);
}

function formatExposureTime(value) {
  if (value == null || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return String(value);

  if (n < 1) {
    const denom = Math.round(1 / n);
    if (denom > 0) return `1/${denom}s`;
  }

  return `${n}s`;
}

function formatAperture(value) {
  if (value == null || value === "") return "--";
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return `f/${String(value)}`;
  return `f/${n}`;
}

function formatIso(value) {
  if (value == null || value === "") return "--";
  const v = Array.isArray(value) ? value[0] : value;
  return `ISO ${v}`;
}

function formatAwb(value) {
  if (value == null || value === "") return "--";
  if (value === 0) return "AWB";
  if (value === 1) return "MWB";
  return "WB";
}

function formatFocal(value) {
  if (value == null || value === "") return "--";
  const v = Array.isArray(value) ? value[0] : value;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return `${v}`;
  return `${n}mm`;
}

function toPositiveNumber(value) {
  return Math.max(0, Number(value) || 0);
}

function compareFileNames(aName, bName) {
  return aName.localeCompare(bName, undefined, FILE_NAME_COMPARE_OPTIONS);
}

function formatAspectRatio(width, height) {
  const ratio = getAspectRatioValue(width, height);
  if (!ratio) return "";
  const roundedRatio = Math.round(ratio * 100) / 100;
  const ratioText = roundedRatio.toFixed(2).replace(/\.?0+$/, "").replace(".", ",");
  return `1:${ratioText}`;
}

function formatFileSize(bytes) {
  const size = Number(bytes) || 0;
  if (!Number.isFinite(size) || size <= 0) return "";
  if (size < 1024) return `${Math.round(size)} B`;
  const kb = size / 1024;
  if (kb < 1024) return `${kb.toFixed(1).replace(".", ",")} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2).replace(".", ",")} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2).replace(".", ",")} GB`;
}

function createCaptureExifCard(exif) {
  const hasValue = (v) => v != null && v !== "";
  const cameraItems = [];
  if (hasValue(exif.FNumber)) cameraItems.push({ label: "Aperture", value: formatAperture(exif.FNumber) });
  if (hasValue(exif.ExposureTime)) cameraItems.push({ label: "Shutter", value: formatExposureTime(exif.ExposureTime) });
  if (hasValue(exif.FocalLength)) cameraItems.push({ label: "Focal", value: formatFocal(exif.FocalLength) });
  if (hasValue(exif.ISOSpeedRatings)) cameraItems.push({ label: "ISO", value: formatIso(exif.ISOSpeedRatings) });
  if (hasValue(exif.WhiteBalance)) cameraItems.push({ label: "WB", value: formatAwb(exif.WhiteBalance) });

  const exifEntries = buildExifPanelData(exif);
  const exifKeys = Object.keys(exifEntries);
  if (!cameraItems.length && !exifKeys.length) return null;

  const card = document.createElement("section");
  card.className = "imv-section-card imv-capture-card";

  const heading = document.createElement("h3");
  heading.className = "imv-section-title";
  heading.textContent = "Capture & EXIF";
  card.appendChild(heading);

  if (cameraItems.length) {
    const strip = document.createElement("div");
    strip.className = "imv-capture-strip";
    for (const item of cameraItems) {
      const chip = document.createElement("div");
      chip.className = "imv-capture-chip";
      const label = document.createElement("div");
      label.className = "imv-capture-chip-label";
      label.textContent = item.label;
      const value = document.createElement("div");
      value.className = "imv-capture-chip-value";
      value.textContent = item.value;
      chip.appendChild(label);
      chip.appendChild(value);
      strip.appendChild(chip);
    }
    card.appendChild(strip);
  }

  if (exifKeys.length) {
    const exifWrap = document.createElement("div");
    exifWrap.className = "imv-capture-exif";
    const list = document.createElement("div");
    list.className = "imv-kv-list";
    for (const key of exifKeys) {
      const row = document.createElement("div");
      row.className = "imv-kv-row";
      const k = document.createElement("div");
      k.className = "imv-kv-key";
      k.textContent = key;
      const v = document.createElement("div");
      v.className = "imv-kv-value";
      v.textContent = exifEntries[key];
      row.appendChild(k);
      row.appendChild(v);
      list.appendChild(row);
    }
    exifWrap.appendChild(list);
    card.appendChild(exifWrap);
  }

  return card;
}

function createKeyValueSection(title, entries) {
  return shared.createKeyValueSection(document, title, entries, "imv-");
}

// EXIF panel customization:
// Add/remove/reorder items in this list to control the panel.
const EXIF_PANEL_FIELDS = [
  { key: "DateTimeOriginal", label: "Date" },
  { key: "Orientation", label: "Orientation" },
  { key: "Make", label: "Make" },
  { key: "Model", label: "Model" },
  { key: "LensModel", label: "Lens" },
  { key: "BodySerialNumber", label: "Camera Serial" },
  { key: "LensSerialNumber", label: "Lens Serial" },
  { key: "ColorSpace", label: "Color Space" },
  { key: "Compression", label: "Compression" },
  { key: "Copyright", label: "Copyright" },
  { key: "Artist", label: "Artist" },
  { key: "Software", label: "Software" },
  { key: "GPSDecimal", label: "GPS" }
];

function formatExifFieldValue(key, value) {
  if (value == null || value === "") return "";
  if (key === "FNumber") return formatAperture(value);
  if (key === "FocalLength") return formatFocal(value);
  if (key === "ExposureTime") return formatExposureTime(value);
  if (key === "ColorSpace") return normalizeExifColorSpace(value);
  if (key === "Compression") return normalizeExifCompression(value);
  if (key === "GPSDecimal") {
    if (value && value.latitude != null && value.longitude != null) {
      return `${value.latitude}, ${value.longitude}`;
    }
    return "";
  }
  return value;
}

function buildExifPanelData(exif) {
  const out = {};
  for (const field of EXIF_PANEL_FIELDS) {
    const raw = exif?.[field.key];
    const formatted = formatExifFieldValue(field.key, raw);
    if (formatted == null || formatted === "") continue;
    out[field.label] = formatted;
  }
  return out;
}

function extractRightsFields(imageInfo) {
  const out = {};
  const setIf = (key, value) => {
    if (value == null || value === "") return;
    out[key] = value;
  };
  const addFields = (prefix, fields) => {
    if (!fields || typeof fields !== "object") return;
    setIf(`${prefix} Title`, fields.title);
    setIf(`${prefix} Description`, fields.description);
    setIf(`${prefix} Creator`, fields.creator);
    setIf(`${prefix} Rights`, fields.rights);
    setIf(`${prefix} Keywords`, fields.keywords);
  };
  addFields("XMP", imageInfo?.xmpFields);
  addFields("IPTC", imageInfo?.iptcFields);
  return out;
}

function buildDevelopAdjustmentsSection(imageInfo) {
  const develop = imageInfo?.xmpFields?.develop;
  if (!develop || typeof develop !== "object") return null;
  const entries = {
    processVersion: develop.processVersion,
    profile: develop.profile,
    whiteBalance: develop.whiteBalance,
    temperature: develop.temperature,
    tint: develop.tint,
    exposure: develop.exposure,
    contrast: develop.contrast,
    highlights: develop.highlights,
    shadows: develop.shadows,
    whites: develop.whites,
    blacks: develop.blacks,
    clarity: develop.clarity,
    texture: develop.texture,
    dehaze: develop.dehaze,
    vibrance: develop.vibrance,
    saturation: develop.saturation,
    sharpening: develop.sharpening,
    noiseReduction: develop.noiseReduction,
    colorNoiseReduction: develop.colorNoiseReduction,
    toneCurveName: develop.toneCurveName
  };
  const hasAny = Object.values(entries).some((v) => v != null && v !== "");
  if (!hasAny) return null;
  return createKeyValueSection("Develop Adjustments", entries);
}

function formatPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return `${n.toFixed(1).replace(/\.0$/, "")}%`;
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

function getFalseColorRgb(luma) {
  const t = Math.max(0, Math.min(1, Number(luma) || 0));
  const gray = t * 255;
  const stops = [
    { at: 0.0, color: [224, 72, 228] },
    { at: 0.08, color: [150, 48, 236] },
    { at: 0.14, color: [78, 20, 230] },
    { at: 0.22, color: [56, 56, 56] },
    { at: 0.33, color: [88, 88, 88] },
    { at: 0.36, color: [124, 255, 42] },
    { at: 0.4, color: [102, 102, 102] },
    { at: 0.5, color: [140, 140, 140] },
    { at: 0.53, color: [232, 182, 196] },
    { at: 0.58, color: [160, 160, 160] },
    { at: 0.78, color: [198, 198, 198] },
    { at: 0.88, color: [255, 244, 42] },
    { at: 0.94, color: [242, 72, 42] },
    { at: 1.0, color: [255, 255, 255] }
  ];

  const blend = (a, b, mix) => [
    Math.round(a[0] + (b[0] - a[0]) * mix),
    Math.round(a[1] + (b[1] - a[1]) * mix),
    Math.round(a[2] + (b[2] - a[2]) * mix)
  ];

  for (let i = 0; i < stops.length - 1; i += 1) {
    const left = stops[i];
    const right = stops[i + 1];
    if (t > right.at) continue;
    const span = Math.max(0.0001, right.at - left.at);
    const mix = Math.max(0, Math.min(1, (t - left.at) / span));
    const [r, g, b] = blend(left.color, right.color, mix);
    return { r, g, b };
  }

  const fallback = Math.round(gray);
  return { r: fallback, g: fallback, b: fallback };
}

function getPreviewModeLabel(mode) {
  if (mode === "falseColor") return "False Color";
  if (mode === "peaking") return "Focus Peaking";
  if (mode === "alpha") return "Alpha";
  return "Normal";
}
function getPeakingOverlayColor(strength) {
  const base = PREVIEW_PEAKING_COLORS[previewPeakingColor] || PREVIEW_PEAKING_COLORS.yellow;
  const mix = Math.max(0, Math.min(1, 0.15 + (Number(strength) || 0) * 0.45));
  const [r, g, b] = base.rgb;
  return {
    r: Math.round(r + (255 - r) * mix),
    g: Math.round(g + (255 - g) * mix),
    b: Math.round(b + (255 - b) * mix)
  };
}

function renderPreviewModeToCanvas(sourceImg, canvasEl, mode = "normal") {
  if (!sourceImg || !canvasEl || !sourceImg.naturalWidth || !sourceImg.naturalHeight) return false;

  const maxEdge = 2400;
  const scale = Math.min(1, maxEdge / Math.max(sourceImg.naturalWidth, sourceImg.naturalHeight));
  const w = Math.max(1, Math.round(sourceImg.naturalWidth * scale));
  const h = Math.max(1, Math.round(sourceImg.naturalHeight * scale));
  canvasEl.width = w;
  canvasEl.height = h;

  const ctx = canvasEl.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(sourceImg, 0, 0, w, h);

  if (mode === "normal") return true;

  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;
  if (mode === "falseColor") {
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3] / 255;
      const lum = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
      const mapped = getFalseColorRgb(lum);
      data[i] = mapped.r;
      data[i + 1] = mapped.g;
      data[i + 2] = mapped.b;
      data[i + 3] = Math.round(a * 255);
    }
    ctx.putImageData(img, 0, 0);
    return true;
  }

  if (mode === "alpha") {
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3];
      data[i] = alpha;
      data[i + 1] = alpha;
      data[i + 2] = alpha;
      data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return true;
  }

  if (mode === "peaking") {
    const luma = new Float32Array(w * h);
    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      luma[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    for (let y = 1; y < h - 1; y += 1) {
      for (let x = 1; x < w - 1; x += 1) {
        const p = y * w + x;
        const idx = p * 4;
        const gx = Math.abs(luma[p + 1] - luma[p - 1]);
        const gy = Math.abs(luma[p + w] - luma[p - w]);
        const grad = gx + gy;
        if (grad < 48) continue;
        const strength = Math.max(0, Math.min(1, (grad - 48) / 120));
        const overlay = getPeakingOverlayColor(strength);
        const mix = 0.5 + 0.35 * strength;
        data[idx] = Math.round(data[idx] * (1 - mix) + overlay.r * mix);
        data[idx + 1] = Math.round(data[idx + 1] * (1 - mix) + overlay.g * mix);
        data[idx + 2] = Math.round(data[idx + 2] * (1 - mix) + overlay.b * mix);
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return true;
  }

  return true;
}

function createPreviewModeControls(onChange) {
  const controls = document.createElement("div");
  controls.className = "imv-preview-modes";
  for (const mode of PREVIEW_MODES) {
    const group = document.createElement("div");
    group.className = "imv-preview-mode-group";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `imv-preview-mode-btn${previewMode === mode ? " is-active" : ""}`;
    btn.textContent = getPreviewModeLabel(mode);
    btn.addEventListener("click", () => {
      previewMode = mode;
      onChange?.(mode);
      for (const other of controls.querySelectorAll(".imv-preview-mode-btn")) {
        other.classList.toggle("is-active", other === btn);
      }
    });
    group.appendChild(btn);

    if (mode === "peaking") {
      const settingsBtn = document.createElement("button");
      settingsBtn.type = "button";
      settingsBtn.className = "imv-preview-mode-cog";
      settingsBtn.title = "Focus peaking color";
      settingsBtn.setAttribute("aria-label", "Focus peaking color");
      setButtonIcon(settingsBtn, "cog.svg", "Cog");

      const panel = document.createElement("div");
      panel.className = "imv-preview-mode-panel";
      for (const [value, option] of Object.entries(PREVIEW_PEAKING_COLORS)) {
        const colorBtn = document.createElement("button");
        colorBtn.type = "button";
        colorBtn.className = `imv-preview-color-chip${previewPeakingColor === value ? " is-active" : ""}`;
        colorBtn.title = option.label;
        colorBtn.setAttribute("aria-label", option.label);
        colorBtn.style.setProperty("--imv-chip-color", `rgb(${option.rgb[0]}, ${option.rgb[1]}, ${option.rgb[2]})`);
        colorBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          previewPeakingColor = value;
          onChange?.(previewMode);
          for (const other of panel.querySelectorAll(".imv-preview-color-chip")) {
            other.classList.toggle("is-active", other === colorBtn);
          }
          panel.classList.remove("is-open");
        });
        panel.appendChild(colorBtn);
      }

      settingsBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        panel.classList.toggle("is-open");
      });
      group.appendChild(settingsBtn);
      group.appendChild(panel);
    }

    controls.appendChild(group);
  }
  return controls;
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

  const structureHeading = document.createElement("div");
  structureHeading.className = "imv-analysis-subtitle";
  structureHeading.textContent = "Structure";
  target.appendChild(structureHeading);

  const structureGrid = document.createElement("div");
  structureGrid.className = "imv-analysis-grid";
  const structureEntries = [
    { label: "Contrast", value: formatPercent(analysis.contrastPercent) },
    { label: "Dyn Range", value: formatPercent(analysis.dynamicRangePercent) },
    { label: "Edge Density", value: formatPercent(analysis.edgeDensityPercent) },
    { label: "Color Balance", value: analysis.colorBalance || "" }
  ];
  for (const entry of structureEntries) {
    if (!entry.value) continue;
    const item = document.createElement("div");
    item.className = "imv-analysis-grid-item";

    const label = document.createElement("div");
    label.className = "imv-analysis-grid-label";
    label.textContent = entry.label;

    const value = document.createElement("div");
    value.className = "imv-analysis-grid-value";
    value.textContent = entry.value;

    item.appendChild(label);
    item.appendChild(value);
    structureGrid.appendChild(item);
  }
  if (structureGrid.childElementCount) target.appendChild(structureGrid);

  const channelHeading = document.createElement("div");
  channelHeading.className = "imv-analysis-subtitle";
  channelHeading.textContent = "Channels";
  target.appendChild(channelHeading);

  const channelGrid = document.createElement("div");
  channelGrid.className = "imv-analysis-grid";
  const channelEntries = [
    { label: "Red Avg", value: formatPercent(analysis.redAveragePercent) },
    { label: "Green Avg", value: formatPercent(analysis.greenAveragePercent) },
    { label: "Blue Avg", value: formatPercent(analysis.blueAveragePercent) },
    { label: "Red Peak", value: formatPercent(analysis.redPeakPercent) },
    { label: "Green Peak", value: formatPercent(analysis.greenPeakPercent) },
    { label: "Blue Peak", value: formatPercent(analysis.bluePeakPercent) }
  ];
  for (const entry of channelEntries) {
    if (!entry.value) continue;
    const item = document.createElement("div");
    item.className = "imv-analysis-grid-item";

    const label = document.createElement("div");
    label.className = "imv-analysis-grid-label";
    label.textContent = entry.label;

    const value = document.createElement("div");
    value.className = "imv-analysis-grid-value";
    value.textContent = entry.value;

    item.appendChild(label);
    item.appendChild(value);
    channelGrid.appendChild(item);
  }
  if (channelGrid.childElementCount) target.appendChild(channelGrid);

  if (Array.isArray(analysis.dominantColors) && analysis.dominantColors.length) {
    const paletteHeading = document.createElement("div");
    paletteHeading.className = "imv-analysis-subtitle";
    paletteHeading.textContent = "Dominant Colors";
    target.appendChild(paletteHeading);

    const palette = document.createElement("div");
    palette.className = "imv-analysis-palette";
    for (const color of analysis.dominantColors) {
      const swatch = document.createElement("button");
      swatch.className = "imv-palette-swatch";
      swatch.type = "button";
      swatch.style.background = color.hex;
      swatch.style.color = getReadableTextColor(color.hex);
      swatch.title = `Click to copy ${color.hex}`;
      swatch.setAttribute("aria-label", `Copy color ${color.hex}`);

      const label = document.createElement("span");
      label.className = "imv-palette-label";
      label.textContent = color.hex;
      swatch.appendChild(label);

      swatch.addEventListener("click", async () => {
        const copied = await copyTextToClipboard(color.hex);
        const message = copied ? `Copied ${color.hex}` : `Could not copy ${color.hex}`;
        swatch.title = message;
        setStatusMessage(message);
        window.setTimeout(() => {
          if (!swatch.isConnected) return;
          swatch.title = `Click to copy ${color.hex}`;
        }, 1200);
      });

      palette.appendChild(swatch);
    }
    target.appendChild(palette);
  }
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
    document.body.appendChild(input);
    input.focus();
    input.select();
    const copied = document.execCommand("copy");
    input.remove();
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

function toHexByte(value) {
  const n = Math.max(0, Math.min(255, Math.round(Number(value) || 0)));
  return n.toString(16).padStart(2, "0").toUpperCase();
}

function analyzePixelSourceData(data, width = 0, height = 0) {
  if (!data || !data.length) return null;

  const sampleWidth = Math.max(0, Number(width) || 0);
  const sampleHeight = Math.max(0, Number(height) || 0);
  const lumaMap = sampleWidth > 0 && sampleHeight > 0 ? new Float32Array(sampleWidth * sampleHeight) : null;
  let visiblePixels = 0;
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
  let edgePixels = 0;
  let strongEdgePixels = 0;
  const buckets = new Map();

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
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const hsv = rgbToHsv(r, g, b);
    const pixelIndex = i / 4;

    if (lumaMap) lumaMap[pixelIndex] = lum;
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

    const rq = Math.min(255, Math.round(r / 32) * 32);
    const gq = Math.min(255, Math.round(g / 32) * 32);
    const bq = Math.min(255, Math.round(b / 32) * 32);
    const key = `${rq},${gq},${bq}`;
    buckets.set(key, (buckets.get(key) || 0) + alphaWeight);
  }

  const totalPixels = visiblePixels + transparentPixels;
  if (!totalPixels) return null;

  if (lumaMap && sampleWidth > 1 && sampleHeight > 1) {
    for (let y = 1; y < sampleHeight; y += 1) {
      for (let x = 1; x < sampleWidth; x += 1) {
        const idx = y * sampleWidth + x;
        const here = lumaMap[idx];
        const left = lumaMap[idx - 1];
        const up = lumaMap[idx - sampleWidth];
        const grad = Math.abs(here - left) + Math.abs(here - up);
        edgePixels += 1;
        if (grad >= 44) strongEdgePixels += 1;
      }
    }
  }

  let hue = -1;
  if (hueWeight > 0) {
    const deg = (Math.atan2(hueY, hueX) * 180) / Math.PI;
    hue = (deg + 360) % 360;
  }

  const dominantColors = Array.from(buckets.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([key]) => {
      const [r, g, b] = key.split(",").map((part) => Number(part) || 0);
      return { hex: `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}` };
    });

  const avgLum = visiblePixels ? lumSum / visiblePixels : 0;
  const lumVariance = visiblePixels ? Math.max(0, lumSqSum / visiblePixels - avgLum * avgLum) : 0;
  const redAveragePercent = visiblePixels ? (rSum / visiblePixels / 255) * 100 : -1;
  const greenAveragePercent = visiblePixels ? (gSum / visiblePixels / 255) * 100 : -1;
  const blueAveragePercent = visiblePixels ? (bSum / visiblePixels / 255) * 100 : -1;

  return {
    visiblePixels,
    hasAlpha: transparentPixels > 0 || translucentPixels > 0,
    transparentPercent: (transparentPixels / totalPixels) * 100,
    translucentPercent: (translucentPixels / totalPixels) * 100,
    opaquePercent: (opaquePixels / totalPixels) * 100,
    brightness: visiblePixels ? (lumSum / visiblePixels / 255) * 100 : -1,
    saturation: visiblePixels ? (satSum / visiblePixels) * 100 : -1,
    hue,
    contrastPercent: Math.sqrt(lumVariance) / 255 * 100,
    dynamicRangePercent: visiblePixels ? ((lumaMax - lumaMin) / 255) * 100 : -1,
    edgeDensityPercent: edgePixels ? (strongEdgePixels / edgePixels) * 100 : -1,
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

async function computeImageAnalysisFromSource(sourceUrl) {
  try {
    const img = new Image();
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    if (!String(sourceUrl || "").startsWith("data:")) img.crossOrigin = "anonymous";
    await new Promise((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("image load failed"));
      img.src = sourceUrl;
    });
    if (!img.naturalWidth || !img.naturalHeight) return null;

    const maxEdge = 96;
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;

    ctx.drawImage(img, 0, 0, w, h);
    return analyzePixelSourceData(ctx.getImageData(0, 0, w, h).data, w, h);
  } catch {
    return null;
  }
}

function queueImageAnalysis(target, sourceUrl) {
  if (!target) return;
  const sourceKey = safeAbsoluteUrl(sourceUrl) || String(sourceUrl || "");
  target.dataset.analysisSource = sourceKey;
  computeImageAnalysisFromSource(sourceUrl).then((analysis) => {
    if (!target.isConnected) return;
    if (target.dataset.analysisSource !== sourceKey) return;
    renderImageAnalysisCard(target, analysis);
  });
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

function startFullscreenScopeMirror() {
  if (!fullscreenImageOverlayEl || fullscreenImageOverlayEl.dataset.fullscreenKey !== "scope") return;
  const tick = () => {
    if (!fullscreenImageOverlayEl || fullscreenImageOverlayEl.dataset.fullscreenKey !== "scope") return;
    const source = fullscreenImageOverlayEl.__sourceScopeCanvas;
    if (source && source.isConnected) {
      refreshFullscreenScopeFromCanvas(source);
    }
    fullscreenImageOverlayEl.__mirrorRafId = requestAnimationFrame(tick);
  };
  if (fullscreenImageOverlayEl.__mirrorRafId) {
    cancelAnimationFrame(fullscreenImageOverlayEl.__mirrorRafId);
  }
  fullscreenImageOverlayEl.__mirrorRafId = requestAnimationFrame(tick);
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
    const fullImg = fullscreenImageOverlayEl.querySelector(".imv-fullscreen-image");
    if (!fullImg) return;
    fullImg.src = imgSrc;
    fullImg.alt = imgAlt || "Image preview";
    fullscreenImageOverlayEl.dataset.srcAbs = safeAbsoluteUrl(imgSrc);
    return;
  }
  if (key === "scope") {
    refreshFullscreenScopeFromCanvas(scopeCanvas);
    updateFullscreenScopeControls();
  }
}

function toggleFullscreenImage(srcUrl, altText = "Image preview") {
  const nextSrc = safeAbsoluteUrl(srcUrl);
  if (!nextSrc) return;

  if (
    fullscreenImageOverlayEl &&
    fullscreenImageOverlayEl.dataset.srcAbs === nextSrc
  ) {
    closeFullscreenImage();
    return;
  }

  closeFullscreenImage();
  if (!overlayRoot) return;

  const fs = document.createElement("div");
  fs.className = "imv-fullscreen-image-overlay";
  fs.dataset.fullscreenKey = "image";
  fs.dataset.srcAbs = nextSrc;

  const img = document.createElement("img");
  img.className = "imv-fullscreen-image";
  img.src = srcUrl;
  img.alt = altText || "Image preview";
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
  startFullscreenScopeMirror();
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

function compareListItems(a, b) {
  const aUnknown = isUnknownFileName(a.fileName);
  const bUnknown = isUnknownFileName(b.fileName);
  if (aUnknown !== bUnknown) return aUnknown ? 1 : -1;

  if (listSortKey === "fileSize") {
    const aSize = toPositiveNumber(a.listMeta.fileSize);
    const bSize = toPositiveNumber(b.listMeta.fileSize);
    if (aSize !== bSize) return bSize - aSize;
    return compareFileNames(a.fileName, b.fileName);
  }
  if (listSortKey === "longEdge") {
    const aEdge = Math.max(toPositiveNumber(a.listMeta.width), toPositiveNumber(a.listMeta.height));
    const bEdge = Math.max(toPositiveNumber(b.listMeta.width), toPositiveNumber(b.listMeta.height));
    if (aEdge !== bEdge) return bEdge - aEdge;
    return compareFileNames(a.fileName, b.fileName);
  }
  if (listSortKey === "aspectRatio") {
    const aRatio = getAspectRatioValue(a.listMeta.width, a.listMeta.height);
    const bRatio = getAspectRatioValue(b.listMeta.width, b.listMeta.height);
    if (aRatio !== bRatio) return bRatio - aRatio;
    return compareFileNames(a.fileName, b.fileName);
  }
  if (listSortKey === "date") {
    const d = parseDateValue(b.listMeta.date) - parseDateValue(a.listMeta.date);
    if (d !== 0) return d;
    return compareFileNames(a.fileName, b.fileName);
  }
  if (listSortKey === "copyright") {
    const aCopy = String(a.listMeta.copyright || "");
    const bCopy = String(b.listMeta.copyright || "");
    const aEmpty = aCopy.trim() === "";
    const bEmpty = bCopy.trim() === "";
    if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
    const c = aCopy.localeCompare(bCopy, undefined, FILE_NAME_COMPARE_OPTIONS);
    if (c !== 0) return c;
    return compareFileNames(a.fileName, b.fileName);
  }
  if (listSortKey === "brightness" || listSortKey === "saturation" || listSortKey === "hue") {
    const aValue = Number(a.colorStats?.[listSortKey] ?? -1);
    const bValue = Number(b.colorStats?.[listSortKey] ?? -1);
    const aMissing = !Number.isFinite(aValue) || aValue < 0;
    const bMissing = !Number.isFinite(bValue) || bValue < 0;
    if (aMissing !== bMissing) return aMissing ? 1 : -1;
    if (!aMissing && aValue !== bValue) {
      if (listSortKey === "hue") return aValue - bValue;
      return bValue - aValue;
    }
    return compareFileNames(a.fileName, b.fileName);
  }
  return compareFileNames(a.fileName, b.fileName);
}

function applyListSortAndFilter(items) {
  const selectedAvailableCount = Array.from(availableFilterTypes).filter((t) => listTypeFilters.has(t)).length;
  const filterActive = availableFilterTypes.size > 0 && selectedAvailableCount < availableFilterTypes.size;
  const query = listSearchQuery.trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (filterActive) {
      const t = item.normalizedType;
      if (!t || !listTypeFilters.has(t)) return false;
    }

    if (!query) return true;

    const fileNameText = String(item.fileName || "").toLowerCase();
    const srcText = String(item.img?.src || "").toLowerCase();

    if (listSearchMode === "path") {
      return `${fileNameText} ${srcText}`.includes(query);
    }

    if (listSearchMode === "metadata") {
      const listMeta = item.listMeta || EMPTY_LIST_META;
      const dimensions =
        Number(listMeta.width) > 0 && Number(listMeta.height) > 0
          ? `${listMeta.width}x${listMeta.height}`
          : "";
      const metadataText = [
        listMeta.fileType,
        listMeta.date,
        listMeta.copyright,
        dimensions,
        listMeta.searchableFields
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return `${fileNameText} ${metadataText}`.includes(query);
    }

    return fileNameText.includes(query);
  });
  filtered.sort(compareListItems);
  return filtered;
}

function shouldKeepListItem(item) {
  const fileType = String(item.listMeta.fileType || "").toLowerCase();
  if (item.normalizedType) return true;
  if (fileType.startsWith("image/")) return true;
  const src = String(item.img?.src || "").toLowerCase();
  if (fileType && !fileType.startsWith("image/")) {
    // Some hosts return non-image content-types to extension fetches.
    // Keep entries that still look like real image URLs.
    if (src.startsWith("data:image/")) return true;
    if (/\.(png|jpe?g|gif|webp|svg|avif|heic|heif|jxl|bmp|tiff?|ico)([?#].*)?$/.test(src)) return true;
    return false;
  }
  if (src.startsWith("data:image/")) return true;
  if (/\.(png|jpe?g|gif|webp|svg|avif|heic|heif|jxl|bmp|tiff?|ico)([?#].*)?$/.test(src)) return true;
  return false;
}

function resetAllTypeFilters() {
  listTypeFilters.clear();
  for (const key of FILTER_TYPES) listTypeFilters.add(key);
}

function refreshFilterButtons(counts) {
  availableFilterTypes = new Set();
  for (const key of FILTER_TYPES) {
    const count = counts.get(key) || 0;
    if (count > 0) availableFilterTypes.add(key);
  }

  for (const key of FILTER_TYPES) {
    if (!availableFilterTypes.has(key)) {
      listTypeFilters.delete(key);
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

function renderMetadata(img, meta) {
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
  preview.src = previewSrc;
  preview.alt = img.alt || "Image preview";

  const previewContent = document.createElement("div");
  previewContent.className = "imv-preview-content";

  const previewMedia = document.createElement("div");
  previewMedia.className = "imv-preview-media";
  const previewCanvas = document.createElement("canvas");
  previewCanvas.className = "imv-preview-canvas";
  previewCanvas.title = "Click to open full screen";
  const applyPreviewMode = () => {
    const ok = renderPreviewModeToCanvas(preview, previewCanvas, previewMode);
    previewMedia.classList.toggle("is-alpha-mode", previewMode === "alpha");
    if (!ok) return;
    previewCanvas.dataset.previewMode = previewMode;
  };
  preview.addEventListener("load", applyPreviewMode);
  const previewModeControls = createPreviewModeControls(() => applyPreviewMode());
  previewCanvas.addEventListener("click", () => {
    const dataUrl = previewCanvas.toDataURL("image/png");
    toggleFullscreenImage(dataUrl, `${preview.alt} (${getPreviewModeLabel(previewMode)})`);
  });
  previewMedia.appendChild(previewCanvas);
  previewMedia.appendChild(previewModeControls);
  previewMedia.appendChild(preview);
  previewContent.appendChild(previewMedia);

  const scopeColumn = document.createElement("div");
  scopeColumn.className = "imv-preview-side";
  const createdScopeCard = scopes?.createScopeCard(document, chrome.runtime, preview);
  if (createdScopeCard) {
    scopeColumn.appendChild(createdScopeCard);
  }
  const imageSection = createKeyValueSection("Image", {
    fileName: getFileName(img.src),
    alt: img.alt || "",
    host: getSourceHost(img.src),
    sourceUrl: img.src,
    dimensions: `${resolvedWidth} x ${resolvedHeight}`,
    aspectRatio: formatAspectRatio(resolvedWidth, resolvedHeight)
  });
  imageSection.classList.add("imv-image-section");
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

  const captureExifCard = createCaptureExifCard(exif);
  if (captureExifCard) stack.appendChild(captureExifCard);

  stack.appendChild(
    createKeyValueSection("Image Technical", {
      format: imageInfo.format,
      width: imageInfo.width || exif.ImageWidth || exif.PixelXDimension,
      height: imageInfo.height || exif.ImageLength || exif.PixelYDimension,
      bitDepth: imageInfo.bitDepth || exif.BitsPerSample,
      bitDepthPerChannel: imageInfo.bitDepthPerChannel,
      channels: imageInfo.channels || exif.SamplesPerPixel,
      colorSpace: normalizeExifColorSpace(exif.ColorSpace),
      colorPrimaries: imageInfo.colorPrimaries,
      colorTransfer: imageInfo.colorTransfer,
      colorMode: imageInfo.colorMode,
      samplesPerPixel: exif.SamplesPerPixel,
      compression: imageInfo.compression || normalizeExifCompression(exif.Compression),
      orientation: exif.Orientation || imageInfo.orientation,
      progressive: imageInfo.progressive,
      alpha: imageInfo.alpha,
      alphaPremultiplied: imageInfo.alphaPremultiplied,
      animation: imageInfo.animation,
      animationFrames: imageInfo.animationFrames,
      animationDurationMs: imageInfo.animationDurationMs,
      animationLoop: imageInfo.animationLoop,
      dpi: imageInfo.dpi,
      colorProfile: imageInfo.colorProfile,
      colorProfileName: imageInfo.colorProfileName,
      embeddedExif: imageInfo.exif,
      embeddedXmp: imageInfo.xmp,
      embeddedIptc: imageInfo.iptc,
      jpegSubsampling: imageInfo.jpegSubsampling || exif.YCbCrSubSampling,
      quantizationTables: imageInfo.quantizationTables,
      planarConfiguration: exif.PlanarConfiguration,
      yCbCrPositioning: exif.YCbCrPositioning,
      interlace: imageInfo.interlace,
      ...extractRightsFields(imageInfo)
    })
  );

  const developSection = buildDevelopAdjustmentsSection(imageInfo);
  if (developSection) stack.appendChild(developSection);

  const analysisCard = createImageAnalysisCard();
  stack.appendChild(analysisCard.card);
  queueImageAnalysis(analysisCard.body, previewSrc);

  const rawExifCard = createRawMetadataSection("Raw EXIF", exif);
  if (rawExifCard) stack.appendChild(rawExifCard);

  const rawXmpCard = createRawMetadataSection("Raw XMP", imageInfo.xmpFields);
  if (rawXmpCard) stack.appendChild(rawXmpCard);

  const rawIptcCard = createRawMetadataSection("Raw IPTC", imageInfo.iptcFields);
  if (rawIptcCard) stack.appendChild(rawIptcCard);

  scopeColumn.appendChild(stack);
  previewContent.appendChild(scopeColumn);
  const scopeCanvas = createdScopeCard?.querySelector(".imv-scope-canvas");
  if (scopeCanvas) {
    applyFullscreenScopeMode(scopeCanvas, false, false);
    scopeCanvas.title = "Click to open full screen";
    scopeCanvas.style.cursor = "zoom-in";
    scopeCanvas.addEventListener("click", () => toggleFullscreenScope(scopeCanvas));
    scopeCanvas.addEventListener("imv-scope-rendered", (event) => {
      syncFullscreenOverlay(preview.src, preview.alt, scopeCanvas);
      const isAnimated = Boolean(event?.detail?.animate);
      if (isAnimated) {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            syncFullscreenOverlay(preview.src, preview.alt, scopeCanvas);
          });
        });
        setTimeout(() => {
          if (!scopeCanvas.isConnected) return;
          syncFullscreenOverlay(preview.src, preview.alt, scopeCanvas);
        }, 430);
      }
    });
  }
  syncFullscreenOverlay(preview.src, preview.alt, scopeCanvas);
  attachDetailWheelSwitch([previewCanvas, createdScopeCard, scopeCanvas]);

  previewCard.appendChild(previewContent);
  layout.appendChild(previewCard);
  detailsEl.appendChild(layout);
}

async function loadAndShowMetadata(img) {
  const requestId = ++activeMetadataRequestId;
  const hasExistingContent = detailsEl.childElementCount > 0;
  if (!hasExistingContent) {
    detailsEl.textContent = "Loading metadata...";
  } else {
    detailsEl.classList.add("imv-details-loading");
  }
  try {
    const meta = await chrome.runtime.sendMessage({
      type: "GET_IMAGE_METADATA",
      url: img.src,
      includeDataUrl: true
    });
    if (requestId !== activeMetadataRequestId) return;
    renderMetadata(img, meta || {});
  } catch (e) {
    if (requestId !== activeMetadataRequestId) return;
    if (!hasExistingContent) {
      detailsEl.textContent = `Failed to load metadata: ${String(e)}`;
    } else {
      setStatusMessage(`Failed to load metadata: ${String(e)}`);
    }
  } finally {
    if (requestId === activeMetadataRequestId) {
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

function getImageVariantGroupKey(item) {
  const fileName = String(item?.fileName || getFileName(item?.img?.src || "")).trim().toLowerCase();
  const type = String(item?.normalizedType || "").trim().toLowerCase();
  return `${fileName}::${type}`;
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
    const groupKey = getImageVariantGroupKey(item);
    const srcAbs = safeAbsoluteUrl(item.img.src);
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
    const groupKey = getImageVariantGroupKey(item);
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
      const representativeSrc = selectedEntry?.representative?.img?.src ? safeAbsoluteUrl(selectedEntry.representative.img.src) : "";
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
  thumb.src = img.src;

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

  row.addEventListener("click", () => {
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
    dateEl.textContent = listMeta.date || "-";
    fileSizeEl.textContent = fileSizeText ? `Size: ${fileSizeText}` : "Size: -";
    if (listMeta.copyright) {
      copyrightEl.style.display = "";
      copyrightEl.textContent = `Copyright: ${listMeta.copyright}`;
    } else {
      copyrightEl.style.display = "none";
      copyrightEl.textContent = "";
    }
  };

  if (preloadedListMeta) {
    assignListMeta(preloadedListMeta);
  } else {
    getListMetadataForImage(img.src).then(assignListMeta);
  }

  return row;
}

function renderList(images, selectedSrc, hydrate = true) {
  const selectedAbsolute = selectedSrc ? safeAbsoluteUrl(selectedSrc) : null;
  if (!listItemsEl) return;
  const token = ++listRenderToken;

  const items = images.map((img) => {
    const listMeta = getCachedListMetadataForImage(img.src);
    return {
      img,
      listMeta,
      colorStats: getCachedColorStatsForImage(img.src),
      fileName: getFileName(img.src),
      normalizedType: normalizeListType(listMeta.fileType, img.src)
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
  listItemsEl.innerHTML = "";
  if (!visibleItems.length) {
    visibleListImages = [];
    const empty = document.createElement("div");
    empty.className = "imv-empty-note";
    empty.textContent = listSearchQuery ? "No images match current filters and search." : "No images match current filters.";
    listItemsEl.appendChild(empty);
    return;
  }

  for (const item of visibleItems) {
    const isSelected = selectedRowSrc && safeAbsoluteUrl(item.img.src) === selectedRowSrc;
    listItemsEl.appendChild(createImageRow(item.img, Boolean(isSelected), item.listMeta, item.variantCount || 1));
  }

  if (!hydrate) return;
  if (isColorSortKey(listSortKey)) {
    const missingColor = images.filter((img) => !imageColorStatsCache.has(safeAbsoluteUrl(img.src)));
    if (missingColor.length) {
      const colorToken = ++listColorHydrationToken;
      Promise.all(missingColor.map((img) => getColorStatsForImage(img.src)))
        .then(() => {
          if (colorToken !== listColorHydrationToken) return;
          if (token !== listRenderToken) return;
          renderList(images, selectedImageSrc, false);
        })
        .catch(() => {
          // Ignore color-stat hydration failures.
        });
    }
  }
  const missing = images.filter((img) => !imageMetaCache.has(safeAbsoluteUrl(img.src)));
  if (!missing.length) return;
  const hydrationToken = ++listHydrationToken;
  Promise.all(missing.map((img) => getListMetadataForImage(img.src)))
    .then(() => {
      if (hydrationToken !== listHydrationToken) return;
      if (token !== listRenderToken) return;
      renderList(images, selectedImageSrc, false);
    })
    .catch(() => {
      // Ignore hydration failures; individual rows already handle fallbacks.
    });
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

async function downloadAllImages() {
  if (!lastScannedImages.length) {
    setStatusMessage("No images to export. Scan the page first.");
    return;
  }

  if (!visibleListImages.length) {
    setStatusMessage("No visible images to export. Adjust filters or search first.");
    return;
  }

  const exportImages = visibleListImages.slice();
  setStatusMessage(`Preparing ZIP for ${exportImages.length} visible image(s)...`);
  try {
    const result = await chrome.runtime.sendMessage({
      type: "DOWNLOAD_IMAGES_ZIP",
      images: exportImages
    });
    if (result?.error) {
      setStatusMessage(`ZIP export failed: ${result.error}`);
      return;
    }
    setStatusMessage(
      `ZIP download started with ${result?.started ?? 0}/${result?.total ?? exportImages.length} visible image(s).` +
      ((result?.failed ?? 0) > 0 ? ` Failed: ${result.failed}.` : "")
    );
  } catch (e) {
    setStatusMessage(`ZIP export failed: ${String(e)}`);
  }
}

function scanNow(selectedSrc) {
  setStatusMessage("Scanning...");
  const images = collectImages();
  lastScannedImages = images;
  selectedImageSrc = selectedSrc ? safeAbsoluteUrl(selectedSrc) : "";
  renderList(images, selectedImageSrc);

  if (selectedSrc) {
    const selected = findImageBySrc(images, selectedSrc);
    if (selected) {
      loadAndShowMetadata(selected);
      setStatusMessage(`Found ${images.length} image(s). Showing selected image metadata.`);
      return;
    }
    detailsEl.textContent = "Selected image was not found in the current DOM scan.";
  } else {
    const firstVisible = visibleListImages[0] || null;
    if (firstVisible) {
      updateSelectedRow(firstVisible.src);
      loadAndShowMetadata(firstVisible);
      setStatusMessage(`Found ${images.length} image(s). Showing first image metadata.`);
      return;
    }
    detailsEl.textContent = "No images found on this page.";
  }

  setStatusMessage(`Found ${images.length} image(s). Click one to view metadata.`);
}

function closeOverlay() {
  if (!overlayRoot || overlayClosing) return;

  closeFullscreenImage();
  overlayClosing = true;
  const rootToRemove = overlayRoot;
  rootToRemove.classList.remove("is-open");
  rootToRemove.classList.add("is-closing");
  const panelToRemove = panelEl;

  const finalizeClose = () => {
    if (rootToRemove.parentNode) rootToRemove.remove();
    if (overlayRoot === rootToRemove) {
      overlayRoot = null;
      listEl = null;
      listItemsEl = null;
      sortSelectEl = null;
      filterBarEl = null;
      searchInputEl = null;
      searchModeSelectEl = null;
      showVariantsToggleEl = null;
      filterButtons.clear();
      availableFilterTypes = new Set();
      visibleListImages = [];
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
    finalizeClose();
  };

  if (panelToRemove) {
    panelToRemove.addEventListener("transitionend", finishOnce, { once: true });
  }
  setTimeout(finishOnce, 320);

  if (overlayKeyHandler) {
    document.removeEventListener("keydown", overlayKeyHandler, true);
    overlayKeyHandler = null;
  }
}

function openOverlay(initialSelectedSrc) {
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
    renderList(lastScannedImages, selectedImageSrc);
  });
  sortWrap.appendChild(sortLabel);
  sortWrap.appendChild(sortSelectEl);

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
  searchInputEl.addEventListener("input", () => {
    listSearchQuery = String(searchInputEl.value || "").trim().toLowerCase();
    renderList(lastScannedImages, selectedImageSrc);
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
      searchInputEl.placeholder = "Search metadata + filename...";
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
      renderList(lastScannedImages, selectedImageSrc);
    });

    btn.addEventListener("dblclick", (event) => {
      event.preventDefault();
      resetAllTypeFilters();
      renderList(lastScannedImages, selectedImageSrc);
    });
    filterButtons.set(key, btn);
    filterBarEl.appendChild(btn);
  }

  listItemsEl = document.createElement("div");
  listItemsEl.className = "imv-list-items";
  listControls.appendChild(sortWrap);
  listControls.appendChild(searchWrap);
  listControls.appendChild(variantsToggleLabel);
  listControls.appendChild(filterBarEl);
  listEl.appendChild(listControls);
  listEl.appendChild(listItemsEl);
  listEl.appendChild(listActionRow);

  detailsEl = document.createElement("div");
  detailsEl.className = "imv-details";
  detailsEl.textContent = "Select an image to view metadata.";

  body.appendChild(listEl);
  body.appendChild(detailsEl);

  panelEl.appendChild(header);
  panelEl.appendChild(body);

  panelEl.addEventListener("click", (event) => {
    event.stopPropagation();
  });

  overlayRoot.appendChild(backdrop);
  overlayRoot.appendChild(panelEl);
  document.documentElement.appendChild(overlayRoot);
  requestAnimationFrame(() => {
    if (overlayRoot) overlayRoot.classList.add("is-open");
  });

  overlayKeyHandler = (event) => {
    if (event.key === "Escape") {
      if (fullscreenImageOverlayEl) {
        closeFullscreenImage();
        return;
      }
      closeOverlay();
      return;
    }

    if (isTypingTarget(event.target)) return;

    if (event.key === "1") {
      if (requestScopeChange("histogram")) event.preventDefault();
      return;
    }

    if (event.key === "2") {
      if (requestScopeChange("waveform")) event.preventDefault();
      return;
    }

    if (event.key === "3") {
      if (requestScopeChange("vectorscope")) event.preventDefault();
      return;
    }

    if (event.key === "Tab") {
      if (cycleScope(event.shiftKey ? -1 : 1)) {
        event.preventDefault();
      }
    }
  };
  document.addEventListener("keydown", overlayKeyHandler, true);

  scanNow(initialSelectedSrc);
}

function toggleOverlay() {
  if (overlayRoot) {
    closeOverlay();
    return;
  }
  openOverlay();
}

function openOverlayForImage(srcUrl) {
  if (!srcUrl) return;

  if (!overlayRoot) {
    openOverlay(srcUrl);
    return;
  }

  scanNow(srcUrl);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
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








