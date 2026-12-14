(function attachImageMetaExportProgress(globalScope) {
  // ZIP export progress and outcome for the overlay. Pure text formatting plus a
  // small controller that works on button references handed to it (no DOM lookups).
  // Contract with service_worker.js DOWNLOAD_IMAGES_ZIP:
  //   progress message { type: "IMV_EXPORT_PROGRESS", done, total }
  //   response { started, failed, total, timedOut?, failureReasons?: string[], error?, code? }
  //   code "EXPORT_BUSY" when another export is running.

  const ELLIPSIS = "\u2026";

  function count(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  function formatProgress(done, total) {
    const t = count(total);
    const d = Math.min(count(done), t || Infinity);
    return `Exporting ${d}/${t}${ELLIPSIS}`;
  }

  // Short label for one SW failure string; unknown texts keep their own wording.
  const REASON_RULES = [
    [/^Not an image\b/i, () => "not an image"],
    [/^Empty response body/i, () => "empty response"],
    [/^Timed out after/i, () => "timeout"],
    [/^Export time limit/i, () => "export time limit"],
    [/^Fetch failed with status (\d+)/i, (m) => `HTTP ${m[1]}`],
    [/blob: URLs/i, () => "blob: URL unsupported"],
    [/^Missing image URL/i, () => "missing URL"],
    [/^Unsupported image URL protocol/i, () => "unsupported URL"],
    [/fetch limit/i, () => "over 64 MiB"],
    [/ZIP export exceeds/i, () => "ZIP size limit"],
    [/Failed to fetch|NetworkError|network/i, () => "network error"]
  ];

  function shortReason(raw) {
    const text = String(raw ?? "").replace(/^(?:Type)?Error:\s*/, "").trim();
    if (!text) return "unknown error";
    for (const [re, label] of REASON_RULES) {
      const m = re.exec(text);
      if (m) return label(m);
    }
    const plain = text.replace(/[.\s]+$/, "");
    const short = plain.length > 60 ? `${plain.slice(0, 59)}${ELLIPSIS}` : plain;
    return short.charAt(0).toLowerCase() + short.slice(1);
  }

  // [{ label, count }] sorted by count (desc), ties in order of first appearance.
  function groupReasons(reasons) {
    const groups = new Map();
    (Array.isArray(reasons) ? reasons : []).forEach((raw, index) => {
      const label = shortReason(raw);
      const g = groups.get(label) || { label, count: 0, first: index };
      g.count += 1;
      groups.set(label, g);
    });
    return [...groups.values()]
      .sort((a, b) => b.count - a.count || a.first - b.first)
      .map(({ label, count: c }) => ({ label, count: c }));
  }

  function formatReasons(reasons) {
    return groupReasons(reasons).map((g) => (g.count > 1 ? `${g.count}\u00d7 ${g.label}` : g.label)).join(", ");
  }

  // "(2 failed: not an image, timeout)" or "(2 failed)" without reasons; "" when none failed.
  function failureSuffix(failed, reasons) {
    const n = count(failed);
    if (!n) return "";
    const text = formatReasons(reasons);
    return text ? ` (${n} failed: ${text})` : ` (${n} failed)`;
  }

  function isBusy(result) {
    return result?.code === "EXPORT_BUSY";
  }

  // Status line for a finished export request (response object or thrown error).
  function formatOutcome(result, requested) {
    if (result instanceof Error || typeof result === "string") {
      return `ZIP export failed: ${String(result?.message ?? result)}`;
    }
    if (isBusy(result)) return "Export already running.";
    const total = count(result?.total) || count(requested);
    const reasons = result?.failureReasons;
    if (result?.error) {
      return `ZIP export failed: ${result.error}${failureSuffix(result.failed, reasons)}`;
    }
    const started = count(result?.started);
    const noun = total === 1 ? "image" : "images";
    return `ZIP started: ${started}/${total} ${noun}${failureSuffix(result?.failed, reasons)}`;
  }

  // Button state while exporting. `track(button)` registers a Download button (newly
  // built overlays register theirs; a busy state is applied immediately). Each button
  // keeps its icon; only its trailing text label changes.
  function labelNodeOf(button) {
    const last = button.lastChild !== undefined ? button.lastChild
      : (button.children ? button.children[button.children.length - 1] : null);
    if (last && last.nodeType === 3) return last;
    return null;
  }

  function createController() {
    const buttons = new Map(); // button -> { label, disabled }
    let active = false;
    let text = "";

    const setLabel = (button, value) => {
      const node = labelNodeOf(button);
      if (node) node.textContent = value;
      else if (!button.firstChild) button.textContent = value;
    };
    const applyBusy = (button) => {
      button.disabled = true;
      button.setAttribute?.("aria-busy", "true");
      setLabel(button, text);
    };
    const restore = (button, saved) => {
      button.disabled = saved.disabled;
      button.removeAttribute?.("aria-busy");
      setLabel(button, saved.label);
    };
    // Buttons are tracked before they are attached, so only forget a button that was
    // seen in the page and has since been removed (a closed or rebuilt overlay).
    const prune = () => {
      for (const [button, saved] of buttons) {
        if (button.isConnected === true) saved.seen = true;
        else if (button.isConnected === false && saved.seen) buttons.delete(button);
      }
    };

    return {
      get active() { return active; },
      get text() { return text; },
      track(button) {
        if (!button || buttons.has(button)) return;
        prune(); // drop buttons of closed overlays
        const node = labelNodeOf(button);
        buttons.set(button, { label: node ? node.textContent : (button.firstChild ? "" : button.textContent), disabled: Boolean(button.disabled) });
        if (active) applyBusy(button);
      },
      begin(total) {
        prune();
        active = true;
        text = formatProgress(0, total);
        for (const button of buttons.keys()) applyBusy(button);
      },
      // Returns the label shown, or null when no export is running.
      progress(done, total) {
        if (!active) return null;
        prune();
        text = formatProgress(done, total);
        for (const button of buttons.keys()) setLabel(button, text);
        return text;
      },
      end() {
        active = false;
        text = "";
        prune();
        for (const [button, saved] of buttons) restore(button, saved);
      }
    };
  }

  globalScope.ImageMetaExportProgress = {
    formatProgress,
    shortReason,
    groupReasons,
    formatReasons,
    failureSuffix,
    formatOutcome,
    isBusy,
    createController
  };
})(globalThis);
