function parsePngDims(bytes) {
  if (bytes.length < 24) return { width: 0, height: 0 };
  const sigOk =
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  if (!sigOk) return { width: 0, height: 0 };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

function parseDibDims(bytes) {
  if (bytes.length < 16) return { width: 0, height: 0, bitDepth: 0 };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dibSize = view.getUint32(0, true);
  if (dibSize < 12) return { width: 0, height: 0, bitDepth: 0 };
  if (dibSize === 12) {
    return {
      width: view.getUint16(4, true),
      height: Math.floor(view.getUint16(6, true) / 2),
      bitDepth: view.getUint16(10, true)
    };
  }
  return {
    width: Math.abs(view.getInt32(4, true)),
    height: Math.abs(Math.trunc(view.getInt32(8, true) / 2)),
    bitDepth: view.getUint16(14, true)
  };
}

export function parseIcoInfo(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  if (view.byteLength < 6) return { format: "ico" };
  const reserved = view.getUint16(0, true);
  const type = view.getUint16(2, true);
  const count = view.getUint16(4, true);
  if (reserved !== 0 || (type !== 1 && type !== 2) || count < 1) return { format: "ico" };

  let best = null;
  for (let i = 0; i < count; i += 1) {
    const entry = 6 + i * 16;
    if (entry + 16 > view.byteLength) break;
    const width = view.getUint8(entry) || 256;
    const height = view.getUint8(entry + 1) || 256;
    const bitDepth = view.getUint16(entry + 6, true);
    const bytesInRes = view.getUint32(entry + 8, true);
    const offset = view.getUint32(entry + 12, true);
    const score = width * height * Math.max(bitDepth || 1, 1);
    if (!best || score > best.score) {
      best = { width, height, bitDepth, bytesInRes, offset, score };
    }
  }

  if (!best || best.offset + best.bytesInRes > bytes.length) return { format: type === 2 ? "cur" : "ico" };
  const payload = bytes.slice(best.offset, best.offset + best.bytesInRes);
  const png = parsePngDims(payload);
  const dib = parseDibDims(payload);
  const width = png.width || dib.width || best.width;
  const height = png.height || dib.height || best.height;
  const bitDepth = best.bitDepth || dib.bitDepth || 32;
  const channels = bitDepth >= 32 ? 4 : bitDepth >= 24 ? 3 : 1;

  return {
    format: type === 2 ? "cur" : "ico",
    width,
    height,
    bitDepth,
    bitDepthPerChannel: channels > 0 ? Math.round(bitDepth / channels) : bitDepth,
    channels,
    colorMode: bitDepth <= 8 ? "Indexed" : "Truecolor",
    compression: png.width ? "PNG-in-ICO" : "BMP/DIB",
    alpha: bitDepth >= 32 ? "Yes" : "No",
    alphaPremultiplied: "No"
  };
}
