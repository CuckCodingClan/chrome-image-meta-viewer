(function initImageMetaPreviewModes(global) {
  let selectedPreviewMode = "normal";
  let selectedPeakingColor = "yellow";

  const readbackCanvases = new WeakMap();

  const PREVIEW_MODES = ["normal", "falseColor", "peaking", "alpha"];
  const PREVIEW_PEAKING_COLORS = {
    yellow: { label: "Yellow", rgb: [255, 220, 20] },
    red: { label: "Red", rgb: [255, 72, 52] },
    green: { label: "Green", rgb: [90, 255, 80] },
    cyan: { label: "Cyan", rgb: [48, 220, 255] },
    magenta: { label: "Magenta", rgb: [232, 84, 255] },
    white: { label: "White", rgb: [255, 255, 255] }
  };

  function getFalseColorRgb(luma) {
    const t = Math.max(0, Math.min(1, Number(luma) || 0));
    const gray = t * 255;
    const stops = [
      { at: 0.0, color: [224, 72, 228] },
      { at: 0.08, color: [150, 48, 236] },
      { at: 0.14, color: [78, 20, 230] },
      { at: 0.22, color: [56, 56, 56] },
      { at: 0.33, color: [88, 88, 88] },
      { at: 0.36, color: [124, 255, 42] },
      { at: 0.4, color: [102, 102, 102] },
      { at: 0.5, color: [140, 140, 140] },
      { at: 0.53, color: [232, 182, 196] },
      { at: 0.58, color: [160, 160, 160] },
      { at: 0.78, color: [198, 198, 198] },
      { at: 0.88, color: [255, 244, 42] },
      { at: 0.94, color: [242, 72, 42] },
      { at: 1.0, color: [255, 255, 255] }
    ];

    const blend = (a, b, mix) => [
      Math.round(a[0] + (b[0] - a[0]) * mix),
      Math.round(a[1] + (b[1] - a[1]) * mix),
      Math.round(a[2] + (b[2] - a[2]) * mix)
    ];

    for (let i = 0; i < stops.length - 1; i += 1) {
      const left = stops[i];
      const right = stops[i + 1];
      if (t > right.at) continue;
      const span = Math.max(0.0001, right.at - left.at);
      const mix = Math.max(0, Math.min(1, (t - left.at) / span));
      const [r, g, b] = blend(left.color, right.color, mix);
      return { r, g, b };
    }

    const fallback = Math.round(gray);
    return { r: fallback, g: fallback, b: fallback };
  }

  function getModeLabel(mode) {
    if (mode === "falseColor") return "False Color";
    if (mode === "peaking") return "Focus Peaking";
    if (mode === "alpha") return "Alpha";
    return "Normal";
  }

  function getPeakingOverlayColor(strength) {
    const base = PREVIEW_PEAKING_COLORS[selectedPeakingColor] || PREVIEW_PEAKING_COLORS.yellow;
    const mix = Math.max(0, Math.min(1, 0.15 + (Number(strength) || 0) * 0.45));
    const [r, g, b] = base.rgb;
    return {
      r: Math.round(r + (255 - r) * mix),
      g: Math.round(g + (255 - g) * mix),
      b: Math.round(b + (255 - b) * mix)
    };
  }

  function renderToCanvas(sourceImg, canvasEl) {
    const mode = selectedPreviewMode;
    if (!sourceImg || !canvasEl || !sourceImg.naturalWidth || !sourceImg.naturalHeight) return false;

    const maxEdge = 2400;
    const scale = Math.min(1, maxEdge / Math.max(sourceImg.naturalWidth, sourceImg.naturalHeight));
    const w = Math.max(1, Math.round(sourceImg.naturalWidth * scale));
    const h = Math.max(1, Math.round(sourceImg.naturalHeight * scale));
    canvasEl.width = w;
    canvasEl.height = h;

    const ctx = canvasEl.getContext("2d", { willReadFrequently: false });
    if (!ctx) return false;
    ctx.clearRect(0, 0, w, h);
    if (mode === "normal") {
      ctx.drawImage(sourceImg, 0, 0, w, h);
      return true;
    }
    // Keep the visible canvas GPU-friendly. Pixel filters use a separate,
    // reusable readback surface so normal previews never force CPU rendering.
    let readback = readbackCanvases.get(canvasEl);
    if (!readback) {
      readback = document.createElement("canvas");
      readbackCanvases.set(canvasEl, readback);
    }
    readback.width = w;
    readback.height = h;
    const readCtx = readback.getContext("2d", { willReadFrequently: true });
    if (!readCtx) return false;
    readCtx.drawImage(sourceImg, 0, 0, w, h);
    const img = readCtx.getImageData(0, 0, w, h);
    const data = img.data;
    if (mode === "falseColor") {
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3] / 255;
        const lum = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
        const mapped = getFalseColorRgb(lum);
        data[i] = mapped.r;
        data[i + 1] = mapped.g;
        data[i + 2] = mapped.b;
        data[i + 3] = Math.round(a * 255);
      }
      ctx.putImageData(img, 0, 0);
      return true;
    }

    if (mode === "alpha") {
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3];
        data[i] = alpha;
        data[i + 1] = alpha;
        data[i + 2] = alpha;
        data[i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      return true;
    }

    if (mode === "peaking") {
      const luma = new Float32Array(w * h);
      for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
        luma[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      }
      for (let y = 1; y < h - 1; y += 1) {
        for (let x = 1; x < w - 1; x += 1) {
          const p = y * w + x;
          const idx = p * 4;
          const gx = Math.abs(luma[p + 1] - luma[p - 1]);
          const gy = Math.abs(luma[p + w] - luma[p - w]);
          const grad = gx + gy;
          if (grad < 48) continue;
          const strength = Math.max(0, Math.min(1, (grad - 48) / 120));
          const overlay = getPeakingOverlayColor(strength);
          const mix = 0.5 + 0.35 * strength;
          data[idx] = Math.round(data[idx] * (1 - mix) + overlay.r * mix);
          data[idx + 1] = Math.round(data[idx + 1] * (1 - mix) + overlay.g * mix);
          data[idx + 2] = Math.round(data[idx + 2] * (1 - mix) + overlay.b * mix);
          data[idx + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      return true;
    }

    return true;
  }

  function createIconButton(doc, runtime, title, label, iconName) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.textContent = label;
    if (runtime?.getURL) {
      const icon = doc.createElement("img");
      icon.className = "imv-btn-glyph";
      icon.src = runtime.getURL(`icons/${iconName}`);
      icon.alt = "";
      icon.addEventListener("error", () => {
        icon.remove();
      });
      btn.textContent = "";
      btn.appendChild(icon);
    }
    return btn;
  }

  function createControls(doc, runtime, onChange) {
    const controls = doc.createElement("div");
    controls.className = "imv-preview-modes";
    for (const mode of PREVIEW_MODES) {
      const group = doc.createElement("div");
      group.className = "imv-preview-mode-group";

      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = `imv-preview-mode-btn${selectedPreviewMode === mode ? " is-active" : ""}`;
      btn.textContent = getModeLabel(mode);
      btn.addEventListener("click", () => {
        selectedPreviewMode = mode;
        onChange?.(mode);
        for (const other of controls.querySelectorAll(".imv-preview-mode-btn")) {
          other.classList.toggle("is-active", other === btn);
        }
      });
      group.appendChild(btn);

      if (mode === "peaking") {
        const settingsBtn = createIconButton(doc, runtime, "Focus peaking color", "Cog", "cog.svg");
        settingsBtn.className = "imv-preview-mode-cog";

        const panel = doc.createElement("div");
        panel.className = "imv-preview-mode-panel";
        for (const [value, option] of Object.entries(PREVIEW_PEAKING_COLORS)) {
          const colorBtn = doc.createElement("button");
          colorBtn.type = "button";
          colorBtn.className = `imv-preview-color-chip${selectedPeakingColor === value ? " is-active" : ""}`;
          colorBtn.title = option.label;
          colorBtn.setAttribute("aria-label", option.label);
          colorBtn.style.setProperty("--imv-chip-color", `rgb(${option.rgb[0]}, ${option.rgb[1]}, ${option.rgb[2]})`);
          colorBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            selectedPeakingColor = value;
            onChange?.(selectedPreviewMode);
            for (const other of panel.querySelectorAll(".imv-preview-color-chip")) {
              other.classList.toggle("is-active", other === colorBtn);
            }
            panel.classList.remove("is-open");
          });
          panel.appendChild(colorBtn);
        }

        settingsBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          panel.classList.toggle("is-open");
        });
        group.appendChild(settingsBtn);
        group.appendChild(panel);
      }

      controls.appendChild(group);
    }
    return controls;
  }

  global.ImageMetaPreviewModes = {
    createControls,
    getMode: () => selectedPreviewMode,
    setMode: (mode) => {
      if (PREVIEW_MODES.includes(mode)) selectedPreviewMode = mode;
    },
    getModeLabel: () => getModeLabel(selectedPreviewMode),
    isAlphaMode: () => selectedPreviewMode === "alpha",
    renderToCanvas
  };
})(globalThis);