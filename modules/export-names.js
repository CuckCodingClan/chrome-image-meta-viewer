// ZIP export helpers (service worker only): body sniffing and entry naming.
import { detectImageFormat } from "./image-parsers/index.js";

export const MAX_ENTRY_NAME_CHARS = 100;

const FORMAT_EXT = {
  jpeg: "jpg", png: "png", gif: "gif", webp: "webp", avif: "avif", heif: "heif",
  jxl: "jxl", svg: "svg", bmp: "bmp", tiff: "tif", ico: "ico"
};
const MIME_EXT = {
  "image/jpeg": "jpg", "image/jpg": "jpg", "image/pjpeg": "jpg", "image/png": "png", "image/apng": "png",
  "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/heic": "heic", "image/heif": "heif",
  "image/jxl": "jxl", "image/svg+xml": "svg", "image/bmp": "bmp", "image/x-ms-bmp": "bmp",
  "image/tiff": "tif", "image/x-icon": "ico", "image/vnd.microsoft.icon": "ico", "image/jp2": "jp2"
};

function mimeOf(contentType) {
  return String(contentType || "").split(";")[0].trim().toLowerCase();
}

// Decide whether a fetched body is an image. Magic bytes win; a body without a known
// signature is kept only when the server calls it image/* and it does not look like
// markup (login walls and soft-404 pages often send HTML with a 200 status).
// Returns { ok: true, format, ext } or { ok: false, reason }.
export function sniffExportBody(bytes, contentType = "") {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const mime = mimeOf(contentType);
  const format = detectImageFormat(b);
  if (format) {
    let ext = FORMAT_EXT[format] || format;
    if (format === "heif" && mime === "image/heic") ext = "heic";
    return { ok: true, format, ext };
  }
  if (!b.length) return { ok: false, reason: "Empty response body." };
  let i = 0;
  while (i < b.length && i < 64 && (b[i] === 0x20 || b[i] === 0x09 || b[i] === 0x0a || b[i] === 0x0d || b[i] === 0xef || b[i] === 0xbb || b[i] === 0xbf)) i += 1;
  const looksLikeMarkup = b[i] === 0x3c; // "<" (HTML/XML without <svg near the start)
  const looksLikeJson = b[i] === 0x7b || b[i] === 0x5b;
  if (mime.startsWith("image/") && !looksLikeMarkup && !looksLikeJson) {
    return { ok: true, format: "", ext: MIME_EXT[mime] || sanitizeExt(mime.slice(6)) || "img" };
  }
  const label = mime || (looksLikeMarkup ? "markup" : "unknown type");
  return { ok: false, reason: `Not an image (${label}).` };
}

function sanitizeExt(ext) {
  return String(ext || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5);
}

export function sanitizeFileName(name) {
  const cleaned = String(name || "")
    .replace(/[<>:"/\\|?*\u0000-\u001F\u007F]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|[\s.]+$/g, "")
    .trim();
  return cleaned || "image";
}

// Cut to at most `maxChars` code units and `maxBytes` UTF-8 bytes without splitting a
// surrogate pair.
function capText(text, maxChars, maxBytes = maxChars) {
  const enc = new TextEncoder();
  let out = "";
  let bytes = 0;
  for (const ch of String(text)) {
    const n = enc.encode(ch).length;
    if (out.length + ch.length > maxChars || bytes + n > maxBytes) break;
    out += ch;
    bytes += n;
  }
  return out;
}

// Base name (without extension) and the URL's own extension, if any.
export function nameParts(url, index) {
  const n = index + 1;
  let parsed;
  try { parsed = new URL(url); } catch { return { base: `image-${n}`, urlExt: "", generated: true }; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { base: `image-${n}`, urlExt: "", generated: true };
  }
  const raw = parsed.pathname.split("/").filter(Boolean).pop() || "";
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch { /* keep raw */ }
  const extMatch = decoded.match(/\.([A-Za-z0-9]{2,5})$/);
  const base = sanitizeFileName(extMatch ? decoded.slice(0, -extMatch[0].length) : decoded);
  return { base, urlExt: extMatch ? extMatch[1].toLowerCase() : "", generated: false };
}

// Final entry name: "NNN_<base>.<ext>" for http(s), "image-<n>.<ext>" for data:/other
// schemes; at most MAX_ENTRY_NAME_CHARS characters (and bytes), unique case-insensitively
// within `used` (a Set that is updated).
export function makeEntryName(url, index, ext, used = new Set()) {
  const { base, urlExt, generated } = nameParts(url, index);
  const finalExt = sanitizeExt(ext) || sanitizeExt(urlExt) || "jpg";
  const prefix = generated ? "" : `${String(index + 1).padStart(3, "0")}_`;
  for (let attempt = 1; ; attempt += 1) {
    const suffix = attempt === 1 ? "" : `-${attempt}`;
    const room = MAX_ENTRY_NAME_CHARS - prefix.length - suffix.length - finalExt.length - 1;
    const name = `${prefix}${capText(base, room).replace(/[\s.]+$/, "") || "image"}${suffix}.${finalExt}`;
    const folded = name.toLowerCase();
    if (!used.has(folded)) {
      used.add(folded);
      return name;
    }
  }
}

// Provisional name for summary rows of items that never produced a body.
export function provisionalEntryName(url, index) {
  const { urlExt } = nameParts(url, index);
  return makeEntryName(url, index, urlExt || "jpg");
}
