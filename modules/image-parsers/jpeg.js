import { createXmpBudget, parseXmpWithBudget, parseIptcFields } from "./metadata-text.js";
import { createIccChunks, parseIccProfile, MAX_ICC_BYTES } from "./icc.js";

function readAsciiAt(view, offset, length) {
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(view.getUint8(offset + i));
  return out;
}

function readBytes(view, offset, length) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = view.getUint8(offset + i);
  return out;
}

function jpegCompressionName(marker) {
  const map = {
    0xc0: "Baseline DCT",
    0xc1: "Extended Sequential DCT",
    0xc2: "Progressive DCT",
    0xc3: "Lossless",
    0xc5: "Differential Sequential DCT",
    0xc6: "Differential Progressive DCT",
    0xc7: "Differential Lossless",
    0xc9: "Extended Sequential DCT (Arithmetic)",
    0xca: "Progressive DCT (Arithmetic)",
    0xcb: "Lossless (Arithmetic)"
  };
  return map[marker] || `SOF 0x${marker.toString(16)}`;
}

function jpegSubsampling(components) {
  if (!Array.isArray(components) || components.length < 3) return "";
  const y = components.find((c) => c.id === 1) || components[0];
  const cb = components.find((c) => c.id === 2) || components[1];
  const cr = components.find((c) => c.id === 3) || components[2];
  if (!y || !cb || !cr) return "";
  if (cb.h !== 1 || cb.v !== 1 || cr.h !== 1 || cr.v !== 1) return "Custom";
  if (y.h === 2 && y.v === 2) return "4:2:0";
  if (y.h === 2 && y.v === 1) return "4:2:2";
  if (y.h === 1 && y.v === 2) return "4:4:0";
  if (y.h === 1 && y.v === 1) return "4:4:4";
  if (y.h === 4 && y.v === 1) return "4:1:1";
  if (y.h === 4 && y.v === 2) return "4:1:0";
  return "Custom";
}

// IJG (libjpeg) standard quantization tables (ITU-T T.81 Annex K) in natural order, and the zigzag
// order DQT stores coefficients in.
const STD_LUMINANCE = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99
];
const STD_CHROMINANCE = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99
];
export const ZIGZAG_TO_NATURAL = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63
];

// libjpeg jpeg_quality_scaling + jpeg_add_quant_table (force_baseline for 8-bit tables).
function ijgTable(std, quality, baseline) {
  const scale = quality < 50 ? Math.floor(5000 / quality) : 200 - quality * 2;
  return std.map((v) => Math.min(baseline ? 255 : 32767, Math.max(1, Math.floor((v * scale + 50) / 100))));
}

function sameTable(a, b) {
  for (let i = 0; i < 64; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

// IJG-style quality (1-100) from the luminance table (natural order), plus whether the tables are
// exactly libjpeg's scaled standard tables for that quality (approximate: false) or only close to them.
export function estimateJpegQuality(luma, chroma, precisionBits = 8) {
  if (!luma || luma.length !== 64) return null;
  let sum = 0;
  for (let i = 0; i < 64; i += 1) sum += (luma[i] * 100) / STD_LUMINANCE[i];
  const scale = sum / 64;
  const estimate = Math.min(100, Math.max(1, Math.round(scale <= 100 ? (200 - scale) / 2 : 5000 / scale)));
  const baseline = precisionBits === 8;
  const order = [estimate];
  for (let d = 1; d <= 100; d += 1) order.push(estimate - d, estimate + d);
  for (const q of order) {
    if (q < 1 || q > 100) continue;
    if (!sameTable(luma, ijgTable(STD_LUMINANCE, q, baseline))) continue;
    if (chroma && !sameTable(chroma, ijgTable(STD_CHROMINANCE, q, baseline))) continue;
    return { quality: q, approximate: false };
  }
  return { quality: estimate, approximate: true };
}

function parsePhotoshopIptc(segmentBytes) {
  if (!segmentBytes || segmentBytes.length < 20) return {};
  const marker = "Photoshop 3.0\0";
  const markerBytes = new TextEncoder().encode(marker);
  let pos = 0;
  for (let i = 0; i <= segmentBytes.length - markerBytes.length; i += 1) {
    let ok = true;
    for (let j = 0; j < markerBytes.length; j += 1) {
      if (segmentBytes[i + j] !== markerBytes[j]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      pos = i + markerBytes.length;
      break;
    }
  }
  const iptcData = [];
  while (pos + 12 <= segmentBytes.length) {
    const sig = String.fromCharCode(
      segmentBytes[pos],
      segmentBytes[pos + 1],
      segmentBytes[pos + 2],
      segmentBytes[pos + 3]
    );
    if (sig !== "8BIM") break;
    const resourceId = (segmentBytes[pos + 4] << 8) | segmentBytes[pos + 5];
    let nameLen = segmentBytes[pos + 6];
    pos += 7 + nameLen;
    if ((1 + nameLen) % 2 !== 0) pos += 1;
    if (pos + 4 > segmentBytes.length) break;
    const size =
      (segmentBytes[pos] << 24) |
      (segmentBytes[pos + 1] << 16) |
      (segmentBytes[pos + 2] << 8) |
      segmentBytes[pos + 3];
    pos += 4;
    if (size < 0 || pos + size > segmentBytes.length) break;
    if (resourceId === 0x0404) {
      iptcData.push(...segmentBytes.slice(pos, pos + size));
    }
    pos += size;
    if (size % 2 !== 0) pos += 1;
  }
  return iptcData.length ? parseIptcFields(new Uint8Array(iptcData)) : {};
}

export function parseJpegInfo(view) {
  if (view.byteLength < 4 || view.getUint16(0, false) !== 0xffd8) return {};

  let offset = 2;
  const info = { format: "jpeg" };
  const quantizationTables = [];
  const tableValues = new Map(); // DQT id -> { values (natural order), precisionBits }; later DQTs win
  const iccChunks = createIccChunks();
  let iccBytes = 0;
  let hasIcc = false;
  let hasXmp = false;
  let hasIptc = false;
  const xmpFields = {};
  const xmpBudget = createXmpBudget();
  const iptcFields = {};

  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;

    let marker = view.getUint8(offset + 1);
    while (marker === 0xff && offset + 2 < view.byteLength) {
      offset += 1;
      marker = view.getUint8(offset + 1);
    }

    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 4 > view.byteLength) break;

    const segmentLength = view.getUint16(offset + 2, false);
    if (segmentLength < 2 || offset + 2 + segmentLength > view.byteLength) break;
    const segmentStart = offset + 4;
    const segmentEnd = offset + 2 + segmentLength;

    if (marker === 0xe0 && segmentLength >= 16) {
      const app0 = readAsciiAt(view, segmentStart, 5);
      if (app0 === "JFIF\u0000") {
        const densityUnitRaw = view.getUint8(segmentStart + 7);
        const xDensity = view.getUint16(segmentStart + 8, false);
        const yDensity = view.getUint16(segmentStart + 10, false);
        const densityUnit = densityUnitRaw === 1 ? "dpi" : densityUnitRaw === 2 ? "dpcm" : "aspect";
        info.jfifDensity = { unit: densityUnit, x: xDensity, y: yDensity };
        if (densityUnit === "dpi") {
          info.dpi = `${xDensity} x ${yDensity}`;
          info.ppi = `${xDensity} x ${yDensity}`;
        } else if (densityUnit === "dpcm") {
          info.dpi = `${Math.round(xDensity * 2.54)} x ${Math.round(yDensity * 2.54)}`;
          info.ppi = info.dpi;
        }
      }
    }

    if (marker === 0xe1) {
      const app1Head = readAsciiAt(view, segmentStart, Math.min(35, segmentEnd - segmentStart));
      if (app1Head.startsWith("http://ns.adobe.com/xap/1.0/")) {
        hasXmp = true;
      }
      if (app1Head.startsWith("http://ns.adobe.com/xap/1.0/") && xmpBudget.remaining > 0) {
        const xmpBytes = readBytes(view, segmentStart, segmentEnd - segmentStart);
        const xmpText = new TextDecoder("utf-8", { fatal: false }).decode(xmpBytes);
        Object.assign(xmpFields, parseXmpWithBudget(xmpText, xmpBudget));
      }
    }

    if (marker === 0xe2 && segmentLength >= 18) {
      const app2Head = readAsciiAt(view, segmentStart, 12);
      if (app2Head === "ICC_PROFILE\0") {
        hasIcc = true;
        const length = Math.max(0, segmentEnd - (segmentStart + 14));
        if (iccBytes + length <= MAX_ICC_BYTES) {
          iccBytes += length;
          iccChunks.add(view.getUint8(segmentStart + 12), readBytes(view, segmentStart + 14, length));
        }
      }
    }

    if (marker === 0xed) {
      hasIptc = true;
      const bytes = readBytes(view, segmentStart, segmentEnd - segmentStart);
      Object.assign(iptcFields, parsePhotoshopIptc(bytes));
    }

    if (marker === 0xdb) {
      let qOffset = segmentStart;
      while (qOffset < segmentEnd) {
        const pqTq = view.getUint8(qOffset);
        const precisionBits = (pqTq >> 4) === 0 ? 8 : 16;
        const id = pqTq & 0x0f;
        const size = 1 + 64 * (precisionBits / 8);
        if (qOffset + size > segmentEnd) break;
        quantizationTables.push({ id, precisionBits });
        const values = new Array(64);
        for (let k = 0; k < 64; k += 1) {
          values[ZIGZAG_TO_NATURAL[k]] = precisionBits === 8
            ? view.getUint8(qOffset + 1 + k)
            : view.getUint16(qOffset + 1 + k * 2, false);
        }
        tableValues.set(id, { values, precisionBits });
        qOffset += size;
      }
    }

    if (
      marker === 0xc0 ||
      marker === 0xc1 ||
      marker === 0xc2 ||
      marker === 0xc3 ||
      marker === 0xc5 ||
      marker === 0xc6 ||
      marker === 0xc7 ||
      marker === 0xc9 ||
      marker === 0xca ||
      marker === 0xcb
    ) {
      if (segmentLength >= 8) {
        const precision = view.getUint8(segmentStart);
        const height = view.getUint16(segmentStart + 1, false);
        const width = view.getUint16(segmentStart + 3, false);
        const componentCount = view.getUint8(segmentStart + 5);
        const components = [];
        let cOffset = segmentStart + 6;
        for (let i = 0; i < componentCount && cOffset + 3 <= segmentEnd; i += 1) {
          const id = view.getUint8(cOffset);
          const sampling = view.getUint8(cOffset + 1);
          const h = (sampling >> 4) & 0x0f;
          const v = sampling & 0x0f;
          const qTable = view.getUint8(cOffset + 2);
          components.push({ id, h, v, qTable });
          cOffset += 3;
        }

        info.width = width;
        info.height = height;
        info.bitDepth = precision;
        info.bitDepthPerChannel = precision;
        info.channels = componentCount;
        info.samplesPerPixel = componentCount;
        info.colorMode =
          componentCount === 1 ? "Grayscale" :
          componentCount === 3 ? "YCbCr/RGB" :
          `${componentCount}-component`;
        info.compression = jpegCompressionName(marker);
        info.jpegSubsampling = jpegSubsampling(components);
        info.progressive = marker === 0xc2 || marker === 0xc6 || marker === 0xca ? "Yes" : "No";
        const jpeg = { progressive: info.progressive === "Yes" };
        if (componentCount >= 3 && info.jpegSubsampling) jpeg.chromaSubsampling = info.jpegSubsampling;
        if (componentCount === 1) jpeg.chromaSubsampling = "Grayscale";
        // Lossless JPEG has no quantization; the estimate only applies to DCT frames.
        const dct = marker !== 0xc3 && marker !== 0xc7 && marker !== 0xcb;
        const luma = components[0] && tableValues.get(components[0].qTable);
        const chroma = componentCount >= 3 && components[1] ? tableValues.get(components[1].qTable) : null;
        const estimate = dct && luma
          ? estimateJpegQuality(luma.values, chroma && chroma !== luma ? chroma.values : null, luma.precisionBits)
          : null;
        if (estimate) {
          jpeg.quality = estimate.quality;
          jpeg.qualityApproximate = estimate.approximate;
        }
        info.jpeg = jpeg;
        info.alpha = "No";
        info.alphaPremultiplied = "No";
      }
      break;
    }

    offset += 2 + segmentLength;
  }

  if (quantizationTables.length) {
    info.quantizationTables = quantizationTables.map((q) => `#${q.id} (${q.precisionBits}-bit)`).join(", ");
  }
  if (hasIcc) info.colorProfile = "Yes";
  const iccProfile = iccChunks.size ? parseIccProfile(iccChunks.assemble()) : null;
  if (iccProfile) {
    info.iccProfile = iccProfile;
    if (iccProfile.description) info.colorProfileName = iccProfile.description;
  }
  if (hasXmp) info.xmp = "Yes";
  if (hasIptc) info.iptc = "Yes";
  if (Object.keys(xmpFields).length) info.xmpFields = xmpFields;
  if (Object.keys(iptcFields).length) info.iptcFields = iptcFields;

  return info;
}
