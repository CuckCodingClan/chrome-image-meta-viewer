// Prefix rules for list metadata (service worker only). Given the first bytes of an image,
// decide whether they already hold everything the header parsers read for the list row,
// or how many bytes are still needed. The details view always uses a full fetch.
//
// assessPrefix(bytes) returns one of:
//   { state: "done" }               the prefix is enough
//   { state: "more", need: n }      at least n bytes are needed before deciding again
//   { state: "full" }               this format/file needs the whole body
// At end of file the caller treats any answer as "done".

const u16be = (b, o) => (b[o] << 8) | b[o + 1];
const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));

const DONE = Object.freeze({ state: "done" });
const FULL = Object.freeze({ state: "full" });
const more = (need) => ({ state: "more", need });

// JPEG: APPn/DQT/SOF segments up to SOS (or EOI). Segment lengths grow the window, so
// large ICC/XMP/EXIF APPn segments beyond the first window are still read completely.
function assessJpeg(b) {
  let off = 2;
  for (;;) {
    if (off + 2 > b.length) return more(off + 4);
    if (b[off] !== 0xff) return DONE; // parsers stop here too
    let marker = b[off + 1];
    while (marker === 0xff) {
      off += 1;
      if (off + 2 > b.length) return more(off + 4);
      marker = b[off + 1];
    }
    if (marker === 0xda || marker === 0xd9) return DONE;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      off += 2;
      continue;
    }
    if (off + 4 > b.length) return more(off + 4);
    const len = u16be(b, off + 2);
    if (len < 2) return DONE;
    off += 2 + len;
  }
}

// PNG: every chunk before the first IDAT (IHDR, iCCP, pHYs, text/XMP, acTL ...).
function assessPng(b) {
  let off = 8;
  for (;;) {
    if (off + 8 > b.length) return more(off + 8);
    const type = ascii(b, off + 4, 4);
    if (type === "IDAT" || type === "IEND") return DONE;
    off += 12 + u32be(b, off);
  }
}

// WebP: VP8X carries the canvas size. When its flags announce EXIF or XMP, those chunks
// sit after the image data, so read the whole file. Simple (VP8/VP8L-only) files carry
// the size in the first bytes of the bitstream chunk; see prepareListPrefix.
function assessWebp(b) {
  if (b.length < 30) return more(30);
  const type = ascii(b, 12, 4);
  if (type === "VP8X") return (b[20] & 0x0c) ? FULL : DONE;
  if (type === "VP8 " || type === "VP8L") return DONE;
  return FULL;
}

// ISO-BMFF (AVIF/HEIF): all top-level boxes up to the first mdat that follows meta.
function assessBmff(b) {
  let off = 0;
  let sawMeta = false;
  for (;;) {
    if (off + 8 > b.length) return more(off + 16);
    let size = u32be(b, off);
    const type = ascii(b, off + 4, 4);
    if (size === 1) {
      if (off + 16 > b.length) return more(off + 16);
      if (u32be(b, off + 8) !== 0) return FULL;
      size = u32be(b, off + 12);
    }
    if (type === "mdat") return sawMeta ? DONE : FULL;
    if (size === 0) return FULL; // box runs to end of file
    if (size < 8) return DONE; // malformed; the parser stops here as well
    if (type === "meta") sawMeta = true;
    off += size;
  }
}

export function assessPrefix(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 12) return more(12);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return assessJpeg(b);
  if (u32be(b, 0) === 0x89504e47 && u32be(b, 4) === 0x0d0a1a0a) return assessPng(b);
  const head6 = ascii(b, 0, 6);
  if (head6 === "GIF87a" || head6 === "GIF89a") return b.length >= 13 ? DONE : more(13);
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return assessWebp(b);
  if (ascii(b, 4, 4) === "ftyp") return assessBmff(b);
  return FULL; // TIFF, JXL, SVG, BMP, ICO, unknown: header parsers may read anywhere
}

// The WebP parser only reads a chunk that is complete in the buffer. A simple lossy or
// lossless WebP is one bitstream chunk, so a prefix copy gets that chunk's declared size
// clamped to the bytes present: the parser then reads the same size fields it reads on
// the full file. Every other prefix is returned unchanged (as an ArrayBuffer).
export function prepareListPrefix(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length >= 30 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") {
    const type = ascii(b, 12, 4);
    if ((type === "VP8 " || type === "VP8L") && 20 + u32le(b, 16) > b.length) {
      const copy = b.slice();
      new DataView(copy.buffer).setUint32(16, b.length - 20, true);
      return copy.buffer;
    }
  }
  return b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b.buffer : b.slice().buffer;
}
