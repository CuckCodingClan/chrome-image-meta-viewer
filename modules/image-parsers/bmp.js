function compressionName(value) {
  const map = {
    0: "BI_RGB",
    1: "RLE8",
    2: "RLE4",
    3: "BITFIELDS",
    4: "JPEG",
    5: "PNG",
    6: "ALPHABITFIELDS",
    11: "CMYK",
    12: "CMYK RLE8",
    13: "CMYK RLE4"
  };
  return map[value] || String(value || 0);
}

function colorMode(bitDepth) {
  if (bitDepth <= 8) return "Indexed";
  if (bitDepth === 16) return "High Color";
  if (bitDepth >= 24) return "Truecolor";
  return "Bitmap";
}

export function parseBmpInfo(view) {
  if (view.byteLength < 26) return { format: "bmp" };
  if (view.getUint8(0) !== 0x42 || view.getUint8(1) !== 0x4d) return { format: "bmp" };

  const dibSize = view.getUint32(14, true);
  if (dibSize < 12 || 14 + dibSize > view.byteLength) return { format: "bmp" };

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let compression = 0;
  let channels = 0;

  if (dibSize === 12) {
    width = view.getUint16(18, true);
    height = view.getUint16(20, true);
    bitDepth = view.getUint16(24, true);
  } else {
    // BITMAPINFOHEADER-style fields up to bit depth need 16 header bytes (OS/2 v2 minimum).
    if (dibSize < 16) return { format: "bmp" };
    width = Math.abs(view.getInt32(18, true));
    height = Math.abs(view.getInt32(22, true));
    bitDepth = view.getUint16(28, true);
    // compression only exists in headers of 20+ bytes (short OS/2 v2 headers stop before it).
    compression = dibSize >= 20 ? view.getUint32(30, true) : 0;
    channels = view.getUint16(26, true);
  }

  if (!channels) {
    channels = bitDepth >= 32 ? 4 : bitDepth >= 24 ? 3 : 1;
  }

  return {
    format: "bmp",
    width,
    height,
    bitDepth,
    bitDepthPerChannel: channels > 0 ? Math.round(bitDepth / channels) : bitDepth,
    channels,
    colorMode: colorMode(bitDepth),
    compression: compressionName(compression),
    alpha: bitDepth === 32 ? "Yes" : "No",
    alphaPremultiplied: "No"
  };
}
