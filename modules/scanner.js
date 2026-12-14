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
    "data-zoom-image",
    "data-flickity-lazyload",
    "data-lazy",
    "data-background-src"
  ];
  const SRCSET_ATTRS = ["srcset", "data-srcset", "data-lazy-srcset", "data-original-set"];
  const BG_ATTRS = ["data-bg", "data-background", "data-background-image", "data-lazy-bg"];
  const QUERY_IMAGE_KEYS = ["imgurl", "mediaurl", "image_url", "image", "img"];
  const IMAGE_EXT_RE = /\.(avif|bmp|gif|heic|heif|ico|jpe?g|jfif|jxl|pjpeg|pjp|png|svg|tiff?|webp)(?:$|[?#])/i;
  const EXTENSION_ORIGIN = (() => {
    try {
      if (global.chrome?.runtime?.id && global.chrome?.runtime?.getURL) {
        return global.chrome.runtime.getURL("").replace(/\/$/, "");
      }
    } catch {
      // Ignore extension API access issues and fall back to no filtering.
    }
    return "";
  })();

  const OVERLAY_ROOT_ID = "imv-overlay-root";
  // Shadow host of the overlay (modules/overlay-host.js); its open shadow root
  // holds only the extension's own previews and thumbnails.
  const OVERLAY_HOST_ID = "imv-overlay-host";

  function isInsideSubtree(container, el) {
    try {
      return Boolean(container && el && typeof container.contains === "function" && container.contains(el));
    } catch {
      return false;
    }
  }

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
      if (!/^https?:$/.test(parsed.protocol)) return parsed.href;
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
    const isThumbnail = (src) => {
      try {
        return /[_-](thumb|thumbnail)(?=\.[a-z0-9]+$)/i.test(new URL(src, baseHref).pathname);
      } catch { return false; }
    };
    const existingThumbnail = isThumbnail(existing.src);
    const nextThumbnail = isThumbnail(next.src);
    // A loaded thumbnail's natural dimensions must not beat a lazy full-size
    // candidate whose dimensions are not known yet (e.g. Flickity carousels).
    if ((existingThumbnail && !nextThumbnail) ||
        (existingThumbnail === nextThumbnail && nextScore > existingScore)) {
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

  // Parses a srcset into [{url, score}] (score = w descriptor, or x*1000, or 1).
  function parseSrcset(srcset) {
    const out = [];
    if (!srcset) return out;
    // URLs may contain commas (notably data URLs and CDN transforms).
    // A candidate URL ends at whitespace; trailing commas delimit bare URLs.
    const parts = [];
    const input = String(srcset);
    let position = 0;
    while (position < input.length) {
      while (position < input.length && /[\s,]/.test(input[position])) position++;
      const start = position;
      while (position < input.length && !/\s/.test(input[position])) position++;
      const url = input.slice(start, position);
      if (!url) break;
      if (url.endsWith(",")) {
        parts.push(url.replace(/,+$/, ""));
        continue;
      }
      const descriptorStart = position;
      while (position < input.length && input[position] !== ",") position++;
      parts.push(url + input.slice(descriptorStart, position));
      if (position < input.length) position++;
    }
    for (const part of parts) {
      const token = part.trim();
      if (!token) continue;
      const pieces = token.split(/\s+/);
      const candidateUrl = (pieces[0] || "").replace(/,+$/, "");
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
      out.push({ url: candidateUrl, score });
    }
    return out;
  }

  function pickBestSrcsetCandidate(srcset) {
    let bestUrl = "";
    let bestScore = -1;
    for (const { url, score } of parseSrcset(srcset)) {
      if (score > bestScore) {
        bestScore = score;
        bestUrl = url;
      }
    }
    return bestUrl;
  }

  // Every srcset candidate of an <img> and its <picture><source> siblings.
  function collectSrcsetCandidates(imgEl) {
    const out = [];
    for (const name of SRCSET_ATTRS) out.push(...parseSrcset(getAttr(imgEl, name)));
    const parent = imgEl.parentElement;
    if (parent && String(parent.tagName || "").toLowerCase() === "picture" && parent.querySelectorAll) {
      for (const sourceEl of parent.querySelectorAll("source")) {
        for (const name of SRCSET_ATTRS) out.push(...parseSrcset(getAttr(sourceEl, name)));
      }
    }
    return out;
  }

  // A small rendition for the list thumbnail: the smallest srcset candidate when
  // there are several, else the rendered currentSrc. The analysed image (row
  // identity) stays the largest candidate.
  function pickThumbnailCandidate(imgEl) {
    const candidates = collectSrcsetCandidates(imgEl);
    if (candidates.length > 1) {
      let smallest = candidates[0];
      for (const candidate of candidates) if (candidate.score < smallest.score) smallest = candidate;
      return smallest.url;
    }
    return String(imgEl.currentSrc || "").trim();
  }

  function collectImgCandidates(imgEl) {
    const out = new Set();
    const add = (v) => {
      const s = String(v || "").trim();
      if (s) out.add(s);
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
        const parsed = new global.DOMParser().parseFromString(html, "text/html");
        const imgs = parsed.querySelectorAll("img");
        for (const img of imgs) {
          // Detached parsed documents have about:blank as their base URL.
          add(getAttr(img, "src"));
          for (const candidate of collectImgCandidates(img)) {
            if (!candidate.startsWith("about:")) add(candidate);
          }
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
    const href = baseHref || targetDoc.baseURI || targetDoc.location?.href || global.location?.href || "";
    const isImageDocument = String(targetDoc.contentType || "").toLowerCase().startsWith("image/");
    const results = [];
    const groupedIndex = new Map();
    const visitedRoots = new WeakSet();

    const addImage = (src, alt = "", width = 0, height = 0, sourceKind = "img", sourceBase = href, thumbHints = null) => {
      if (!src) return;
      let absoluteSrc;
      try {
        const parsed = new URL(src, sourceBase);
        if (!/^(https?:|blob:|data:|file:|ftp:)$/.test(parsed.protocol)) return;
        if (parsed.protocol === "data:" && !/^data:image\//i.test(parsed.href)) return;
        absoluteSrc = parsed.href;
      } catch {
        return;
      }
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
      const requiresImageLikeUrl = sourceKind === "link-query";
      if (requiresImageLikeUrl && !isLikelyImageUrl(absoluteSrc)) return;


      const candidate = {
        src: absoluteSrc,
        alt,
        width: Math.max(0, Math.round(Number(width) || 0)),
        height: Math.max(0, Math.round(Number(height) || 0)),
        sourceKind
      };
      const groupKey = getNormalizedImageGroupKey(absoluteSrc, href);
      // Thumbnail hint: a smaller rendition of the same resource (same variant
      // group), never a different image such as a lazy-load placeholder.
      if (thumbHints) {
        for (const hint of thumbHints) {
          if (!hint) continue;
          const hintAbs = safeAbsoluteUrl(hint, sourceBase);
          if (hintAbs === absoluteSrc || !/^(https?:|blob:|data:image\/)/i.test(hintAbs)) continue;
          if (getNormalizedImageGroupKey(hintAbs, href) !== groupKey) continue;
          candidate.thumbSrc = hintAbs;
          break;
        }
      }
      const existingIndex = groupedIndex.get(groupKey);
      if (existingIndex != null) {
        const existing = results[existingIndex];
        const merged = choosePreferredImageCandidate(existing, candidate, href);
        const thumbSrc = existing.thumbSrc || candidate.thumbSrc || "";
        if (thumbSrc && thumbSrc !== merged.src) merged.thumbSrc = thumbSrc;
        else delete merged.thumbSrc;
        results[existingIndex] = merged;
        return;
      }

      groupedIndex.set(groupKey, results.length);
      results.push(candidate);
    };

    const walkRoot = (root, rootBase = href) => {
      if (!root || !root.querySelectorAll || visitedRoots.has(root)) return;
      visitedRoots.add(root);
      const addImageInRoot = (src, alt = "", width = 0, height = 0, kind = "img", thumbHints = null) =>
        addImage(src, alt, width, height, kind, rootBase, thumbHints);
      const elements = root.querySelectorAll("*");
      // The extension's own overlay (previews, fullscreen copies, thumbnails) is
      // never page content. Ancestors precede descendants in document order, so
      // remember the overlay root and skip everything it contains.
      let skippedSubtree = null;
      for (const el of elements) {
        if (skippedSubtree) {
          if (isInsideSubtree(skippedSubtree, el)) continue;
          skippedSubtree = null;
        }
        if (el.id === OVERLAY_ROOT_ID || el.id === OVERLAY_HOST_ID) {
          skippedSubtree = el;
          continue;
        }
        const tag = String(el.tagName || "").toLowerCase();
        if (tag === "img") {
          const candidates = collectImgCandidates(el);
          const thumbHints = [pickThumbnailCandidate(el), el.currentSrc];
          for (const candidate of candidates) {
            addImageInRoot(
              candidate,
              el.alt || "",
              el.naturalWidth || el.clientWidth,
              el.naturalHeight || el.clientHeight,
              "img",
              thumbHints
            );
          }
        }

        if (el.namespaceURI === "http://www.w3.org/2000/svg" && tag === "image") {
          const hrefAttr = el.getAttribute("href") || el.getAttribute("xlink:href");
          addImageInRoot(hrefAttr, "", el.clientWidth, el.clientHeight, "svg");
        }

        if (tag === "video") {
          addImageInRoot(el.getAttribute("poster"), "", el.videoWidth || el.clientWidth, el.videoHeight || el.clientHeight, "poster");
        }

        if (tag === "a") {
          const hrefAttr = getAttr(el, "href");
          for (const queryUrl of extractQueryImageUrls(hrefAttr, rootBase)) {
            addImageInRoot(queryUrl, "", el.clientWidth, el.clientHeight, "link-query");
          }
        }

        for (const attr of BG_ATTRS) {
          const raw = getAttr(el, attr);
          for (const url of extractCssImageUrls(raw)) {
            addImageInRoot(url, "", el.clientWidth, el.clientHeight, "css-lazy");
          }
          if (raw && !/url\(/i.test(raw)) {
            addImageInRoot(raw, "", el.clientWidth, el.clientHeight, "css-lazy");
          }
        }

        const view = el.ownerDocument?.defaultView || global;
        let computed = null;
        try {
          computed = view.getComputedStyle ? view.getComputedStyle(el) : null;
        } catch {
          // A detached or inaccessible element must not abort the scan.
        }
        if (computed) {
          for (const url of extractCssImageUrls(computed.backgroundImage)) {
            addImageInRoot(url, "", el.clientWidth, el.clientHeight, "css");
          }
        }

        if (el.shadowRoot) {
          walkRoot(el.shadowRoot, rootBase);
        }

        if (tag === "iframe") {
          try {
            const childDoc = el.contentDocument;
            if (childDoc?.documentElement) {
              walkRoot(childDoc.documentElement, childDoc.baseURI || childDoc.location?.href || rootBase);
            }
          } catch {
            // Cross-origin iframes are not accessible from content scripts.
          }
        }
      }
      for (const url of collectNoscriptImageUrls(root, rootBase)) {
        addImageInRoot(url, "", 0, 0, "noscript");
      }
    };

    if (targetDoc.documentElement) {
      walkRoot(targetDoc.documentElement);
    }
    if (isImageDocument) {
      addImage(href, "", targetDoc.documentElement?.clientWidth || 0, targetDoc.documentElement?.clientHeight || 0, "document");
    }
    return results;
  }

  global.ImageMetaScanner = {
    safeAbsoluteUrl,
    getNormalizedImageGroupKey,
    parseSrcset,
    collectImages
  };
})(globalThis);
