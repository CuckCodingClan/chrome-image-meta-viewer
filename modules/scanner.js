(function initImageMetaScanner(global) {
  const LAZY_SRC_ATTRS = [
    "data-src",
    "data-lazy-src",
    "data-original",
    "data-original-src",
    "data-image",
    "data-url",
    "data-iurl",
    "data-ou",
    "data-full-src",
    "data-fullsize",
    "data-hires",
    "data-zoom-image"
  ];
  const SRCSET_ATTRS = ["srcset", "data-srcset", "data-lazy-srcset", "data-original-set"];
  const BG_ATTRS = ["data-bg", "data-background", "data-background-image", "data-lazy-bg"];
  const QUERY_IMAGE_KEYS = ["imgurl", "mediaurl", "image_url", "image", "img"];
  const IMAGE_EXT_RE = /\.(avif|bmp|gif|heic|heif|ico|jpe?g|jfif|jxl|pjpeg|pjp|png|svg|tiff?|webp)(?:$|[?#])/i;
  const EXTENSION_ORIGIN = (() => {
    try {
      if (global.chrome?.runtime?.id && global.chrome?.runtime?.getURL) {
        return new URL(global.chrome.runtime.getURL("")).origin;
      }
    } catch {
      // Ignore extension API access issues and fall back to no filtering.
    }
    return "";
  })();

  function safeAbsoluteUrl(urlText, baseHref) {
    try {
      return new URL(urlText, baseHref).href;
    } catch {
      return urlText;
    }
  }

  function normalizeImageVariantPath(pathname) {
    const path = String(pathname || "");
    return path
      .replace(/([_-])(\d{2,5})x(\d{2,5})(?=\.[a-z0-9]+$)/gi, "")
      .replace(/([_-])(w|h)(\d{2,5})(?=\.[a-z0-9]+$)/gi, "")
      .replace(/([_-])(small|medium|large|thumb|thumbnail|mobile|tablet|desktop)(?=\.[a-z0-9]+$)/gi, "");
  }

  function getNormalizedImageGroupKey(urlText, baseHref) {
    try {
      const parsed = new URL(urlText, baseHref);
      parsed.hash = "";
      parsed.pathname = normalizeImageVariantPath(parsed.pathname);
      const keepParams = new URLSearchParams();
      for (const [key, value] of parsed.searchParams.entries()) {
        const lowerKey = String(key || "").toLowerCase();
        if (/^(w|width|h|height|mw|mh|maxwidth|maxheight|size|dpr|quality|q|fm|format|fit|crop|auto)$/i.test(lowerKey)) {
          continue;
        }
        keepParams.append(key, value);
      }
      const query = keepParams.toString();
      return `${parsed.origin}${parsed.pathname}${query ? `?${query}` : ""}`;
    } catch {
      return safeAbsoluteUrl(urlText, baseHref);
    }
  }

  function getImageCandidateScore(src, width, height, sourceKind, baseHref) {
    let score = Math.max(0, Math.round(Number(width) || 0)) * Math.max(0, Math.round(Number(height) || 0));
    try {
      const parsed = new URL(src, baseHref);
      const widthHints = ["w", "width", "mw", "maxwidth", "size"];
      const heightHints = ["h", "height", "mh", "maxheight"];
      let hintedWidth = 0;
      let hintedHeight = 0;
      for (const key of widthHints) {
        const raw = Number(parsed.searchParams.get(key) || 0);
        if (Number.isFinite(raw) && raw > hintedWidth) hintedWidth = raw;
      }
      for (const key of heightHints) {
        const raw = Number(parsed.searchParams.get(key) || 0);
        if (Number.isFinite(raw) && raw > hintedHeight) hintedHeight = raw;
      }
      const pathMatch = /(?:[_-])(\d{2,5})x(\d{2,5})(?=\.[a-z0-9]+$)/i.exec(parsed.pathname || "");
      if (pathMatch) {
        hintedWidth = Math.max(hintedWidth, Number(pathMatch[1]) || 0);
        hintedHeight = Math.max(hintedHeight, Number(pathMatch[2]) || 0);
      }
      if (hintedWidth > 0 && hintedHeight > 0) {
        score = Math.max(score, hintedWidth * hintedHeight);
      } else if (hintedWidth > 0) {
        score = Math.max(score, hintedWidth * hintedWidth);
      }
      if (/\b(original|full|master|hires|2x|3x)\b/i.test(parsed.pathname) || /\b(original|full|master|hires|2x|3x)\b/i.test(parsed.search)) {
        score += 5000000;
      }
    } catch {
      // Ignore URL parsing failures and fall back to scan dimensions.
    }

    if (sourceKind === "img") score += 4000;
    else if (sourceKind === "noscript") score += 3000;
    else if (sourceKind === "poster") score += 2000;
    else if (sourceKind === "svg") score += 1500;
    else if (sourceKind === "css" || sourceKind === "css-lazy") score += 500;
    return score;
  }

  function choosePreferredImageCandidate(existing, next, baseHref) {
    const existingScore = getImageCandidateScore(existing.src, existing.width, existing.height, existing.sourceKind, baseHref);
    const nextScore = getImageCandidateScore(next.src, next.width, next.height, next.sourceKind, baseHref);
    if (nextScore > existingScore) {
      return {
        ...next,
        alt: next.alt || existing.alt || "",
        width: Math.max(existing.width || 0, next.width || 0),
        height: Math.max(existing.height || 0, next.height || 0)
      };
    }
    return {
      ...existing,
      alt: existing.alt || next.alt || "",
      width: Math.max(existing.width || 0, next.width || 0),
      height: Math.max(existing.height || 0, next.height || 0)
    };
  }

  function extractCssImageUrls(value) {
    if (!value || value === "none") return [];
    const urls = [];
    const re = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
    let match;
    while ((match = re.exec(value))) {
      const url = (match[2] || "").trim();
      if (url) urls.push(url);
    }
    return urls;
  }

  function getAttr(el, name) {
    const v = el.getAttribute(name);
    return typeof v === "string" ? v.trim() : "";
  }

  function isLikelyImageUrl(urlText) {
    const text = String(urlText || "").trim().toLowerCase();
    if (!text) return false;
    if (text.startsWith("data:image/")) return true;
    if (text.startsWith("blob:")) return true;
    if (IMAGE_EXT_RE.test(text)) return true;
    if (text.includes("format=jpg") || text.includes("format=jpeg") || text.includes("format=png")) return true;
    if (text.includes("fm=jpg") || text.includes("fm=jpeg") || text.includes("fm=png") || text.includes("fm=webp")) return true;
    return false;
  }

  function extractQueryImageUrls(urlText, href) {
    const out = [];
    if (!urlText) return out;
    try {
      const parsed = new URL(urlText, href);
      for (const key of QUERY_IMAGE_KEYS) {
        const value = parsed.searchParams.get(key);
        if (!value) continue;
        const absolute = safeAbsoluteUrl(value, href);
        if (isLikelyImageUrl(absolute)) out.push(absolute);
      }
    } catch {
      // Ignore invalid URLs.
    }
    return out;
  }

  function pickBestSrcsetCandidate(srcset) {
    if (!srcset) return "";
    let bestUrl = "";
    let bestScore = -1;
    const parts = String(srcset).split(",");
    for (const part of parts) {
      const token = part.trim();
      if (!token) continue;
      const pieces = token.split(/\s+/);
      const candidateUrl = pieces[0] || "";
      const descriptor = (pieces[1] || "").toLowerCase();
      if (!candidateUrl) continue;
      let score = 1;
      if (descriptor.endsWith("w")) {
        const w = Number.parseInt(descriptor.slice(0, -1), 10);
        if (Number.isFinite(w) && w > 0) score = w;
      } else if (descriptor.endsWith("x")) {
        const x = Number.parseFloat(descriptor.slice(0, -1));
        if (Number.isFinite(x) && x > 0) score = x * 1000;
      }
      if (score > bestScore) {
        bestScore = score;
        bestUrl = candidateUrl;
      }
    }
    return bestUrl;
  }

  function collectImgCandidates(imgEl) {
    const out = [];
    const add = (v) => {
      const s = String(v || "").trim();
      if (s) out.push(s);
    };

    add(imgEl.currentSrc);
    add(imgEl.src);

    for (const name of LAZY_SRC_ATTRS) {
      add(getAttr(imgEl, name));
    }

    for (const name of SRCSET_ATTRS) {
      add(pickBestSrcsetCandidate(getAttr(imgEl, name)));
    }

    const parent = imgEl.parentElement;
    if (parent && String(parent.tagName || "").toLowerCase() === "picture") {
      const sources = parent.querySelectorAll("source");
      for (const sourceEl of sources) {
        for (const name of SRCSET_ATTRS) {
          add(pickBestSrcsetCandidate(getAttr(sourceEl, name)));
        }
        add(getAttr(sourceEl, "src"));
      }
    }

    return out;
  }

  function collectNoscriptImageUrls(root, href) {
    if (!root || !root.querySelectorAll || !global.DOMParser) return [];
    const out = [];
    const seen = new Set();
    const add = (url) => {
      const v = String(url || "").trim();
      if (!v) return;
      const abs = safeAbsoluteUrl(v, href);
      if (!abs || seen.has(abs)) return;
      seen.add(abs);
      out.push(abs);
    };

    const nodes = root.querySelectorAll("noscript");
    for (const node of nodes) {
      const html = node.textContent || "";
      if (!html || !html.includes("<")) continue;
      try {
        const parsed = new DOMParser().parseFromString(html, "text/html");
        const imgs = parsed.querySelectorAll("img");
        for (const img of imgs) {
          for (const candidate of collectImgCandidates(img)) add(candidate);
        }
        const svgs = parsed.querySelectorAll("image");
        for (const svgImage of svgs) {
          add(svgImage.getAttribute("href") || svgImage.getAttribute("xlink:href"));
        }
      } catch {
        // Ignore malformed noscript HTML.
      }
    }
    return out;
  }

  function collectImages(doc, baseHref) {
    const targetDoc = doc || document;
    const href = baseHref || targetDoc.location?.href || global.location?.href || "";
    const isImageDocument = String(targetDoc.contentType || "").toLowerCase().startsWith("image/");
    const results = [];
    const seen = new Set();
    const groupedIndex = new Map();

    const addImage = (src, alt = "", width = 0, height = 0, sourceKind = "img") => {
      if (!src) return;
      const absoluteSrc = safeAbsoluteUrl(src, href);
      if (!absoluteSrc) return;
      if (EXTENSION_ORIGIN && absoluteSrc.startsWith(`${EXTENSION_ORIGIN}/`)) return;
      if (
        absoluteSrc.startsWith("javascript:") ||
        absoluteSrc.startsWith("mailto:") ||
        absoluteSrc.startsWith("tel:") ||
        absoluteSrc === "about:blank"
      ) {
        return;
      }
      if (
        absoluteSrc === href &&
        !isImageDocument &&
        sourceKind !== "img" &&
        sourceKind !== "svg" &&
        sourceKind !== "poster" &&
        sourceKind !== "noscript"
      ) {
        return;
      }
      const requiresImageLikeUrl = sourceKind === "css" || sourceKind === "css-lazy" || sourceKind === "link-query";
      if (requiresImageLikeUrl && !isLikelyImageUrl(absoluteSrc)) return;
      if (seen.has(absoluteSrc)) return;
      seen.add(absoluteSrc);

      const candidate = {
        src: absoluteSrc,
        alt,
        width: Math.max(0, Math.round(Number(width) || 0)),
        height: Math.max(0, Math.round(Number(height) || 0)),
        sourceKind
      };
      const groupKey = getNormalizedImageGroupKey(absoluteSrc, href);
      const existingIndex = groupedIndex.get(groupKey);
      if (existingIndex != null) {
        results[existingIndex] = choosePreferredImageCandidate(results[existingIndex], candidate, href);
        return;
      }

      groupedIndex.set(groupKey, results.length);
      results.push(candidate);
    };

    const walkRoot = (root) => {
      if (!root || !root.querySelectorAll) return;
      const elements = root.querySelectorAll("*");
      for (const el of elements) {
        const tag = String(el.tagName || "").toLowerCase();
        if (tag === "img") {
          const candidates = collectImgCandidates(el);
          for (const candidate of candidates) {
            addImage(
              candidate,
              el.alt || "",
              el.naturalWidth || el.clientWidth,
              el.naturalHeight || el.clientHeight,
              "img"
            );
          }
        }

        if (el.namespaceURI === "http://www.w3.org/2000/svg" && tag === "image") {
          const hrefAttr = el.getAttribute("href") || el.getAttribute("xlink:href");
          addImage(hrefAttr, "", el.clientWidth, el.clientHeight, "svg");
        }

        if (tag === "video") {
          addImage(el.getAttribute("poster"), "", el.videoWidth || el.clientWidth, el.videoHeight || el.clientHeight, "poster");
        }

        if (tag === "a") {
          const hrefAttr = getAttr(el, "href");
          for (const queryUrl of extractQueryImageUrls(hrefAttr, href)) {
            addImage(queryUrl, "", el.clientWidth, el.clientHeight, "link-query");
          }
        }

        for (const attr of BG_ATTRS) {
          for (const url of extractCssImageUrls(el.getAttribute(attr))) {
            addImage(url, "", el.clientWidth, el.clientHeight, "css-lazy");
          }
          const raw = String(el.getAttribute(attr) || "").trim();
          if (raw && !raw.includes("url(")) {
            addImage(raw, "", el.clientWidth, el.clientHeight, "css-lazy");
          }
        }

        const view = el.ownerDocument?.defaultView || global;
        const computed = view.getComputedStyle ? view.getComputedStyle(el) : null;
        if (computed) {
          for (const url of extractCssImageUrls(computed.backgroundImage)) {
            addImage(url, "", el.clientWidth, el.clientHeight, "css");
          }
        }

        if (el.shadowRoot) {
          walkRoot(el.shadowRoot);
        }

        if (tag === "iframe") {
          try {
            const childDoc = el.contentDocument;
            if (childDoc?.documentElement) {
              walkRoot(childDoc.documentElement);
            }
          } catch {
            // Cross-origin iframes are not accessible from content scripts.
          }
        }
      }
    };

    if (targetDoc.documentElement) {
      walkRoot(targetDoc.documentElement);
      for (const url of collectNoscriptImageUrls(targetDoc.documentElement, href)) {
        addImage(url, "", 0, 0, "noscript");
      }
    }
    if (isImageDocument) {
      addImage(href, "", targetDoc.documentElement?.clientWidth || 0, targetDoc.documentElement?.clientHeight || 0, "document");
    }
    return results;
  }

  global.ImageMetaScanner = {
    safeAbsoluteUrl,
    collectImages
  };
})(globalThis);

