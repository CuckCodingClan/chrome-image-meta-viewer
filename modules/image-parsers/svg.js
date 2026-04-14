export function parseSvgInfo(arrayBuffer) {
  try {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(arrayBuffer));
    const head = text.slice(0, 8192);
    const svgStart = head.search(/<svg[\s>]/i);
    if (svgStart < 0) return { format: "svg" };
    const svgTag = head.slice(svgStart, head.indexOf(">", svgStart) + 1);

    const readLen = (name) => {
      const re = new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, "i");
      const m = svgTag.match(re);
      if (!m) return 0;
      const n = Number(String(m[1]).replace(/[a-z%]+$/i, ""));
      return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
    };

    let width = readLen("width");
    let height = readLen("height");
    if (!width || !height) {
      const viewBoxMatch = svgTag.match(/viewBox\s*=\s*["']([^"']+)["']/i);
      if (viewBoxMatch) {
        const parts = viewBoxMatch[1].trim().split(/[\s,]+/).map(Number);
        if (parts.length === 4) {
          if (!width && Number.isFinite(parts[2]) && parts[2] > 0) width = Math.round(parts[2]);
          if (!height && Number.isFinite(parts[3]) && parts[3] > 0) height = Math.round(parts[3]);
        }
      }
    }

    return { format: "svg", width, height };
  } catch {
    return { format: "svg" };
  }
}
