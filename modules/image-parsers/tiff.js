const TYPE_SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
// parseTiffInfo needs only these IFD0 tags; everything else (and the raw values) is extractExif's job,
// so a standalone TIFF is expanded once, not twice (R12).
const USED_TAGS = new Set([0x0100, 0x0101, 0x0102, 0x0103, 0x0106, 0x0112, 0x0115, 0x011a, 0x011b, 0x0128]);
// The used tags are scalars or per-sample arrays; real files have count <= 16.
const MAX_VALUES_PER_ENTRY = 1024;

function readAscii(view, offset, length) {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    const c = view.getUint8(offset + i);
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out;
}

function readValue(view, tiffStart, entryOffset, type, count, valueOffsetRaw, littleEndian) {
  const valueSize = TYPE_SIZES[type];
  if (!valueSize || count > MAX_VALUES_PER_ENTRY) return null;
  const totalSize = valueSize * count;
  const valueOffset = totalSize <= 4 ? entryOffset + 8 : tiffStart + valueOffsetRaw;
  if (valueOffset < 0 || valueOffset + totalSize > view.byteLength) return null;

  const readOne = (offset) => {
    if (type === 1 || type === 7) return view.getUint8(offset);
    if (type === 3) return view.getUint16(offset, littleEndian);
    if (type === 4) return view.getUint32(offset, littleEndian);
    if (type === 9) return view.getInt32(offset, littleEndian);
    if (type === 5 || type === 10) {
      const num = type === 10 ? view.getInt32(offset, littleEndian) : view.getUint32(offset, littleEndian);
      const den = type === 10 ? view.getInt32(offset + 4, littleEndian) : view.getUint32(offset + 4, littleEndian);
      return den ? num / den : null;
    }
    return null;
  };

  if (type === 2) return readAscii(view, valueOffset, count);
  if (count === 1) return readOne(valueOffset);
  const values = [];
  for (let i = 0; i < count; i += 1) {
    values.push(readOne(valueOffset + i * valueSize));
  }
  return values;
}

function readIfd(view, tiffStart, ifdOffset, littleEndian) {
  const start = tiffStart + ifdOffset;
  if (start < 0 || start + 2 > view.byteLength) return new Map();
  const count = view.getUint16(start, littleEndian);
  const out = new Map();
  for (let i = 0; i < count; i += 1) {
    const entryOffset = start + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;
    const tag = view.getUint16(entryOffset, littleEndian);
    if (!USED_TAGS.has(tag)) continue;
    const type = view.getUint16(entryOffset + 2, littleEndian);
    const itemCount = view.getUint32(entryOffset + 4, littleEndian);
    const valueOffsetRaw = view.getUint32(entryOffset + 8, littleEndian);
    out.set(tag, readValue(view, tiffStart, entryOffset, type, itemCount, valueOffsetRaw, littleEndian));
  }
  return out;
}

function compressionName(value) {
  const map = {
    1: "Uncompressed",
    2: "CCITT 1D",
    3: "T4/Group 3 Fax",
    4: "T6/Group 4 Fax",
    5: "LZW",
    6: "JPEG (old-style)",
    7: "JPEG",
    8: "Deflate",
    32773: "PackBits"
  };
  return map[value] || String(value || "");
}

function photometricName(value) {
  const map = {
    0: "WhiteIsZero",
    1: "BlackIsZero",
    2: "RGB",
    3: "Palette",
    4: "Transparency Mask",
    5: "CMYK",
    6: "YCbCr",
    8: "CIELab"
  };
  return map[value] || "";
}

export function parseTiffInfo(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  if (view.byteLength < 8) return { format: "tiff" };
  const byteOrder = readAscii(view, 0, 2);
  const littleEndian = byteOrder === "II";
  if (!littleEndian && byteOrder !== "MM") return { format: "tiff" };
  if (view.getUint16(2, littleEndian) !== 42) return { format: "tiff" };

  const ifd0Offset = view.getUint32(4, littleEndian);
  const ifd0 = readIfd(view, 0, ifd0Offset, littleEndian);
  const width = Number(ifd0.get(0x0100)) || 0;
  const height = Number(ifd0.get(0x0101)) || 0;
  const bitsValue = ifd0.get(0x0102);
  const bitsArray = Array.isArray(bitsValue) ? bitsValue.filter((n) => Number.isFinite(Number(n))) : [bitsValue].filter((n) => Number.isFinite(Number(n)));
  const bitDepth = bitsArray.reduce((sum, n) => sum + Number(n || 0), 0) || Number(bitsValue) || 0;
  const samplesPerPixel = Number(ifd0.get(0x0115)) || bitsArray.length || (bitDepth >= 24 ? 3 : 1);
  const compression = Number(ifd0.get(0x0103)) || 1;
  const photometric = Number(ifd0.get(0x0106));
  const xRes = ifd0.get(0x011a);
  const yRes = ifd0.get(0x011b);
  const resUnit = Number(ifd0.get(0x0128)) || 0;
  let dpi = "";
  if (xRes && yRes && (resUnit === 2 || resUnit === 3)) {
    const factor = resUnit === 3 ? 2.54 : 1;
    dpi = `${Math.round(Number(xRes) / factor)} x ${Math.round(Number(yRes) / factor)}`;
  }

  return {
    format: "tiff",
    width,
    height,
    bitDepth,
    bitDepthPerChannel: samplesPerPixel > 0 ? Math.round(bitDepth / samplesPerPixel) : bitDepth,
    channels: samplesPerPixel,
    colorMode: photometricName(photometric),
    compression: compressionName(compression),
    orientation: ifd0.get(0x0112) || "",
    dpi,
    alpha: samplesPerPixel >= 4 ? "Yes" : "No",
    alphaPremultiplied: "No"
  };
}
