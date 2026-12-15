(function initImageMetaScopes(global) {
  let selectedScopeType = "histogram";
  let scopeTraceBrightness = 1.35;
  let scopeGuideBrightness = 1;
  let waveformShadowLift = 10;
  let lastHistogramNorm = null;
  let lastWaveformFrame = null;
  let lastVectorscopeFrame = null;
  const histogramAnimFrames = new WeakMap();
  const scopeBlendAnimFrames = new WeakMap();
  const SCOPE_TRANSITION_MS = 400;
  const HQ_RERENDER_DELAY_MS = SCOPE_TRANSITION_MS;
  const SAMPLE_PROFILES = {
    fast: { targetW: 1200, maxSamplePixels: 1200 * 800 },
    hq: { targetW: 2800, maxSamplePixels: 2800 * 1800 },
    fullscreen: { targetW: 4200, maxSamplePixels: 4200 * 2600 }
  };
  const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const DEFAULT_SCOPE_BG = "#1b1e22";
  // Histogram plot inset in CSS px (scaled in fullscreen).
  const HISTOGRAM_INSET_X = 6;
  const HISTOGRAM_INSET_TOP = 12;

  // Clipping: a channel value <= CLIP_SHADOW_MAX counts as crushed, >=
  // CLIP_HIGHLIGHT_MIN as blown. The corner indicator lights above
  // CLIP_INDICATOR_MIN_PERCENT of the pixels.
  const CLIP_SHADOW_MAX = 1;
  const CLIP_HIGHLIGHT_MIN = 254;
  const CLIP_INDICATOR_MIN_PERCENT = 0.1;
  const CLIP_CHANNEL_RGB = { r: [255, 72, 72], g: [96, 255, 140], b: [96, 168, 255] };

  // Percent of pixels clipped per channel (r, g, b) and luma (w), from the
  // raw 256-bin counts the histogram already builds.
  function computeClippingStats(bins, total) {
    const count = Number(total) > 0 ? Number(total) : 0;
    const side = (from, to) => {
      const out = {};
      for (const channel of ["r", "g", "b", "w"]) {
        const source = bins?.[channel] || [];
        let sum = 0;
        for (let i = from; i <= to; i += 1) sum += Number(source[i]) || 0;
        out[channel] = count ? (sum / count) * 100 : 0;
      }
      return out;
    };
    return { shadows: side(0, CLIP_SHADOW_MAX), highlights: side(CLIP_HIGHLIGHT_MIN, 255) };
  }

  function formatClipPercent(value) {
    if (value > 0 && value < 0.05) return "<0.1%";
    return `${value.toFixed(1)}%`;
  }

  // Indicator state for one side: lit above the threshold, coloured by the
  // clipped channels mixed additively (all three, or luma alone, = white).
  function describeClipSide(kind, side) {
    const label = kind === "shadows" ? "Shadows" : "Highlights";
    const title = `${label} clipped: ${formatClipPercent(side.w)} ` +
      `(R ${formatClipPercent(side.r)}, G ${formatClipPercent(side.g)}, B ${formatClipPercent(side.b)})`;
    const over = ["r", "g", "b"].filter((channel) => side[channel] > CLIP_INDICATOR_MIN_PERCENT);
    const lit = over.length > 0 || side.w > CLIP_INDICATOR_MIN_PERCENT;
    let color = "";
    if (lit) {
      if (over.length === 0 || over.length === 3) {
        color = "rgb(255, 255, 255)";
      } else {
        const mixed = [0, 0, 0];
        for (const channel of over) {
          CLIP_CHANNEL_RGB[channel].forEach((v, i) => { mixed[i] = Math.min(255, mixed[i] + v); });
        }
        color = `rgb(${mixed[0]}, ${mixed[1]}, ${mixed[2]})`;
      }
    }
    return { lit, color, title };
  }

  // Indicator elements per scope canvas (bound by createScopeCard).
  const clipIndicatorEls = new WeakMap();
  function bindClipIndicators(canvasEl, els) {
    if (canvasEl && els) clipIndicatorEls.set(canvasEl, els);
  }
  // stats === null hides the indicators (other scope, no pixels).
  function applyClipIndicators(canvasEl, stats) {
    const els = clipIndicatorEls.get(canvasEl);
    if (!els) return;
    for (const kind of ["shadows", "highlights"]) {
      const el = els[kind];
      if (!el) continue;
      if (!stats) {
        el.hidden = true;
        el.classList?.remove?.("is-lit");
        continue;
      }
      const state = describeClipSide(kind, stats[kind]);
      el.hidden = false;
      el.title = state.title;
      el.setAttribute?.("aria-label", state.title);
      el.classList?.toggle?.("is-lit", state.lit);
      el.style?.setProperty?.("--imv-clip-color", state.color || "");
    }
  }

  // Theme variables live on #imv-overlay-root (not the page's :root), inside the
  // overlay host's shadow root. Read them
  // once per overlay root: getComputedStyle forces a style flush, and the theme
  // does not change while the overlay is open.
  const themeColorCache = new WeakMap();
  function getOverlayRoot(canvasEl) {
    const fromCanvas = canvasEl?.closest?.("#imv-overlay-root");
    if (fromCanvas) return fromCanvas;
    if (typeof document === "undefined") return null;
    const shadow = document.getElementById?.("imv-overlay-host")?.shadowRoot || null;
    return shadow?.getElementById?.("imv-overlay-root") || document.getElementById?.("imv-overlay-root") || null;
  }
  function getThemeColor(varName, fallback, canvasEl) {
    const root = getOverlayRoot(canvasEl);
    if (!root || typeof window === "undefined" || !window.getComputedStyle) return fallback;
    let colors = themeColorCache.get(root);
    if (!colors) { colors = new Map(); themeColorCache.set(root, colors); }
    if (colors.has(varName)) return colors.get(varName);
    const value = window.getComputedStyle(root).getPropertyValue(varName);
    const resolved = String(value || "").trim() || fallback;
    colors.set(varName, resolved);
    return resolved;
  }

  function getScopeBackgroundColor(canvasEl) {
    return getThemeColor("--imv-color-surface-soft", DEFAULT_SCOPE_BG, canvasEl);
  }

  function getFullscreenRenderScale(canvasEl, fallback = 1) {
    if (!canvasEl || canvasEl?.dataset?.imvFullscreen !== "1") return 1;
    const raw = Number(canvasEl.dataset.imvFullscreenScale || "");
    if (!Number.isFinite(raw) || raw <= 1) return fallback;
    return raw;
  }

  function cancelScopeBlendAnimation(canvasEl) {
    const prev = scopeBlendAnimFrames.get(canvasEl);
    if (prev) {
      cancelAnimationFrame(prev.rafId);
      scopeBlendAnimFrames.delete(canvasEl);
    }
  }

  // Snapshot before resizing: assigning canvas dimensions clears its visible bitmap.
  function copyScopeFrame(source) {
    if (!source || !source.width || !source.height) return null;
    const frame = document.createElement("canvas");
    frame.width = source.width;
    frame.height = source.height;
    const frameCtx = frame.getContext("2d");
    if (!frameCtx) return null;
    frameCtx.drawImage(source, 0, 0);
    return frame;
  }

  const openSettingsControllers = new Set();
  const scopeFrameCache = new Map();
  let scopeFrameCacheBytes = 0;
  const SCOPE_FRAME_CACHE_BYTES = 32 * 1024 * 1024;
  function scopeFrameKey(canvas, kind, ...settings) {
    const source = canvas.dataset.imvSourceKey;
    if (!source || source.length > 8192 || canvas.dataset.imvNoCache === "1") return "";
    return JSON.stringify([source, kind, ...settings]);
  }
  function getScopeFrame(key) {
    if (!key) return null;
    const entry = scopeFrameCache.get(key);
    if (!entry) return null;
    scopeFrameCache.delete(key);
    if (entry.expires <= Date.now()) { scopeFrameCacheBytes -= entry.bytes; return null; }
    scopeFrameCache.set(key, entry);
    return entry;
  }
  function storeScopeFrame(key, frame, backend) {
    if (!key || !frame) return;
    const bytes = frame.width * frame.height * 4;
    if (bytes > SCOPE_FRAME_CACHE_BYTES) return;
    const previous = scopeFrameCache.get(key);
    if (previous) { scopeFrameCache.delete(key); scopeFrameCacheBytes -= previous.bytes; }
    scopeFrameCache.set(key, { frame, backend, bytes, expires: Date.now() + 60000 });
    scopeFrameCacheBytes += bytes;
    while (scopeFrameCache.size > 32 || scopeFrameCacheBytes > SCOPE_FRAME_CACHE_BYTES) {
      const oldest = scopeFrameCache.keys().next().value;
      scopeFrameCacheBytes -= scopeFrameCache.get(oldest).bytes;
      scopeFrameCache.delete(oldest);
    }
  }

  function animateScopeImageBlend(canvasEl, ctx, fromFrame, toFrame, durationMs = SCOPE_TRANSITION_MS) {
    if (!fromFrame || !toFrame) return;
    cancelScopeBlendAnimation(canvasEl);
    const width = toFrame.width;
    const height = toFrame.height;
    const start = performance.now();
    const state = { rafId: null };
    scopeBlendAnimFrames.set(canvasEl, state);
    const tick = (now) => {
      if (scopeBlendAnimFrames.get(canvasEl) !== state) return;
      if (!canvasEl.isConnected || canvasEl.width !== width || canvasEl.height !== height) {
        cancelScopeBlendAnimation(canvasEl);
        return;
      }
      const t = Math.min(1, Math.max(0, (now - start) / durationMs));
      // Both frames have an opaque scope background. Let Canvas2D composite them
      // instead of interpolating every RGBA byte on the JS thread on every RAF.
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(t === 1 ? toFrame : fromFrame, 0, 0, width, height);
      if (t > 0 && t < 1) {
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = easeInOutCubic(t);
        ctx.drawImage(toFrame, 0, 0, width, height);
      }
      ctx.restore();
      if (t < 1) {
        state.rafId = requestAnimationFrame(tick);
      } else {
        scopeBlendAnimFrames.delete(canvasEl);
      }
    };

    // Restore the visible source immediately, scaled if layout changed.
    tick(start);
  }

  function prepareSampleCanvas(imageEl, quality) {
    const profile = SAMPLE_PROFILES[quality] || SAMPLE_PROFILES.hq;
    const targetW = profile.targetW;
    const maxSamplePixels = profile.maxSamplePixels;
    const wScale = imageEl.naturalWidth > 0 ? Math.min(1, targetW / imageEl.naturalWidth) : 1;
    const pScale =
      imageEl.naturalWidth > 0 && imageEl.naturalHeight > 0
        ? Math.min(1, Math.sqrt(maxSamplePixels / (imageEl.naturalWidth * imageEl.naturalHeight)))
        : 1;
    const scale = Math.min(wScale, pScale);
    const sampleW = Math.max(1, Math.round(imageEl.naturalWidth * scale));
    const sampleH = Math.max(1, Math.round(imageEl.naturalHeight * scale));

    const sampleCanvas = document.createElement("canvas");
    sampleCanvas.width = sampleW;
    sampleCanvas.height = sampleH;
    const sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
    return { sampleCtx, sampleW, sampleH };
  }

  function sampleReadError(error) {
    const reason = error?.name === "SecurityError" ? "cross-origin image" : "image could not be read";
    return { error: `Scopes unavailable (${reason}).`, reason };
  }

  // Full readback: only the histogram needs every pixel.
  function sampleImagePixels(imageEl, quality = "hq") {
    const { sampleCtx, sampleW, sampleH } = prepareSampleCanvas(imageEl, quality);
    if (!sampleCtx) return { error: "Scopes unavailable.", reason: "canvas unavailable" };
    try {
      sampleCtx.drawImage(imageEl, 0, 0, sampleW, sampleH);
      const data = sampleCtx.getImageData(0, 0, sampleW, sampleH).data;
      return { data, sampleW, sampleH, quality, rowSlots: null };
    } catch (error) {
      return sampleReadError(error);
    }
  }

  // Every row the waveform (floor(h/90) lattice plus its clamped nine-tap
  // halo) and the vectorscope (floor(h/80) lattice) read. No other row is ever
  // touched by either trace, CPU or GPU.
  function traceSampleRows(sampleH) {
    const rows = new Set();
    const waveStep = Math.max(1, Math.floor(sampleH / 90));
    const waveRows = Math.ceil(sampleH / waveStep);
    for (let gy = -2; gy < waveRows + 2; gy += 1) rows.add(Math.max(0, Math.min(sampleH - 1, gy * waveStep)));
    const vectorStep = Math.max(1, Math.floor(sampleH / 80));
    for (let y = 0; y < sampleH; y += vectorStep) rows.add(y);
    return [...rows].sort((a, b) => a - b);
  }

  // Trace readback: the same downscale as sampleImagePixels, but only the rows
  // above are copied (about 1 MB at HQ instead of ~20 MiB). rowSlots maps a
  // sample row to its row in the compact buffer (-1 = not read); null means
  // the buffer holds every row.
  function sampleImageRows(imageEl, quality = "hq") {
    const { sampleCtx, sampleW, sampleH } = prepareSampleCanvas(imageEl, quality);
    if (!sampleCtx) return { error: "Scopes unavailable.", reason: "canvas unavailable" };
    try {
      sampleCtx.drawImage(imageEl, 0, 0, sampleW, sampleH);
      const rows = traceSampleRows(sampleH);
      if (rows.length >= sampleH) {
        const data = sampleCtx.getImageData(0, 0, sampleW, sampleH).data;
        return { data, sampleW, sampleH, quality, rowSlots: null };
      }
      const rowBytes = sampleW * 4;
      const data = new Uint8ClampedArray(rows.length * rowBytes);
      const rowSlots = new Int32Array(sampleH).fill(-1);
      for (let i = 0; i < rows.length;) {
        let j = i;
        while (j + 1 < rows.length && rows[j + 1] === rows[j] + 1) j += 1;
        data.set(sampleCtx.getImageData(0, rows[i], sampleW, j - i + 1).data, i * rowBytes);
        for (let k = i; k <= j; k += 1) rowSlots[rows[k]] = k;
        i = j + 1;
      }
      return { data, sampleW, sampleH, quality, rowSlots };
    } catch (error) {
      return sampleReadError(error);
    }
  }

  function rgbToHsv(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;
    let h = 0;
    if (d > 0) {
      if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
      else if (max === gn) h = ((bn - rn) / d + 2) * 60;
      else h = ((rn - gn) / d + 4) * 60;
    }
    const s = max === 0 ? 0 : d / max;
    return { h, s, v: max };
  }

  function hsvToRgb(h, s, v) {
    const hue = ((Number(h) || 0) % 360 + 360) % 360;
    const sat = Math.max(0, Math.min(1, Number(s) || 0));
    const val = Math.max(0, Math.min(1, Number(v) || 0));
    const c = val * sat;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = val - c;
    let r1 = 0;
    let g1 = 0;
    let b1 = 0;
    if (hue < 60) {
      r1 = c; g1 = x;
    } else if (hue < 120) {
      r1 = x; g1 = c;
    } else if (hue < 180) {
      g1 = c; b1 = x;
    } else if (hue < 240) {
      g1 = x; b1 = c;
    } else if (hue < 300) {
      r1 = x; b1 = c;
    } else {
      r1 = c; b1 = x;
    }
    return {
      r: Math.round((r1 + m) * 255),
      g: Math.round((g1 + m) * 255),
      b: Math.round((b1 + m) * 255)
    };
  }

  function drawHistogramSpline(ctx, width, height, points, style = {}) {
    if (!points || points.length < 2) return;
    const fillColor = style.fillColor || "rgba(127,184,255,0.22)";
    const strokeColor = style.strokeColor || "#7fb8ff";
    const lineWidth = Number.isFinite(style.lineWidth) ? style.lineWidth : 1.5;

    // Fill under spline.
    ctx.beginPath();
    ctx.moveTo(points[0].x, height);
    ctx.lineTo(points[0].x, points[0].y);
    for (let i = 0; i < points.length - 1; i += 1) {
      const p0 = points[i];
      const p1 = points[i + 1];
      const cx = (p0.x + p1.x) / 2;
      const cy = (p0.y + p1.y) / 2;
      ctx.quadraticCurveTo(p0.x, p0.y, cx, cy);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last.x, height);
    ctx.closePath();
    ctx.fillStyle = fillColor;
    ctx.fill();

    // Stroke spline on top.
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 0; i < points.length - 1; i += 1) {
      const p0 = points[i];
      const p1 = points[i + 1];
      const cx = (p0.x + p1.x) / 2;
      const cy = (p0.y + p1.y) / 2;
      ctx.quadraticCurveTo(p0.x, p0.y, cx, cy);
    }
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }

  function drawHistogramFromPixels(pixelData, canvasEl, noteEl, animate = false) {
    const binsR = new Array(256).fill(0);
    const binsG = new Array(256).fill(0);
    const binsB = new Array(256).fill(0);
    const binsW = new Array(256).fill(0);
    for (let i = 0; i < pixelData.length; i += 4) {
      const r = pixelData[i];
      const g = pixelData[i + 1];
      const b = pixelData[i + 2];
      const lum = Math.max(0, Math.min(255, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)));
      binsR[r] += 1;
      binsG[g] += 1;
      binsB[b] += 1;
      binsW[lum] += 1;
    }

    const clipStats = computeClippingStats({ r: binsR, g: binsG, b: binsB, w: binsW }, pixelData.length / 4);

    const fullscreenScale = getFullscreenRenderScale(canvasEl, 1.7);
    const width = Math.max(256, Math.round((canvasEl.clientWidth || 256) * fullscreenScale));
    const height = Math.max(90, Math.round((canvasEl.clientHeight || 90) * fullscreenScale));
    canvasEl.width = width;
    canvasEl.height = height;
    const ctx = canvasEl.getContext("2d", { willReadFrequently: false });
    if (!ctx) {
      if (noteEl) noteEl.textContent = "Histogram unavailable.";
      return;
    }
    const scopeBg = getScopeBackgroundColor(canvasEl);

    // Apply a lightweight Gaussian-like smoothing to reduce jagged spikes.
    const kernel = [1, 4, 6, 4, 1];
    const kernelSum = 16;
    const smoothChannel = (source) => {
      const out = new Array(256).fill(0);
      for (let i = 0; i < 256; i += 1) {
        let acc = 0;
        for (let k = -2; k <= 2; k += 1) {
          const src = Math.max(0, Math.min(255, i + k));
          acc += source[src] * kernel[k + 2];
        }
        out[i] = acc / kernelSum;
      }
      return out;
    };

    const smoothR = smoothChannel(binsR);
    const smoothG = smoothChannel(binsG);
    const smoothB = smoothChannel(binsB);
    const smoothW = smoothChannel(binsW);
    const maxBin = Math.max(
      ...smoothR,
      ...smoothG,
      ...smoothB,
      ...smoothW,
      1
    );
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = scopeBg;
    ctx.fillRect(0, 0, width, height);

    const normBins = {
      r: smoothR.map((v) => v / maxBin),
      g: smoothG.map((v) => v / maxBin),
      b: smoothB.map((v) => v / maxBin),
      w: smoothW.map((v) => v / maxBin)
    };
    // Inner inset: bins 0 and 255 sit beside the rounded border instead of
    // under it, and the tallest peak stays clear of the clipping triangles.
    const insetX = Math.round(HISTOGRAM_INSET_X * fullscreenScale);
    const insetTop = Math.round(HISTOGRAM_INSET_TOP * fullscreenScale);
    const plotW = Math.max(1, width - 1 - 2 * insetX);
    const plotH = Math.max(1, height - insetTop - 1);
    const buildPoints = (norm) => {
      const out = [];
      for (let i = 0; i <= plotW; i += 1) {
        const pos = (i / plotW) * 255;
        const left = Math.max(0, Math.min(255, Math.floor(pos)));
        const right = Math.min(255, left + 1);
        const t = pos - left;
        const value = (norm[left] || 0) * (1 - t) + (norm[right] || 0) * t;
        out.push({ x: insetX + i, y: height - value * plotH });
      }
      return out;
    };
    const points = {
      r: buildPoints(normBins.r),
      g: buildPoints(normBins.g),
      b: buildPoints(normBins.b),
      w: buildPoints(normBins.w)
    };

    const prevFrame = histogramAnimFrames.get(canvasEl);
    if (prevFrame) {
      cancelAnimationFrame(prevFrame.rafId);
      histogramAnimFrames.delete(canvasEl);
    }

    const drawFrame = (framePoints) => {
      ctx.fillStyle = scopeBg;
      ctx.fillRect(0, 0, width, height);
      drawHistogramSpline(ctx, width, height, framePoints.w, {
        fillColor: "rgba(0,0,0,0)",
        strokeColor: "rgba(255,255,255,0.15)",
        lineWidth: 0.9
      });
      drawHistogramSpline(ctx, width, height, framePoints.r, {
        fillColor: "rgba(255,0,0,0.34)",
        strokeColor: "rgba(255,74,74,1)",
        lineWidth: 1.45
      });
      drawHistogramSpline(ctx, width, height, framePoints.g, {
        fillColor: "rgba(0,255,84,0.32)",
        strokeColor: "rgba(108,255,156,1)",
        lineWidth: 1.45
      });
      drawHistogramSpline(ctx, width, height, framePoints.b, {
        fillColor: "rgba(0,140,255,0.34)",
        strokeColor: "rgba(114,188,255,1)",
        lineWidth: 1.45
      });
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      ctx.shadowColor = "rgba(255,255,255,0.85)";
      ctx.shadowBlur = 4;
      drawHistogramSpline(ctx, width, height, framePoints.w, {
        fillColor: "rgba(255, 255, 255, 0.4)",
        strokeColor: "rgba(255,255,255,1)",
        lineWidth: 1.45
      });
      ctx.restore();
    };

    const prevNorm = (() => {
      if (!lastHistogramNorm) return null;
      if (Array.isArray(lastHistogramNorm)) {
        return {
          r: lastHistogramNorm,
          g: lastHistogramNorm,
          b: lastHistogramNorm,
          w: lastHistogramNorm
        };
      }
      return {
        r: Array.isArray(lastHistogramNorm.r) ? lastHistogramNorm.r : [],
        g: Array.isArray(lastHistogramNorm.g) ? lastHistogramNorm.g : [],
        b: Array.isArray(lastHistogramNorm.b) ? lastHistogramNorm.b : [],
        w: Array.isArray(lastHistogramNorm.w) ? lastHistogramNorm.w : []
      };
    })();

    if (animate && prevNorm && points.r.length > 1) {
      const prevPoints = {
        r: buildPoints(prevNorm.r),
        g: buildPoints(prevNorm.g),
        b: buildPoints(prevNorm.b),
        w: buildPoints(prevNorm.w)
      };

      const durationMs = SCOPE_TRANSITION_MS;
      const start = performance.now();
      const state = { rafId: null };
      histogramAnimFrames.set(canvasEl, state);
      const tick = (now) => {
        if (histogramAnimFrames.get(canvasEl) !== state) return;
        if (!canvasEl.isConnected || canvasEl.width !== width || canvasEl.height !== height) {
          histogramAnimFrames.delete(canvasEl);
          return;
        }
        const t = Math.min(1, (now - start) / durationMs);
        const k = easeInOutCubic(t);
        const mixChannel = (next, prev) =>
          next.map((p, i) => ({
            x: p.x,
            y: prev[i].y + (p.y - prev[i].y) * k
          }));
        const mixed = {
          r: mixChannel(points.r, prevPoints.r),
          g: mixChannel(points.g, prevPoints.g),
          b: mixChannel(points.b, prevPoints.b),
          w: mixChannel(points.w, prevPoints.w)
        };
        lastHistogramNorm = {};
        for (const channel of ["r", "g", "b", "w"]) {
          lastHistogramNorm[channel] = normBins[channel].map((v, i) =>
            prevNorm[channel][i] + (v - prevNorm[channel][i]) * k);
        }
        drawFrame(mixed);
        if (t < 1) {
          state.rafId = requestAnimationFrame(tick);
        } else {
          histogramAnimFrames.delete(canvasEl);
          // Indicators follow the settled frame, never the morph in between.
          applyClipIndicators(canvasEl, clipStats);
        }
      };
      // Draw frame 0 immediately to avoid a blank/background frame during fast switching.
      tick(start);
    } else {
      drawFrame(points);
      lastHistogramNorm = normBins;
      applyClipIndicators(canvasEl, clipStats);
    }
  }

  function drawWaveformFromPixels(
    pixelData,
    sampleW,
    sampleH,
    canvasEl,
    noteEl,
    traceBrightness = 1,
    guideBrightness = 1,
    shadowLift = 32,
    animate = false,
    rowSlots = null
  ) {
    const rowBytes = sampleW * 4;
    const rowBase = rowSlots ? (y) => rowSlots[y] * rowBytes : (y) => y * rowBytes;
    const fullscreenBoost = getFullscreenRenderScale(canvasEl, 1.55);
    const renderScale = 1.5 * fullscreenBoost;
    const width = Math.max(256, Math.round((canvasEl.clientWidth || 256) * renderScale));
    const height = Math.max(90, Math.round((canvasEl.clientHeight || 90) * renderScale));
    const labelGutter = Math.max(24, Math.round(30 * renderScale));
    const plotLeft = labelGutter;
    const plotRight = Math.max(plotLeft + 1, width - 1);
    const plotWidth = Math.max(1, plotRight - plotLeft);
    const previousFrame = animate
      ? copyScopeFrame(canvasEl) || lastWaveformFrame
      : null;

    canvasEl.width = width;
    canvasEl.height = height;
    const ctx = canvasEl.getContext("2d", { willReadFrequently: false });
    if (!ctx) {
      if (noteEl) noteEl.textContent = "Waveform unavailable.";
      return;
    }
    const scopeBg = getScopeBackgroundColor(canvasEl);
    cancelScopeBlendAnimation(canvasEl);
    const cacheKey = scopeFrameKey(canvasEl, "waveform", sampleW, sampleH, width, height,
      traceBrightness, guideBrightness, scopeBg, renderScale);
    const cached = getScopeFrame(cacheKey);
    if (cached) {
      canvasEl.dataset.imvTraceBackend = cached.backend;
      ctx.drawImage(cached.frame, 0, 0);
      if (animate && previousFrame) animateScopeImageBlend(canvasEl, ctx, previousFrame, cached.frame);
      lastWaveformFrame = cached.frame;
      return;
    }
    ctx.fillStyle = scopeBg;
    ctx.fillRect(0, 0, width, height);
    const major = [100, 75, 50, 25, 0];
    const minorStep = 10;
    const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
    const drawGuides = () => {
      ctx.font = `${Math.max(9, Math.round(9 * renderScale))}px system-ui`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";

      for (let ire = 0; ire <= 100; ire += minorStep) {
        if (major.includes(ire)) continue;
        const y = Math.round(((100 - ire) / 100) * (height - 1));
        const minorAlpha = Math.min(0.45, Math.max(0.03, 0.14 * guideBrightness));
        ctx.strokeStyle = `rgba(154,166,178,${minorAlpha})`;
        ctx.lineWidth = Math.max(1, Math.round(1 * renderScale));
        ctx.beginPath();
        ctx.moveTo(plotLeft, y + 0.5);
        ctx.lineTo(width, y + 0.5);
        ctx.stroke();
      }

      for (const ire of major) {
        const y = Math.round(((100 - ire) / 100) * (height - 1));
        const majorAlpha = Math.min(0.75, Math.max(0.08, 0.35 * guideBrightness));
        ctx.strokeStyle = `rgba(154,166,178,${majorAlpha})`;
        ctx.lineWidth = Math.max(1, Math.round(1 * renderScale));
        ctx.beginPath();
        ctx.moveTo(plotLeft, y + 0.5);
        ctx.lineTo(width, y + 0.5);
        ctx.stroke();

        const label = String(ire).padStart(3, " ");
        const labelY = clamp(y, 6, height - 7);
        const labelAlpha = Math.min(1, Math.max(0.2, 0.9 * guideBrightness));
        ctx.fillStyle = `rgba(231,237,244,${labelAlpha})`;
        ctx.textAlign = "right";
        ctx.fillText(label, plotLeft - 4, labelY);
      }
      ctx.textAlign = "left";
    };

    const drawAnalogConnectors = () => {
      let gpuTrace = null;
      try {
        const gpuOptions = { width, height, plotLeft, plotWidth, traceBrightness, renderScale };
        if (rowSlots) gpuOptions.rowSlots = rowSlots;
        gpuTrace = global.ImageMetaScopeGpu?.renderWaveformTrace?.(pixelData, sampleW, sampleH, gpuOptions);
      } catch { /* Preserve the complete CPU path on driver/context errors. */ }
      canvasEl.dataset.imvTraceBackend = gpuTrace ? "webgl" : "canvas2d";
      if (gpuTrace) { ctx.drawImage(gpuTrace, 0, 0); return; }
      // Keep waveform traces at a fixed full value so vertical position no longer changes trace brightness.
      const maxRows = 90;
      const maxCols = 900;
      const rowStep = Math.max(1, Math.floor(sampleH / maxRows));
      const xStep = Math.max(1, Math.floor(sampleW / maxCols));
      const lineAlpha = Math.min(0.28, Math.max(0.06, 0.11 * traceBrightness));
      ctx.lineWidth = Math.max(0.75, 0.75 * renderScale);
      ctx.lineJoin = "round";
      ctx.lineCap = "butt";
      const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));
      const lowPassMix = 0.5;
      // All nine taps lie on the same regular sampling lattice (with clamped
      // edge taps). Cache doubles, not Float32: retain the original luma math
      // exactly while reading/converting each source pixel only once.
      const columns = Math.ceil(sampleW / xStep);
      const rows = Math.ceil(sampleH / rowStep);
      const stride = columns + 4;
      const luma = new Float64Array((rows + 4) * stride);
      for (let gy = -2; gy < rows + 2; gy += 1) {
        const offset = (gy + 2) * stride;
        const base = rowBase(clamp(gy * rowStep, 0, sampleH - 1));
        for (let gx = -2; gx < columns + 2; gx += 1) {
          const sidx = base + clamp(gx * xStep, 0, sampleW - 1) * 4;
          luma[offset + gx + 2] = (0.2126 * pixelData[sidx] + 0.7152 * pixelData[sidx + 1] + 0.0722 * pixelData[sidx + 2]);
        }
      }

      for (let y = 0; y < sampleH; y += rowStep) {
        const base = rowBase(y);
        let hasPrev = false;
        let prevPx = 0;
        let prevPy = 0;
        let prevR = 0;
        let prevG = 0;
        let prevB = 0;
        for (let x = 0; x < sampleW; x += xStep) {
          const idx = base + x * 4;
          const r = pixelData[idx];
          const g = pixelData[idx + 1];
          const b = pixelData[idx + 2];
          const li = (y / rowStep + 2) * stride + x / xStep + 2;
          const baseLum = luma[li];
          const blurLum = (
            luma[li - 2] +
            luma[li - 1] +
            luma[li + 1] +
            luma[li + 2] +
            luma[li - 2 * stride] +
            luma[li - stride] +
            luma[li + stride] +
            luma[li + 2 * stride] +
            baseLum
          ) / 9;
          const lum = Math.max(0, Math.min(255, baseLum * (1 - lowPassMix) + blurLum * lowPassMix));
          const px = plotLeft + (x / Math.max(sampleW - 1, 1)) * Math.max(1, plotWidth - 1);
          const py = ((255 - lum) / 255) * (height - 1);
          if (hasPrev) {
            const midR = Math.round((prevR + r) * 0.5);
            const midG = Math.round((prevG + g) * 0.5);
            const midB = Math.round((prevB + b) * 0.5);
            const hsv = rgbToHsv(midR, midG, midB);
            const fullValueColor = hsvToRgb(hsv.h, hsv.s, 1);
            ctx.strokeStyle = `rgba(${clamp255(fullValueColor.r)},${clamp255(fullValueColor.g)},${clamp255(fullValueColor.b)},${lineAlpha})`;
            ctx.beginPath();
            ctx.moveTo(prevPx, prevPy);
            ctx.lineTo(px, py);
            ctx.stroke();
          }
          hasPrev = true;
          prevPx = px;
          prevPy = py;
          prevR = r;
          prevG = g;
          prevB = b;
        }
      }
    };

    const drawTraceFrame = () => {
      ctx.fillStyle = scopeBg;
      ctx.fillRect(0, 0, width, height);
      drawAnalogConnectors();
      drawGuides();
    };

    drawTraceFrame();
    const nextFrame = copyScopeFrame(canvasEl);
    if (animate && previousFrame) {
      animateScopeImageBlend(canvasEl, ctx, previousFrame, nextFrame);
    }
    lastWaveformFrame = nextFrame;
    storeScopeFrame(cacheKey, nextFrame, canvasEl.dataset.imvTraceBackend);
  }

  function drawVectorscopeFromPixels(
    pixelData,
    sampleW,
    sampleH,
    canvasEl,
    noteEl,
    traceBrightness = 1,
    graticuleBrightness = 1,
    animate = false,
    rowSlots = null
  ) {
    const rowBytes = sampleW * 4;
    const rowBase = rowSlots ? (y) => rowSlots[y] * rowBytes : (y) => y * rowBytes;
    const fullscreenBoost = getFullscreenRenderScale(canvasEl, 1.5);
    const renderScale = 1.6 * fullscreenBoost;
    const uiScale = Math.max(1, Math.min(4, fullscreenBoost));
    const baseSize = Math.max(
      180,
      Math.round(Math.min(canvasEl.clientWidth || 180, canvasEl.clientHeight || 180))
    );
    const width = Math.round(baseSize * renderScale);
    const height = width;
    const previousFrame = animate
      ? copyScopeFrame(canvasEl) || lastVectorscopeFrame
      : null;

    canvasEl.width = width;
    canvasEl.height = height;
    const ctx = canvasEl.getContext("2d", { willReadFrequently: false });
    if (!ctx) {
      if (noteEl) noteEl.textContent = "Vectorscope unavailable.";
      return;
    }
    const scopeBg = getScopeBackgroundColor(canvasEl);
    cancelScopeBlendAnimation(canvasEl);
    const cacheKey = scopeFrameKey(canvasEl, "vectorscope", sampleW, sampleH, width, height,
      traceBrightness, graticuleBrightness, scopeBg, renderScale);
    const cached = getScopeFrame(cacheKey);
    if (cached) {
      canvasEl.dataset.imvTraceBackend = cached.backend;
      ctx.drawImage(cached.frame, 0, 0);
      if (animate && previousFrame) animateScopeImageBlend(canvasEl, ctx, previousFrame, cached.frame);
      lastVectorscopeFrame = cached.frame;
      return;
    }

    const edgePadding = 12;
    const xMin = edgePadding;
    const xMax = width - 1 - edgePadding;
    const yMin = edgePadding;
    const yMax = height - 1 - edgePadding;
    const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
    const toScopeXY = (cb, cr) => {
      const x = clamp((cb / 255) * (xMax - xMin) + xMin, xMin, xMax);
      const y = clamp(((255 - cr) / 255) * (yMax - yMin) + yMin, yMin, yMax);
      return { x, y };
    };

    const rgbToCbCr = (r, g, b) => ({
      // Rec.709 Y'CbCr (full-range style mapping around 128 center).
      cb: 128 - 0.114572 * r - 0.385428 * g + 0.5 * b,
      cr: 128 + 0.5 * r - 0.454153 * g - 0.045847 * b
    });
    const chromaToHueRgb255 = (cbOff, crOff) => {
      // Rec.709 inverse with fixed Y' to derive hue from chroma direction.
      let r = 128 + 1.5748 * crOff;
      let g = 128 - 0.1873 * cbOff - 0.4681 * crOff;
      let b = 128 + 1.8556 * cbOff;
      const minC = Math.min(r, g, b);
      const maxC = Math.max(r, g, b);
      if (maxC - minC > 1e-6) {
        const scale = 255 / (maxC - minC);
        r = (r - minC) * scale;
        g = (g - minC) * scale;
        b = (b - minC) * scale;
      } else {
        r = g = b = 255;
      }
      const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));
      return [clamp255(r), clamp255(g), clamp255(b)];
    };
    const maxChromaDistance = 127;
    ctx.fillStyle = scopeBg;
    ctx.fillRect(0, 0, width, height);

    const drawVectorscopeConnectors = () => {
      // Lines-only vectorscope: segment color is derived from each segment's own chroma.
      const rowStep = Math.max(1, Math.floor(sampleH / 80));
      const xStep = Math.max(1, Math.floor(sampleW / 260));
      const lineAlpha = Math.min(0.22, Math.max(0.04, 0.1 * traceBrightness));

      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.lineWidth = 0.9 * uiScale;
      for (let y = 0; y < sampleH; y += rowStep) {
        const base = rowBase(y);
        let hasPrev = false;
        let prevX = 0;
        let prevY = 0;
        let prevCbOff = 0;
        let prevCrOff = 0;
        for (let x = 0; x < sampleW; x += xStep) {
          const i = base + x * 4;
          const r = pixelData[i];
          const g = pixelData[i + 1];
          const b = pixelData[i + 2];
          const cb = 128 - 0.114572 * r - 0.385428 * g + 0.5 * b;
          const cr = 128 + 0.5 * r - 0.454153 * g - 0.045847 * b;
          const cbOff = cb - 128;
          const crOff = cr - 128;
          const p = toScopeXY(cb, cr);
          if (hasPrev) {
            const midCbOff = (prevCbOff + cbOff) * 0.5;
            const midCrOff = (prevCrOff + crOff) * 0.5;
            const chroma = Math.sqrt(midCbOff * midCbOff + midCrOff * midCrOff);
            const sat = Math.max(0, Math.min(1, chroma / maxChromaDistance));
            let outR = 255;
            let outG = 255;
            let outB = 255;
            if (sat > 1e-6) {
              const nCb = (midCbOff / chroma) * maxChromaDistance;
              const nCr = (midCrOff / chroma) * maxChromaDistance;
              const [hR, hG, hB] = chromaToHueRgb255(nCb, nCr);
              const satMix = Math.pow(sat, 0.9);
              outR = Math.round(255 * (1 - satMix) + hR * satMix);
              outG = Math.round(255 * (1 - satMix) + hG * satMix);
              outB = Math.round(255 * (1 - satMix) + hB * satMix);
            }
            const segAlpha = lineAlpha * (0.35 + 0.65 * sat);
            ctx.strokeStyle = `rgba(${outR},${outG},${outB},${segAlpha})`;
            ctx.beginPath();
            ctx.moveTo(prevX, prevY);
            ctx.lineTo(p.x, p.y);
            ctx.stroke();
          }
          hasPrev = true;
          prevX = p.x;
          prevY = p.y;
          prevCbOff = cbOff;
          prevCrOff = crOff;
        }
      }
    };
    // The backend returns null when WebGL is unavailable or loses its context.
    let gpuTrace = null;
    try {
      const gpuOptions = { width, height, xMin, xMax, yMin, yMax, traceBrightness, uiScale };
      if (rowSlots) gpuOptions.rowSlots = rowSlots;
      gpuTrace = global.ImageMetaScopeGpu?.renderVectorscopeTrace?.(pixelData, sampleW, sampleH, gpuOptions);
    } catch {
      // Driver/backend failures must never suppress the CPU trace or guides.
    }
    canvasEl.dataset.imvTraceBackend = gpuTrace ? "webgl" : "canvas2d";
    if (gpuTrace) ctx.drawImage(gpuTrace, 0, 0);
    else drawVectorscopeConnectors();

    const guideAlpha = Math.min(0.4, Math.max(0.02, 0.12 * graticuleBrightness));
    ctx.strokeStyle = `rgba(154,166,178,${guideAlpha})`;
    ctx.lineWidth = 1 * uiScale;
    const outerRadius = Math.min(width, height) * 0.48 - edgePadding;
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(outerRadius, 8), 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(width / 2, yMin);
    ctx.lineTo(width / 2, yMax);
    ctx.moveTo(xMin, height / 2);
    ctx.lineTo(xMax, height / 2);
    ctx.stroke();

    const targets = [
      { key: "R", r: 255, g: 0, b: 0, color: "#ff6b6b" },
      { key: "G", r: 0, g: 255, b: 0, color: "#6bff95" },
      { key: "B", r: 0, g: 0, b: 255, color: "#6ba8ff" },
      { key: "C", r: 0, g: 255, b: 255, color: "#6bfff3" },
      { key: "M", r: 255, g: 0, b: 255, color: "#ff6bff" },
      { key: "Y", r: 255, g: 255, b: 0, color: "#fff36b" }
    ];

    for (const t of targets) {
      const cbcr = rgbToCbCr(t.r, t.g, t.b);
      const { x, y } = toScopeXY(cbcr.cb, cbcr.cr);

      ctx.globalAlpha = Math.min(0.45, Math.max(0.08, 0.28 * graticuleBrightness));
      ctx.strokeStyle = t.color;
      ctx.lineWidth = 1.2 * uiScale;
      const box = 6 * uiScale;
      ctx.strokeRect(x - box / 2, y - box / 2, box, box);

      ctx.fillStyle = t.color;
      ctx.font = `${Math.round(10 * uiScale)}px system-ui`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const pad = 8 * uiScale;
      const labelYOffset = 9 * uiScale;
      const baselinePad = 6 * uiScale;
      const labelX = clamp(x, xMin + pad, xMax - pad);
      const labelY = clamp(y - labelYOffset, yMin + baselinePad, yMax - baselinePad);
      ctx.fillText(t.key, labelX, labelY);
      ctx.globalAlpha = 1;
    }

    const nextFrame = copyScopeFrame(canvasEl);
    lastVectorscopeFrame = nextFrame;
    storeScopeFrame(cacheKey, nextFrame, canvasEl.dataset.imvTraceBackend);
    if (animate && previousFrame) animateScopeImageBlend(canvasEl, ctx, previousFrame, nextFrame);
  }

  function renderScope(scopeType, sample, canvasEl, noteEl, animate = false) {
    const previous = histogramAnimFrames.get(canvasEl);
    if (previous) cancelAnimationFrame(previous.rafId);
    histogramAnimFrames.delete(canvasEl);
    cancelScopeBlendAnimation(canvasEl);
    if (scopeType !== "histogram") applyClipIndicators(canvasEl, null);
    if (scopeType === "vectorscope") {
      canvasEl.classList.add("imv-vectorscope-canvas");
      canvasEl.style.width = "auto";
      canvasEl.style.height = "100%";
      canvasEl.style.aspectRatio = "1 / 1";
      drawVectorscopeFromPixels(
        sample.data,
        sample.sampleW,
        sample.sampleH,
        canvasEl,
        noteEl,
        scopeTraceBrightness,
        scopeGuideBrightness,
        animate,
        sample.rowSlots || null
      );
      return;
    }

    canvasEl.classList.remove("imv-vectorscope-canvas");
    canvasEl.style.width = "100%";
    canvasEl.style.height = "100%";
    canvasEl.style.aspectRatio = "auto";
    if (scopeType === "waveform") {
      drawWaveformFromPixels(
        sample.data,
        sample.sampleW,
        sample.sampleH,
        canvasEl,
        noteEl,
        scopeTraceBrightness,
        scopeGuideBrightness,
        waveformShadowLift,
        animate,
        sample.rowSlots || null
      );
      return;
    }
    // Row-only trace samples never reach the histogram (it bins every pixel).
    if (sample.rowSlots) return;
    drawHistogramFromPixels(sample.data, canvasEl, noteEl, animate);
  }

  function cancelScopeAnimations(canvasEl) {
    const previous = histogramAnimFrames.get(canvasEl);
    if (previous) cancelAnimationFrame(previous.rafId);
    histogramAnimFrames.delete(canvasEl);
    cancelScopeBlendAnimation(canvasEl);
  }

  // Paint the plain scope background over a carried/stale frame (size kept, so
  // the layout does not jump). The next real image then blends in from it.
  function clearScopeCanvas(canvasEl) {
    lastHistogramNorm = null;
    applyClipIndicators(canvasEl, null);
    try {
      const ctx = canvasEl.getContext?.("2d", { willReadFrequently: false });
      if (!ctx) return;
      ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
      ctx.fillStyle = getScopeBackgroundColor(canvasEl);
      ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
    } catch { /* A lost/unavailable context must not break navigation. */ }
  }

  function attachScopeSwitcher(
    previewImage,
    controlsEl,
    scopeCanvas,
    scopeNote,
    guideInput,
    guideValueEl,
    traceInput,
    traceValueEl,
    deferInitialRender = false
  ) {
    const buttons = Array.from(controlsEl.querySelectorAll(".imv-scope-btn[data-scope]"));
    scopeCanvas.dataset.imvSourceKey = previewImage.dataset?.imvSourceKey || previewImage.src || "";
    scopeCanvas.dataset.imvNoCache = previewImage.dataset?.imvNoCache || "0";
    let activeScope = selectedScopeType;
    // Histogram: full fast sample. Waveform/vectorscope: row-only samples at
    // the requested quality. sampleQuality is the highest pass rendered so far.
    let histSample = null;
    let traceSample = null;
    let traceQuality = "none";
    let sampleQuality = "none";
    let hqTimerId = 0;

    const setActiveButton = () => {
      for (const btn of buttons) {
        btn.classList.toggle("is-active", btn.dataset.scope === activeScope);
      }
    };

    const clearHqTimer = () => {
      if (!hqTimerId) return;
      clearTimeout(hqTimerId);
      hqTimerId = 0;
    };

    const QUALITY_RANK = { none: 0, fast: 1, hq: 2, fullscreen: 3 };
    const raiseQuality = (quality) => {
      if (QUALITY_RANK[quality] > QUALITY_RANK[sampleQuality]) sampleQuality = quality;
    };
    // Failures are never cached, so a later render can still succeed.
    const getSample = (targetQuality) => {
      if (activeScope === "histogram") {
        // The smoothed 256-bin histogram of the 1200 px sample matches the HQ
        // one; a full HQ readback would cost ~20 MiB per image.
        const next = histSample || sampleImagePixels(previewImage, "fast");
        if (next.error) return next;
        histSample = next;
        raiseQuality(targetQuality);
        return next;
      }
      if (traceSample && QUALITY_RANK[traceQuality] >= QUALITY_RANK[targetQuality]) {
        raiseQuality(targetQuality);
        return traceSample;
      }
      const next = sampleImageRows(previewImage, targetQuality);
      if (next.error) return next;
      traceSample = next;
      traceQuality = targetQuality;
      raiseQuality(targetQuality);
      return next;
    };

    const dispatchScopeRendered = (animate, unavailable = false) => {
      scopeCanvas.dispatchEvent(
        new CustomEvent("imv-scope-rendered", {
          composed: true,
          detail: { scope: activeScope, animate: Boolean(animate), quality: sampleQuality, unavailable }
        })
      );
    };

    // Never leave the previous image's carried frame on screen when this
    // image's pixels cannot be read: clear it and say why.
    const pixelsUnavailableText = (reason) => {
      const hint = String(previewImage.dataset?.imvPixelsHint || "").trim();
      return `Pixels unavailable: ${reason || "image could not be read"}${hint ? ` (${hint})` : ""}`;
    };
    const showScopeNote = (text) => {
      if (!scopeNote) return;
      scopeNote.textContent = text || "";
      scopeNote.hidden = !text;
    };
    const markPixelsUnavailable = (reason) => {
      clearHqTimer();
      cancelScopeAnimations(scopeCanvas);
      clearScopeCanvas(scopeCanvas);
      scopeCanvas.dataset.imvPixels = "unavailable";
      scopeCanvas.classList?.add?.("is-pixels-unavailable");
      showScopeNote(pixelsUnavailableText(reason));
      dispatchScopeRendered(false, true);
    };
    const markPixelsAvailable = () => {
      if (scopeCanvas.dataset.imvPixels !== "unavailable") return;
      delete scopeCanvas.dataset.imvPixels;
      scopeCanvas.classList?.remove?.("is-pixels-unavailable");
      showScopeNote("");
    };

    const renderCurrentScope = (animate = false) => {
      clearHqTimer();
      if (!scopeCanvas.isConnected || !previewImage.isConnected) return;
      const isFullscreenScope = scopeCanvas?.dataset?.imvFullscreen === "1";
      const useFastFirstFrame = animate && sampleQuality === "none" && !isFullscreenScope;
      const targetQuality = useFastFirstFrame
        ? "fast"
        : (isFullscreenScope ? "fullscreen" : "hq");
      const nextSample = getSample(targetQuality);
      if (nextSample.error) {
        markPixelsUnavailable(nextSample.reason);
        return;
      }
      markPixelsAvailable();
      renderScope(activeScope, nextSample, scopeCanvas, scopeNote, animate);
      dispatchScopeRendered(animate);

      if (!useFastFirstFrame) return;
      const refine = () => {
        hqTimerId = 0;
        if (!scopeCanvas.isConnected || !previewImage.isConnected) return;
        // Timers may run before the final RAF in a throttled tab.
        if (histogramAnimFrames.has(scopeCanvas) || scopeBlendAnimFrames.has(scopeCanvas)) {
          hqTimerId = setTimeout(refine, 16);
          return;
        }
        const hqSample = getSample("hq");
        if (hqSample.error) {
          markPixelsUnavailable(hqSample.reason);
          return;
        }
        // Refinement changes trace density too; blend it rather than snapping
        // to the HQ bitmap after the navigation transition has completed.
        const animateRefinement = activeScope !== "histogram";
        // The histogram always bins the fast sample: redrawing it would be identical.
        if (hqSample !== nextSample) renderScope(activeScope, hqSample, scopeCanvas, scopeNote, animateRefinement);
        dispatchScopeRendered(animateRefinement);
      };
      hqTimerId = setTimeout(refine, HQ_RERENDER_DELAY_MS);
    };

    const setGuideLabel = () => {
      if (guideValueEl) {
        guideValueEl.textContent = `${Math.round(scopeGuideBrightness * 100)}%`;
      }
    };
    const setTraceLabel = () => {
      if (traceValueEl) {
        traceValueEl.textContent = `${Math.round(scopeTraceBrightness * 100)}%`;
      }
    };

    // Apply active selection styling immediately, even before first scope render.
    setActiveButton();

    for (const btn of buttons) {
      btn.addEventListener("click", () => {
        activeScope = btn.dataset.scope || "histogram";
        selectedScopeType = activeScope;
        setActiveButton();
        renderCurrentScope(true);
      });
    }

    if (guideInput) {
      guideInput.value = String(scopeGuideBrightness);
      setGuideLabel();
      guideInput.addEventListener("input", () => {
        const next = Number(guideInput.value);
        if (Number.isFinite(next)) {
          scopeGuideBrightness = Math.max(0.2, Math.min(2, next));
          setGuideLabel();
          renderCurrentScope();
        }
      });
    }
    if (traceInput) {
      traceInput.value = String(scopeTraceBrightness);
      setTraceLabel();
      traceInput.addEventListener("input", () => {
        const next = Number(traceInput.value);
        if (Number.isFinite(next)) {
          scopeTraceBrightness = Math.max(0.5, Math.min(2, next));
          setTraceLabel();
          renderCurrentScope();
        }
      });
    }
    const initialRender = () => {
      setActiveButton();
      renderCurrentScope(true);
    };

    if (!deferInitialRender) {
      if (previewImage.complete && previewImage.naturalWidth > 0) {
        initialRender();
      } else {
        previewImage.addEventListener("load", initialRender, { once: true });
      }
    }
    previewImage.addEventListener("error", () => {
      histSample = null;
      traceSample = null;
      traceQuality = "none";
      sampleQuality = "none";
      markPixelsUnavailable("image failed to load");
    });
    return (animate = false) => renderCurrentScope(animate);
  }

  function createScopeButton(doc, runtime, scope, title, iconName, fallbackText) {
    const btn = doc.createElement("button");
    btn.className = "imv-scope-btn";
    btn.type = "button";
    btn.dataset.scope = scope;
    btn.title = title;
    btn.setAttribute("aria-label", title);

    const icon = doc.createElement("img");
    icon.className = "imv-scope-icon";
    icon.src = runtime.getURL(`icons/${iconName}`);
    icon.alt = "";
    icon.addEventListener("error", () => {
      icon.remove();
      btn.textContent = fallbackText;
      btn.classList.add("imv-scope-btn-fallback");
    });
    btn.appendChild(icon);
    return btn;
  }

  function createScopeSettingRow(doc, labelText, min, max, step, value, formatValue) {
    const row = doc.createElement("div");
    row.className = "imv-scope-intensity";
    const label = doc.createElement("span");
    label.className = "imv-scope-intensity-label";
    label.textContent = labelText;
    const input = doc.createElement("input");
    input.className = "imv-scope-intensity-slider";
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    const valueEl = doc.createElement("span");
    valueEl.className = "imv-scope-intensity-value";
    valueEl.textContent = formatValue(value);
    row.appendChild(label);
    row.appendChild(input);
    row.appendChild(valueEl);
    return { row, input, valueEl };
  }

  function createScopeCard(doc, runtime, previewImage) {
    const scopeCard = doc.createElement("aside");
    scopeCard.className = "imv-scope-card";

    const controls = doc.createElement("div");
    controls.className = "imv-scope-controls";
    controls.appendChild(createScopeButton(doc, runtime, "histogram", "Histogram", "histogram.svg", "H"));
    controls.appendChild(createScopeButton(doc, runtime, "waveform", "Waveform", "waveform.svg", "W"));
    controls.appendChild(createScopeButton(doc, runtime, "vectorscope", "Vectorscope", "vector.svg", "V"));
    const controlsSpacer = doc.createElement("div");
    controlsSpacer.className = "imv-scope-controls-spacer";
    controls.appendChild(controlsSpacer);
    const settingsBtn = createScopeButton(doc, runtime, "settings", "Scope settings", "cog.svg", "S");
    settingsBtn.classList.add("imv-scope-settings-btn");
    settingsBtn.removeAttribute("data-scope");
    settingsBtn.setAttribute("aria-expanded", "false");
    controls.appendChild(settingsBtn);

    const scopeCanvas = doc.createElement("canvas");
    scopeCanvas.className = "imv-scope-canvas";

    const settingsPanel = doc.createElement("div");
    settingsPanel.className = "imv-scope-settings";

    const guideSetting = createScopeSettingRow(
      doc,
      "Guide Brightness",
      0.2,
      2,
      0.05,
      scopeGuideBrightness,
      (v) => `${Math.round(Number(v) * 100)}%`
    );
    settingsPanel.appendChild(guideSetting.row);

    const traceSetting = createScopeSettingRow(
      doc,
      "Trace Brightness",
      0.5,
      2,
      0.05,
      scopeTraceBrightness,
      (v) => `${Math.round(Number(v) * 100)}%`
    );
    settingsPanel.appendChild(traceSetting.row);

    // The outside-click listener exists only while the panel is open, and is
    // attached to the overlay root (which dies with the overlay), so detached
    // cards (keyboard/wheel navigation never clicks) are not kept alive.
    let outsideClick = null;
    const stopOutsideClick = () => {
      if (!outsideClick) return;
      outsideClick.abort();
      openSettingsControllers.delete(outsideClick);
      outsideClick = null;
    };
    const closeSettings = () => {
      stopOutsideClick();
      settingsPanel.classList.remove("is-open", "is-sliding");
      settingsBtn.classList.remove("is-active");
      settingsBtn.setAttribute("aria-expanded", "false");
    };
    const onOutsidePointerDown = (event) => {
      const target = event.target;
      if (scopeCard.isConnected && (settingsPanel.contains(target) || settingsBtn.contains(target))) return;
      closeSettings();
    };
    const startOutsideClick = () => {
      stopOutsideClick();
      if (typeof AbortController !== "function") return;
      const host = scopeCard.closest?.("#imv-overlay-root") || scopeCard.ownerDocument || doc;
      if (!host?.addEventListener) return;
      outsideClick = new AbortController();
      openSettingsControllers.add(outsideClick);
      host.addEventListener("pointerdown", onOutsidePointerDown, { capture: true, signal: outsideClick.signal });
    };

    settingsBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const isOpen = !settingsPanel.classList.contains("is-open");
      if (!isOpen) {
        closeSettings();
        return;
      }
      settingsPanel.classList.add("is-open");
      settingsBtn.classList.add("is-active");
      settingsBtn.setAttribute("aria-expanded", "true");
      startOutsideClick();
    });

    const attachSliderDragOpacity = (inputEl) => {
      if (!inputEl) return;
      inputEl.addEventListener("pointerdown", () => {
        settingsPanel.classList.add("is-sliding");
      });
      const clearSliding = () => settingsPanel.classList.remove("is-sliding");
      inputEl.addEventListener("pointerup", clearSliding);
      inputEl.addEventListener("pointercancel", clearSliding);
      inputEl.addEventListener("change", clearSliding);
      inputEl.addEventListener("blur", clearSliding);
    };
    attachSliderDragOpacity(guideSetting.input);
    attachSliderDragOpacity(traceSetting.input);

    // Histogram clipping triangles (top-left shadows, top-right highlights).
    const clipEls = {};
    for (const kind of ["shadows", "highlights"]) {
      const el = doc.createElement("span");
      el.className = `imv-hist-clip imv-hist-clip-${kind}`;
      el.setAttribute("role", "img");
      el.hidden = true;
      clipEls[kind] = el;
    }
    bindClipIndicators(scopeCanvas, clipEls);

    const scopeNote = doc.createElement("div");
    scopeNote.className = "imv-scope-note";
    scopeNote.setAttribute("role", "status");
    scopeNote.hidden = true;

    scopeCard.appendChild(controls);
    scopeCard.appendChild(settingsPanel);
    scopeCard.appendChild(scopeCanvas);
    scopeCard.appendChild(clipEls.shadows);
    scopeCard.appendChild(clipEls.highlights);
    scopeCard.appendChild(scopeNote);

    const rerenderScope = attachScopeSwitcher(
      previewImage,
      controls,
      scopeCanvas,
      scopeNote,
      guideSetting.input,
      guideSetting.valueEl,
      traceSetting.input,
      traceSetting.valueEl,
      true
    );
    const renderInitial = () => {
      if (typeof rerenderScope !== "function") return;
      if (!scopeCard.isConnected) return;
      rerenderScope(true);
    };
    scopeCanvas.__imvRerenderScope = rerenderScope;
    if (previewImage.complete && previewImage.naturalWidth > 0) {
      requestAnimationFrame(renderInitial);
    } else {
      previewImage.addEventListener("load", renderInitial, { once: true });
    }
    return scopeCard;
  }

  // Releases everything the scopes keep between renders. Called when the
  // overlay closes; all state is rebuilt lazily on the next render.
  function dispose() {
    for (const controller of openSettingsControllers) controller.abort();
    openSettingsControllers.clear();
    scopeFrameCache.clear();
    scopeFrameCacheBytes = 0;
    lastHistogramNorm = null;
    lastWaveformFrame = null;
    lastVectorscopeFrame = null;
    try { global.ImageMetaScopeGpu?.dispose?.(); } catch { /* GPU teardown is best effort. */ }
  }

  function setScopeType(type) {
    if (type === "histogram" || type === "waveform" || type === "vectorscope") selectedScopeType = type;
  }

  global.ImageMetaScopes = {
    createScopeCard,
    dispose,
    // True while a histogram morph or waveform/vectorscope blend is running on the canvas.
    computeClippingStats,
    describeClipSide,
    isAnimating: (canvasEl) => histogramAnimFrames.has(canvasEl) || scopeBlendAnimFrames.has(canvasEl),
    getScopeType: () => selectedScopeType,
    setScopeType
  };
})(globalThis);
