import { parseIccProfile } from "./icc.js";

function readAscii(bytes, offset, length) {
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(bytes[offset + i] || 0);
  return out;
}

function readU32(bytes, offset) {
  return (
    (bytes[offset] << 24) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]
  ) >>> 0;
}

function readU16(bytes, offset) {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function brandToFormat(brand) {
  const b = String(brand || "").toLowerCase();
  if (b.includes("avif")) return "avif";
  if (b.includes("heic")) return "heic";
  if (b.includes("heix")) return "heif";
  if (b.includes("hevc")) return "heif";
  if (b.includes("heif")) return "heif";
  if (b.includes("mif1") || b.includes("msf1")) return "heif";
  return "";
}

// Real ftyp boxes list a handful of brands (< 100 bytes); 4 KiB is generous.
const MAX_FTYP_BYTES = 4096;

export function parseAvifHeifInfo(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 16) return {};
  const firstType = readAscii(bytes, 4, 4);
  if (firstType !== "ftyp") return {};

  const majorBrand = readAscii(bytes, 8, 4);
  const brands = [majorBrand];
  // Clamp the declared ftyp size: a bogus 0xFFFFFFFF would otherwise list the whole file as brands (R22).
  const ftypSize = Math.min(readU32(bytes, 0), MAX_FTYP_BYTES);
  for (let i = 16; i + 4 <= Math.min(bytes.length, ftypSize); i += 4) {
    brands.push(readAscii(bytes, i, 4));
  }
  const format = brandToFormat(majorBrand) || brands.map(brandToFormat).find(Boolean) || "heif";

  let width = 0;
  let height = 0;
  let channels = 0;
  let bitDepthPerChannel = 0;
  let alpha = false;
  let colorPrimaries = "";
  let colorTransfer = "";
  let colorProfile = false;
  let iccProfile = null;
  let orientation = "";
  let xmp = false;
  let exif = false;

  const walkBoxes = (start, end, depth = 0) => {
    if (depth > 32) return;
    let offset = start;
    while (offset + 8 <= end && offset + 8 <= bytes.length) {
      let size = readU32(bytes, offset);
      const type = readAscii(bytes, offset + 4, 4);
      let headerSize = 8;
      if (size === 1) {
        if (offset + 16 > bytes.length) break;
        const hi = readU32(bytes, offset + 8);
        const lo = readU32(bytes, offset + 12);
        if (hi !== 0) break;
        size = lo;
        headerSize = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (!size || offset + size > end || offset + size > bytes.length || size < headerSize) break;
      const dataStart = offset + headerSize;
      const dataEnd = offset + size;

      if (type === "ispe" && dataStart + 12 <= dataEnd) {
        const w = readU32(bytes, dataStart + 4);
        const h = readU32(bytes, dataStart + 8);
        if (w > 0 && h > 0) {
          width = Math.max(width, w);
          height = Math.max(height, h);
        }
      }

      if (type === "pixi" && dataStart + 5 <= dataEnd) {
        const count = bytes[dataStart + 4];
        if (count > 0 && dataStart + 5 + count <= dataEnd) {
          channels = Math.max(channels, count);
          for (let i = 0; i < count; i += 1) {
            bitDepthPerChannel = Math.max(bitDepthPerChannel, bytes[dataStart + 5 + i]);
          }
          if (count >= 4) alpha = true;
        }
      }

      if (type === "auxC" && dataStart + 8 <= dataEnd) {
        const auxType = readAscii(bytes, dataStart + 8, Math.min(64, dataEnd - (dataStart + 8))).toLowerCase();
        if (auxType.includes("alpha") || auxType.includes("auxid:1")) alpha = true;
      }

      if (type === "colr" && dataStart + 4 <= dataEnd) {
        const colrType = readAscii(bytes, dataStart, 4);
        if (colrType === "nclx" && dataStart + 10 <= dataEnd) {
          colorProfile = true;
          colorPrimaries = `nclx:${readU16(bytes, dataStart + 4)}`;
          colorTransfer = `nclx:${readU16(bytes, dataStart + 6)}`;
        } else if (colrType === "prof" || colrType === "rICC") {
          colorProfile = true;
          iccProfile = iccProfile || parseIccProfile(bytes.subarray(dataStart + 4, dataEnd));
        }
      }

      if (type === "irot" && dataStart + 1 <= dataEnd) {
        const angle = (bytes[dataStart] & 0x03) * 90;
        orientation = `${angle}°`;
      }
      if (type === "Exif") exif = true;
      if (type === "mime" && dataStart + 10 <= dataEnd) {
        const mime = readAscii(bytes, dataStart, Math.min(128, dataEnd - dataStart)).toLowerCase();
        if (mime.includes("xmp")) xmp = true;
      }

      if (["meta", "moov", "trak", "mdia", "minf", "stbl", "iprp", "ipco", "iinf", "iloc", "iref"].includes(type)) {
        walkBoxes(dataStart + (type === "meta" ? 4 : 0), dataEnd, depth + 1);
      }

      offset += size;
    }
  };
  walkBoxes(0, bytes.length);

  const compression = format === "avif" ? "AV1" : "HEVC/HEIF";
  return {
    format,
    width,
    height,
    channels: channels || (alpha ? 4 : 3),
    bitDepth: bitDepthPerChannel || 8,
    bitDepthPerChannel: bitDepthPerChannel || 8,
    compression,
    colorProfile: colorProfile ? "Yes" : "No",
    ...(iccProfile ? { iccProfile, colorProfileName: iccProfile.description || undefined } : {}),
    colorPrimaries,
    colorTransfer,
    alpha: alpha ? "Yes" : "No",
    alphaPremultiplied: "Unknown",
    orientation,
    xmp: xmp ? "Yes" : "No",
    exif: exif ? "Yes" : "No"
  };
}
