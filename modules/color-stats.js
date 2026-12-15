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

  root.ImageMetaColorStats = Object.freeze({ SAMPLE_EDGE, EMPTY, rgbToHsv, sampleSize, computeFromPixels });
})(globalThis);
