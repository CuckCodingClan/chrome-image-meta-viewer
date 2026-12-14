// Isolated host for the overlay (R10): an open shadow root on a plain <div>
// child of <html>, so page CSS cannot reach the overlay, and a modal <dialog>
// inside it, so the overlay sits in the browser top layer above page modals,
// fullscreen elements and any html filter/transform.
//
// Styles: content.css and css/scopes.css are fetched once from the extension
// (they are web-accessible for this) and adopted as constructable sheets. They
// are no longer injected into every page by the manifest.
(function attachOverlayHost(global) {
  const HOST_ID = "imv-overlay-host";
  const STYLE_FILES = ["content.css", "css/scopes.css"];

  // Host and top-layer resets. `all` does not cover direction/unicode-bidi, so
  // they are set explicitly (RTL pages must not mirror the overlay). Important
  // declarations in the shadow tree beat the page's, even `* {...!important}`.
  const BASE_CSS = `
:host {
  all: initial !important;
  display: block !important;
  position: fixed !important;
  inset: 0 !important;
  z-index: 2147483647 !important;
  direction: ltr !important;
  unicode-bidi: isolate !important;
  overflow: visible !important;
  zoom: var(--imv-host-zoom, 1) !important;
}
:host([data-imv-pending]) { visibility: hidden !important; }
.imv-top-layer {
  all: unset;
  display: block;
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  box-sizing: border-box;
  overflow: hidden;
  overscroll-behavior: contain;
  outline: none;
}
.imv-top-layer::backdrop { background: transparent; }
`;

  let loadedStyles = null; // { texts: string[], sheets: CSSStyleSheet[] | null }
  let loadingStyles = null;
  let baseSheet = null;

  function canConstructSheets() {
    try {
      return typeof global.CSSStyleSheet === "function" && typeof new global.CSSStyleSheet().replaceSync === "function";
    } catch {
      return false;
    }
  }

  function makeSheet(text) {
    const sheet = new global.CSSStyleSheet();
    sheet.replaceSync(text);
    return sheet;
  }

  // Fetches the overlay CSS once per page; later opens reuse the parsed sheets.
  // A failed load is not cached, so the next open retries.
  function loadOverlayStyles(runtime, fetchFn) {
    if (loadedStyles) return Promise.resolve(loadedStyles);
    if (loadingStyles) return loadingStyles;
    if (typeof fetchFn !== "function" || typeof runtime?.getURL !== "function") {
      return Promise.reject(new Error("Overlay styles cannot be fetched here"));
    }
    loadingStyles = Promise.all(STYLE_FILES.map(async (file) => {
      const res = await fetchFn(runtime.getURL(file));
      if (!res || res.ok === false) throw new Error(`Could not load ${file}`);
      return res.text();
    }))
      .then((texts) => {
        loadedStyles = { texts, sheets: canConstructSheets() ? texts.map(makeSheet) : null };
        return loadedStyles;
      })
      .finally(() => { loadingStyles = null; });
    return loadingStyles;
  }

  function getLoadedStyles() {
    return loadedStyles;
  }

  function applyStyles(doc, shadow, styles) {
    const texts = [BASE_CSS, ...(styles?.texts || [])];
    if (canConstructSheets() && "adoptedStyleSheets" in shadow) {
      if (!baseSheet) baseSheet = makeSheet(BASE_CSS);
      const sheets = styles ? (styles.sheets || styles.texts.map(makeSheet)) : [];
      shadow.adoptedStyleSheets = [baseSheet, ...sheets];
      return;
    }
    // No constructable sheets: plain <style> elements inside the shadow root.
    for (const old of Array.from(shadow.querySelectorAll?.("style[data-imv-style]") || [])) old.remove();
    const anchor = shadow.firstChild || null;
    for (const text of texts) {
      const style = doc.createElement("style");
      style.setAttribute("data-imv-style", "");
      style.textContent = text;
      if (anchor && shadow.insertBefore) shadow.insertBefore(style, anchor);
      else shadow.appendChild(style);
    }
  }

  function readPageZoom(doc) {
    try {
      const view = doc.defaultView || global;
      const zoom = parseFloat(view.getComputedStyle?.(doc.documentElement)?.zoom);
      return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    } catch {
      return 1;
    }
  }

  // Builds the host, its open shadow root and the top-layer <dialog>. If the
  // styles are not loaded yet the host stays invisible until they arrive (or
  // fail), so the overlay never paints unstyled.
  function createOverlayHost(doc, runtime, fetchFn) {
    const host = doc.createElement("div");
    host.id = HOST_ID;
    host.setAttribute("dir", "ltr");
    // Undo a page-level html { zoom } so the overlay keeps its normal size.
    const pageZoom = readPageZoom(doc);
    if (pageZoom !== 1) host.style.setProperty("--imv-host-zoom", String(1 / pageZoom));
    const shadow = typeof host.attachShadow === "function" ? host.attachShadow({ mode: "open" }) : host;
    const layer = doc.createElement("dialog");
    layer.className = "imv-top-layer";
    layer.setAttribute("aria-label", "Image Metadata Viewer");
    shadow.appendChild(layer);
    lockWheel(layer);
    const styles = loadedStyles;
    applyStyles(doc, shadow, styles);
    if (!styles) {
      host.setAttribute("data-imv-pending", "");
      const reveal = () => host.removeAttribute("data-imv-pending");
      loadOverlayStyles(runtime, fetchFn)
        .then((loaded) => { applyStyles(doc, shadow, loaded); reveal(); })
        .catch(reveal);
    }
    return { host, shadow, layer };
  }

  // Scroll lock without touching page styles: a wheel over the overlay that no
  // overlay scroller can take is cancelled, so it never chains to the page.
  function canScroll(el, dx, dy) {
    const view = el.ownerDocument?.defaultView || global;
    let style;
    try { style = view.getComputedStyle(el); } catch { return false; }
    if (dy) {
      const oy = style.overflowY;
      if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 1) {
        if (dy < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1) return true;
      }
    }
    if (dx) {
      const ox = style.overflowX;
      if ((ox === "auto" || ox === "scroll") && el.scrollWidth > el.clientWidth + 1) {
        if (dx < 0 ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
      }
    }
    return false;
  }

  function lockWheel(layer) {
    layer.addEventListener("wheel", (event) => {
      if (event.defaultPrevented || event.ctrlKey) return;
      const path = typeof event.composedPath === "function" ? event.composedPath() : [];
      for (const node of path) {
        if (node === layer) break;
        if (node?.nodeType === 1 && canScroll(node, event.deltaX, event.deltaY)) return;
      }
      event.preventDefault();
    }, { passive: false });
  }

  // Top layer: a modal dialog paints above page modals and fullscreen elements
  // and is unaffected by html transform/filter/inert. A manual popover is only
  // the fallback: a page modal dialog makes it inert. Returns the mode used.
  function showInTopLayer(host, layer) {
    try {
      if (typeof layer.showModal === "function" && host.isConnected) {
        layer.showModal();
        return "modal";
      }
    } catch { /* fall through */ }
    try {
      if (typeof host.showPopover === "function") {
        host.setAttribute("popover", "manual");
        host.showPopover();
        return "popover";
      }
    } catch { /* fall through */ }
    layer.setAttribute("open", "");
    return "fixed";
  }

  function leaveTopLayer(host, layer) {
    try { if (layer?.open && typeof layer.close === "function") layer.close(); } catch { /* ignore */ }
    try { if (host?.matches?.(":popover-open")) host.hidePopover(); } catch { /* ignore */ }
  }

  global.ImageMetaOverlayHost = {
    HOST_ID,
    STYLE_FILES,
    BASE_CSS,
    loadOverlayStyles,
    getLoadedStyles,
    createOverlayHost,
    showInTopLayer,
    leaveTopLayer
  };
})(globalThis);
