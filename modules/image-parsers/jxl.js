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

export function parseJxlInfo(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 2) return {};
  const codestream = bytes[0] === 0xff && bytes[1] === 0x0a;
  const container =
    bytes.length >= 12 &&
    readU32(bytes, 0) === 12 &&
    readAscii(bytes, 4, 4) === "JXL " &&
    bytes[8] === 0x0d &&
    bytes[9] === 0x0a &&
    bytes[10] === 0x87 &&
    bytes[11] === 0x0a;
  if (!codestream && !container) return {};

  let hasExif = false;
  let hasXmp = false;
  let animation = false;
  if (container) {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const size = readU32(bytes, offset);
      if (!size || offset + size > bytes.length || size < 8) break;
      const type = readAscii(bytes, offset + 4, 4);
      if (type === "Exif") hasExif = true;
      if (type === "xml ") hasXmp = true;
      if (type === "jxlp" || type === "jxlc") {
        // Animation flag is in codestream headers; keeping conservative unknown by default.
      }
      offset += size;
    }
  }

  return {
    format: "jxl",
    compression: "JPEG XL",
    exif: hasExif ? "Yes" : "",
    xmp: hasXmp ? "Yes" : "",
    animation: animation ? "Yes" : "Unknown"
  };
}
