// Photographer-friendly formatting and decoding of parsed EXIF/XMP/image info.
// Pure functions (no DOM): content.js renders the row descriptors built here.
(function attachImageMetaPhotoFields(globalScope) {
  const fallbackFormats = new Map();
  function fmt(value, maxFractionDigits = 2, minFractionDigits = 0) {
    const shared = globalScope.ImageMetaShared;
    if (shared?.formatNumber) return shared.formatNumber(value, maxFractionDigits, minFractionDigits);
    const n = Number(value);
    if (!Number.isFinite(n)) return "";
    const key = `${minFractionDigits}:${maxFractionDigits}`;
    if (!fallbackFormats.has(key)) {
      fallbackFormats.set(key, new Intl.NumberFormat(undefined, { minimumFractionDigits: minFractionDigits, maximumFractionDigits: maxFractionDigits }));
    }
    return fallbackFormats.get(key).format(n);
  }

  const isPresent = (v) => v != null && v !== "" && !(Array.isArray(v) && !v.length);

  // Number from a parsed value: number, first array item, "a/b" or numeric text, {numerator, denominator}.
  function toNum(value) {
    if (Array.isArray(value)) return toNum(value[0]);
    if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
    if (typeof value === "string") {
      const text = value.trim();
      const frac = /^([+-]?\d+(?:\.\d+)?)\s*\/\s*([+-]?\d+(?:\.\d+)?)$/.exec(text);
      if (frac) return Number(frac[2]) ? Number(frac[1]) / Number(frac[2]) : NaN;
      return text === "" ? NaN : Number(text);
    }
    if (value && typeof value === "object" && "numerator" in value && "denominator" in value) {
      const den = Number(value.denominator);
      return den ? Number(value.numerator) / den : NaN;
    }
    return NaN;
  }

  const toText = (value) => {
    if (value == null) return "";
    if (Array.isArray(value)) return value.filter((v) => v != null && v !== "").map(String).join(", ").trim();
    if (typeof value === "object") return "";
    return String(value).replace(/\0+/g, "").trim();
  };

  function formatShutter(value) {
    const n = toNum(value);
    if (!(n > 0)) return "";
    if (n < 1) {
      const inv = 1 / n;
      const den = Math.round(inv);
      if (den >= 1 && (n <= 0.25 || Math.abs(inv - den) / inv < 0.03)) return `1/${den} s`;
      return `${fmt(n, 2)} s`;
    }
    return `${fmt(n, 1)} s`;
  }

  function formatAperture(value) {
    const n = toNum(value);
    return n > 0 ? `f/${fmt(n, 1)}` : "";
  }

  function formatIso(value) {
    const n = toNum(value);
    return n > 0 ? `ISO ${Math.round(n)}` : "";
  }

  function formatExposureBias(value) {
    const n = toNum(value);
    if (!Number.isFinite(n)) return "";
    const rounded = Math.round(n * 10) / 10;
    if (rounded === 0) return "0 EV";
    return `${rounded > 0 ? "+" : ""}${fmt(rounded, 1)} EV`;
  }

  const FOCAL_PLANE_UNIT_MM = { 2: 25.4, 3: 10, 4: 1, 5: 0.001 };
  const FULL_FRAME_DIAGONAL_MM = Math.hypot(36, 24);

  // Crop factor from the focal plane resolution and the EXIF pixel dimensions, or 0.
  function cropFactorFromFocalPlane(exif) {
    const xRes = toNum(exif?.FocalPlaneXResolution);
    const yRes = toNum(exif?.FocalPlaneYResolution);
    const unitMm = FOCAL_PLANE_UNIT_MM[toNum(exif?.FocalPlaneResolutionUnit ?? 2)];
    const w = toNum(exif?.PixelXDimension) || toNum(exif?.ImageWidth);
    const h = toNum(exif?.PixelYDimension) || toNum(exif?.ImageLength);
    if (!(xRes > 0 && yRes > 0 && unitMm && w > 0 && h > 0)) return 0;
    const diagonal = Math.hypot((w / xRes) * unitMm, (h / yRes) * unitMm);
    const crop = FULL_FRAME_DIAGONAL_MM / diagonal;
    return crop >= 0.4 && crop <= 12 ? crop : 0;
  }

  function equivalentFocal(exif) {
    const eq = toNum(exif?.FocalLengthIn35mmFilm);
    if (eq > 0) return eq;
    const focal = toNum(exif?.FocalLength);
    const crop = cropFactorFromFocalPlane(exif);
    return focal > 0 && crop ? Math.round(focal * crop) : 0;
  }

  // "35 mm (52 mm eq.)"; the equivalent is left out when it equals the focal length.
  function formatFocalLength(exif) {
    const focal = toNum(exif?.FocalLength);
    if (!(focal > 0)) return "";
    const text = `${fmt(focal, 1)} mm`;
    const eq = equivalentFocal(exif);
    return eq > 0 && Math.round(eq) !== Math.round(focal) ? `${text} (${fmt(Math.round(eq), 0)} mm eq.)` : text;
  }

  // LensSpecification [minFocal, maxFocal, minFAtMin, minFAtMax] -> "24–70 mm f/2.8".
  function formatLensSpecification(spec) {
    if (!Array.isArray(spec) || spec.length < 2) return "";
    const [f1, f2, a1, a2] = spec.map(toNum);
    if (!(f1 > 0)) return "";
    const focal = f2 > 0 && f2 !== f1 ? `${fmt(f1, 1)}–${fmt(f2, 1)} mm` : `${fmt(f1, 1)} mm`;
    if (!(a1 > 0)) return focal;
    const aperture = a2 > 0 && a2 !== a1 ? `f/${fmt(a1, 1)}–${fmt(a2, 1)}` : `f/${fmt(a1, 1)}`;
    return `${focal} ${aperture}`;
  }

  function formatCameraBody(exif) {
    const make = toText(exif?.Make);
    const model = toText(exif?.Model);
    if (!model) return make;
    if (!make) return model;
    const makeWord = make.split(/\s+/)[0].toLowerCase();
    return model.toLowerCase().startsWith(makeWord) ? model : `${make} ${model}`;
  }

  function formatLens(exif, xmpFields) {
    return toText(exif?.LensModel) || toText(xmpFields?.lens) || formatLensSpecification(exif?.LensSpecification);
  }

  function decodeEnum(map, value) {
    if (!isPresent(value)) return "";
    const n = toNum(value);
    if (Number.isFinite(n) && map[n] != null) return map[n];
    return toText(value);
  }

  const EXPOSURE_PROGRAMS = { 0: "Not defined", 1: "Manual", 2: "Program", 3: "Aperture priority", 4: "Shutter priority",
    5: "Creative (depth of field)", 6: "Action (high speed)", 7: "Portrait", 8: "Landscape" };
  const METERING_MODES = { 0: "Unknown", 1: "Average", 2: "Center-weighted average", 3: "Spot", 4: "Multi-spot",
    5: "Multi-segment (matrix)", 6: "Partial", 255: "Other" };
  const WHITE_BALANCE = { 0: "Auto", 1: "Manual" };
  const EXPOSURE_MODES = { 0: "Auto", 1: "Manual", 2: "Auto bracket" };
  const LIGHT_SOURCES = { 0: "Unknown", 1: "Daylight", 2: "Fluorescent", 3: "Tungsten (incandescent)", 4: "Flash",
    9: "Fine weather", 10: "Cloudy", 11: "Shade", 12: "Daylight fluorescent", 13: "Day white fluorescent",
    14: "Cool white fluorescent", 15: "White fluorescent", 16: "Warm white fluorescent", 17: "Standard light A",
    18: "Standard light B", 19: "Standard light C", 20: "D55", 21: "D65", 22: "D75", 23: "D50",
    24: "ISO studio tungsten", 255: "Other" };
  const ORIENTATIONS = { 1: "Normal", 2: "Mirrored horizontally", 3: "Rotated 180°", 4: "Mirrored vertically",
    5: "Mirrored horizontally, rotated 270° CW", 6: "Rotated 90° CW", 7: "Mirrored horizontally, rotated 90° CW",
    8: "Rotated 270° CW" };
  const SCENE_CAPTURE_TYPES = { 0: "Standard", 1: "Landscape", 2: "Portrait", 3: "Night scene" };
  const CONTRAST = { 0: "Normal", 1: "Low", 2: "High" };
  const SATURATION = { 0: "Normal", 1: "Low", 2: "High" };
  const SHARPNESS = { 0: "Normal", 1: "Soft", 2: "Hard" };
  const COLOR_SPACES = { 1: "sRGB", 2: "Adobe RGB", 65535: "Uncalibrated" };

  const decodeExposureProgram = (v) => decodeEnum(EXPOSURE_PROGRAMS, v);
  const decodeMeteringMode = (v) => decodeEnum(METERING_MODES, v);
  const decodeWhiteBalance = (v) => decodeEnum(WHITE_BALANCE, v);
  const decodeExposureMode = (v) => decodeEnum(EXPOSURE_MODES, v);
  const decodeLightSource = (v) => decodeEnum(LIGHT_SOURCES, v);
  const decodeOrientation = (v) => decodeEnum(ORIENTATIONS, v);
  const decodeSceneCaptureType = (v) => decodeEnum(SCENE_CAPTURE_TYPES, v);
  const decodeContrast = (v) => decodeEnum(CONTRAST, v);
  const decodeSaturation = (v) => decodeEnum(SATURATION, v);
  const decodeSharpness = (v) => decodeEnum(SHARPNESS, v);
  const decodeColorSpace = (v) => decodeEnum(COLOR_SPACES, v);

  // EXIF Flash bitfield: bit 0 fired, bits 1-2 return light, bits 3-4 mode, bit 5 no flash, bit 6 red-eye.
  function decodeFlash(value) {
    if (!isPresent(value)) return "";
    const n = toNum(value);
    if (!Number.isInteger(n) || n < 0) return toText(value);
    if (n & 0x20) return "No flash function";
    const details = [];
    const mode = (n >> 3) & 3;
    if (mode === 1) details.push("forced on");
    if (mode === 2) details.push("flash off");
    if (mode === 3) details.push("auto");
    if (n & 0x40) details.push("red-eye reduction");
    const ret = (n >> 1) & 3;
    if (ret === 2) details.push("return light not detected");
    if (ret === 3) details.push("return light detected");
    const head = n & 1 ? "Fired" : "Did not fire";
    return details.length ? `${head} (${details.join(", ")})` : head;
  }

  function formatDigitalZoom(value) {
    const n = toNum(value);
    return n > 1 ? `${fmt(n, 2)}×` : "";
  }

  function formatSubjectDistance(value) {
    const n = toNum(value);
    if (!Number.isFinite(n) || n <= 0) return "";
    return n >= 4294967295 ? "Infinity" : `${fmt(n, 2)} m`;
  }

  // MaxApertureValue is APEX: f-number = 2^(v/2).
  function formatApexAperture(value) {
    const n = toNum(value);
    return Number.isFinite(n) && n >= 0 ? formatAperture(Math.pow(2, n / 2)) : "";
  }

  const pad2 = (n) => String(n).padStart(2, "0");

  function normalizeOffset(value) {
    const text = toText(value);
    if (!text) return "";
    if (/^z$/i.test(text)) return "+00:00";
    const m = /^([+-])(\d{1,2}):?(\d{2})$/.exec(text);
    return m ? `${m[1]}${pad2(m[2])}:${m[3]}` : text;
  }

  // EXIF "2024:05:01 10:20:30" + SubSecTimeOriginal + OffsetTimeOriginal -> "2024-05-01 10:20:30.45 +02:00".
  function formatExifDateTime(value, subSec, offset) {
    const text = toText(value);
    if (!text) return "";
    const m = /^(\d{4})[:-](\d{2})[:-](\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
    if (!m) return text;
    let out = `${m[1]}-${m[2]}-${m[3]}`;
    if (m[4]) {
      out += ` ${m[4]}:${m[5]}${m[6] ? `:${m[6]}` : ""}`;
      const sub = toText(subSec).replace(/\D/g, "");
      if (sub && m[6]) out += `.${sub}`;
    }
    const off = normalizeOffset(offset);
    return off ? `${out} ${off}` : out;
  }

  // XMP ISO 8601 "2024-05-01T10:20:30+02:00" -> "2024-05-01 10:20:30 +02:00".
  function formatIsoDateTime(value) {
    const text = toText(Array.isArray(value) ? value[0] : value);
    const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}(?::\d{2})?)(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(text);
    if (!m) return text;
    let out = m[1];
    if (m[2]) out += ` ${m[2]}${m[3] || ""}`;
    if (m[4]) out += ` ${normalizeOffset(m[4])}`;
    return out;
  }

  function formatCaptureTime(exif, xmpFields) {
    if (isPresent(exif?.DateTimeOriginal)) {
      return formatExifDateTime(exif.DateTimeOriginal, exif.SubSecTimeOriginal, exif.OffsetTimeOriginal);
    }
    if (isPresent(xmpFields?.dateCreated)) return formatIsoDateTime(xmpFields.dateCreated);
    if (isPresent(exif?.DateTimeDigitized)) return formatExifDateTime(exif.DateTimeDigitized, exif.SubSecTimeDigitized, exif.OffsetTimeDigitized);
    // Same last resort as the list date (shared.toListMetadata).
    if (isPresent(exif?.DateTime)) return formatExifDateTime(exif.DateTime, exif.SubSecTime, exif.OffsetTime);
    return "";
  }

  // GPS fields may live at the top level (newer parser) or under exif.GPS.
  const gpsField = (exif, key) => (isPresent(exif?.[key]) ? exif[key] : exif?.GPS?.[key]);

  function readGps(exif) {
    const dec = exif?.GPSDecimal;
    if (!dec || typeof dec !== "object") return null;
    const lat = toNum(dec.lat ?? dec.latitude);
    const lon = toNum(dec.lon ?? dec.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    return { lat, lon };
  }

  // Machine-readable "48.208200, 16.373800" (always '.' decimals so it pastes into maps).
  function formatCoordinates(gps) {
    return gps ? `${gps.lat.toFixed(6)}, ${gps.lon.toFixed(6)}` : "";
  }

  function formatHemisphere(gps) {
    if (!gps) return "";
    const lat = `${fmt(Math.abs(gps.lat), 4, 4)}° ${gps.lat < 0 ? "S" : "N"}`;
    const lon = `${fmt(Math.abs(gps.lon), 4, 4)}° ${gps.lon < 0 ? "W" : "E"}`;
    return `${lat}, ${lon}`;
  }

  function formatAltitude(exif) {
    const alt = toNum(gpsField(exif, "GPSAltitude"));
    if (!Number.isFinite(alt)) return "";
    const below = toNum(gpsField(exif, "GPSAltitudeRef")) === 1;
    const value = below ? -alt : alt;
    return `${fmt(value, 1)} m${below ? " (below sea level)" : ""}`;
  }

  function formatDirection(exif) {
    const dir = toNum(gpsField(exif, "GPSImgDirection"));
    if (!Number.isFinite(dir)) return "";
    const ref = toText(gpsField(exif, "GPSImgDirectionRef")).toUpperCase();
    const refText = ref === "T" ? " true north" : ref === "M" ? " magnetic" : "";
    return `${fmt(dir, 1)}°${refText}`;
  }

  function formatGpsTime(exif) {
    const date = toText(gpsField(exif, "GPSDateStamp"));
    const time = gpsField(exif, "GPSTimeStamp");
    let clock = "";
    if (Array.isArray(time) && time.length >= 3) {
      const [h, m, s] = time.map(toNum);
      if ([h, m, s].every(Number.isFinite)) clock = `${pad2(Math.floor(h))}:${pad2(Math.floor(m))}:${pad2(Math.floor(s))}`;
    }
    const day = date.replace(/^(\d{4}):(\d{2}):(\d{2})$/, "$1-$2-$3");
    const text = [day, clock].filter(Boolean).join(" ");
    return text ? `${text} UTC` : "";
  }

  function mapUrl(gps) {
    if (!gps) return "";
    const lat = gps.lat.toFixed(6);
    const lon = gps.lon.toFixed(6);
    return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}`;
  }

  function formatMegapixels(width, height) {
    const w = toNum(width);
    const h = toNum(height);
    if (!(w > 0 && h > 0)) return "";
    const mp = (w * h) / 1e6;
    return `${fmt(mp, mp < 1 ? 2 : 1)} MP`;
  }

  // ICC description first, then the parser's profile name/hint, then the EXIF ColorSpace tag.
  function formatColorProfile(exif, imageInfo) {
    const icc = imageInfo?.iccProfile;
    const fromIcc = icc && typeof icc === "object" ? toText(icc.description) : "";
    return fromIcc || toText(imageInfo?.colorProfileName) || toText(imageInfo?.colorProfileHint) || decodeColorSpace(exif?.ColorSpace);
  }

  function formatBitDepth(exif, imageInfo) {
    const n = toNum(imageInfo?.bitDepthPerChannel) || toNum(imageInfo?.bitDepth) || toNum(exif?.BitsPerSample);
    return n > 0 ? `${Math.round(n)}-bit` : "";
  }

  function formatYesNo(value) {
    if (value === true) return "Yes";
    if (value === false) return "No";
    const text = toText(value);
    if (/^(yes|true|1)$/i.test(text)) return "Yes";
    if (/^(no|false|0)$/i.test(text)) return "No";
    return text;
  }

  function formatAlpha(imageInfo) {
    return formatYesNo(imageInfo?.hasAlpha ?? imageInfo?.alpha);
  }

  // "Progressive, 4:2:0, quality ≈ 92" from imageInfo.jpeg, falling back to the older flat fields.
  function formatJpegDetails(imageInfo) {
    const jpeg = imageInfo?.jpeg && typeof imageInfo.jpeg === "object" ? imageInfo.jpeg : null;
    const isJpeg = jpeg || /jpe?g/i.test(toText(imageInfo?.format));
    if (!isJpeg) return "";
    const parts = [];
    const progressive = formatYesNo(jpeg ? jpeg.progressive : imageInfo?.progressive);
    if (progressive === "Yes") parts.push("Progressive");
    else if (progressive === "No") parts.push("Baseline");
    const sampling = toText(jpeg?.chromaSubsampling) || toText(imageInfo?.jpegSubsampling);
    if (sampling) parts.push(sampling);
    const quality = toNum(jpeg?.quality);
    if (quality > 0) parts.push(`quality ${jpeg.qualityApproximate === false ? "" : "≈ "}${Math.round(quality)}`);
    return parts.join(", ");
  }

  function formatRatingStars(value) {
    const n = Math.round(toNum(value));
    if (!Number.isFinite(n) || n < 0 || n > 5) return n === -1 ? "Rejected" : "";
    return "★".repeat(n) + "☆".repeat(5 - n);
  }

  function splitKeywords(...values) {
    const out = [];
    const seen = new Set();
    for (const value of values) {
      const list = Array.isArray(value) ? value : toText(value).split(/[,;]/);
      for (const item of list) {
        const word = toText(item);
        if (word && !seen.has(word.toLowerCase())) {
          seen.add(word.toLowerCase());
          out.push(word);
        }
      }
    }
    return out;
  }

  function formatPlace(xmpFields, iptcFields) {
    const pick = (key) => toText(xmpFields?.[key]) || toText(iptcFields?.[key]);
    const parts = [pick("location"), pick("city"), pick("state"), pick("country")].filter(Boolean);
    return [...new Set(parts)].join(", ");
  }

  // ---- Details model: summary rows and grouped sections (rendered by content.js) ----

  // Camera EXIF = body, lens or exposure tags; a bare date or colour space alone is not camera metadata.
  const CAMERA_KEYS = ["Make", "Model", "LensModel", "LensMake", "LensSpecification", "FNumber", "ExposureTime",
    "ISOSpeedRatings", "FocalLength", "FocalLengthIn35mmFilm", "ExposureBiasValue", "ExposureProgram", "MeteringMode",
    "Flash", "WhiteBalance", "BodySerialNumber"];

  function hasCameraData(exif) {
    return CAMERA_KEYS.some((key) => {
      const value = exif?.[key];
      if (Array.isArray(value)) return value.length > 0;
      return isPresent(value) && typeof value !== "object";
    });
  }

  // row: { key, label, value, copyValue?, link?: {href, text}, chips?: string[], title? }
  function pushRow(rows, key, label, value, extra) {
    const text = typeof value === "string" ? value.trim() : value == null ? "" : String(value);
    if (!text && !(extra?.chips?.length)) return;
    rows.push({ key, label, value: text, ...(extra || {}) });
  }

  function formatExposureLine(exif, { includeZeroBias = false } = {}) {
    const bias = toNum(exif?.ExposureBiasValue);
    return [
      formatShutter(exif?.ExposureTime),
      formatAperture(exif?.FNumber),
      formatIso(exif?.ISOSpeedRatings),
      Number.isFinite(bias) && (includeZeroBias || Math.round(bias * 10) !== 0) ? formatExposureBias(bias) : "",
      formatFocalLength(exif)
    ].filter(Boolean).join(" · ");
  }

  function formatIccDetails(icc) {
    if (!icc || typeof icc !== "object") return "";
    const classNames = { mntr: "display", scnr: "input", prtr: "output", spac: "colour space", abst: "abstract", link: "device link", nmcl: "named colour" };
    const cls = toText(icc.deviceClass);
    const parts = [toText(icc.colorSpace), classNames[cls.toLowerCase()] ? `${classNames[cls.toLowerCase()]} profile` : cls]
      .filter(Boolean).join(" ");
    const version = toText(icc.version);
    return [parts, version ? `v${version}` : ""].filter(Boolean).join(", ");
  }

  function formatResolution(imageInfo, exif) {
    const dpi = toText(imageInfo?.dpi);
    if (dpi) return `${dpi.replace(/\s*x\s*/i, " × ")} dpi`;
    const x = toNum(exif?.XResolution);
    const y = toNum(exif?.YResolution);
    if (!(x > 0)) return "";
    const unit = toNum(exif?.ResolutionUnit) === 3 ? "dpcm" : "dpi";
    return y > 0 && y !== x ? `${fmt(x, 0)} × ${fmt(y, 0)} ${unit}` : `${fmt(x, 0)} ${unit}`;
  }

  function formatAnimation(imageInfo) {
    if (formatYesNo(imageInfo?.animation) !== "Yes") return "";
    const frames = toNum(imageInfo.animationFrames);
    const ms = toNum(imageInfo.animationDurationMs);
    const loop = toText(imageInfo.animationLoop);
    return [
      frames > 0 ? `${fmt(frames, 0)} frames` : "Animated",
      ms > 0 ? `${fmt(ms / 1000, 2)} s` : "",
      loop ? (loop === "Infinite" ? "loops forever" : `loops ${loop}×`) : ""
    ].filter(Boolean).join(" · ");
  }

  const DEVELOP_LABELS = { processVersion: "Process version", profile: "Profile", whiteBalance: "White balance",
    temperature: "Temperature", tint: "Tint", exposure: "Exposure", contrast: "Contrast", highlights: "Highlights",
    shadows: "Shadows", whites: "Whites", blacks: "Blacks", clarity: "Clarity", texture: "Texture", dehaze: "Dehaze",
    vibrance: "Vibrance", saturation: "Saturation", sharpening: "Sharpening", noiseReduction: "Noise reduction",
    colorNoiseReduction: "Colour noise reduction", toneCurveName: "Tone curve" };

  // "processVersion" -> "Process version" for keys without an explicit label.
  function humanizeKey(key) {
    const text = String(key || "").replace(/[_-]+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").trim();
    return text ? text[0].toUpperCase() + text.slice(1).toLowerCase() : "";
  }

  function buildPhotoDetails(meta) {
    const exif = meta?.exif || {};
    const imageInfo = meta?.imageInfo || {};
    const xmp = imageInfo.xmpFields || {};
    const iptc = imageInfo.iptcFields || {};
    const cameraPresent = hasCameraData(exif);
    const gps = readGps(exif);
    const place = formatPlace(xmp, iptc);
    const map = gps ? { href: mapUrl(gps), text: "Open in map" } : null;

    // Summary card.
    const summary = [];
    const body = formatCameraBody(exif);
    const lens = formatLens(exif, xmp);
    pushRow(summary, "camera", "Camera", [body, lens].filter(Boolean).join(" · "));
    pushRow(summary, "exposure", "Exposure", formatExposureLine(exif));
    const captured = formatCaptureTime(exif, xmp);
    pushRow(summary, "captured", "Captured", captured);
    if (gps) {
      pushRow(summary, "location", "Location", [formatHemisphere(gps), place].filter(Boolean).join(" · "),
        { copyValue: formatCoordinates(gps), link: map });
    } else {
      pushRow(summary, "location", "Location", place);
    }
    const profile = formatColorProfile(exif, imageInfo) || (formatYesNo(imageInfo.colorProfile) === "Yes" ? "Embedded ICC profile" : "");
    const bitDepth = formatBitDepth(exif, imageInfo);
    pushRow(summary, "colour", "Colour", [profile, bitDepth].filter(Boolean).join(" · "));

    const sections = [];
    if (cameraPresent) {
      const camera = [];
      pushRow(camera, "camera", "Camera", body);
      pushRow(camera, "lens", "Lens", lens);
      const spec = formatLensSpecification(exif.LensSpecification);
      if (spec && spec !== lens) pushRow(camera, "lensRange", "Lens range", spec);
      pushRow(camera, "lensMake", "Lens make", toText(exif.LensMake) && !lens.toLowerCase().startsWith(toText(exif.LensMake).toLowerCase()) ? toText(exif.LensMake) : "");
      pushRow(camera, "bodySerial", "Camera serial", toText(exif.BodySerialNumber));
      pushRow(camera, "lensSerial", "Lens serial", toText(exif.LensSerialNumber));
      pushRow(camera, "software", "Software", toText(exif.Software));
      if (camera.length) sections.push({ id: "camera", title: "Camera", rows: camera });

      const exposure = [];
      pushRow(exposure, "shutter", "Shutter speed", formatShutter(exif.ExposureTime));
      pushRow(exposure, "aperture", "Aperture", formatAperture(exif.FNumber));
      pushRow(exposure, "iso", "ISO", formatIso(exif.ISOSpeedRatings).replace(/^ISO /, ""));
      pushRow(exposure, "bias", "Exposure compensation", formatExposureBias(exif.ExposureBiasValue));
      pushRow(exposure, "focal", "Focal length", formatFocalLength(exif));
      pushRow(exposure, "maxAperture", "Max aperture", formatApexAperture(exif.MaxApertureValue));
      pushRow(exposure, "program", "Exposure program", decodeExposureProgram(exif.ExposureProgram));
      pushRow(exposure, "mode", "Exposure mode", decodeExposureMode(exif.ExposureMode));
      pushRow(exposure, "metering", "Metering", decodeMeteringMode(exif.MeteringMode));
      pushRow(exposure, "flash", "Flash", decodeFlash(exif.Flash));
      pushRow(exposure, "whiteBalance", "White balance", decodeWhiteBalance(exif.WhiteBalance));
      pushRow(exposure, "lightSource", "Light source", decodeLightSource(exif.LightSource));
      pushRow(exposure, "scene", "Scene type", decodeSceneCaptureType(exif.SceneCaptureType));
      pushRow(exposure, "digitalZoom", "Digital zoom", formatDigitalZoom(exif.DigitalZoomRatio));
      pushRow(exposure, "subjectDistance", "Subject distance", formatSubjectDistance(exif.SubjectDistance));
      pushRow(exposure, "contrast", "Contrast", decodeContrast(exif.Contrast));
      pushRow(exposure, "saturation", "Saturation", decodeSaturation(exif.Saturation));
      pushRow(exposure, "sharpness", "Sharpness", decodeSharpness(exif.Sharpness));
      pushRow(exposure, "captured", "Captured", captured);
      if (isPresent(exif.DateTimeDigitized) && toText(exif.DateTimeDigitized) !== toText(exif.DateTimeOriginal)) {
        pushRow(exposure, "digitized", "Digitized", formatExifDateTime(exif.DateTimeDigitized, exif.SubSecTimeDigitized, exif.OffsetTimeDigitized));
      }
      if (exposure.length) sections.push({ id: "exposure", title: "Exposure", rows: exposure });
    }

    const colour = [];
    pushRow(colour, "format", "Format", toText(imageInfo.format).toUpperCase());
    pushRow(colour, "profile", "Colour profile", profile);
    pushRow(colour, "profileDetails", "Profile details", formatIccDetails(imageInfo.iccProfile));
    const exifSpace = decodeColorSpace(exif.ColorSpace);
    if (exifSpace && exifSpace !== profile) pushRow(colour, "colorSpace", "EXIF colour space", exifSpace);
    pushRow(colour, "bitDepth", "Bit depth", bitDepth ? `${bitDepth} per channel` : "");
    const channels = toNum(imageInfo.channels) || toNum(exif.SamplesPerPixel);
    pushRow(colour, "channels", "Channels", channels > 0 ? fmt(channels, 0) : "");
    pushRow(colour, "colorMode", "Colour mode", toText(imageInfo.colorMode));
    pushRow(colour, "alpha", "Alpha channel", formatAlpha(imageInfo));
    if (formatYesNo(imageInfo.alphaPremultiplied) === "Yes") pushRow(colour, "premultiplied", "Premultiplied alpha", "Yes");
    pushRow(colour, "compression", "Compression", toText(imageInfo.compression) || toText(globalScope.ImageMetaShared?.normalizeExifCompression?.(exif.Compression) ?? exif.Compression));
    pushRow(colour, "jpeg", "JPEG encoding", formatJpegDetails(imageInfo));
    pushRow(colour, "quantization", "Quantization tables", toText(imageInfo.quantizationTables));
    if (!/jpe?g/i.test(toText(imageInfo.format))) pushRow(colour, "interlace", "Interlace", toText(imageInfo.interlace));
    pushRow(colour, "primaries", "Colour primaries", toText(imageInfo.colorPrimaries));
    pushRow(colour, "transfer", "Transfer", toText(imageInfo.colorTransfer));
    pushRow(colour, "orientation", "Orientation", decodeOrientation(exif.Orientation ?? imageInfo.orientation));
    pushRow(colour, "resolution", "Resolution", formatResolution(imageInfo, exif));
    pushRow(colour, "animation", "Animation", formatAnimation(imageInfo));
    const embedded = [["EXIF", imageInfo.exif], ["XMP", imageInfo.xmp], ["IPTC", imageInfo.iptc]]
      .filter(([, v]) => formatYesNo(v) === "Yes").map(([name]) => name);
    pushRow(colour, "embedded", "Embedded metadata", embedded.join(", "));
    pushRow(colour, "planar", "Planar configuration", toNum(exif.PlanarConfiguration) === 2 ? "Planar" : toNum(exif.PlanarConfiguration) === 1 ? "Chunky" : "");
    pushRow(colour, "yCbCrPositioning", "YCbCr positioning", toNum(exif.YCbCrPositioning) === 1 ? "Centered" : toNum(exif.YCbCrPositioning) === 2 ? "Co-sited" : "");
    if (colour.length) sections.push({ id: "colour", title: "Colour & Format", rows: colour });

    const location = [];
    if (gps) {
      pushRow(location, "coordinates", "Coordinates", formatCoordinates(gps), { link: map });
      pushRow(location, "position", "Position", formatHemisphere(gps), { copyValue: formatCoordinates(gps) });
    }
    pushRow(location, "altitude", "Altitude", gps || isPresent(gpsField(exif, "GPSAltitude")) ? formatAltitude(exif) : "");
    pushRow(location, "direction", "Direction", formatDirection(exif));
    pushRow(location, "gpsTime", "GPS time", formatGpsTime(exif));
    pushRow(location, "place", "Place", place);
    if (location.length) sections.push({ id: "location", title: "Location", rows: location });

    const rights = [];
    const pick = (...values) => values.map(toText).find(Boolean) || "";
    pushRow(rights, "title", "Title", pick(xmp.title, iptc.title));
    pushRow(rights, "description", "Description", pick(xmp.description, iptc.description, exif.ImageDescription));
    pushRow(rights, "creator", "Creator", pick(xmp.creator, iptc.creator, exif.Artist));
    pushRow(rights, "copyright", "Copyright", pick(exif.Copyright, xmp.rights, iptc.rights));
    const stars = formatRatingStars(xmp.rating);
    pushRow(rights, "rating", "Rating", stars, stars && stars !== "Rejected" ? { title: `${Math.round(toNum(xmp.rating))} of 5` } : undefined);
    pushRow(rights, "label", "Label", toText(xmp.label));
    const keywords = splitKeywords(xmp.keywords, iptc.keywords);
    if (keywords.length) pushRow(rights, "keywords", "Keywords", keywords.join(", "), { chips: keywords });
    if (rights.length) sections.push({ id: "rights", title: "Description & Rights", rows: rights });

    const develop = xmp.develop && typeof xmp.develop === "object" ? xmp.develop : null;
    if (develop) {
      const rows = [];
      for (const [key, value] of Object.entries(develop)) pushRow(rows, key, DEVELOP_LABELS[key] || humanizeKey(key), toText(value));
      if (rows.length) sections.push({ id: "develop", title: "Develop Adjustments", rows });
    }

    return { hasCameraData: cameraPresent, summary, sections };
  }

  globalScope.ImageMetaPhotoFields = {
    buildPhotoDetails,
    hasCameraData,
    formatExposureLine,
    humanizeKey,
    toNum,
    toText,
    formatShutter,
    formatAperture,
    formatIso,
    formatExposureBias,
    cropFactorFromFocalPlane,
    equivalentFocal,
    formatFocalLength,
    formatLensSpecification,
    formatCameraBody,
    formatLens,
    decodeExposureProgram,
    decodeMeteringMode,
    decodeWhiteBalance,
    decodeExposureMode,
    decodeLightSource,
    decodeOrientation,
    decodeSceneCaptureType,
    decodeContrast,
    decodeSaturation,
    decodeSharpness,
    decodeColorSpace,
    decodeFlash,
    formatDigitalZoom,
    formatSubjectDistance,
    formatApexAperture,
    formatExifDateTime,
    formatIsoDateTime,
    formatCaptureTime,
    readGps,
    formatCoordinates,
    formatHemisphere,
    formatAltitude,
    formatDirection,
    formatGpsTime,
    mapUrl,
    formatMegapixels,
    formatColorProfile,
    formatBitDepth,
    formatYesNo,
    formatAlpha,
    formatJpegDetails,
    formatRatingStars,
    splitKeywords,
    formatPlace
  };
})(globalThis);
