// ICC profile header and description ('desc' tag) for JPEG APP2, PNG iCCP, WebP ICCP and AVIF/HEIF colr.
// Output shape (imageInfo.iccProfile): { description, colorSpace, version, deviceClass }.

const DEVICE_CLASSES = {
  scnr: "Input",
  mntr: "Display",
  prtr: "Output",
  link: "Device link",
  spac: "Color space",
  abst: "Abstract",
  nmcl: "Named color"
};

// Bytes of ICC data inflated from a PNG iCCP chunk. Real profiles stay below 1 MiB (LUT-based printer
// profiles reach a few MiB); the header, tag table and 'desc' tag sit at the start of the data anyway.
export const MAX_ICC_BYTES = 4 * 1024 * 1024;
const MAX_TAGS = 1024;
const MAX_DESC_CHARS = 512;

function ascii(bytes, offset, length) {
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(bytes[offset + i]);
  return out;
}

function u32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function cleanText(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u0000[\s\S]*$/, "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, MAX_DESC_CHARS);
}

// v2 textDescriptionType: 'desc' 0000 count(u32, incl. NUL) ascii[count] ...
function readTextDescription(bytes, start, end) {
  if (start + 12 > end) return "";
  const count = u32(bytes, start + 8);
  const len = Math.min(count, end - (start + 12), MAX_DESC_CHARS * 2);
  return len > 0 ? cleanText(ascii(bytes, start + 12, len)) : "";
}

// v4 multiLocalizedUnicodeType: 'mluc' 0000 records(u32) recordSize(u32) then records of
// lang(2) country(2) length(u32) offset(u32, from tag start); strings are UTF-16BE. English wins.
function readMluc(bytes, start, end) {
  if (start + 16 > end) return "";
  const records = Math.min(u32(bytes, start + 8), 256);
  const recordSize = u32(bytes, start + 12);
  if (recordSize < 12) return "";
  let chosen = null;
  for (let i = 0; i < records; i += 1) {
    const rec = start + 16 + i * recordSize;
    if (rec + 12 > end) break;
    const lang = ascii(bytes, rec, 2);
    const country = ascii(bytes, rec + 2, 2);
    const entry = { length: u32(bytes, rec + 4), offset: u32(bytes, rec + 8) };
    const rank = lang === "en" ? (country === "US" ? 3 : 2) : 1;
    if (!chosen || rank > chosen.rank) chosen = { ...entry, rank };
    if (rank === 3) break;
  }
  if (!chosen) return "";
  const from = start + chosen.offset;
  const len = Math.min(chosen.length, end - from, MAX_DESC_CHARS * 2) & ~1;
  if (from < start || len <= 0) return "";
  let out = "";
  for (let i = 0; i < len; i += 2) out += String.fromCharCode((bytes[from + i] << 8) | bytes[from + i + 1]);
  return cleanText(out);
}

// Parses an ICC profile (possibly truncated). Returns null unless the header carries the 'acsp' magic.
export function parseIccProfile(bytes) {
  if (!bytes || bytes.length < 132 || ascii(bytes, 36, 4) !== "acsp") return null;
  const major = bytes[8];
  const minor = bytes[9] >> 4;
  const bugfix = bytes[9] & 0x0f;
  const classSig = ascii(bytes, 12, 4);
  const out = {
    description: "",
    colorSpace: ascii(bytes, 16, 4).trim(),
    version: `${major}.${minor}.${bugfix}`,
    deviceClass: DEVICE_CLASSES[classSig] || classSig.trim()
  };
  const tagCount = Math.min(u32(bytes, 128), MAX_TAGS);
  for (let i = 0; i < tagCount; i += 1) {
    const entry = 132 + i * 12;
    if (entry + 12 > bytes.length) break;
    if (ascii(bytes, entry, 4) !== "desc") continue;
    const offset = u32(bytes, entry + 4);
    const end = Math.min(bytes.length, offset + u32(bytes, entry + 8));
    if (offset + 8 > end) break;
    const type = ascii(bytes, offset, 4);
    if (type === "desc") out.description = readTextDescription(bytes, offset, end);
    else if (type === "mluc") out.description = readMluc(bytes, offset, end);
    break;
  }
  return out;
}

// JPEG APP2 "ICC_PROFILE\0" segments: payload = seq(1-based) total data. Collects chunk views and
// reassembles them in sequence order; a missing middle chunk ends the profile there (the header and
// tag table are in chunk 1, so a description in an early chunk still reads).
export function createIccChunks() {
  const chunks = new Map();
  return {
    add(seq, data) {
      if (seq >= 1 && !chunks.has(seq)) chunks.set(seq, data);
    },
    get size() {
      return chunks.size;
    },
    assemble() {
      const parts = [];
      let total = 0;
      for (let seq = 1; chunks.has(seq) && total < MAX_ICC_BYTES; seq += 1) {
        parts.push(chunks.get(seq));
        total += chunks.get(seq).length;
      }
      if (!parts.length) return null;
      if (parts.length === 1) return parts[0];
      const out = new Uint8Array(total);
      let pos = 0;
      for (const part of parts) {
        out.set(part, pos);
        pos += part.length;
      }
      return out;
    }
  };
}

// zlib inflate via DecompressionStream (Chrome service worker, Node 18+), stopping at maxBytes.
// Returns the inflated bytes (possibly cut at maxBytes), or null if inflation fails outright.
export async function inflateZlib(data, maxBytes = MAX_ICC_BYTES) {
  if (typeof DecompressionStream !== "function") return null;
  const stream = new DecompressionStream("deflate");
  const writer = stream.writable.getWriter();
  writer.write(data).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const parts = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      total += value.length;
      if (total >= maxBytes) {
        reader.cancel().catch(() => {});
        break;
      }
    }
  } catch {
    if (!total) return null; // corrupt stream: keep whatever inflated before the error
  }
  const out = new Uint8Array(Math.min(total, maxBytes));
  let pos = 0;
  for (const part of parts) {
    const take = Math.min(part.length, out.length - pos);
    out.set(part.subarray(0, take), pos);
    pos += take;
    if (pos >= out.length) break;
  }
  return out;
}

// Compressed profile bytes of the PNG iCCP chunk (name, NUL, method 0, zlib data), or null.
export function findPngIccp(bytes) {
  if (bytes.length < 16) return null;
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = u32(bytes, offset);
    const type = ascii(bytes, offset + 4, 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > bytes.length) return null;
    if (type === "iCCP") {
      let zero = dataStart;
      const nameEnd = Math.min(dataEnd, dataStart + 80);
      while (zero < nameEnd && bytes[zero] !== 0) zero += 1;
      if (zero + 2 > dataEnd || bytes[zero] !== 0 || bytes[zero + 1] !== 0) return null;
      return bytes.subarray(zero + 2, dataEnd);
    }
    if (type === "IDAT" || type === "IEND") return null;
    offset = dataEnd + 4;
  }
  return null;
}

// Async post-step after parseImageInfo: PNG profiles are deflate-compressed, which needs the async
// DecompressionStream. Other formats get iccProfile synchronously in their parser. Mutates and returns info.
export async function addAsyncColorProfile(arrayBuffer, info) {
  if (!info || info.format !== "png" || info.iccProfile) return info;
  const compressed = findPngIccp(new Uint8Array(arrayBuffer));
  if (!compressed || !compressed.length) return info;
  const profile = parseIccProfile(await inflateZlib(compressed));
  if (profile) info.iccProfile = profile;
  return info;
}
