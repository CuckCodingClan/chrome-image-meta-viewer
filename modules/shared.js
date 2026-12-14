(function attachImageMetaShared(globalScope) {
  function getFileName(urlText, baseHref) {
    try {
      const parsed = baseHref ? new URL(urlText, baseHref) : new URL(urlText);
      const parts = parsed.pathname.split("/").filter(Boolean);
      const last = parts[parts.length - 1] || "";
      return decodeURIComponent(last) || "(image)";
    } catch {
      return "(image)";
    }
  }

  function formatExifDate(value) {
    if (!value) return "";
    if (typeof value !== "string") return String(value);
    return value.replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3");
  }

  const pad2 = (n) => String(n).padStart(2, "0");

  // Local "YYYY-MM-DD HH:MM", the same shape as a formatted EXIF date.
  function formatLocalDateTime(date) {
    if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return "";
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }

  // HTTP Last-Modified ("Mon, 01 Dec 2026 10:00:00 GMT") in local time; unparsable text stays as-is.
  function formatHttpDate(value) {
    if (!value) return "";
    const text = String(value).trim();
    const ts = Date.parse(text);
    return Number.isFinite(ts) ? formatLocalDateTime(new Date(ts)) : text;
  }

  // XMP dates are ISO 8601 ("2024-05-01T10:00:00+02:00"); keep the recorded wall time.
  function formatXmpDate(value) {
    const raw = Array.isArray(value) ? value[0] : value;
    if (!raw) return "";
    const text = String(raw).trim();
    const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/.exec(text);
    if (!match) return text;
    return match[2] ? `${match[1]} ${match[2]}` : match[1];
  }

  // Number in the browser's locale (undefined locale), e.g. "239,9" in German and "239.9" in English.
  const numberFormats = new Map();
  function formatNumber(value, maxFractionDigits = 2, minFractionDigits = 0) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "";
    const key = `${minFractionDigits}:${maxFractionDigits}`;
    let format = numberFormats.get(key);
    if (!format) {
      format = new Intl.NumberFormat(undefined, {
        minimumFractionDigits: minFractionDigits,
        maximumFractionDigits: maxFractionDigits
      });
      numberFormats.set(key, format);
    }
    return format.format(n);
  }

  // "1 image", "3 images" for status lines.
  function formatImageCount(count) {
    const n = Number(count) || 0;
    return `${n} ${n === 1 ? "image" : "images"}`;
  }

  function toPositiveInt(value) {
    const raw = Array.isArray(value) ? value[0] : value;
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.round(num);
  }

  function toListMetadata(meta) {
    const exif = meta?.exif || {};
    const imageInfo = meta?.imageInfo || {};
    const xmpFields = imageInfo?.xmpFields || {};
    const iptcFields = imageInfo?.iptcFields || {};
    // dateSource says where the date came from: capture time (exif/xmp) or
    // the server's Last-Modified header (http).
    const exifDate =
      formatExifDate(exif.DateTimeOriginal) ||
      formatExifDate(exif.DateTimeDigitized) ||
      formatExifDate(exif.DateTime);
    const xmpDate = exifDate ? "" : formatXmpDate(xmpFields.dateCreated || xmpFields.createDate);
    const httpDate = exifDate || xmpDate ? "" : formatHttpDate(meta?.fetchInfo?.lastModified);
    const date = exifDate || xmpDate || httpDate || "";
    const dateSource = exifDate ? "exif" : xmpDate ? "xmp" : httpDate ? "http" : "";
    const copyright = exif.Copyright || exif.Artist || "";
    const width = toPositiveInt(imageInfo.width) || toPositiveInt(exif.ImageWidth) || toPositiveInt(exif.PixelXDimension);
    const height = toPositiveInt(imageInfo.height) || toPositiveInt(exif.ImageLength) || toPositiveInt(exif.PixelYDimension);
    const fileType = imageInfo.format || (meta?.fetchInfo?.contentType ? String(meta.fetchInfo.contentType).split(";")[0].trim() : "");
    const fileSize = toPositiveInt(meta?.fetchInfo?.contentLength);
    const searchableFields = [
      exif.Make,
      exif.Model,
      exif.LensModel,
      exif.Software,
      exif.Artist,
      exif.Copyright,
      xmpFields.title,
      xmpFields.description,
      xmpFields.creator,
      xmpFields.rights,
      xmpFields.keywords,
      iptcFields.title,
      iptcFields.description,
      iptcFields.creator,
      iptcFields.rights,
      iptcFields.keywords
    ]
      .flat()
      .filter((value) => value != null && value !== "")
      .join(" ");

    const firstValue = (value) => (Array.isArray(value) ? value[0] : value);
    const toNumber = (value) => {
      const num = Number(firstValue(value));
      return Number.isFinite(num) && num > 0 ? num : 0;
    };
    const toText = (value) => (value == null ? "" : Array.isArray(value) ? value.filter((v) => v != null).join(", ") : String(value).trim());

    return {
      date,
      dateSource,
      copyright,
      fileType,
      width,
      height,
      fileSize,
      searchableFields,
      // Separate fields for fielded list search (modules/search-query.js).
      loaded: true,
      make: toText(exif.Make),
      model: toText(exif.Model),
      lens: toText(exif.LensModel) || toText(exif.LensMake),
      iso: toNumber(exif.ISOSpeedRatings),
      fNumber: toNumber(exif.FNumber),
      exposureTime: toNumber(exif.ExposureTime),
      focalLength: toNumber(exif.FocalLength),
      artist: toText(exif.Artist) || toText(xmpFields.creator) || toText(iptcFields.creator),
      software: toText(exif.Software),
      title: toText(xmpFields.title) || toText(iptcFields.title),
      keywords: toText(xmpFields.keywords) || toText(iptcFields.keywords)
    };
  }

  function formatValue(value) {
    if (value == null || value === "") return "-";
    if (Array.isArray(value)) return value.map((v) => formatValue(v)).join(", ");
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
  }

  function normalizeExifColorSpace(value) {
    if (value == null || value === "") return "";
    if (value === 1) return "sRGB";
    if (value === 0xffff || value === 65535) return "Uncalibrated";
    return String(value);
  }

  function normalizeExifCompression(value) {
    if (value == null || value === "") return "";
    const map = {
      1: "Uncompressed",
      6: "JPEG (old-style)",
      7: "JPEG",
      8: "Deflate",
      32773: "PackBits"
    };
    return map[value] || String(value);
  }

  function createKeyValueSection(doc, title, entries, classPrefix) {
    const prefix = classPrefix || "";
    const card = doc.createElement("section");
    card.className = `${prefix}section-card`;

    const heading = doc.createElement("h3");
    heading.className = `${prefix}section-title`;
    heading.textContent = title;
    card.appendChild(heading);

    const keys = Object.keys(entries).filter((k) => entries[k] != null && entries[k] !== "");
    if (!keys.length) {
      const empty = doc.createElement("div");
      empty.className = `${prefix}empty-note`;
      empty.textContent = "No data available.";
      card.appendChild(empty);
      return card;
    }

    const list = doc.createElement("div");
    list.className = `${prefix}kv-list`;

    for (const key of keys) {
      const row = doc.createElement("div");
      row.className = `${prefix}kv-row`;
      row.dataset.key = key;

      const k = doc.createElement("div");
      k.className = `${prefix}kv-key`;
      k.textContent = key;

      const v = doc.createElement("div");
      v.className = `${prefix}kv-value`;
      v.textContent = formatValue(entries[key]);

      row.appendChild(k);
      row.appendChild(v);
      list.appendChild(row);
    }

    card.appendChild(list);
    return card;
  }

  function createBoundedCache(limit = 256) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("Invalid cache limit");
    return new class extends Map {
      get limit() {
        return limit;
      }
      // Grow or shrink the capacity (e.g. to the number of scanned images).
      resize(nextLimit) {
        if (!Number.isInteger(nextLimit) || nextLimit < 1) throw new RangeError("Invalid cache limit");
        limit = nextLimit;
        while (this.size > limit) super.delete(this.keys().next().value);
        return this;
      }
      get(key) {
        if (!super.has(key)) return undefined;
        const value = super.get(key);
        super.delete(key);
        super.set(key, value);
        return value;
      }
      set(key, value) {
        super.delete(key);
        super.set(key, value);
        while (this.size > limit) super.delete(this.keys().next().value);
        return this;
      }
    }();
  }

  // Keys that expire ttlMs after add(); used as a short negative cache so failed
  // requests are not repeated on every render but are retried later.
  function createExpiringSet(ttlMs = 60000, limit = 5000, now = () => Date.now()) {
    const entries = new Map();
    return {
      add(key) {
        entries.delete(key);
        entries.set(key, now() + ttlMs);
        while (entries.size > limit) entries.delete(entries.keys().next().value);
      },
      has(key) {
        const expires = entries.get(key);
        if (expires == null) return false;
        if (expires > now()) return true;
        entries.delete(key);
        return false;
      },
      delete(key) {
        return entries.delete(key);
      },
      clear() {
        entries.clear();
      },
      get size() {
        return entries.size;
      }
    };
  }

  function createTaskQueue(concurrency = 4) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError("Invalid concurrency");
    let active = 0;
    const pending = [];
    function pump() {
      while (active < concurrency && pending.length) {
        const { task, resolve, reject } = pending.shift();
        active += 1;
        Promise.resolve().then(task).then(resolve, reject).finally(() => {
          active -= 1;
          pump();
        });
      }
    }
    return {
      // key (optional) lets a queued task be promoted later, e.g. when its row
      // scrolls into view.
      run(task, priority = false, key = undefined) {
        return new Promise((resolve, reject) => {
          const entry = { task, resolve, reject, priority, key };
          if (priority) pending.unshift(entry);
          else pending.push(entry);
          pump();
        });
      },
      // Moves a queued non-priority task to the front of the normal tasks
      // (behind priority ones). Returns true if it was still queued.
      promote(key) {
        const index = pending.findIndex((entry) => entry.key === key && key !== undefined);
        if (index < 0) return false;
        const [entry] = pending.splice(index, 1);
        if (entry.priority) {
          pending.splice(index, 0, entry);
          return true;
        }
        let insertAt = 0;
        while (insertAt < pending.length && pending[insertAt].priority) insertAt += 1;
        pending.splice(insertAt, 0, entry);
        return true;
      },
      get pendingCount() {
        return pending.length;
      },
      clear() {
        const error = new Error("Image work cancelled");
        error.name = "AbortError";
        for (const entry of pending.splice(0)) entry.reject(error);
      }
    };
  }

  globalScope.ImageMetaShared = {
    createBoundedCache,
    createExpiringSet,
    createTaskQueue,
    getFileName,
    formatExifDate,
    formatHttpDate,
    formatImageCount,
    formatLocalDateTime,
    formatNumber,
    toPositiveInt,
    toListMetadata,
    formatValue,
    normalizeExifColorSpace,
    normalizeExifCompression,
    createKeyValueSection
  };
})(globalThis);

