#!/usr/bin/env python3
"""Build the Chrome Web Store upload ZIP: only the files the extension loads at runtime.

Usage: python3 store/package.py            -> dist/image-metadata-viewer-<version>.zip
The file list is derived from manifest.json (content scripts, service worker and its
imports, web-accessible resources, icons), so new modules are picked up automatically.
"""
import json, re, sys, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def es_imports(path, seen):
    """Follow static ES-module imports from the service worker."""
    if path in seen:
        return
    seen.add(path)
    text = (ROOT / path).read_text(encoding="utf-8")
    for spec in re.findall(r"""^\s*(?:import|export)\s[^'"]*?from\s*['"](\.[^'"]+)['"]""", text, re.M):
        es_imports((Path(path).parent / spec).as_posix().replace("/./", "/"), seen)
    for spec in re.findall(r"""^\s*import\s*['"](\.[^'"]+)['"]""", text, re.M):
        es_imports((Path(path).parent / spec).as_posix(), seen)


def normalize(p):
    parts = []
    for part in Path(p).as_posix().split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            parts.pop()
        else:
            parts.append(part)
    return "/".join(parts)


def main():
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    files = {"manifest.json", "LICENSE"}
    for cs in manifest.get("content_scripts", []):
        files.update(cs.get("js", []))
        files.update(cs.get("css", []))
    sw = manifest.get("background", {}).get("service_worker")
    if sw:
        seen = set()
        es_imports(sw, seen)
        files.update(normalize(p) for p in seen)
    for war in manifest.get("web_accessible_resources", []):
        for pattern in war.get("resources", []):
            files.update(p.relative_to(ROOT).as_posix() for p in ROOT.glob(pattern))
    files.update(manifest.get("icons", {}).values())
    files.update(manifest.get("action", {}).get("default_icon", {}).values())

    missing = sorted(f for f in files if not (ROOT / f).is_file())
    if missing:
        sys.exit(f"missing files: {missing}")
    leaked = sorted(f for f in files if f.startswith(("tests/", "store/", ".git")))
    if leaked:
        sys.exit(f"non-runtime files selected: {leaked}")

    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    out = dist / f"image-metadata-viewer-{manifest['version']}.zip"
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f in sorted(files):
            z.write(ROOT / f, f)
    total = sum((ROOT / f).stat().st_size for f in files)
    print(f"{out.relative_to(ROOT)}: {len(files)} files, {total/1024:.0f} KiB unpacked, {out.stat().st_size/1024:.0f} KiB zipped")


if __name__ == "__main__":
    main()
