const TYPE_SIZES = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  7: 1, // UNDEFINED
  9: 4, // SLONG
  10: 8 // SRATIONAL
};

const TAGS_IFD0 = {
  0x0100: "ImageWidth",
  0x0101: "ImageLength",
  0x0102: "BitsPerSample",
  0x0103: "Compression",
  0x010f: "Make",
  0x0110: "Model",
  0x0112: "Orientation",
  0x0115: "SamplesPerPixel",
  0x011c: "PlanarConfiguration",
  0x011a: "XResolution",
  0x011b: "YResolution",
  0x0212: "YCbCrSubSampling",
  0x0213: "YCbCrPositioning",
  0x0128: "ResolutionUnit",
  0x0131: "Software",
  0x0132: "DateTime",
  0x8769: "ExifIFDPointer",
  0x8825: "GPSInfoIFDPointer",
  0x013b: "Artist",
  0x8298: "Copyright"
};

const TAGS_EXIF = {
  0x829a: "ExposureTime",
  0x829d: "FNumber",
  0x8822: "ExposureProgram",
  0x8827: "ISOSpeedRatings",
  0x9000: "ExifVersion",
  0x9003: "DateTimeOriginal",
  0x9004: "DateTimeDigitized",
  0x9101: "ComponentsConfiguration",
  0x9201: "ShutterSpeedValue",
  0x9202: "ApertureValue",
  0x9203: "BrightnessValue",
  0x9204: "ExposureBiasValue",
  0x9205: "MaxApertureValue",
  0x9206: "SubjectDistance",
  0x9207: "MeteringMode",
  0x9208: "LightSource",
  0x9209: "Flash",
  0x920a: "FocalLength",
  0x927c: "MakerNote",
  0x9286: "UserComment",
  0xa001: "ColorSpace",
  0xa002: "PixelXDimension",
  0xa003: "PixelYDimension",
  0xa402: "ExposureMode",
  0xa403: "WhiteBalance",
  0xa406: "SceneCaptureType",
  0x8830: "SensitivityType",
  0x8832: "RecommendedExposureIndex",
  0x9010: "OffsetTime",
  0x9011: "OffsetTimeOriginal",
  0x9012: "OffsetTimeDigitized",
  0x9290: "SubSecTime",
  0x9291: "SubSecTimeOriginal",
  0x9292: "SubSecTimeDigitized",
  0xa20e: "FocalPlaneXResolution",
  0xa20f: "FocalPlaneYResolution",
  0xa210: "FocalPlaneResolutionUnit",
  0xa217: "SensingMethod",
  0xa401: "CustomRendered",
  0xa404: "DigitalZoomRatio",
  0xa405: "FocalLengthIn35mmFilm",
  0xa407: "GainControl",
  0xa408: "Contrast",
  0xa409: "Saturation",
  0xa40a: "Sharpness",
  0xa40c: "SubjectDistanceRange",
  0xa420: "ImageUniqueID",
  0xa430: "CameraOwnerName",
  0xa432: "LensSpecification",
  0xa433: "LensMake",
  0xa434: "LensModel",
  0xa431: "BodySerialNumber",
  0xa435: "LensSerialNumber"
};

const TAGS_GPS = {
  0x0000: "GPSVersionID",
  0x0001: "GPSLatitudeRef",
  0x0002: "GPSLatitude",
  0x0003: "GPSLongitudeRef",
  0x0004: "GPSLongitude",
  0x0005: "GPSAltitudeRef",
  0x0006: "GPSAltitude",
  0x0007: "GPSTimeStamp",
  0x0008: "GPSSatellites",
  0x0009: "GPSStatus",
  0x000a: "GPSMeasureMode",
  0x000b: "GPSDOP",
  0x000c: "GPSSpeedRef",
  0x000d: "GPSSpeed",
  0x000e: "GPSTrackRef",
  0x000f: "GPSTrack",
  0x0010: "GPSImgDirectionRef",
  0x0011: "GPSImgDirection",
  0x0012: "GPSMapDatum",
  0x001b: "GPSProcessingMethod",
  0x001c: "GPSAreaInformation",
  0x001d: "GPSDateStamp",
  0x001e: "GPSDifferential",
  0x001f: "GPSHPositioningError"
};

// Expansion limits. Many IFD entries may point at the same bytes, so without a total budget a
// 60 KB JPEG expands to hundreds of millions of values. Costs are upper-bound JSON characters.
const MAX_VALUES_PER_ENTRY = 65536; // larger counts are reported as null (unchanged behaviour)
const MAX_ENTRIES = 1024; // total IFD entries read per parse (real files use < 200)
const SMALL_VALUE_CHARS = 128; // values up to this size only count against MAX_ENTRIES
const MIN_BUDGET_CHARS = 256 * 1024;
const MAX_BUDGET_CHARS = 4 * 1024 * 1024;
const SUMMARY_ITEMS = 8;
// Long BYTE/UNDEFINED blobs (MakerNote, PrintIM, ...) are returned as { bytes, hex } instead of a
// number array: lossless, about 2 chars per byte instead of ~4 plus a pretty-print line each.
const HEX_MIN_BYTES = 65;
// BYTE/UNDEFINED tags that hold text-like data; they keep the number-array form at any length.
const TEXT_LIKE_BINARY_TAGS = new Set([
  0x9000, // ExifVersion
  0xa000, // FlashpixVersion
  0x9101, // ComponentsConfiguration
  0x9286, // UserComment
  0xa300, // FileSource
  0xa301, // SceneType
  0x9c9b, 0x9c9c, 0x9c9d, 0x9c9e, 0x9c9f // XPTitle, XPComment, XPAuthor, XPKeywords, XPSubject
]);
const GPS_TEXT_LIKE_BINARY_TAGS = new Set([
  0x001b, // GPSProcessingMethod
  0x001c // GPSAreaInformation
]);
// JSON characters per element including the separator ("65535," / "-1.2345678901234567e-10,").
const ELEMENT_CHARS = { 1: 4, 3: 6, 4: 11, 5: 24, 7: 4, 9: 12, 10: 24 };

// Large values share a budget proportional to the TIFF payload: honest data never expands to more
// than 4 characters per source byte (BYTE as "255,"), reused bytes (the bomb) hit the cap.
function createBudget(byteLength) {
  const chars = Math.min(MAX_BUDGET_CHARS, Math.max(MIN_BUDGET_CHARS, byteLength * 4));
  return { chars, entries: MAX_ENTRIES, skippedEntries: 0, summarizedValues: 0 };
}

const utf8Decoder = typeof TextDecoder === "function" ? new TextDecoder("utf-8", { fatal: true }) : null;

// EXIF "ASCII" tags are in practice often UTF-8 (cameras, Lightroom, phones write "©", umlauts).
// Decode as UTF-8 when the bytes are valid UTF-8, otherwise byte-per-char (Latin-1), up to NUL.
function readAscii(view, offset, length) {
  let end = 0;
  let highBit = false;
  while (end < length) {
    const c = view.getUint8(offset + end);
    if (c === 0) break;
    if (c > 0x7f) highBit = true;
    end += 1;
  }
  if (highBit && utf8Decoder) {
    try {
      return utf8Decoder.decode(new Uint8Array(view.buffer, view.byteOffset + offset, end));
    } catch {
      // not UTF-8: fall through to Latin-1
    }
  }
  let out = "";
  for (let i = 0; i < end; i += 1) out += String.fromCharCode(view.getUint8(offset + i));
  return out;
}

function toHex(view, offset, length) {
  const parts = new Array(length);
  for (let i = 0; i < length; i += 1) {
    const b = view.getUint8(offset + i);
    parts[i] = (b < 16 ? "0" : "") + b.toString(16);
  }
  return parts.join("");
}

function estimateChars(type, count) {
  if (type === 2) return count + 2; // lower bound; the exact cost is charged after reading
  return count * (ELEMENT_CHARS[type] || 24) + 2;
}

// JSON.stringify length of a readAscii result (control characters, quote and backslash are escaped).
function jsonStringChars(text) {
  let n = 2;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    n += c < 0x20 ? 6 : c === 0x22 || c === 0x5c ? 2 : 1;
  }
  return n;
}

// Charges the budget; returns false if the value does not fit (caller summarizes it instead).
function takeBudget(budget, cost) {
  if (cost <= SMALL_VALUE_CHARS) return true;
  if (cost > budget.chars) return false;
  budget.chars -= cost;
  return true;
}

function readNumber(view, offset, type, littleEndian) {
  if (type === 1 || type === 7) return view.getUint8(offset);
  if (type === 3) return view.getUint16(offset, littleEndian);
  if (type === 4) return view.getUint32(offset, littleEndian);
  if (type === 9) return view.getInt32(offset, littleEndian);
  return null;
}

function readRational(view, offset, signed, littleEndian) {
  const num = signed
    ? view.getInt32(offset, littleEndian)
    : view.getUint32(offset, littleEndian);
  const den = signed
    ? view.getInt32(offset + 4, littleEndian)
    : view.getUint32(offset + 4, littleEndian);
  if (den === 0) return null;
  return num / den;
}

function readValue(view, tiffStart, entryOffset, type, count, valueOffsetRaw, littleEndian, budget, textLike) {
  const valueSize = TYPE_SIZES[type];
  // Bound expansion of attacker-controlled counts (notably MakerNote blobs).
  if (!valueSize || count > MAX_VALUES_PER_ENTRY) return null;

  const totalSize = valueSize * count;
  // TIFF stores small values (<= 4 bytes) directly in the entry's value field.
  const valueOffset = totalSize <= 4 ? entryOffset + 8 : tiffStart + valueOffsetRaw;

  if (valueOffset < 0 || valueOffset + totalSize > view.byteLength) return null;

  const asHex = (type === 1 || type === 7) && count >= HEX_MIN_BYTES && !textLike;
  const fits = takeBudget(budget, asHex ? count * 2 + 24 : estimateChars(type, count));
  if (!fits) budget.summarizedValues += 1;

  if (asHex) {
    if (fits) return { bytes: count, hex: toHex(view, valueOffset, count) };
    return { truncated: true, bytes: count, hex: toHex(view, valueOffset, Math.min(count, 256)) };
  }

  if (type === 2) {
    if (fits) {
      const text = readAscii(view, valueOffset, count);
      const extra = jsonStringChars(text) - (count + 2);
      if (extra <= 0 || takeBudget(budget, extra)) return text;
      budget.summarizedValues += 1;
    }
    return { truncated: true, count, first: readAscii(view, valueOffset, Math.min(count, 256)) };
  }

  const readOne = (idx) => {
    const base = valueOffset + idx * valueSize;
    if (type === 5) return readRational(view, base, false, littleEndian);
    if (type === 10) return readRational(view, base, true, littleEndian);
    return readNumber(view, base, type, littleEndian);
  };

  if (count === 1) return readOne(0);

  const n = fits ? count : Math.min(count, SUMMARY_ITEMS);
  const arr = [];
  for (let i = 0; i < n; i += 1) arr.push(readOne(i));
  return fits ? arr : { truncated: true, count, first: arr };
}

function readIFD(view, tiffStart, ifdOffset, tagsMap, littleEndian, budget, textLikeTags) {
  const out = {};
  const start = tiffStart + ifdOffset;
  if (start + 2 > view.byteLength) return out;

  const numEntries = view.getUint16(start, littleEndian);
  for (let i = 0; i < numEntries; i += 1) {
    const entryOffset = start + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;
    if (budget.entries <= 0) {
      budget.skippedEntries += 1;
      continue;
    }
    budget.entries -= 1;

    const tag = view.getUint16(entryOffset, littleEndian);
    const type = view.getUint16(entryOffset + 2, littleEndian);
    const count = view.getUint32(entryOffset + 4, littleEndian);
    const valueOffsetRaw = view.getUint32(entryOffset + 8, littleEndian);

    const name = tagsMap[tag] || `Tag_${tag.toString(16)}`;
    const value = readValue(view, tiffStart, entryOffset, type, count, valueOffsetRaw, littleEndian, budget,
      textLikeTags.has(tag));
    out[name] = value;
  }

  return out;
}

function toGpsDecimal(coord, ref) {
  if (!Array.isArray(coord) || coord.length < 3) return null;
  const [deg, min, sec] = coord;
  if (deg == null || min == null || sec == null) return null;
  let value = deg + min / 60 + sec / 3600;
  if (ref === "S" || ref === "W") value = -value;
  return value;
}

// Millimetres per FocalPlaneResolutionUnit (1 = none, 2 = inch, 3 = cm, 4 = mm, 5 = µm).
const FOCAL_PLANE_UNIT_MM = { 2: 25.4, 3: 10, 4: 1, 5: 0.001 };
const FULL_FRAME_DIAGONAL_MM = Math.hypot(36, 24);

function finiteNumber(value) {
  const n = Array.isArray(value) ? value[0] : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

// Crop factor and 35 mm equivalent focal length. FocalLengthIn35mmFilm wins; otherwise the sensor size
// comes from the focal plane resolution and the EXIF pixel dimensions (both describe the full sensor
// readout). Implausible results (resized images with stale focal plane values) are dropped.
function deriveCropFactor(exif) {
  const focal = finiteNumber(exif.FocalLength);
  const focal35 = finiteNumber(exif.FocalLengthIn35mmFilm);
  if (focal && focal35) {
    const crop = focal35 / focal;
    if (crop >= 0.2 && crop <= 20) {
      return { cropFactor: Math.round(crop * 100) / 100, focalLength35mm: focal35, source: "35mm" };
    }
  }
  const xRes = finiteNumber(exif.FocalPlaneXResolution);
  const yRes = finiteNumber(exif.FocalPlaneYResolution) || xRes;
  const unitMm = FOCAL_PLANE_UNIT_MM[finiteNumber(exif.FocalPlaneResolutionUnit) ?? 2];
  const w = finiteNumber(exif.PixelXDimension) || finiteNumber(exif.ImageWidth);
  const h = finiteNumber(exif.PixelYDimension) || finiteNumber(exif.ImageLength);
  if (!xRes || !yRes || !unitMm || !w || !h) return null;
  const diagonal = Math.hypot((w / xRes) * unitMm, (h / yRes) * unitMm);
  const crop = FULL_FRAME_DIAGONAL_MM / diagonal;
  if (!(crop >= 0.2 && crop <= 20)) return null;
  const out = { cropFactor: Math.round(crop * 100) / 100, source: "focalPlane" };
  if (focal) out.focalLength35mm = Math.round(focal * crop);
  return out;
}

function findTiffHeaderStart(view) {
  if (view.byteLength < 8) return null;
  const byteOrder = readAscii(view, 0, 2);
  if (byteOrder !== "II" && byteOrder !== "MM") return null;
  const littleEndian = byteOrder === "II";
  return view.getUint16(2, littleEndian) === 42 ? 0 : null;
}

function findExifSegment(view) {
  if (view.byteLength < 4) return null;
  if (view.getUint16(0, false) !== 0xffd8) return null; // JPEG SOI

  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;

    let marker = view.getUint8(offset + 1);
    while (marker === 0xff && offset + 2 < view.byteLength) {
      offset += 1;
      marker = view.getUint8(offset + 1);
    }
    if (marker === 0xda || marker === 0xd9) break; // SOS / EOI
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (offset + 4 > view.byteLength) break;
    const segmentLength = view.getUint16(offset + 2, false);
    if (segmentLength < 2 || offset + 2 + segmentLength > view.byteLength) break;

    if (marker === 0xe1 && segmentLength >= 16 &&
        readAscii(view, offset + 4, 4) === "Exif" &&
        view.getUint16(offset + 8, false) === 0) {
      // Restrict all TIFF offsets to this APP1 payload, not subsequent JPEG data.
      return new DataView(view.buffer, view.byteOffset + offset + 10, segmentLength - 8);
    }

    offset += 2 + segmentLength;
  }

  return null;
}

export function extractExif(arrayBuffer) {
  let view = new DataView(arrayBuffer);
  if (findTiffHeaderStart(view) == null) {
    view = findExifSegment(view);
    if (!view) return {};
  }
  const tiffStart = 0;
  if (view.byteLength < 8) return {};

  const byteOrder = readAscii(view, tiffStart, 2);
  const littleEndian = byteOrder === "II";
  if (!littleEndian && byteOrder !== "MM") return {};

  const magic = view.getUint16(tiffStart + 2, littleEndian);
  if (magic !== 42) return {};

  const budget = createBudget(view.byteLength);
  const ifd0Offset = view.getUint32(tiffStart + 4, littleEndian);
  const ifd0 = readIFD(view, tiffStart, ifd0Offset, TAGS_IFD0, littleEndian, budget, TEXT_LIKE_BINARY_TAGS);

  const exif = {};
  Object.assign(exif, ifd0);

  if (typeof ifd0.ExifIFDPointer === "number") {
    const exifIfd = readIFD(view, tiffStart, ifd0.ExifIFDPointer, TAGS_EXIF, littleEndian, budget,
      TEXT_LIKE_BINARY_TAGS);
    Object.assign(exif, exifIfd);
  }

  if (typeof ifd0.GPSInfoIFDPointer === "number") {
    const gps = readIFD(view, tiffStart, ifd0.GPSInfoIFDPointer, TAGS_GPS, littleEndian, budget,
      GPS_TEXT_LIKE_BINARY_TAGS);
    exif.GPS = gps;

    const lat = toGpsDecimal(gps.GPSLatitude, gps.GPSLatitudeRef);
    const lon = toGpsDecimal(gps.GPSLongitude, gps.GPSLongitudeRef);
    if (lat != null && lon != null) {
      exif.GPSDecimal = { latitude: lat, longitude: lon };
      const alt = finiteNumber(gps.GPSAltitude);
      // GPSAltitudeRef 1 = below sea level.
      if (alt != null) exif.GPSDecimal.altitude = finiteNumber(gps.GPSAltitudeRef) === 1 ? -alt : alt;
    }
  }

  const crop = deriveCropFactor(exif);
  if (crop) {
    exif.CropFactor = crop.cropFactor;
    exif.CropFactorSource = crop.source;
    if (crop.focalLength35mm != null) exif.FocalLength35mmEquivalent = crop.focalLength35mm;
  }

  if (budget.summarizedValues || budget.skippedEntries) {
    // Hostile or broken file: say what was shortened instead of silently dropping it.
    exif._truncated = { summarizedValues: budget.summarizedValues, skippedEntries: budget.skippedEntries };
  }
  return exif;
}

