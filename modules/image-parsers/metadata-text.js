function stripXmlTags(text) {
  return String(text || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function firstMatch(xml, patterns) {
  for (const re of patterns) {
    const m = xml.match(re);
    if (m && m[1]) {
      const value = stripXmlTags(m[1]);
      if (value) return value;
    }
  }
  return "";
}

function allMatches(xml, patterns) {
  const out = [];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(xml))) {
      const value = stripXmlTags(m[1]);
      if (value && !out.includes(value)) out.push(value);
    }
  }
  return out;
}

function readAttr(xml, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*["']([^"']+)["']`, "i");
  const m = xml.match(re);
  return m && m[1] ? stripXmlTags(m[1]) : "";
}

function readTag(xml, tagName) {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const m = xml.match(re);
  return m && m[1] ? stripXmlTags(m[1]) : "";
}

function readAttrOrTag(xml, name) {
  return readAttr(xml, name) || readTag(xml, name);
}

function asNumberText(value) {
  if (value == null || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 100) / 100);
}

export function parseXmpFields(xmpText) {
  const xml = String(xmpText || "");
  if (!xml) return {};
  const title = firstMatch(xml, [
    /<dc:title[^>]*>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/i,
    /\bxmp:Title\s*=\s*["']([^"']+)["']/i
  ]);
  const description = firstMatch(xml, [
    /<dc:description[^>]*>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/i,
    /\bxmp:Description\s*=\s*["']([^"']+)["']/i
  ]);
  const creator = firstMatch(xml, [
    /<dc:creator[^>]*>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/i,
    /\bphotoshop:Author\s*=\s*["']([^"']+)["']/i
  ]);
  const rights = firstMatch(xml, [
    /<dc:rights[^>]*>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/i,
    /\bxmpRights:UsageTerms\s*=\s*["']([^"']+)["']/i
  ]);
  const keywords = allMatches(xml, [
    /<dc:subject[^>]*>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/gi,
    /<pdf:Keywords[^>]*>([\s\S]*?)<\/pdf:Keywords>/gi
  ]);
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
  const developEntries = Object.entries(develop).filter(([, v]) => v != null && v !== "");
  return {
    title,
    description,
    creator,
    rights,
    keywords: keywords.length ? keywords.join(", ") : "",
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
