import { createXmpBudget, parseXmpWithBudget } from "./metadata-text.js";
import { parseIccProfile } from "./icc.js";

function readAsciiAt(view, offset, length) {
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(view.getUint8(offset + i));
  return out;
}

export function parseWebpInfo(view) {
  if (view.byteLength < 30) return { format: "webp" };
  if (readAsciiAt(view, 0, 4) !== "RIFF" || readAsciiAt(view, 8, 4) !== "WEBP") {
    return { format: "webp" };
  }

  let width = 0;
  let height = 0;
  let compression = "";
  let alpha = false;
  let animation = false;
  let colorProfile = false;
  let iccProfile = null;
  let exif = false;
  let xmp = false;
  let xmpFields = {};
  const xmpBudget = createXmpBudget();
  let frameCount = 0;
  let durationMs = 0;
  let loopCount = -1;

  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const chunkType = readAsciiAt(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const dataOffset = offset + 8;
    if (dataOffset + chunkSize > view.byteLength) break;

    if (chunkType === "VP8X" && chunkSize >= 10) {
      const flags = view.getUint8(dataOffset);
      colorProfile = colorProfile || Boolean(flags & 0x20);
      alpha = alpha || Boolean(flags & 0x10);
      exif = exif || Boolean(flags & 0x08);
      xmp = xmp || Boolean(flags & 0x04);
      animation = animation || Boolean(flags & 0x02);

      const widthMinus1 =
        view.getUint8(dataOffset + 4) |
        (view.getUint8(dataOffset + 5) << 8) |
        (view.getUint8(dataOffset + 6) << 16);
      const heightMinus1 =
        view.getUint8(dataOffset + 7) |
        (view.getUint8(dataOffset + 8) << 8) |
        (view.getUint8(dataOffset + 9) << 16);
      width = width || widthMinus1 + 1;
      height = height || heightMinus1 + 1;
    }

    if (chunkType === "VP8 " && chunkSize >= 10) {
      if (view.getUint8(dataOffset + 3) === 0x9d && view.getUint8(dataOffset + 4) === 0x01 && view.getUint8(dataOffset + 5) === 0x2a) {
        width = width || (view.getUint16(dataOffset + 6, true) & 0x3fff);
        height = height || (view.getUint16(dataOffset + 8, true) & 0x3fff);
      }
      compression = compression || "Lossy (VP8)";
    }

    if (chunkType === "VP8L" && chunkSize >= 5) {
      if (view.getUint8(dataOffset) === 0x2f) {
        const bits = view.getUint32(dataOffset + 1, true);
        alpha = alpha || Boolean(bits & 0x10000000);
        width = width || ((bits & 0x3fff) + 1);
        height = height || (((bits >> 14) & 0x3fff) + 1);
      }
      compression = compression || "Lossless (VP8L)";
    }

    if (chunkType === "ALPH") alpha = true;
    if (chunkType === "ANIM" && chunkSize >= 6) {
      animation = true;
      loopCount = view.getUint16(dataOffset + 4, true);
    }
    if (chunkType === "ANMF" && chunkSize >= 16) {
      animation = true;
      frameCount += 1;
      const frameDuration = view.getUint8(dataOffset + 12) |
        (view.getUint8(dataOffset + 13) << 8) |
        (view.getUint8(dataOffset + 14) << 16);
      durationMs += frameDuration;
    }
    if (chunkType === "ICCP") {
      colorProfile = true;
      iccProfile = iccProfile || parseIccProfile(new Uint8Array(view.buffer, view.byteOffset + dataOffset, chunkSize));
    }
    if (chunkType === "EXIF") exif = true;
    if (chunkType === "XMP ") {
      xmp = true;
      const bytes = new Uint8Array(view.buffer, view.byteOffset + dataOffset, chunkSize);
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      Object.assign(xmpFields, parseXmpWithBudget(text, xmpBudget));
    }

    offset = dataOffset + chunkSize + (chunkSize % 2);
  }

  return {
    format: "webp",
    width,
    height,
    channels: alpha ? 4 : 3,
    bitDepth: 8,
    bitDepthPerChannel: 8,
    compression,
    alpha: alpha ? "Yes" : "No",
    alphaPremultiplied: "Unknown",
    animation: animation ? "Yes" : "No",
    animationFrames: animation ? Math.max(frameCount, 1) : 0,
    animationDurationMs: animation ? durationMs : 0,
    animationLoop: animation ? (loopCount === 0 ? "Infinite" : String(loopCount)) : "",
    colorProfile: colorProfile ? "Yes" : "No",
    ...(iccProfile ? { iccProfile, colorProfileName: iccProfile.description || undefined } : {}),
    exif: exif ? "Yes" : "No",
    xmp: xmp ? "Yes" : "No",
    xmpFields: Object.keys(xmpFields).length ? xmpFields : undefined
  };
}
