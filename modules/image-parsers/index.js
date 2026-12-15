import { parseJpegInfo } from "./jpeg.js";
import { parsePngInfo } from "./png.js";
import { parseGifInfo } from "./gif.js";
import { parseWebpInfo } from "./webp.js";
import { parseSvgInfo } from "./svg.js";
import { parseAvifHeifInfo } from "./avif-heif.js";
import { parseJxlInfo } from "./jxl.js";
import { parseBmpInfo } from "./bmp.js";
import { parseIcoInfo } from "./ico.js";
import { parseTiffInfo } from "./tiff.js";
import { addAsyncColorProfile } from "./icc.js";

export { addAsyncColorProfile };

export function detectImageFormat(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (bytes.length >= 6) {
    const head = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
    if (head === "GIF87a" || head === "GIF89a") return "gif";
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "bmp";
  if (bytes.length >= 4) {
    const byteOrder = String.fromCharCode(bytes[0], bytes[1]);
    const littleMagic = bytes[2] | (bytes[3] << 8);
    const bigMagic = (bytes[2] << 8) | bytes[3];
    if ((byteOrder === "II" && littleMagic === 42) || (byteOrder === "MM" && bigMagic === 42)) return "tiff";
  }
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
    return "ico";
  }
  if (bytes.length >= 12) {
    const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (riff === "RIFF" && webp === "WEBP") return "webp";
  }
  if (bytes.length >= 12) {
    const boxType = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (boxType === "ftyp") {
      const major = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
      if (major.includes("avif")) return "avif";
      if (major.includes("heic") || major.includes("heif") || major.includes("mif1") || major.includes("msf1")) return "heif";
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0x0a) return "jxl";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x0c &&
    String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]) === "JXL "
  ) {
    return "jxl";
  }
  if (bytes.length >= 16) {
    try {
      const head = new TextDecoder("utf-8", { fatal: false })
        .decode(bytes.slice(0, Math.min(bytes.length, 512)))
        .toLowerCase();
      if (head.includes("<svg")) return "svg";
    } catch {
      // ignore
    }
  }
  return "";
}

export function parseImageInfo(arrayBuffer, contentType = "") {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const detected = detectImageFormat(bytes);
  const ct = String(contentType || "").toLowerCase();
  const format =
    detected ||
    (ct.includes("jpeg")
      ? "jpeg"
      : ct.includes("png")
        ? "png"
        : ct.includes("gif")
          ? "gif"
          : ct.includes("webp")
            ? "webp"
            : ct.includes("avif")
              ? "avif"
              : (ct.includes("heic") || ct.includes("heif"))
                ? "heif"
                : (ct.includes("jxl") || ct.includes("jpegxl"))
                  ? "jxl"
                  : ct.includes("svg")
                    ? "svg"
                    : (ct.includes("bmp") || ct.includes("bitmap"))
                      ? "bmp"
                      : (ct.includes("tiff") || ct.includes("tif"))
                        ? "tiff"
                        : (ct.includes("icon") || ct.includes("ico") || ct.includes("x-icon"))
                          ? "ico"
                          : "");

  // A parser bug or a hostile file must not fail the whole metadata response (R14): report the
  // format with the error, the caller still has headers, EXIF and the image itself.
  try {
    if (format === "jpeg") return parseJpegInfo(view);
    if (format === "png") return parsePngInfo(view);
    if (format === "gif") return parseGifInfo(view);
    if (format === "webp") return parseWebpInfo(view);
    if (format === "avif" || format === "heif") return parseAvifHeifInfo(arrayBuffer);
    if (format === "jxl") return parseJxlInfo(arrayBuffer);
    if (format === "svg") return parseSvgInfo(arrayBuffer);
    if (format === "bmp") return parseBmpInfo(view);
    if (format === "ico") return parseIcoInfo(arrayBuffer);
    if (format === "tiff") return parseTiffInfo(arrayBuffer);
  } catch (e) {
    return { format, _error: String(e) };
  }
  return format ? { format } : {};
}
