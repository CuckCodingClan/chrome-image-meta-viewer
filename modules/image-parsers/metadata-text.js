// XMP extraction uses indexOf scans instead of lazy [\s\S]*? regexes: those rescan to the end of the
// text for every unmatched opener, which is quadratic on crafted or corrupted XMP (R13). Every helper
// keeps the old regex semantics (case-insensitive tag names, first opener wins).

// ASCII-only lowercase keeps indices aligned with the original text (String#toLowerCase can change length).
function asciiLower(text) {
  return text.replace(/[A-Z]+/g, (s) => s.toLowerCase());
}

function stripCdata(text) {
  let out = "";
  let pos = 0;
  for (;;) {
    const open = text.indexOf("<![CDATA[", pos);
    if (open < 0) break;
    const close = text.indexOf("]]>", open + 9);
    if (close < 0) break;
    out += text.slice(pos, open) + text.slice(open + 9, close);
    pos = close + 3;
  }
  return pos ? out + text.slice(pos) : text;
}

// Same as .replace(/<[^>]+>/g, " ").
function replaceTags(text) {
  let out = "";
  let pos = 0;
  let from = 0;
  for (;;) {
    const lt = text.indexOf("<", from);
    if (lt < 0) break;
    const gt = text.indexOf(">", lt + 1);
    if (gt < 0) break;
    if (gt === lt + 1) {
      from = lt + 1;
      continue;
    }
    out += text.slice(pos, lt) + " ";
    pos = gt + 1;
    from = pos;
  }
  return pos ? out + text.slice(pos) : text;
}

function stripXmlTags(text) {
  return replaceTags(stripCdata(String(text || "")))
    .replace(/\s+/g, " ")
    .trim();
}

// Prepared XMP text: original plus an index-aligned lowercase copy for case-insensitive searches.
function prepare(xml) {
  return { xml, lower: asciiLower(xml) };
}

// Equivalent of /<open[^>]*>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/i from `from`.
// Returns [captureStart, captureEnd, matchEnd] or null. If the first opener fails, later ones fail too.
function findRdfLi(doc, open, from = 0) {
  const { lower } = doc;
  const start = lower.indexOf(open, from);
  if (start < 0) return null;
  const gt = lower.indexOf(">", start + open.length);
  if (gt < 0) return null;
  const li = lower.indexOf("<rdf:li", gt + 1);
  if (li < 0) return null;
  const liGt = lower.indexOf(">", li + 7);
  if (liGt < 0) return null;
  const end = lower.indexOf("</rdf:li>", liGt + 1);
  if (end < 0) return null;
  return [liGt + 1, end, end + 9];
}

// Equivalent of /<name[^>]*>([\s\S]*?)<\/name>/i from `from`.
function findTag(doc, name, from = 0) {
  const { lower } = doc;
  const open = `<${name}`;
  const start = lower.indexOf(open, from);
  if (start < 0) return null;
  const gt = lower.indexOf(">", start + open.length);
  if (gt < 0) return null;
  const close = `</${name}>`;
  const end = lower.indexOf(close, gt + 1);
  if (end < 0) return null;
  return [gt + 1, end, end + close.length];
}

function captured(doc, m) {
  return m ? stripXmlTags(doc.xml.slice(m[0], m[1])) : "";
}

// Attribute patterns are linear already (each scan stops at the next quote).
function readAttr(doc, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*["']([^"']+)["']`, "i");
  const m = doc.xml.match(re);
  return m && m[1] ? stripXmlTags(m[1]) : "";
}

function firstOf(...values) {
  for (const value of values) if (value) return value;
  return "";
}

function readTag(doc, tagName) {
  return captured(doc, findTag(doc, tagName.toLowerCase()));
}

function readAttrOrTag(doc, name) {
  return readAttr(doc, name) || readTag(doc, name);
}

// Simple-valued XMP property in attribute form (name="v") or element form (<name>v</name>). Unlike
// readTag, the element name must end at the opener (<aux:Lens> never matches <aux:LensInfo>), and a
// self-closing or empty element yields "". One forward scan for openers, one for the close tag.
function readProperty(doc, name) {
  const attr = readAttr(doc, name);
  if (attr) return attr;
  const { lower } = doc;
  const lname = name.toLowerCase();
  const open = `<${lname}`;
  for (let start = lower.indexOf(open); start >= 0; start = lower.indexOf(open, start + open.length)) {
    const next = lower.charCodeAt(start + open.length);
    // ">", "/", or whitespace ends the element name.
    if (next !== 0x3e && next !== 0x2f && next !== 0x20 && next !== 0x09 && next !== 0x0a && next !== 0x0d) continue;
    const gt = lower.indexOf(">", start + open.length);
    if (gt < 0 || lower.charCodeAt(gt - 1) === 0x2f) return "";
    const close = lower.indexOf(`</${lname}>`, gt + 1);
    if (close < 0) return "";
    return stripXmlTags(doc.xml.slice(gt + 1, close));
  }
  return "";
}

// indexOf with a cached answer for non-decreasing `from`: a needle that is missing (or far ahead) is
// searched for once, not once per opener, so repeated unclosed openers stay linear.
function forwardFinder(lower, needle) {
  let cached = -2; // -2: not searched yet, -1: no occurrence at or after the last `from`
  return (from) => {
    if (cached === -1) return -1;
    if (cached === -2 || cached < from) cached = lower.indexOf(needle, from);
    return cached;
  };
}

// Every <rdf:li> value inside every <open ...> element (dc:subject Bag/Seq). An element ends at its
// closing tag or, for broken XMP without one, at the next opener. Linear: all scans move forward.
function allRdfLiInElements(doc, name, out) {
  const { lower } = doc;
  const open = `<${name}`;
  const nextClose = forwardFinder(lower, `</${name}>`);
  const nextGt = forwardFinder(lower, ">");
  const nextLi = forwardFinder(lower, "<rdf:li");
  const nextLiEnd = forwardFinder(lower, "</rdf:li>");
  let start = lower.indexOf(open);
  while (start >= 0) {
    const gt = nextGt(start + open.length);
    if (gt < 0) break;
    const following = lower.indexOf(open, gt + 1);
    const close = nextClose(gt + 1);
    let end = lower.length;
    if (close >= 0) end = close;
    if (following >= 0 && following < end) end = following;
    for (let pos = gt + 1; ;) {
      const li = nextLi(pos);
      if (li < 0 || li >= end) break;
      const liGt = nextGt(li + 7);
      if (liGt < 0 || liGt >= end) break;
      const liEnd = nextLiEnd(liGt + 1);
      if (liEnd < 0 || liEnd > end) break;
      const value = captured(doc, [liGt + 1, liEnd]);
      if (value) out.add(value);
      pos = liEnd + 9;
    }
    start = following;
  }
}

function allTags(doc, name, out) {
  for (let from = 0; ;) {
    const m = findTag(doc, name, from);
    if (!m) break;
    const value = captured(doc, m);
    if (value) out.add(value);
    from = m[2];
  }
}

// Total XMP text parsed per file. Real XMP (even Photoshop documents with huge DocumentAncestors
// bags, ~5 MiB) stays far below this; parsing is linear (~35 ms/MiB worst case), so the cap bounds a
// crafted file that repeats XMP chunks or segments to ~0.6 s.
export const MAX_XMP_CHARS_PER_FILE = 16 * 1024 * 1024;

export function createXmpBudget(maxChars = MAX_XMP_CHARS_PER_FILE) {
  return { remaining: maxChars };
}

// Parses one XMP packet against the file's budget. Text beyond the budget is not parsed (the file still
// reports XMP present); a packet straddling the limit is parsed up to it.
export function parseXmpWithBudget(xmpText, budget) {
  const text = String(xmpText || "");
  if (!budget) return parseXmpFields(text);
  if (budget.remaining <= 0) return {};
  const slice = text.length > budget.remaining ? text.slice(0, budget.remaining) : text;
  budget.remaining -= slice.length;
  return parseXmpFields(slice);
}

function asNumberText(value) {
  if (value == null || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 100) / 100);
}

export function parseXmpFields(xmpText) {
  const text = String(xmpText || "");
  if (!text) return {};
  const xml = prepare(text);
  const title = firstOf(captured(xml, findRdfLi(xml, "<dc:title")), readAttr(xml, "xmp:Title"));
  const description = firstOf(captured(xml, findRdfLi(xml, "<dc:description")), readAttr(xml, "xmp:Description"));
  const creator = firstOf(captured(xml, findRdfLi(xml, "<dc:creator")), readAttr(xml, "photoshop:Author"));
  const rights = firstOf(captured(xml, findRdfLi(xml, "<dc:rights")), readAttr(xml, "xmpRights:UsageTerms"));
  const keywords = new Set(); // insertion-ordered, linear dedupe
  allRdfLiInElements(xml, "dc:subject", keywords);
  allTags(xml, "pdf:keywords", keywords);
  const hierarchical = new Set();
  allRdfLiInElements(xml, "lr:hierarchicalsubject", hierarchical);
  const develop = {
    processVersion: readAttrOrTag(xml, "crs:ProcessVersion"),
    profile: readAttrOrTag(xml, "crs:CameraProfile"),
    whiteBalance: readAttrOrTag(xml, "crs:WhiteBalance"),
    temperature: asNumberText(readAttrOrTag(xml, "crs:Temperature")),
    tint: asNumberText(readAttrOrTag(xml, "crs:Tint")),
    exposure: asNumberText(readAttrOrTag(xml, "crs:Exposure2012") || readAttrOrTag(xml, "crs:Exposure")),
    contrast: asNumberText(readAttrOrTag(xml, "crs:Contrast2012") || readAttrOrTag(xml, "crs:Contrast")),
    highlights: asNumberText(readAttrOrTag(xml, "crs:Highlights2012")),
    shadows: asNumberText(readAttrOrTag(xml, "crs:Shadows2012")),
    whites: asNumberText(readAttrOrTag(xml, "crs:Whites2012")),
    blacks: asNumberText(readAttrOrTag(xml, "crs:Blacks2012")),
    clarity: asNumberText(readAttrOrTag(xml, "crs:Clarity2012") || readAttrOrTag(xml, "crs:Clarity")),
    texture: asNumberText(readAttrOrTag(xml, "crs:Texture")),
    dehaze: asNumberText(readAttrOrTag(xml, "crs:Dehaze")),
    vibrance: asNumberText(readAttrOrTag(xml, "crs:Vibrance")),
    saturation: asNumberText(readAttrOrTag(xml, "crs:Saturation")),
    sharpening: asNumberText(readAttrOrTag(xml, "crs:Sharpness")),
    noiseReduction: asNumberText(readAttrOrTag(xml, "crs:LuminanceSmoothing")),
    colorNoiseReduction: asNumberText(readAttrOrTag(xml, "crs:ColorNoiseReduction")),
    toneCurveName: readAttrOrTag(xml, "crs:ToneCurveName2012") || readAttrOrTag(xml, "crs:ToneCurveName")
  };
  // Capture, digitization and modification times (ISO 8601 text as recorded). dateCreated is the
  // capture time (photoshop:DateCreated, else exif:DateTimeOriginal); shared.js prefers it over createDate.
  const extra = {
    dateCreated: firstOf(readProperty(xml, "photoshop:DateCreated"), readProperty(xml, "exif:DateTimeOriginal")),
    createDate: readProperty(xml, "xmp:CreateDate"),
    modifyDate: readProperty(xml, "xmp:ModifyDate"),
    rating: asNumberText(readProperty(xml, "xmp:Rating")),
    label: readProperty(xml, "xmp:Label"),
    location: readProperty(xml, "Iptc4xmpCore:Location"),
    city: readProperty(xml, "photoshop:City"),
    state: readProperty(xml, "photoshop:State"),
    country: readProperty(xml, "photoshop:Country"),
    lens: readProperty(xml, "aux:Lens"),
    cameraSerialNumber: readProperty(xml, "aux:SerialNumber"),
    lensSerialNumber: readProperty(xml, "aux:LensSerialNumber")
  };
  const developEntries = Object.entries(develop).filter(([, v]) => v != null && v !== "");
  return {
    title,
    description,
    creator,
    rights,
    keywords: keywords.size ? [...keywords].join(", ") : "",
    ...(hierarchical.size ? { hierarchicalSubject: [...hierarchical].join(", ") } : {}),
    ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== "")),
    develop: developEntries.length ? Object.fromEntries(developEntries) : undefined
  };
}

function readIptcString(bytes, start, len) {
  const decoder = new TextDecoder("utf-8", { fatal: false });
  return decoder.decode(bytes.slice(start, start + len)).replace(/\0+/g, "").trim();
}

export function parseIptcFields(bytes) {
  const out = {
    title: "",
    description: "",
    creator: "",
    rights: "",
    keywords: ""
  };
  const keywords = [];
  let offset = 0;
  while (offset + 5 <= bytes.length) {
    if (bytes[offset] !== 0x1c) {
      offset += 1;
      continue;
    }
    const record = bytes[offset + 1];
    const dataset = bytes[offset + 2];
    const size = (bytes[offset + 3] << 8) | bytes[offset + 4];
    const dataStart = offset + 5;
    if (dataStart + size > bytes.length) break;
    if (record === 2) {
      const text = readIptcString(bytes, dataStart, size);
      if (dataset === 5 && text && !out.title) out.title = text;
      if (dataset === 120 && text && !out.description) out.description = text;
      if (dataset === 80 && text && !out.creator) out.creator = text;
      if (dataset === 116 && text && !out.rights) out.rights = text;
      if (dataset === 25 && text && !keywords.includes(text)) keywords.push(text);
    }
    offset = dataStart + size;
  }
  if (keywords.length) out.keywords = keywords.join(", ");
  return out;
}
