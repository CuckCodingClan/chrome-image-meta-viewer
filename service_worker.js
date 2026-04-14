import { extractExif } from "./modules/exif.js";
import { parseImageInfo } from "./modules/image-parsers/index.js";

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

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_IMAGE_META_OVERLAY" });
  } catch {
    // Ignore tabs where content script is unavailable.
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== IMAGE_MENU_ID || !info.srcUrl || !tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, {
      type: "OPEN_IMAGE_META_OVERLAY",
      srcUrl: info.srcUrl
    });
  } catch {
    // Ignore tabs where content script is unavailable.
  }
});

async function fetchHeaders(url) {
  try {
    const head = await fetch(url, { method: "HEAD" });
    return head;
  } catch {
    return null;
  }
}

function headersToObject(headers) {
  const obj = {};
  for (const [k, v] of headers.entries()) obj[k.toLowerCase()] = v;
  return obj;
}

async function fetchBytes(url) {
  const res = await fetch(url);
  const buf = await res.arrayBuffer();
  return { res, buf };
}

function arrayBufferToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function parseExifFromArrayBuffer(arrayBuffer) {
  try {
    return extractExif(arrayBuffer);
  } catch (e) {
    return { _error: String(e) };
  }
}

function sanitizeFileName(name) {
  const cleaned = String(name || "")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "image";
}

function fileNameFromUrl(url, index) {
  try {
    const parsed = new URL(url);
    const raw = parsed.pathname.split("/").filter(Boolean).pop() || "";
    const decoded = decodeURIComponent(raw);
    const base = sanitizeFileName(decoded.replace(/\.[A-Za-z0-9]{2,5}$/, ""));
    const extMatch = decoded.match(/\.([A-Za-z0-9]{2,5})$/);
    const ext = extMatch ? extMatch[1].toLowerCase() : "jpg";
    return `${String(index + 1).padStart(3, "0")}_${base}.${ext}`;
  } catch {
    return `${String(index + 1).padStart(3, "0")}_image.jpg`;
  }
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
  const text = normalizeMetadataValue(value);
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
    writeUint16(localView, 6, 0);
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
    writeUint16(centralView, 8, 0);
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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
    if (msg?.type === "GET_IMAGE_METADATA") {
      const url = msg.url;
      const includeDataUrl = Boolean(msg.includeDataUrl);

      const headerRes = await fetchHeaders(url);
      const headerObj = headerRes ? headersToObject(headerRes.headers) : {};

      let exif = {};
      let imageInfo = {};
      let fetchInfo = {};
      let imageDataUrl = "";
      try {
        const { res, buf } = await fetchBytes(url);
        fetchInfo = {
          ok: res.ok,
          status: res.status,
          contentType: res.headers.get("content-type") || headerObj["content-type"] || "",
          contentLength: res.headers.get("content-length") || headerObj["content-length"] || "",
          lastModified: res.headers.get("last-modified") || headerObj["last-modified"] || ""
        };
        exif = await parseExifFromArrayBuffer(buf);
        imageInfo = parseImageInfo(buf, fetchInfo.contentType);
        const contentType = String(fetchInfo.contentType || "").toLowerCase();
        if (
          includeDataUrl &&
          res.ok &&
          contentType.startsWith("image/") &&
          buf.byteLength > 0 &&
          buf.byteLength <= MAX_INLINE_IMAGE_BYTES
        ) {
          imageDataUrl = `data:${contentType};base64,${arrayBufferToBase64(buf)}`;
        }
      } catch (e) {
        fetchInfo = { error: String(e) };
      }

      sendResponse({ url, headers: headerObj, fetchInfo, exif, imageInfo, imageDataUrl });
      return;
    }

    if (msg?.type === "DOWNLOAD_IMAGES_ZIP") {
      const images = Array.isArray(msg.images) ? msg.images : [];
      let packed = 0;
      let failed = 0;
      const entries = [];
      const metadataRows = [];
      const textEncoder = new TextEncoder();

      for (let i = 0; i < images.length; i += 1) {
        const image = images[i] || {};
        const src = image.src;
        const fileName = src ? fileNameFromUrl(src, i) : `${String(i + 1).padStart(3, "0")}_image.jpg`;
        const metadataItem = {
          index: i + 1,
          fileName,
          url: src || "",
          scan: {
            alt: image.alt || "",
            width: image.width || 0,
            height: image.height || 0,
            sourceKind: image.sourceKind || ""
          }
        };

        if (!src) {
          failed += 1;
          metadataItem.error = "Missing image URL.";
          metadataRows.push(buildMetadataSummaryRow(metadataItem));
          continue;
        }

        try {
          const { res, buf } = await fetchBytes(src);
          metadataItem.fetchInfo = {
            ok: res.ok,
            status: res.status,
            contentType: res.headers.get("content-type") || "",
            contentLength: res.headers.get("content-length") || "",
            lastModified: res.headers.get("last-modified") || ""
          };
          if (!res.ok) {
            failed += 1;
            metadataItem.error = `Fetch failed with status ${res.status}.`;
            metadataRows.push(buildMetadataSummaryRow(metadataItem));
            continue;
          }

          metadataItem.exif = await parseExifFromArrayBuffer(buf);
          metadataItem.imageInfo = parseImageInfo(buf, metadataItem.fetchInfo.contentType);
          entries.push({
            name: fileName,
            data: new Uint8Array(buf)
          });
          metadataRows.push(buildMetadataSummaryRow(metadataItem));
          packed += 1;
        } catch (e) {
          failed += 1;
          metadataItem.error = String(e);
          metadataRows.push(buildMetadataSummaryRow(metadataItem));
        }
      }

      if (!entries.length) {
        sendResponse({ started: 0, failed, total: images.length, error: "No images could be fetched." });
        return;
      }

      const summaryJson = {
        generatedAt: new Date().toISOString(),
        totalRequested: images.length,
        exportedImages: packed,
        failedImages: failed,
        items: metadataRows
      };
      entries.push({
        name: 'metadata/summary.json',
        data: textEncoder.encode(JSON.stringify(summaryJson, null, 2))
      });
      entries.push({
        name: 'metadata/summary.csv',
        data: textEncoder.encode(buildMetadataCsv(metadataRows))
      });

      const zipBytes = buildZip(entries);
      const zipDataUrl = `data:${ZIP_MIME};base64,${arrayBufferToBase64(zipBytes.buffer)}`;
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");

      try {
        await chrome.downloads.download({
          url: zipDataUrl,
          filename: `${ZIP_PREFIX}-${stamp}.zip`,
          conflictAction: "uniquify",
          saveAs: true
        });
        sendResponse({ started: packed, failed, total: images.length, zipped: true, metadataIncluded: true });
      } catch (e) {
        sendResponse({ started: 0, failed: images.length, total: images.length, error: String(e) });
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




