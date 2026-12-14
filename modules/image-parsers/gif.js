function readAsciiAt(view, offset, length) {
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(view.getUint8(offset + i));
  return out;
}

export function parseGifInfo(view) {
  // Header (6) + logical screen width/height (4) + packed flags byte at offset 10.
  if (view.byteLength < 11) return { format: "gif", compression: "LZW" };
  const head = readAsciiAt(view, 0, 6);
  if (head !== "GIF87a" && head !== "GIF89a") return { format: "gif", compression: "LZW" };
  const width = view.getUint16(6, true);
  const height = view.getUint16(8, true);
  const packed = view.getUint8(10);
  const hasGct = Boolean(packed & 0x80);
  const gctSize = hasGct ? 3 * (2 ** ((packed & 0x07) + 1)) : 0;

  let offset = 13 + gctSize;
  let frames = 0;
  let totalDelayCs = 0;
  let loopCount = -1;
  let interlaced = false;

  while (offset < view.byteLength) {
    const b = view.getUint8(offset);
    if (b === 0x21) {
      if (offset + 1 >= view.byteLength) break; // truncated after the extension introducer
      const label = view.getUint8(offset + 1);
      if (label === 0xf9 && offset + 8 <= view.byteLength) {
        const blockSize = view.getUint8(offset + 2);
        if (blockSize === 4) {
          const delayCs = view.getUint16(offset + 4, true);
          totalDelayCs += delayCs;
        }
        offset += 2;
        while (offset < view.byteLength) {
          const sz = view.getUint8(offset);
          offset += 1;
          if (sz === 0) break;
          offset += sz;
        }
        continue;
      }
      if (label === 0xff && offset + 14 <= view.byteLength) {
        const blockSize = view.getUint8(offset + 2);
        const appId = readAsciiAt(view, offset + 3, Math.min(blockSize, 11));
        offset += 3 + blockSize;
        while (offset < view.byteLength) {
          const sz = view.getUint8(offset);
          offset += 1;
          if (sz === 0) break;
          if (appId.startsWith("NETSCAPE") && sz >= 3 && offset + sz <= view.byteLength) {
            const subId = view.getUint8(offset);
            if (subId === 1) {
              loopCount = view.getUint16(offset + 1, true);
            }
          }
          offset += sz;
        }
        continue;
      }
      offset += 2;
      while (offset < view.byteLength) {
        const sz = view.getUint8(offset);
        offset += 1;
        if (sz === 0) break;
        offset += sz;
      }
      continue;
    }
    if (b === 0x2c) {
      frames += 1;
      if (offset + 10 > view.byteLength) break;
      const imgPacked = view.getUint8(offset + 9);
      if (imgPacked & 0x40) interlaced = true;
      offset += 10;
      if (imgPacked & 0x80) {
        const lctSize = 3 * (2 ** ((imgPacked & 0x07) + 1));
        offset += lctSize;
      }
      if (offset >= view.byteLength) break;
      offset += 1; // LZW min code size
      while (offset < view.byteLength) {
        const sz = view.getUint8(offset);
        offset += 1;
        if (sz === 0) break;
        offset += sz;
      }
      continue;
    }
    if (b === 0x3b) break;
    offset += 1;
  }

  const animated = frames > 1 || loopCount >= 0;
  const durationMs = totalDelayCs * 10;
  return {
    format: "gif",
    width,
    height,
    channels: 3,
    bitDepth: 8,
    bitDepthPerChannel: 8,
    colorMode: "Indexed",
    compression: "LZW",
    progressive: interlaced ? "Yes" : "No",
    interlace: interlaced ? "GIF interlaced" : "None",
    animation: animated ? "Yes" : "No",
    animationFrames: frames || 1,
    animationDurationMs: durationMs || 0,
    animationLoop: loopCount < 0 ? "" : (loopCount === 0 ? "Infinite" : String(loopCount)),
    alpha: "No",
    alphaPremultiplied: "No"
  };
}
