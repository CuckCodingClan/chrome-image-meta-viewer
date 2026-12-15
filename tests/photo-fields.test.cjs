const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../modules/shared.js');
require('../modules/photo-fields.js');
const P = globalThis.ImageMetaPhotoFields;
// Expected numbers follow the runtime locale, exactly like shared.formatNumber.
const n = (v, max = 2, min = 0) => new Intl.NumberFormat(undefined, { maximumFractionDigits: max, minimumFractionDigits: min }).format(v);

test('shutter, aperture, ISO and exposure bias', () => {
  assert.equal(P.formatShutter(0.004), '1/250 s');
  assert.equal(P.formatShutter('1/250'), '1/250 s');
  assert.equal(P.formatShutter({ numerator: 1, denominator: 8000 }), '1/8000 s');
  assert.equal(P.formatShutter(2.5), `${n(2.5, 1)} s`);
  assert.equal(P.formatShutter(30), '30 s');
  assert.equal(P.formatShutter(0.3), `${n(0.3)} s`);
  assert.equal(P.formatShutter(0.5), '1/2 s');
  assert.equal(P.formatShutter(''), '');
  assert.equal(P.formatAperture(2.8), `f/${n(2.8, 1)}`);
  assert.equal(P.formatAperture(8), 'f/8');
  assert.equal(P.formatAperture(0), '');
  assert.equal(P.formatIso([400, 400]), 'ISO 400');
  assert.equal(P.formatIso(100), 'ISO 100');
  assert.equal(P.formatExposureBias(2 / 3), `+${n(0.7, 1)} EV`);
  assert.equal(P.formatExposureBias('-1/3'), `-${n(0.3, 1)} EV`);
  assert.equal(P.formatExposureBias(0), '0 EV');
  assert.equal(P.formatExposureBias(null), '');
});

test('focal length with 35 mm equivalent from the tag or the focal plane crop factor', () => {
  assert.equal(P.formatFocalLength({ FocalLength: 35, FocalLengthIn35mmFilm: 52 }), '35 mm (52 mm eq.)');
  assert.equal(P.formatFocalLength({ FocalLength: 50, FocalLengthIn35mmFilm: 50 }), '50 mm');
  assert.equal(P.formatFocalLength({ FocalLength: 50 }), '50 mm');
  // APS-C: 6000 x 4000 px on a 23.5 x 15.6 mm sensor -> crop ~1.53.
  const apsc = { FocalLength: 35, PixelXDimension: 6000, PixelYDimension: 4000,
    FocalPlaneXResolution: 6000 / 23.5 * 25.4, FocalPlaneYResolution: 4000 / 15.6 * 25.4, FocalPlaneResolutionUnit: 2 };
  assert.ok(Math.abs(P.cropFactorFromFocalPlane(apsc) - 1.53) < 0.02);
  assert.equal(P.formatFocalLength(apsc), '35 mm (54 mm eq.)');
  // Unit 3 = centimetres; full frame gives no "eq." suffix.
  const ff = { FocalLength: 24, PixelXDimension: 8192, PixelYDimension: 5464,
    FocalPlaneXResolution: 8192 / 3.6, FocalPlaneYResolution: 5464 / 2.4, FocalPlaneResolutionUnit: 3 };
  assert.equal(P.formatFocalLength(ff), '24 mm');
  assert.equal(P.cropFactorFromFocalPlane({ FocalLength: 24 }), 0, 'not computable without the resolution');
});

test('lens from LensModel, else XMP lens, else LensSpecification', () => {
  assert.equal(P.formatLensSpecification([24, 70, 2.8, 2.8]), '24–70 mm f/' + n(2.8, 1));
  assert.equal(P.formatLensSpecification([24, 105, 4, 7.1]), `24–105 mm f/4–${n(7.1, 1)}`);
  assert.equal(P.formatLensSpecification([50, 50, 1.8, 1.8]), `50 mm f/${n(1.8, 1)}`);
  assert.equal(P.formatLensSpecification([18, 55, null, null]), '18–55 mm');
  assert.equal(P.formatLens({ LensModel: 'RF24-70mm F2.8 L', LensSpecification: [24, 70, 2.8, 2.8] }), 'RF24-70mm F2.8 L');
  assert.equal(P.formatLens({ LensSpecification: [24, 70, 2.8, 2.8] }), '24–70 mm f/' + n(2.8, 1));
  assert.equal(P.formatLens({}, { lens: 'XF23mmF1.4 R' }), 'XF23mmF1.4 R');
  assert.equal(P.formatCameraBody({ Make: 'Canon', Model: 'Canon EOS R5' }), 'Canon EOS R5');
  assert.equal(P.formatCameraBody({ Make: 'NIKON CORPORATION', Model: 'NIKON Z 6' }), 'NIKON Z 6');
  assert.equal(P.formatCameraBody({ Make: 'SONY', Model: 'ILCE-7M3' }), 'SONY ILCE-7M3');
});

test('enum decoding to words', () => {
  assert.equal(P.decodeExposureProgram(3), 'Aperture priority');
  assert.equal(P.decodeExposureProgram(1), 'Manual');
  assert.equal(P.decodeMeteringMode(5), 'Multi-segment (matrix)');
  assert.equal(P.decodeMeteringMode(3), 'Spot');
  assert.equal(P.decodeWhiteBalance(0), 'Auto');
  assert.equal(P.decodeWhiteBalance(1), 'Manual');
  assert.equal(P.decodeLightSource(1), 'Daylight');
  assert.equal(P.decodeLightSource(21), 'D65');
  assert.equal(P.decodeOrientation(1), 'Normal');
  assert.equal(P.decodeOrientation(6), 'Rotated 90° CW');
  assert.equal(P.decodeOrientation(8), 'Rotated 270° CW');
  assert.equal(P.decodeOrientation(3), 'Rotated 180°');
  assert.equal(P.decodeSceneCaptureType(3), 'Night scene');
  assert.equal(P.decodeContrast(2), 'High');
  assert.equal(P.decodeSaturation(1), 'Low');
  assert.equal(P.decodeSharpness(1), 'Soft');
  assert.equal(P.decodeColorSpace(1), 'sRGB');
  assert.equal(P.decodeColorSpace(65535), 'Uncalibrated');
  assert.equal(P.decodeExposureProgram(42), '42', 'unknown codes stay visible');
  assert.equal(P.decodeMeteringMode(undefined), '');
});

test('flash bitfield', () => {
  assert.equal(P.decodeFlash(0), 'Did not fire');
  assert.equal(P.decodeFlash(1), 'Fired');
  assert.equal(P.decodeFlash(0x10), 'Did not fire (flash off)');
  assert.equal(P.decodeFlash(0x19), 'Fired (auto)');
  assert.equal(P.decodeFlash(0x18), 'Did not fire (auto)');
  assert.equal(P.decodeFlash(0x0f), 'Fired (forced on, return light detected)');
  assert.equal(P.decodeFlash(0x59), 'Fired (auto, red-eye reduction)');
  assert.equal(P.decodeFlash(0x5d), 'Fired (auto, red-eye reduction, return light not detected)');
  assert.equal(P.decodeFlash(0x20), 'No flash function');
});

test('capture time with sub-seconds and offset', () => {
  assert.equal(P.formatCaptureTime({ DateTimeOriginal: '2024:05:01 10:20:30', OffsetTimeOriginal: '+02:00' }), '2024-05-01 10:20:30 +02:00');
  assert.equal(P.formatCaptureTime({ DateTimeOriginal: '2024:05:01 10:20:30', SubSecTimeOriginal: '45', OffsetTimeOriginal: '-0500' }), '2024-05-01 10:20:30.45 -05:00');
  assert.equal(P.formatCaptureTime({ DateTimeOriginal: '2024:05:01 10:20:30' }), '2024-05-01 10:20:30');
  assert.equal(P.formatCaptureTime({}, { dateCreated: '2024-05-01T10:20:30+02:00' }), '2024-05-01 10:20:30 +02:00');
  assert.equal(P.formatCaptureTime({}, { dateCreated: '2024-05-01' }), '2024-05-01');
  assert.equal(P.formatCaptureTime({}, {}), '');
});

test('GPS coordinates, hemisphere form, altitude, direction and map link', () => {
  const exif = { GPSDecimal: { lat: 48.2082, lon: 16.3738 }, GPSAltitude: 171.5, GPSAltitudeRef: 0, GPSImgDirection: 123.4, GPSImgDirectionRef: 'T' };
  const gps = P.readGps(exif);
  assert.equal(P.formatCoordinates(gps), '48.208200, 16.373800');
  assert.equal(P.formatHemisphere(gps), `${n(48.2082, 4, 4)}° N, ${n(16.3738, 4, 4)}° E`);
  assert.equal(P.formatAltitude(exif), `${n(171.5, 1)} m`);
  assert.equal(P.formatDirection(exif), `${n(123.4, 1)}° true north`);
  assert.equal(P.mapUrl(gps), 'https://www.openstreetmap.org/?mlat=48.208200&mlon=16.373800#map=15/48.208200/16.373800');
  // Existing parser shape (latitude/longitude, GPS sub-object), southern/western hemisphere.
  const old = { GPSDecimal: { latitude: -33.8568, longitude: -151.2153 }, GPS: { GPSAltitude: 10, GPSAltitudeRef: 1 } };
  assert.equal(P.formatHemisphere(P.readGps(old)), `${n(33.8568, 4, 4)}° S, ${n(151.2153, 4, 4)}° W`);
  assert.equal(P.formatAltitude(old), '-10 m (below sea level)');
  assert.equal(P.readGps({ GPSDecimal: { lat: 200, lon: 0 } }), null);
  assert.equal(P.readGps({}), null);
  assert.equal(P.formatGpsTime({ GPS: { GPSDateStamp: '2024:05:01', GPSTimeStamp: [8, 20, 30] } }), '2024-05-01 08:20:30 UTC');
});

test('colour profile, bit depth, alpha, JPEG details and megapixels', () => {
  assert.equal(P.formatColorProfile({ ColorSpace: 65535 }, { iccProfile: { description: 'Display P3' }, colorProfileHint: 'sRGB' }), 'Display P3');
  assert.equal(P.formatColorProfile({}, { colorProfileName: 'Adobe RGB (1998)' }), 'Adobe RGB (1998)');
  assert.equal(P.formatColorProfile({ ColorSpace: 1 }, { colorProfileHint: 'sRGB IEC61966-2.1' }), 'sRGB IEC61966-2.1');
  assert.equal(P.formatColorProfile({ ColorSpace: 1 }, {}), 'sRGB');
  assert.equal(P.formatColorProfile({}, {}), '');
  assert.equal(P.formatBitDepth({}, { bitDepthPerChannel: 16 }), '16-bit');
  assert.equal(P.formatBitDepth({ BitsPerSample: [8, 8, 8] }, {}), '8-bit');
  assert.equal(P.formatAlpha({ alpha: 'Yes' }), 'Yes');
  assert.equal(P.formatAlpha({ hasAlpha: false, alpha: 'Yes' }), 'No');
  assert.equal(P.formatAlpha({}), '');
  assert.equal(P.formatJpegDetails({ jpeg: { progressive: true, chromaSubsampling: '4:2:0', quality: 92, qualityApproximate: true } }), 'Progressive, 4:2:0, quality ≈ 92');
  assert.equal(P.formatJpegDetails({ format: 'jpeg', progressive: 'No', jpegSubsampling: '4:4:4' }), 'Baseline, 4:4:4');
  assert.equal(P.formatJpegDetails({ format: 'png', progressive: 'No' }), '');
  assert.equal(P.formatMegapixels(6000, 4032), `${n(24.2, 1)} MP`);
  assert.equal(P.formatMegapixels(640, 480), `${n(0.31, 2)} MP`);
  assert.equal(P.formatMegapixels(0, 10), '');
});

test('rating stars, keywords and place', () => {
  assert.equal(P.formatRatingStars(3), '★★★☆☆');
  assert.equal(P.formatRatingStars('5'), '★★★★★');
  assert.equal(P.formatRatingStars(0), '☆☆☆☆☆');
  assert.equal(P.formatRatingStars(-1), 'Rejected');
  assert.equal(P.formatRatingStars(undefined), '');
  assert.deepEqual(P.splitKeywords('vienna, night; city', ['City', 'Austria']), ['vienna', 'night', 'city', 'Austria']);
  assert.equal(P.formatPlace({ city: 'Vienna', state: 'Vienna', country: 'Austria' }), 'Vienna, Austria');
});

test('buildPhotoDetails: summary line and grouped sections from a rich EXIF', () => {
  const d = P.buildPhotoDetails({
    exif: { Make: 'Canon', Model: 'Canon EOS R5', LensSpecification: [24, 70, 2.8, 2.8], ExposureTime: 0.004, FNumber: 2.8,
      ISOSpeedRatings: 400, ExposureBiasValue: 1 / 3, FocalLength: 35, FocalLengthIn35mmFilm: 52, Flash: 16, ExposureProgram: 3,
      DateTimeOriginal: '2024:05:01 10:20:30', OffsetTimeOriginal: '+02:00', GPSDecimal: { lat: 48.2082, lon: 16.3738 } },
    imageInfo: { format: 'jpeg', bitDepth: 8, iccProfile: { description: 'Display P3' }, xmpFields: { rating: 4, keywords: 'a, b' } }
  });
  const row = (rows, key) => rows.find((r) => r.key === key);
  assert.equal(d.hasCameraData, true);
  assert.equal(row(d.summary, 'camera').value, `Canon EOS R5 · 24–70 mm f/${n(2.8, 1)}`);
  assert.equal(row(d.summary, 'exposure').value, `1/250 s · f/${n(2.8, 1)} · ISO 400 · +${n(0.3, 1)} EV · 35 mm (52 mm eq.)`);
  assert.equal(row(d.summary, 'captured').value, '2024-05-01 10:20:30 +02:00');
  assert.equal(row(d.summary, 'location').copyValue, '48.208200, 16.373800');
  assert.match(row(d.summary, 'location').link.href, /^https:\/\/www\.openstreetmap\.org\/\?mlat=48\.208200&mlon=16\.373800#map=15\//);
  assert.equal(row(d.summary, 'colour').value, 'Display P3 · 8-bit');
  assert.deepEqual(d.sections.map((s) => s.id), ['camera', 'exposure', 'colour', 'location', 'rights']);
  const rights = d.sections.find((s) => s.id === 'rights');
  assert.equal(row(rights.rows, 'rating').value, '★★★★☆');
  assert.deepEqual(row(rights.rows, 'keywords').chips, ['a', 'b']);
  for (const s of d.sections) for (const r of s.rows) assert.ok(!/[a-z][A-Z]/.test(r.label), `readable label: ${r.label}`);
});

test('buildPhotoDetails without camera EXIF has no camera/exposure sections', () => {
  const d = P.buildPhotoDetails({ exif: {}, imageInfo: { format: 'png', width: 10, height: 10, alpha: 'Yes' } });
  assert.equal(d.hasCameraData, false);
  assert.deepEqual(d.sections.map((s) => s.id), ['colour']);
  assert.equal(P.hasCameraData({ ColorSpace: 1, DateTime: '2024:01:01 00:00:00' }), false);
});
