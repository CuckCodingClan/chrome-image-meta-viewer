(function attachImageMetaPrefs(globalScope) {
  const PREFS_KEY = "imvPrefs";
  const SORT_KEYS = ["fileName", "fileSize", "longEdge", "aspectRatio", "brightness", "saturation", "hue", "date", "copyright"];
  // "default" = the sort key's natural direction (names A-Z, sizes largest first, ...).
  const SORT_DIRECTIONS = ["default", "asc", "desc"];
  const SEARCH_MODES = ["metadata", "filename", "path"];
  const FILTER_TYPES = ["jpeg", "png", "svg", "webp", "gif", "avif", "heif", "jxl", "bmp", "tiff", "ico"];
  const SCOPE_TYPES = ["histogram", "waveform", "vectorscope"];
  const PREVIEW_MODES = ["normal", "falseColor", "peaking", "alpha", "clipping"];
  const LIST_WIDTH_MIN = 220;
  const LIST_WIDTH_MAX = 640;
  const SEARCH_QUERY_MAX_LENGTH = 500;

  const DEFAULTS = Object.freeze({
    listSortKey: "fileName",
    listSortDirection: "default",
    listSearchMode: "metadata",
    listSearchQuery: "",
    listTypeFilters: Object.freeze(FILTER_TYPES.slice()),
    showImageVariants: false,
    scopeType: "histogram",
    previewMode: "normal",
    listWidth: 340
  });

  function pick(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback;
  }

  function clampListWidth(value) {
    const num = Number(value);
    if (value === null || value === "" || !Number.isFinite(num)) return DEFAULTS.listWidth;
    return Math.round(Math.max(LIST_WIDTH_MIN, Math.min(LIST_WIDTH_MAX, num)));
  }

  function normalizeTypeFilters(value) {
    if (!Array.isArray(value)) return DEFAULTS.listTypeFilters.slice();
    const wanted = new Set(value);
    const result = FILTER_TYPES.filter((type) => wanted.has(type));
    return result.length ? result : DEFAULTS.listTypeFilters.slice();
  }

  // Returns a complete, validated prefs object; anything unknown falls back to defaults.
  function normalize(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    return {
      listSortKey: pick(src.listSortKey, SORT_KEYS, DEFAULTS.listSortKey),
      listSortDirection: pick(src.listSortDirection, SORT_DIRECTIONS, DEFAULTS.listSortDirection),
      listSearchMode: pick(src.listSearchMode, SEARCH_MODES, DEFAULTS.listSearchMode),
      listSearchQuery: typeof src.listSearchQuery === "string"
        ? src.listSearchQuery.trim().slice(0, SEARCH_QUERY_MAX_LENGTH)
        : DEFAULTS.listSearchQuery,
      listTypeFilters: normalizeTypeFilters(src.listTypeFilters),
      showImageVariants: typeof src.showImageVariants === "boolean" ? src.showImageVariants : DEFAULTS.showImageVariants,
      scopeType: pick(src.scopeType, SCOPE_TYPES, DEFAULTS.scopeType),
      previewMode: pick(src.previewMode, PREVIEW_MODES, DEFAULTS.previewMode),
      listWidth: clampListWidth(src.listWidth)
    };
  }

  // The page only shows filter buttons for types it contains, so the live filter set
  // loses types the page lacks. Keep the user's choice for those types:
  // - plain click (exclusive) -> exactly the active types;
  // - every available type active -> all types;
  // - toggle -> active types here, previous choice for types not on this page.
  function nextTypeFilters(prevSaved, active, available, exclusive = false) {
    const availableSet = new Set(available || []);
    const activeSet = new Set(active || []);
    const activeAvailable = FILTER_TYPES.filter((type) => availableSet.has(type) && activeSet.has(type));
    const allAvailableActive = FILTER_TYPES.every((type) => !availableSet.has(type) || activeSet.has(type));
    if (exclusive) return normalizeTypeFilters(activeAvailable);
    if (allAvailableActive) return FILTER_TYPES.slice();
    const prevSet = new Set(normalizeTypeFilters(prevSaved));
    return normalizeTypeFilters(FILTER_TYPES.filter((type) => (
      availableSet.has(type) ? activeSet.has(type) : prevSet.has(type)
    )));
  }

  // storage: chrome.storage.local-like object with promise-returning get(key)/set(items).
  async function load(storage) {
    if (!storage || typeof storage.get !== "function") return normalize(null);
    try {
      const result = await storage.get(PREFS_KEY);
      return normalize(result ? result[PREFS_KEY] : null);
    } catch {
      return normalize(null);
    }
  }

  async function save(storage, prefs) {
    if (!storage || typeof storage.set !== "function") return false;
    try {
      await storage.set({ [PREFS_KEY]: normalize(prefs) });
      return true;
    } catch {
      return false;
    }
  }

  function createDebouncedSaver(storage, options = {}) {
    const delay = Number.isFinite(options.delay) ? options.delay : 300;
    const setTimer = options.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = options.clearTimer || ((id) => clearTimeout(id));
    let timerId = null;
    let pending = null;
    let lastSavedJson = "";

    function flush() {
      if (timerId !== null) clearTimer(timerId);
      timerId = null;
      if (!pending) return Promise.resolve(false);
      const next = normalize(typeof pending === "function" ? pending() : pending);
      pending = null;
      const json = JSON.stringify(next);
      if (json === lastSavedJson) return Promise.resolve(false);
      lastSavedJson = json;
      return save(storage, next);
    }

    return {
      // prefs may be an object or a function that returns one; a function is read when the timer fires.
      schedule(prefs) {
        pending = prefs;
        if (timerId !== null) clearTimer(timerId);
        timerId = setTimer(flush, delay);
      },
      // Mark prefs as already persisted (e.g. just loaded) so identical saves are skipped.
      markSaved(prefs) {
        lastSavedJson = JSON.stringify(normalize(prefs));
      },
      flush,
      cancel() {
        if (timerId !== null) clearTimer(timerId);
        timerId = null;
        pending = null;
      }
    };
  }

  // Field names whose value differs between two raw prefs snapshots (compared
  // as given, not normalized: null means "not chosen by the user").
  function changedFields(before, after) {
    const a = before && typeof before === "object" ? before : {};
    const b = after && typeof after === "object" ? after : {};
    return Object.keys(DEFAULTS).filter((key) => JSON.stringify(a[key] ?? null) !== JSON.stringify(b[key] ?? null));
  }

  // Prefs that arrive after the overlay opened: stored values win, except for
  // fields the user already changed in the meantime.
  function mergeLatePrefs(loaded, current, touchedFields) {
    const merged = { ...normalize(loaded) };
    for (const key of touchedFields || []) {
      if (current && current[key] != null) merged[key] = current[key];
    }
    return normalize(merged);
  }

  globalScope.ImageMetaPrefs = {
    PREFS_KEY,
    DEFAULTS,
    SORT_KEYS,
    SORT_DIRECTIONS,
    SEARCH_MODES,
    FILTER_TYPES,
    SCOPE_TYPES,
    PREVIEW_MODES,
    LIST_WIDTH_MIN,
    LIST_WIDTH_MAX,
    clampListWidth,
    normalize,
    nextTypeFilters,
    changedFields,
    mergeLatePrefs,
    load,
    save,
    createDebouncedSaver
  };
})(globalThis);
