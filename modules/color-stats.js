// Colour statistics used by the list's brightness/saturation/hue sort. One formula
// for both callers: the service worker (decodes a small bitmap, P5) and the content
// script fallback (SVG, blob:, data:, or a worker decode failure). Classic script:
// content scripts read globalThis.ImageMetaColorStats; the module service worker
// loads it with a side-effect import.
(function attachColorStats(root) {
  "use strict";

  // Long edge of the sample the stats are computed on.
  const SAMPLE_EDGE = 96;
  const EMPTY = Object.freeze({ brightness: -1, saturation: -1, hue: -1 });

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

  // Sample size for a source of width x height: long edge SAMPLE_EDGE, never enlarged.
  function sampleSize(width, height, edge = SAMPLE_EDGE) {
    const w0 = Number(width) || 0;
    const h0 = Number(height) || 0;
    if (w0 <= 0 || h0 <= 0) return null;
    const scale = Math.min(1, edge / Math.max(w0, h0));
    return { width: Math.max(1, Math.round(w0 * scale)), height: Math.max(1, Math.round(h0 * scale)) };
  }

  // RGBA bytes -> { brightness 0-100, saturation 0-100, hue 0-360 or -1 }.
  // Brightness is mean Rec.709 luma, saturation mean HSV saturation, hue the
  // saturation-weighted circular mean; fully transparent pixels are skipped.
  function computeFromPixels(data) {
    if (!data || !data.length) return { ...EMPTY };
    let lumSum = 0;
    let satSum = 0;
    let hueX = 0;
    let hueY = 0;
    let hueWeight = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] <= 0) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const hsv = rgbToHsv(r, g, b);
      lumSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      satSum += hsv.s;
      if (hsv.s > 0.01) {
        const rad = (hsv.h * Math.PI) / 180;
        hueX += Math.cos(rad) * hsv.s;
        hueY += Math.sin(rad) * hsv.s;
        hueWeight += hsv.s;
      }
      count += 1;
    }
    if (!count) return { ...EMPTY };
    let hue = -1;
    if (hueWeight > 0) hue = ((Math.atan2(hueY, hueX) * 180) / Math.PI + 360) % 360;
    return { brightness: (lumSum / count / 255) * 100, saturation: (satSum / count) * 100, hue };
  }

  // Dominant colours. Pixels are clustered into 32-step RGB buckets, but each swatch
  // reports the alpha-weighted AVERAGE of the pixels in its bucket (not the bucket
  // centre), near-duplicate swatches (RGB distance < mergeDistance) are merged, and
  // coverage is the swatch's share of visible (alpha-weighted) pixels.
  function createColorBuckets() {
    const map = new Map();
    let total = 0;
    return {
      add(r, g, b, weight = 1) {
        const key = (Math.min(8, Math.round(r / 32)) << 8) | (Math.min(8, Math.round(g / 32)) << 4) | Math.min(8, Math.round(b / 32));
        let bucket = map.get(key);
        if (!bucket) { bucket = { r: 0, g: 0, b: 0, w: 0 }; map.set(key, bucket); }
        bucket.r += r * weight; bucket.g += g * weight; bucket.b += b * weight; bucket.w += weight;
        total += weight;
      },
      get total() { return total; },
      buckets() { return Array.from(map.values()); }
    };
  }

  const hexByte = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0").toUpperCase();

  function summarizeColorBuckets(acc, { limit = 5, mergeDistance = 12 } = {}) {
    const total = acc.total;
    if (!total) return [];
    const swatches = [];
    const sorted = acc.buckets().filter((x) => x.w > 0).sort((x, y) => y.w - x.w);
    for (const bucket of sorted) {
      const r = bucket.r / bucket.w;
      const g = bucket.g / bucket.w;
      const b = bucket.b / bucket.w;
      const near = swatches.find((s) => Math.hypot(s.r - r, s.g - g, s.b - b) < mergeDistance);
      if (near) {
        const w = near.w + bucket.w;
        near.r = (near.r * near.w + r * bucket.w) / w;
        near.g = (near.g * near.w + g * bucket.w) / w;
        near.b = (near.b * near.w + b * bucket.w) / w;
        near.w = w;
      } else {
        swatches.push({ r, g, b, w: bucket.w });
      }
    }
    return swatches
      .sort((x, y) => y.w - x.w)
      .slice(0, limit)
      .map((s) => ({
        hex: `#${hexByte(s.r)}${hexByte(s.g)}${hexByte(s.b)}`,
        coveragePercent: (s.w / total) * 100
      }));
  }

  // Edge density: share of neighbour pairs whose largest per-channel gradient
  // (|dx| + |dy| on R, G or B) reaches `threshold`. Per-channel, so edges between
  // colours of similar luma count too.
  const EDGE_THRESHOLD = 32;
  function edgeDensityPercent(data, width, height, threshold = EDGE_THRESHOLD) {
    if (!data || width < 2 || height < 2 || data.length < width * height * 4) return -1;
    let edges = 0;
    let pairs = 0;
    for (let y = 1; y < height; y += 1) {
      for (let x = 1; x < width; x += 1) {
        const i = (y * width + x) * 4;
        const l = i - 4;
        const u = i - width * 4;
        let grad = 0;
        for (let c = 0; c < 3; c += 1) {
          const v = Math.abs(data[i + c] - data[l + c]) + Math.abs(data[i + c] - data[u + c]);
          if (v > grad) grad = v;
        }
        pairs += 1;
        if (grad >= threshold) edges += 1;
      }
    }
    return pairs ? (edges / pairs) * 100 : -1;
  }

  root.ImageMetaColorStats = Object.freeze({ SAMPLE_EDGE, EMPTY, EDGE_THRESHOLD, rgbToHsv, sampleSize, computeFromPixels,
    createColorBuckets, summarizeColorBuckets, edgeDensityPercent });
})(globalThis);
