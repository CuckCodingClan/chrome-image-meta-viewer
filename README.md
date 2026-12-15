# Chrome Image Meta Viewer

Chrome extension (MV3) that lists every image on a page and shows its metadata — EXIF, XMP, IPTC,
dimensions, file size, source — plus histogram, waveform and vectorscope scopes, false colour,
focus peaking and alpha previews. Finds lazy-loaded, `srcset`, `<picture>`, CSS-background and
carousel images; filter with fielded search (`camera:canon iso>800 w>2000`), multi-select, export
a ZIP with metadata summaries. No build step, no tracking, no network calls besides fetching the
images you inspect.

## Install

1. Clone or download this repository.
2. Open `chrome://extensions`, enable **Developer mode**.
3. **Load unpacked** and select the repository folder (the one containing `manifest.json`).
4. Click the toolbar button on any page, or right-click an image → **View image metadata**.
   Press `?` in the viewer for keyboard shortcuts.

To update: `git pull`, then click **Reload** on the extension card and reload open pages.
Versions are `YYMM.#` (year, month, release counter in that month).

## Features

**Finding images**
- The toolbar button scans the page; the image context menu opens the viewer on that image,
  including responsive `srcset`/`<picture>` images.
- Detects `<img>`, `srcset`, `<picture>` sources, lazy-load attributes (`data-src`, Flickity and
  similar), CSS backgrounds, SVG `<image>`, video posters, `<noscript>` content, shadow DOM,
  same-origin iframes, `blob:` and `data:` URLs, and image URLs without a file extension.
- Groups size variants of the same image and shows the largest; a toggle reveals the smaller ones.

**List**
- Thumbnails with resolution, aspect ratio (`1:1.78 (16:9)`, `1:1.69`), date and file size. Rows fill in as
  their metadata arrives; list rows read only the image header (HTTP Range), so large pages stay
  light.
- Sort by file name, size, long edge, aspect ratio, brightness, saturation, hue, date or copyright,
  ascending or descending.
- Filter by format: JPEG, PNG, SVG, WebP, GIF, AVIF, HEIF, JXL, BMP, TIFF, ICO.
- Fielded search: terms are ANDed; `"quoted phrases"`, `-negation`, `field:value`, comparisons
  (`iso>800`, `f<=2.8`, `shutter<1/250`, `size>2mb`) and ranges (`focal:24..70`,
  `date:2023..2024-05`). Fields: camera, make, model, lens, iso, f, shutter/exposure, focal, date,
  w/width, h/height, mp, size, type/format, copyright, artist, software, title, keywords, host,
  url, name. Format aliases (`jpg`, `tif`, `heic`) work as bare terms.
- Multi-select (Ctrl/Cmd+click, Shift+click, Ctrl/Cmd+A) with Download (ZIP), Copy URLs and Copy
  metadata (JSON).

**Details**
- Summary card: camera and lens, one-line exposure (`1/250 s · f/2.8 · ISO 400 · -0.7 EV ·
  33 mm (50 mm eq.)`), capture time with time zone, location and colour profile.
- Grouped sections with decoded values: Camera, Exposure (program, metering, flash, white
  balance…), Color & Format (ICC profile name, bit depth, alpha, JPEG progressive/subsampling/
  estimated quality), Location (coordinates, altitude, direction, place, OpenStreetMap link),
  Description & Rights (title, creator, copyright, rating, label, keywords), Lightroom develop
  settings — plus complete raw EXIF/XMP/IPTC/fetch-info dumps. Click any value to copy it.
- Files without camera data say so in one line instead of showing empty sections.
- Dates say where they come from: capture date (EXIF/XMP) or the server's modified date.
- Image analysis: transparency, brightness/saturation/hue, tonal range, contrast, edge density,
  channel statistics and dominant colours with their coverage.
- Preview with normal, false colour, focus peaking, alpha and clipping (blown highlights red,
  crushed shadows blue) modes, and fullscreen.
- Scopes: histogram with shadow/highlight clipping indicators, waveform and vectorscope,
  GPU-accelerated and animated between images.

**Export**
- ZIP of the visible (filtered) images or the selection, with `summary.json` and `summary.csv`.
  Progress shows on the button; failures are listed by reason. Non-image responses (login pages,
  404s) are skipped. Exports are capped at 16 MiB.

**General**
- Keyboard: arrows / `j` `k`, Home/End, Page Up/Down to move; `f` / Shift+F fullscreen preview or
  scope; `p` / Shift+P preview mode; `1` `2` `3` and Tab for scopes; `/` search; `v` variants;
  `s` / Shift+S sort key and direction; `o` open; `c` copy URL; `d` download; `r` rescan; `?` help.
- Remembers sort, search, filters, scope, preview mode and list width.
- The viewer is isolated from the page (shadow root in a top-layer dialog): page styles can't
  affect it and page modals or fullscreen elements can't cover it.
- Sizes and decimals follow the browser locale.

## Limitations

- Some images can't be read by the extension: cross-origin images the server refuses and images
  that need the page's login cookies or `Referer` (hotlink protection). Their pixels (preview modes, scopes) are then unavailable and the viewer says why.
- Images inside cross-origin iframes are not scanned.
- Chrome doesn't allow extensions on `chrome://` pages, the Web Store or the PDF viewer.

## Development

Plain JavaScript, no build step.

- `content.js`, `content.css` — overlay, list, details, preview and analysis UI.
- `service_worker.js` — fetching, metadata parsing, caches, context menu, ZIP export.
- `modules/` — scanner, parsers (`exif.js`, `image-parsers/`), scopes (`scopes.js`,
  `scope-gpu.js`), preview modes, search query language, selection, shortcuts, preferences,
  overlay host.
- `css/scopes.css` — scope styles.
- `tests/` — Node unit tests and Playwright browser tests.

Unit tests (Node 22+):

```sh
node --test tests/*.test.cjs tests/*.test.mjs
```

Browser tests load the unpacked extension into Playwright's Chromium. Install Playwright in the
repository (`npm i --no-save playwright && npx playwright install chromium`) or point
`PLAYWRIGHT_PACKAGE` at another Playwright `package.json`.

| Test | Covers |
|---|---|
| `tests/browser-smoke.cjs` | scan, metadata, close/reopen |
| `tests/browser-features.cjs` | search, multi-select, copy, shortcuts, saved preferences |
| `tests/browser-isolation.cjs` | hostile page CSS, RTL, page modals and fullscreen, no CSS injected before use |
| `tests/browser-sw.cjs` | Range/prefix fetch, ZIP export, re-injection after an extension reload |
| `tests/browser-scopes.cjs` | scope transitions (sampled frames, no blank frames); `GPU_SOFTWARE=1` uses SwiftShader |
| `tests/gpu-waveform.cjs`, `tests/gpu-vectorscope.cjs` | GPU trace parity and context loss |
| `tests/browser-color.cjs` | colour-sort stats from the service worker, SVG fallback, `blob:` images |
| `tests/browser-performance.cjs` | open and navigation latency, layout stability |

Run browser tests one at a time. The scope tests need at least 8 rendered frames in 900 ms and
can fail on a heavily loaded machine.

## License

[MIT](LICENSE)
