import { createXmpBudget, parseXmpWithBudget } from "./metadata-text.js";

function readAsciiAt(view, offset, length) {
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(view.getUint8(offset + i));
  return out;
}

function readText(bytes) {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function colorTypeDetails(colorType) {
  if (colorType === 0) return { name: "Grayscale", channels: 1, alpha: false };
  if (colorType === 2) return { name: "Truecolor", channels: 3, alpha: false };
  if (colorType === 3) return { name: "Indexed", channels: 1, alpha: false };
  if (colorType === 4) return { name: "Grayscale + Alpha", channels: 2, alpha: true };
  if (colorType === 6) return { name: "Truecolor + Alpha", channels: 4, alpha: true };
  return { name: `Type ${colorType}`, channels: 0, alpha: false };
}

export function parsePngInfo(view) {
  if (view.byteLength < 33) return { format: "png" };
  const signatureOk =
    view.getUint32(0, false) === 0x89504e47 &&
    view.getUint32(4, false) === 0x0d0a1a0a;
  if (!signatureOk) return { format: "png" };

  const ihdrType = readAsciiAt(view, 12, 4);
  if (ihdrType !== "IHDR") return { format: "png" };

  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  const bitDepth = view.getUint8(24);
  const colorType = view.getUint8(25);
  const compressionMethod = view.getUint8(26);
  const interlace = view.getUint8(28);
  const cInfo = colorTypeDetails(colorType);

  let offset = 8;
  let dpi = "";
  let colorProfileName = "";
  let exif = false;
  let xmp = false;
  let xmpFields = {};
  const xmpBudget = createXmpBudget();
  let animation = false;
  let frameCount = 0;
  let loopCount = -1;
  let durationMs = 0;
  let transfer = "";
  let primaries = "";

  while (offset + 12 <= view.byteLength) {
    const length = view.getUint32(offset, false);
    const type = readAsciiAt(view, offset + 4, 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > view.byteLength) break;

    if (type === "pHYs" && length >= 9) {
      const xppu = view.getUint32(dataStart, false);
      const yppu = view.getUint32(dataStart + 4, false);
      const unit = view.getUint8(dataStart + 8);
      if (unit === 1 && xppu > 0 && yppu > 0) {
        const xdpi = Math.round(xppu * 0.0254);
        const ydpi = Math.round(yppu * 0.0254);
        dpi = `${xdpi} x ${ydpi}`;
      }
    }

    if (type === "iCCP" && length > 2) {
      let zeroPos = dataStart;
      while (zeroPos < dataEnd && view.getUint8(zeroPos) !== 0) zeroPos += 1;
      if (zeroPos < dataEnd) {
        const nameBytes = new Uint8Array(view.buffer, view.byteOffset + dataStart, zeroPos - dataStart);
        colorProfileName = readText(nameBytes).trim();
      }
    }

    if (type === "eXIf") exif = true;
    if (type === "acTL" && length >= 8) {
      animation = true;
      frameCount = view.getUint32(dataStart, false);
      loopCount = view.getUint32(dataStart + 4, false);
    }
    if (type === "fcTL" && length >= 26) {
      animation = true;
      const delayNum = view.getUint16(dataStart + 20, false);
      let delayDen = view.getUint16(dataStart + 22, false);
      if (!delayDen) delayDen = 100;
      durationMs += Math.round((1000 * delayNum) / delayDen);
    }
    if (type === "gAMA" && length >= 4) {
      const gammaRaw = view.getUint32(dataStart, false);
      if (gammaRaw > 0) transfer = `Gamma ${(gammaRaw / 100000).toFixed(4)}`;
    }
    if (type === "cHRM" && length >= 32) {
      const wx = view.getUint32(dataStart, false) / 100000;
      const wy = view.getUint32(dataStart + 4, false) / 100000;
      primaries = `cHRM (${wx.toFixed(4)}, ${wy.toFixed(4)})`;
    }
    if ((type === "iTXt" || type === "tEXt") && length > 0) {
      const bytes = new Uint8Array(view.buffer, view.byteOffset + dataStart, length);
      const text = readText(bytes);
      if (/xmp|xml:com\.adobe\.xmp/i.test(text)) {
        xmp = true;
        Object.assign(xmpFields, parseXmpWithBudget(text, xmpBudget));
      }
    }

    offset = dataEnd + 4;
    if (type === "IEND") break;
  }

  return {
    format: "png",
    width,
    height,
    bitDepth,
    bitDepthPerChannel: bitDepth,
    channels: cInfo.channels,
    colorMode: cInfo.name,
    compression: compressionMethod === 0 ? "DEFLATE" : `Method ${compressionMethod}`,
    interlace: interlace === 0 ? "None" : "Adam7",
    progressive: interlace === 0 ? "No" : "Yes",
    alpha: cInfo.alpha ? "Yes" : "No",
    alphaPremultiplied: cInfo.alpha ? "No" : "",
    animation: animation ? "Yes" : "No",
    animationFrames: animation ? frameCount : 0,
    animationDurationMs: animation ? durationMs : 0,
    animationLoop: animation ? (loopCount === 0 ? "Infinite" : String(loopCount)) : "",
    dpi,
    ppi: dpi,
    colorProfile: colorProfileName ? "Yes" : "No",
    colorProfileName,
    exif: exif ? "Yes" : "No",
    xmp: xmp ? "Yes" : "No",
    xmpFields: Object.keys(xmpFields).length ? xmpFields : undefined,
    colorTransfer: transfer,
    colorPrimaries: primaries
  };
}
