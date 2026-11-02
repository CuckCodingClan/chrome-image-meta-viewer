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
  0x001d: "GPSDateStamp"
};

function readAscii(view, offset, length) {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    const c = view.getUint8(offset + i);
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out;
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

function readValue(view, tiffStart, entryOffset, type, count, valueOffsetRaw, littleEndian) {
  const valueSize = TYPE_SIZES[type];
  // Bound expansion of attacker-controlled counts (notably MakerNote blobs).
  if (!valueSize || count > 65536) return null;

  const totalSize = valueSize * count;
  // TIFF stores small values (<= 4 bytes) directly in the entry's value field.
  const valueOffset = totalSize <= 4 ? entryOffset + 8 : tiffStart + valueOffsetRaw;

  if (valueOffset < 0 || valueOffset + totalSize > view.byteLength) return null;

  if (type === 2) {
    return readAscii(view, valueOffset, count);
  }

  const readOne = (idx) => {
    const base = valueOffset + idx * valueSize;
    if (type === 5) return readRational(view, base, false, littleEndian);
    if (type === 10) return readRational(view, base, true, littleEndian);
    return readNumber(view, base, type, littleEndian);
  };

  if (count === 1) return readOne(0);

  const arr = [];
  for (let i = 0; i < count; i += 1) arr.push(readOne(i));
  return arr;
}

function readIFD(view, tiffStart, ifdOffset, tagsMap, littleEndian) {
  const out = {};
  const start = tiffStart + ifdOffset;
  if (start + 2 > view.byteLength) return out;

  const numEntries = view.getUint16(start, littleEndian);
  for (let i = 0; i < numEntries; i += 1) {
    const entryOffset = start + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;

    const tag = view.getUint16(entryOffset, littleEndian);
    const type = view.getUint16(entryOffset + 2, littleEndian);
    const count = view.getUint32(entryOffset + 4, littleEndian);
    const valueOffsetRaw = view.getUint32(entryOffset + 8, littleEndian);

    const name = tagsMap[tag] || `Tag_${tag.toString(16)}`;
    const value = readValue(view, tiffStart, entryOffset, type, count, valueOffsetRaw, littleEndian);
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

  const ifd0Offset = view.getUint32(tiffStart + 4, littleEndian);
  const ifd0 = readIFD(view, tiffStart, ifd0Offset, TAGS_IFD0, littleEndian);

  const exif = {};
  Object.assign(exif, ifd0);

  if (typeof ifd0.ExifIFDPointer === "number") {
    const exifIfd = readIFD(view, tiffStart, ifd0.ExifIFDPointer, TAGS_EXIF, littleEndian);
    Object.assign(exif, exifIfd);
  }

  if (typeof ifd0.GPSInfoIFDPointer === "number") {
    const gps = readIFD(view, tiffStart, ifd0.GPSInfoIFDPointer, TAGS_GPS, littleEndian);
    exif.GPS = gps;

    const lat = toGpsDecimal(gps.GPSLatitude, gps.GPSLatitudeRef);
    const lon = toGpsDecimal(gps.GPSLongitude, gps.GPSLongitudeRef);
    if (lat != null && lon != null) {
      exif.GPSDecimal = { latitude: lat, longitude: lon };
    }
  }

  return exif;
}

