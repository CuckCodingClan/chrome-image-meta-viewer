(function attachImageMetaShortcuts(globalScope) {
  // Single source of truth for overlay keyboard shortcuts. The key handler in
  // content.js resolves events through resolveShortcut() and the help overlay
  // is rendered from getHelpRows(), so the two cannot drift apart.
  //
  // Key spec syntax: "Shift+" requires Shift, "Mod+" requires Ctrl or Cmd.
  // Letters match case-insensitively, Shift is taken from the event flag.
  // Symbol keys ("?", "/") ignore Shift because it is layout dependent.
  // Entries with `display` but no `keys` are help-only (pointer gestures).
  const SHORTCUTS = [
    { action: "escape", keys: ["Escape"], description: "Close help, clear/leave search, close fullscreen, close overlay" },
    { action: "nextImage", keys: ["ArrowDown", "j"], description: "Next image" },
    { action: "prevImage", keys: ["ArrowUp", "k"], description: "Previous image" },
    { action: "firstImage", keys: ["Home"], description: "First image" },
    { action: "lastImage", keys: ["End"], description: "Last image" },
    { action: "pageDown", keys: ["PageDown"], description: "Jump 10 images forward" },
    { action: "pageUp", keys: ["PageUp"], description: "Jump 10 images back" },
    { action: "wheelImage", keys: [], display: ["Mouse wheel"], description: "Next/previous image over the details" },
    { action: "scopeHistogram", keys: ["1"], description: "Histogram scope" },
    { action: "scopeWaveform", keys: ["2"], description: "Waveform scope" },
    { action: "scopeVectorscope", keys: ["3"], description: "Vectorscope" },
    { action: "nextScope", keys: ["Tab"], description: "Next scope" },
    { action: "prevScope", keys: ["Shift+Tab"], description: "Previous scope" },
    { action: "fullscreenImage", keys: ["f"], description: "Toggle fullscreen preview" },
    { action: "fullscreenScope", keys: ["Shift+F"], description: "Toggle fullscreen scope" },
    { action: "nextPreviewMode", keys: ["p"], description: "Next preview mode" },
    { action: "prevPreviewMode", keys: ["Shift+P"], description: "Previous preview mode" },
    { action: "focusSearch", keys: ["/", "Mod+F"], description: "Search the image list" },
    { action: "toggleVariants", keys: ["v"], description: "Show/hide smaller variants" },
    { action: "cycleSort", keys: ["s"], description: "Next sort key" },
    { action: "reverseSort", keys: ["Shift+S"], description: "Reverse sort direction" },
    { action: "openImage", keys: ["o"], description: "Open image in a new tab" },
    { action: "copyUrl", keys: ["c"], description: "Copy image URL" },
    { action: "downloadVisible", keys: ["d"], description: "Download visible images as ZIP" },
    { action: "rescan", keys: ["r"], description: "Rescan page" },
    { action: "toggleHelp", keys: ["?"], description: "Show/hide this help" }
  ];

  const SHIFT_AGNOSTIC_KEYS = new Set(["?", "/"]);
  // Only moving through the list may auto-repeat while a key is held; every
  // other action (download, open, copy, rescan, fullscreen, ...) runs once per press.
  const REPEATABLE_ACTIONS = new Set(["nextImage", "prevImage", "pageDown", "pageUp", "firstImage", "lastImage"]);

  function isRepeatableAction(action) {
    return REPEATABLE_ACTIONS.has(action);
  }

  function parseKeySpec(spec) {
    const parts = String(spec).split("+");
    // A literal "+" key would split into empty parts; not used in the table.
    const key = parts.pop();
    const mods = new Set(parts.map((p) => p.toLowerCase()));
    return { key, shift: mods.has("shift"), mod: mods.has("mod") };
  }

  function normalizeKey(key) {
    const text = String(key || "");
    return text.length === 1 ? text.toLowerCase() : text;
  }

  function matchesSpec(spec, event) {
    const parsed = parseKeySpec(spec);
    if (normalizeKey(parsed.key) !== normalizeKey(event.key)) return false;
    const mod = Boolean(event.ctrlKey || event.metaKey);
    if (mod !== parsed.mod) return false;
    if (event.altKey) return false;
    if (SHIFT_AGNOSTIC_KEYS.has(parsed.key)) return true;
    return Boolean(event.shiftKey) === parsed.shift;
  }

  // event-like: { key, shiftKey, ctrlKey, metaKey, altKey, typing } -> action name or null.
  function resolveShortcut(event) {
    if (!event || !event.key) return null;
    // Escape always reaches the handler (with any modifiers), even while typing.
    if (event.key === "Escape") return "escape";
    if (event.typing) return null;
    for (const entry of SHORTCUTS) {
      for (const spec of entry.keys) {
        if (matchesSpec(spec, event)) return entry.action;
      }
    }
    return null;
  }

  function formatKeySpec(spec, isMac) {
    const parsed = parseKeySpec(spec);
    const names = { ArrowDown: "\u2193", ArrowUp: "\u2191", PageDown: "Page Down", PageUp: "Page Up", Escape: "Esc" };
    const keyText = names[parsed.key] || (parsed.key.length === 1 ? parsed.key.toUpperCase() : parsed.key);
    const prefix = [];
    if (parsed.mod) prefix.push(isMac ? "Cmd" : "Ctrl");
    if (parsed.shift) prefix.push("Shift");
    // Show plain letters lower-case so "f" and "Shift+F" are distinguishable at a glance.
    const shown = parsed.key.length === 1 && !parsed.shift && !parsed.mod ? parsed.key : keyText;
    return [...prefix, shown].join("+");
  }

  function getHelpRows(isMac = false) {
    return SHORTCUTS.map((entry) => ({
      action: entry.action,
      keys: entry.display ? entry.display.slice() : entry.keys.map((spec) => formatKeySpec(spec, isMac)),
      description: entry.description
    }));
  }

  globalScope.ImageMetaShortcuts = {
    SHORTCUTS,
    REPEATABLE_ACTIONS,
    isRepeatableAction,
    resolveShortcut,
    getHelpRows,
    formatKeySpec
  };
})(globalThis);
