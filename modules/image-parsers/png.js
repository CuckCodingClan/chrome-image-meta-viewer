import { createXmpBudget, parseXmpWithBudget } from "./metadata-text.js";

function readAsciiAt(view, offset, length) {
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(view.getUint8(offset + i));
  return out;
}

function readText(bytes) {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

// Primaries (red, green, blue xy) of the common RGB spaces, for naming a PNG cHRM chunk.
const KNOWN_PRIMARIES = [
  ["sRGB", [0.64, 0.33, 0.3, 0.6, 0.15, 0.06]],
  ["Display P3", [0.68, 0.32, 0.265, 0.69, 0.15, 0.06]],
  ["Adobe RGB", [0.64, 0.33, 0.21, 0.71, 0.15, 0.06]],
  ["Rec. 2020", [0.708, 0.292, 0.17, 0.797, 0.131, 0.046]]
];

function namePrimaries(xy) {
  for (const [name, ref] of KNOWN_PRIMARIES) {
    if (ref.every((v, i) => Math.abs(v - xy[i]) < 0.005)) return name;
  }
  return "";
}

// Short colour space hint from the sRGB, gAMA and cHRM chunks (used when there is no ICC profile, or
// alongside it): "sRGB", "sRGB (gAMA/cHRM)", "Display P3 primaries, gamma 2.2", "Gamma 1.8".
function colorProfileHintFor({ srgb, gamma, chrm }) {
  if (srgb) return "sRGB";
  const gammaText = gamma > 0 ? `gamma ${Math.round((100000 / gamma) * 100) / 100}` : "";
  const primaries = chrm ? namePrimaries(chrm) : "";
  if (primaries === "sRGB" && Math.abs(gamma - 45455) <= 100) return "sRGB (gAMA/cHRM)";
  if (chrm) {
    const label = primaries ? `${primaries} primaries` : "Custom primaries";
    return gammaText ? `${label}, ${gammaText}` : label;
  }
  return gammaText ? gammaText[0].toUpperCase() + gammaText.slice(1) : "";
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
  let srgb = false;
  let gammaRaw = 0;
  let chrm = null;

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
    if (type === "sRGB" && length >= 1) srgb = true;
    if (type === "gAMA" && length >= 4) {
      gammaRaw = view.getUint32(dataStart, false);
      if (gammaRaw > 0) transfer = `Gamma ${(gammaRaw / 100000).toFixed(4)}`;
    }
    if (type === "cHRM" && length >= 32) {
      const wx = view.getUint32(dataStart, false) / 100000;
      const wy = view.getUint32(dataStart + 4, false) / 100000;
      primaries = `cHRM (${wx.toFixed(4)}, ${wy.toFixed(4)})`;
      chrm = [];
      for (let i = 2; i < 8; i += 1) chrm.push(view.getUint32(dataStart + i * 4, false) / 100000);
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
    colorPrimaries: primaries,
    ...(srgb || gammaRaw || chrm ? { colorProfileHint: colorProfileHintFor({ srgb, gamma: gammaRaw, chrm }) } : {})
  };
}
