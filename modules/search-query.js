(function attachImageMetaSearchQuery(globalScope) {
  // Query language for the image list search:
  //   terms are whitespace-separated and ANDed; "quoted phrases"; -term negates;
  //   field:value (substring), field>N, >=, <, <=, =, field:N..M (inclusive range).
  const FIELD_ALIASES = {
    camera: "camera", make: "make", model: "model", lens: "lens", iso: "iso",
    f: "f", shutter: "shutter", exposure: "shutter", focal: "focal", date: "date",
    w: "width", width: "width", h: "height", height: "height", mp: "mp", size: "size",
    type: "type", format: "type", copyright: "copyright", artist: "artist",
    software: "software", title: "title", keywords: "keywords",
    host: "host", url: "url", name: "name"
  };
  const NUMERIC_FIELDS = new Set(["iso", "f", "shutter", "focal", "width", "height", "mp", "size"]);
  // Fields that come from fetched metadata; they never match before it has loaded.
  const URL_FIELDS = new Set(["host", "url", "name", "type"]);
  const TYPE_ALIASES = {
    jpg: "jpeg", jpe: "jpeg", jfif: "jpeg", tif: "tiff", heic: "heif",
    "svg+xml": "svg", "x-icon": "ico", icon: "ico", "vnd.microsoft.icon": "ico", "jpegxl": "jxl"
  };
  const KNOWN_TYPES = new Set(["jpeg", "png", "svg", "webp", "gif", "avif", "heif", "jxl", "bmp", "tiff", "ico"]);
  const SIZE_UNITS = { "": 1, b: 1, k: 1024, kb: 1024, m: 1024 * 1024, mb: 1024 * 1024, g: 1024 ** 3, gb: 1024 ** 3 };
  const FIELD_RE = /^([a-z]+)(>=|<=|:|>|<|=)(.*)$/s;

  function tokenize(text) {
    const tokens = [];
    let current = "";
    let inQuote = false;
    for (const ch of String(text || "")) {
      if (ch === '"') {
        inQuote = !inQuote;
        current += ch;
      } else if (!inQuote && /\s/.test(ch)) {
        if (current) tokens.push(current);
        current = "";
      } else {
        current += ch;
      }
    }
    if (current) tokens.push(current);
    return tokens;
  }

  function unquote(value) {
    return String(value).replace(/"/g, "");
  }

  function normalizeType(value) {
    let v = String(value || "").toLowerCase().trim().replace(/^\./, "");
    if (v.startsWith("image/")) v = v.slice(6);
    return TYPE_ALIASES[v] || v;
  }

  function normalizeDate(value) {
    return String(value || "").trim().toLowerCase().replace(/[:/.]/g, "-");
  }

  function decimalsOf(text) {
    const m = /\.(\d+)/.exec(text);
    return m ? m[1].length : 0;
  }

  // Parses one numeric query value for a field -> { value, scale, decimals, fraction } or null.
  function parseNumber(field, text) {
    let raw = String(text || "").trim().toLowerCase();
    if (!raw) return null;
    let scale = 1;
    if (field === "size") {
      const m = /^(\d*\.?\d+)\s*([kmg]?b?)$/.exec(raw);
      if (!m) return null;
      scale = SIZE_UNITS[m[2]];
      raw = m[1];
    } else if (field === "f") {
      raw = raw.replace(/^f\/?/, "");
    } else if (field === "focal") {
      raw = raw.replace(/mm$/, "");
    } else if (field === "iso") {
      raw = raw.replace(/^iso/, "");
    } else if (field === "shutter") {
      raw = raw.replace(/s$/, "");
      const frac = /^(\d*\.?\d+)\/(\d*\.?\d+)$/.exec(raw);
      if (frac) {
        const num = Number(frac[1]);
        const den = Number(frac[2]);
        if (!(den > 0)) return null;
        return { value: num / den, scale: 1, decimals: 0, fraction: num === 1 ? den : 0 };
      }
    }
    if (!/^\d*\.?\d+$/.test(raw)) return null;
    return { value: Number(raw) * scale, scale, decimals: decimalsOf(raw), fraction: 0 };
  }

  function parseRangeBound(field, text) {
    if (field === "date") return text ? normalizeDate(text) : "";
    if (!text) return "";
    return parseNumber(field, text);
  }

  // Returns a field term, or null when the token is not a usable field expression.
  function parseFieldTerm(field, op, rawValue, negate) {
    const value = unquote(rawValue).trim().toLowerCase();
    const numeric = NUMERIC_FIELDS.has(field);
    if (field === "date" || numeric) {
      if (op === ":" && value.includes("..")) {
        let [lo, hi] = value.split("..", 2).map((part) => part.trim());
        // size:1..2mb -> the lower bound inherits the upper bound's unit.
        const unit = field === "size" ? /[kmg]b?$|b$/.exec(hi) : null;
        if (unit && /^\d*\.?\d+$/.test(lo)) lo += unit[0];
        const min = parseRangeBound(field, lo);
        const max = parseRangeBound(field, hi);
        if (min === null || max === null || (min === "" && max === "")) return null;
        return { type: "field", field, op: "range", min: min || null, max: max || null, negate };
      }
      if (field === "date") {
        const normalized = normalizeDate(value);
        return { type: "field", field, op: op === "=" ? ":" : op, value: normalized, negate };
      }
      const num = parseNumber(field, value);
      if (!num) return null;
      return { type: "field", field, op: op === ":" ? "=" : op, value: num, negate };
    }
    if (op !== ":" && op !== "=") return null;
    return { type: "field", field, op: ":", value: field === "type" ? normalizeType(value) : value, negate };
  }

  function parse(text) {
    const terms = [];
    for (let token of tokenize(text)) {
      let negate = false;
      if (token.length > 1 && token[0] === "-") {
        negate = true;
        token = token.slice(1);
      }
      if (!token || token === "-") continue;
      const lower = token.toLowerCase();
      const m = lower[0] === '"' ? null : FIELD_RE.exec(lower);
      if (m && Object.prototype.hasOwnProperty.call(FIELD_ALIASES, m[1])) {
        // An incomplete expression while typing ("iso>") filters nothing.
        if (!unquote(m[3]).trim()) continue;
        const term = parseFieldTerm(FIELD_ALIASES[m[1]], m[2], m[3], negate);
        if (term) {
          terms.push(term);
          continue;
        }
      }
      const value = unquote(lower).trim();
      if (value) terms.push({ type: "text", value, negate });
    }
    return terms;
  }

  function hostOf(src) {
    try {
      return new URL(src).hostname.toLowerCase();
    } catch {
      return "";
    }
  }

  function firstNumber(value) {
    const raw = Array.isArray(value) ? value[0] : value;
    if (raw == null || raw === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }

  function positive(value) {
    const n = firstNumber(value);
    return n != null && n > 0 ? n : null;
  }

  function itemDate(meta) {
    const raw = String(meta.date || "").trim();
    if (!raw) return "";
    if (/^\d{4}(-\d{2}){0,2}/.test(raw)) return raw.toLowerCase();
    const ts = Date.parse(raw);
    if (!Number.isFinite(ts)) return raw.toLowerCase();
    return new Date(ts).toISOString().slice(0, 19).replace("T", " ");
  }

  function itemType(item) {
    return normalizeType(item.normalizedType || String(item.listMeta?.fileType || "").split(";")[0]);
  }

  function joinText(value) {
    if (value == null) return "";
    if (Array.isArray(value)) return value.filter((v) => v != null).join(" ");
    return String(value);
  }

  function fieldText(field, item, meta) {
    const src = String(item.img?.src || item.src || "");
    switch (field) {
      case "camera": return `${joinText(meta.make)} ${joinText(meta.model)}`;
      case "make": return joinText(meta.make);
      case "model": return joinText(meta.model);
      case "lens": return joinText(meta.lens);
      case "copyright": return joinText(meta.copyright);
      case "artist": return joinText(meta.artist);
      case "software": return joinText(meta.software);
      case "title": return joinText(meta.title);
      case "keywords": return joinText(meta.keywords);
      case "host": return hostOf(src);
      case "url": return src;
      case "name": return String(item.fileName || "");
      default: return "";
    }
  }

  function numericValue(field, meta) {
    switch (field) {
      case "iso": return positive(meta.iso);
      case "f": return positive(meta.fNumber);
      case "shutter": return positive(meta.exposureTime);
      case "focal": return positive(meta.focalLength);
      case "width": return positive(meta.width);
      case "height": return positive(meta.height);
      case "size": return positive(meta.fileSize);
      case "mp": {
        const w = positive(meta.width);
        const h = positive(meta.height);
        return w && h ? (w * h) / 1e6 : null;
      }
      default: return null;
    }
  }

  // Equality is judged at the precision the user typed (size in the typed unit,
  // shutter fractions by their rounded denominator, as the details panel shows them).
  function numberEquals(field, actual, query) {
    if (field === "shutter" && query.fraction) {
      return actual < 1 && Math.round(1 / actual) === query.fraction;
    }
    const factor = 10 ** query.decimals;
    const inUnit = actual / query.scale;
    return Math.round(inUnit * factor) === Math.round((query.value / query.scale) * factor);
  }

  const EPSILON = 1e-9;
  function compareNumber(field, op, actual, query) {
    const q = query.value;
    if (op === "=") return numberEquals(field, actual, query);
    if (op === ">") return actual > q * (1 + EPSILON);
    if (op === ">=") return actual >= q * (1 - EPSILON);
    if (op === "<") return actual < q * (1 - EPSILON);
    if (op === "<=") return actual <= q * (1 + EPSILON);
    return false;
  }

  function compareDate(op, actual, query) {
    const a = actual.slice(0, query.length);
    if (op === ":") return a === query;
    if (op === ">") return a > query;
    if (op === ">=") return a >= query;
    if (op === "<") return a < query;
    if (op === "<=") return a <= query;
    return false;
  }

  function matchFieldPositive(term, item, meta) {
    const { field } = term;
    if (field === "date") {
      const actual = itemDate(meta);
      if (!actual) return false;
      if (term.op === "range") {
        return (!term.min || compareDate(">=", actual, term.min)) && (!term.max || compareDate("<=", actual, term.max));
      }
      return compareDate(term.op, actual, term.value);
    }
    if (NUMERIC_FIELDS.has(field)) {
      const actual = numericValue(field, meta);
      if (actual == null) return false;
      if (term.op === "range") {
        return (!term.min || compareNumber(field, ">=", actual, term.min) || numberEquals(field, actual, term.min)) &&
          (!term.max || compareNumber(field, "<=", actual, term.max) || numberEquals(field, actual, term.max));
      }
      return compareNumber(field, term.op, actual, term.value);
    }
    if (field === "type") {
      const t = itemType(item);
      return !!t && (t === term.value || t.includes(term.value));
    }
    return fieldText(field, item, meta).toLowerCase().includes(term.value);
  }

  function metadataText(item, meta) {
    const dimensions = Number(meta.width) > 0 && Number(meta.height) > 0 ? `${meta.width}x${meta.height}` : "";
    return [meta.fileType, meta.date, meta.copyright, dimensions, meta.searchableFields]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  }

  function matchText(value, item, meta, mode) {
    const fileNameText = String(item.fileName || "").toLowerCase();
    if (mode === "path") {
      const srcText = String(item.img?.src || item.src || "").toLowerCase();
      return `${fileNameText} ${srcText}`.includes(value);
    }
    if (mode === "metadata") {
      if (`${fileNameText} ${metadataText(item, meta)}`.includes(value)) return true;
      const alias = normalizeType(value);
      return KNOWN_TYPES.has(alias) && itemType(item) === alias;
    }
    return fileNameText.includes(value);
  }

  function match(terms, item, mode = "metadata") {
    const list = Array.isArray(terms) ? terms : parse(terms);
    const meta = item?.listMeta || {};
    const loaded = !!meta.loaded;
    for (const term of list) {
      if (term.type === "field") {
        if (!URL_FIELDS.has(term.field) && !loaded) return false;
        if (matchFieldPositive(term, item, meta) === term.negate) return false;
      } else if (matchText(term.value, item, meta, mode) === term.negate) {
        return false;
      }
    }
    return true;
  }

  const FIELD_HELP =
    "Fields: camera make model lens iso f shutter/exposure focal date w/width h/height mp size " +
    "type/format copyright artist software title keywords host url name\n" +
    "Examples: camera:canon iso>800 w>2000 f<=2.8 shutter<1/250 focal:24..70 date:2024-05 " +
    "size>2mb type:jpg \"exact phrase\" -excluded";

  globalScope.ImageMetaSearchQuery = { parse, match, tokenize, normalizeType, FIELD_HELP };
})(globalThis);
