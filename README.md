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

License: [MIT](LICENSE).

## Project Context

### Stack
- Chrome extension (MV3)
- Location: `/mnt/nas/chrome-extensions/chrome-image-meta-viewer`

### Conventions
- Prompts always in separate .md files for easy editing
- One ROADMAP.md per project, always — no PLAN.md/TODO.md/second roadmaps

---

# Roadmap

This is the project's **only roadmap**. Consolidates all work from the Hermes kanban `chrome-image-meta-viewer` board (migrated 2026-09-12).

## Product

Chrome extension (MV3) that overlays image metadata (EXIF, source, dimensions) on web pages. Extracts images from page DOM including lazy-loaded and carousel images.

- Canonical project: `/mnt/nas/chrome-extensions/chrome-image-meta-viewer`
- Vanilla JS, no build step
- `content.js` / `content.css` — overlay, list hydration, preview and analysis UI
- `service_worker.js` — metadata fetch/cache, context menus and ZIP export
- `modules/shared.js` — common formatting and metadata projections
- `modules/image-parsers/` and `modules/exif.js` — binary/image metadata parsers
- `modules/preview-modes.js`, `modules/scopes.js`, `css/scopes.css` — image visualizations
- `tests/` — Node regression tests and real-Chromium MV3 smoke test
- `modules/scanner.js` — image discovery and lazy-load attribute detection

## Completed work (from kanban, 2026-09-12)

- [x] Project setup and initial implementation
- [x] Codebase audit & optimization plan
- [x] Fix image extraction reliability gaps
- [x] Prioritized code optimizations
- [x] Integration tests & validation
- [x] Analyze target page DOM and image loading patterns
- [x] Audit current image extraction and rendering code
- [x] Implement fix to capture all product images
- [x] Reconcile extraction reliability fixes with performance branch

## Open items

- [x] Carousel lazy-source discovery verified against a live willhaben listing.
  - `data-flickity-lazyload`, `data-lazy`, and `data-background-src` remain supported.
  - Fixed loaded thumbnails replacing unloaded full-size carousel candidates.
  - Live listing `1673872360`: all **4/4** full-size images found before carousel navigation,
    including the lazy-only image; all 4 loaded after navigation.
  - Reproduce with `node tests/willhaben-live.cjs`; recorded evidence is in `tests/willhaben-live.json`.

---

# Features

## Current Features

- Scans the current page for images and opens a metadata overlay from the toolbar button.
- Adds a right-click context menu action on images to open the overlay focused on the selected image.
- Detects images from standard `<img>` elements, `srcset`, lazy-load attributes, CSS background images, `<picture>` sources, SVG `<image>` nodes, video posters, query-string image URLs, `noscript` content, shadow DOM, same-origin iframes, blob URLs, and data URLs.
- Excludes this extension's own asset URLs from scan results so internal SVG icons do not appear in the image list.
- Groups matching image variants in the list, shows the largest version by default, and offers a toggle to reveal smaller variants when needed.
- Shows a browsable image list with thumbnails and per-image details.
- Supports sorting by file name, file size, long edge, aspect ratio, average brightness, average saturation, average hue, date, and copyright.
- Supports filtering the image list by JPEG, PNG, SVG, WEBP, GIF, AVIF, HEIF, JXL, BMP, TIFF, and ICO.
- Supports searching by metadata, filename, or full image URL.
- Fielded list search: space-separated terms are ANDed, with `"quoted phrases"`, `-negation`, `field:value` substring matches, numeric comparisons (`iso>800`, `f<=2.8`, `shutter<1/250`, `size>2mb`) and ranges (`focal:24..70`, `date:2023..2024-05`). Fields: camera, make, model, lens, iso, f, shutter/exposure, focal, date, w/width, h/height, mp, size, type/format, copyright, artist, software, title, keywords, host, url, name. Format aliases (`jpg`, `tif`, `heic`) also work as bare terms.
- Loads image metadata on demand from the background service worker.
- Displays core file information such as format, dimensions, file size, HTTP content type, last-modified date, and selected response headers when available.
- Extracts EXIF metadata, including common capture fields like date, camera make/model, lens, aperture, shutter speed, focal length, ISO, white balance, copyright, artist, software, orientation, and GPS coordinates when present.
- Extracts embedded XMP and IPTC fields where supported, including title, description, creator, rights, and keywords.
- Shows Lightroom-style develop adjustments when they are present in embedded XMP metadata.
- Adds extra metadata views for raw EXIF/XMP/IPTC dumps plus image-analysis summaries such as dominant colors, transparency, average color statistics, numeric tone/channel analysis, and structure/balance summaries.
- Parses format-specific details for supported image types, including JPEG, PNG, GIF, WEBP, SVG, AVIF, HEIF, JXL, BMP, TIFF, and ICO.
- Computes average brightness, saturation, and hue from image pixels for list sorting.
- Opens a larger preview view for the selected image, supports fullscreen viewing, and includes preview modes for normal view, false color, focus peaking, and alpha-channel display.
- Includes image analysis scopes with histogram, waveform, and vectorscope views.
- Supports switching between images from the details view using the mouse wheel.
- Keyboard shortcuts while the overlay is open: arrows / j k, Home/End, Page Up/Down to move through the visible list; f / Shift+F fullscreen preview or scope; p / Shift+P preview mode; 1/2/3 and Tab scopes; / or Ctrl/Cmd+F search; v variants; s sort key; o open; c copy URL; d download visible; r rescan; ? shows the shortcut list (defined once in `modules/shortcuts.js`).
- Exports the current visible or filtered scan result as a ZIP archive with the image files plus JSON/CSV metadata summaries via the list-panel download button.
- Remembers sort, search mode and query, type filters, the variants toggle, the last scope and preview mode, and the list width (drag the divider between list and details) across overlay opens and page loads.
- Multi-select in the image list: Ctrl/Cmd+click toggles rows, Shift+click selects a range, Ctrl/Cmd+A selects all visible rows; with two or more selected, a selection bar offers Download (ZIP), Copy URLs, Copy metadata (JSON) and Clear. The selection survives sort/filter/search for rows still visible.
- Click (or Enter/Space on) any metadata key/value row in the details view to copy its value.
- Works on all URLs covered by the extension permissions.

## Planned Features

Possible future items to track here:

1. User-configurable metadata fields and list columns.
2. Additional scan controls, such as domain rules, duplicate grouping, source-type toggles, visible-only scans, and minimum-size filters.
4. Better handling for inaccessible cross-origin resources where browser permissions allow it.
5. More export options, such as extra summary formats and richer scan-source data in exports.
6. Further duplicate detection and grouping, including trickier near-duplicate variants with noisy query strings.
8. Further metadata views, such as deeper scope statistics and additional analysis summaries beyond the current tone/channel and structure readouts.
9. Better list workflows, such as favorites.
10. Additional parser depth for supported formats, including richer TIFF details and cursor-specific handling.
11. OCR support for extracting text from images, with room for future search and export integration.


## Reliability refactor and verification

Implemented in version **0.1.1** on `master`:
- Invalidate stale detail/list work when closing or rescanning; coordinate metadata/color hydration.
- Group variants by resource URL rather than basename, preserving unrelated images.
- Lazy/async thumbnails; shared, time-limited analysis image loading; alpha-weighted averages.
- Scanner base-URI/srcset fixes, nested-root coverage, URL validation and traversal deduplication.
- One GET instead of HEAD + GET; 30-second fetch timeout and 64 MiB per-resource cap.
- Bounded EXIF/container parsing, AVIF channel-depth offsets, lossless WebP alpha hint.
- Spreadsheet-formula escaping in CSV and UTF-8 ZIP filenames.

Run regression tests (Node 22 or newer):
```sh
node --test tests/*.test.cjs tests/*.test.mjs
```
Run the unpacked MV3 extension smoke test in Chromium:
```sh
node tests/browser-smoke.cjs
```
The smoke test uses Playwright from `/home/hermes/tools/pw/package.json` by default;
set `PLAYWRIGHT_PACKAGE` to another absolute Playwright package.json path if needed.
It starts a local fixture server and verifies lazy-carousel discovery, independent
same-name resources, metadata rendering and close/reopen without page errors.
The separate opt-in live test (`node tests/willhaben-live.cjs [listing URL]`) verifies
scanner discovery against actual willhaben markup; it does not exercise the live overlay.

`node tests/browser-sw.cjs` checks the service worker in Chromium against a local server:
list prefix fetches (a Range server sends only the first 64 KiB, and a server that ignores
Range sees its connection closed after the header), ZIP export through Download All
(entry names, skipped HTML and 404 images, progress messages, a second export refused),
and re-injection into a tab left over from before an extension reload. It turns on
developer mode in the test profile (otherwise a reloaded unpacked extension stays disabled).
`IMV_SW_ONLY=a|b|c` runs one scenario, and `IMV_JPEG_FIXTURES` points to a folder with
`Landscape_6.jpg` and `Portrait_1.jpg`. The worker exposes its toolbar and context-menu
handlers as `globalThis.imvClickHandlers` because headless tests can't click either.

### Remaining reliability work
- [x] Cap total ZIP size at 16 MiB including summaries/headers, with a separate 1 MiB metadata working limit; abort clearly on overflow. The documented 192 MiB working-memory budget is an estimate, not a browser heap guarantee.
- [x] Bound metadata hydration to four requests and color analysis to two tasks; use 512-entry LRU caches and cancel queued work on close.
- [x] Verify the actual willhaben carousel against live site markup: 4/4 full-size images found before navigation.


## Testing the extension manually

1. Open `chrome://extensions` and enable **Developer mode**.
2. Choose **Load unpacked** and select this project directory (the directory containing `manifest.json`).
3. If already installed, click **Reload** on Image Metadata Viewer and reload the web page to replace old content scripts.
4. Confirm the extension version is **2612.2**, then click its toolbar button or use the image context menu.

The canonical local branch is `master`. No build or package installation is required.

Release verification: **37 regression tests passed**, unpacked-MV3 Chromium smoke passed,
and the live willhaben scanner test passed. Large exports over the 16 MiB ZIP cap
are intentionally rejected with an instruction to export fewer images.


## Versioning and scope-transition release

- Current version: **2612.2**.
- Version format: `YYMM.#` — two-digit year and month, then a release counter for that month (`2612.1`, `2612.2`, … `2701.1`). Counter starts at 1 each month. Bump `manifest.json` and the version lines here in the same commit.
- Earlier releases used `YYYY.M.D.rev` (`2026.11.2.4`, `2026.12.14.1`, `2026.12.14.2`); `2026.12.14.1` = `2612.1`, `2026.12.14.2` = `2612.2`. Chrome compares versions numerically, so `2612.x` sorts below the old `2026.…` numbers; this only matters for packaged/store updates, not for Load unpacked.
- Preserve the previous preview and scope pixels while the next image decodes; do not dim the whole details panel while fetching.
- Scope animation remains a histogram morph or waveform/vectorscope blend; HQ refinement must not interrupt the transition.
- Scope browser regression: `node tests/browser-scopes.cjs` checks histogram, waveform and vectorscope through both row clicks and mouse-wheel navigation. It samples rendered canvas frames to reject blank frames and abrupt two-frame switches.
- The browser regression reproduced a blank scope frame on the previous committed version (`e206486`) and passes with the fix.

Scope-transition release verification (2026.11): **44 unit/regression tests passed**, all six scope/browser navigation cases passed with intermediate frames and no blank frames, and the unpacked-MV3 smoke test passed.

Canvas readback follow-up: scope and frame-carry contexts request `willReadFrequently: true` at first creation, avoiding the default-context initialization that previously bypassed this hint. Drawing-only fullscreen mirrors keep their normal context.


### Waveform/vectorscope layout-transition follow-up

The expanded real-Chromium regression reproduces an abrupt waveform switch in
`68dbe72` when the next scope canvas has a different backing size (only two distinct
frames), while histogram morphing remains smooth. Run `node tests/browser-scopes.cjs`
for click, wheel, and backing-size-change cases for each scope. The frame probe now
downsamples to 96×48 rather than reading full-size output every animation frame.

The waveform/vectorscope follow-up now scales the previously visible frame to the
new backing size and uses Canvas2D compositing instead of a JavaScript RGBA loop
on every animation frame. Histogram spline morphing is unchanged. The expanded
browser regression passed all **12** cases: click, wheel, resize, and fullscreen-wheel
navigation for each of histogram, waveform and vectorscope, with intermediate
frames and no blank frames.

Waveform/vectorscope release verification: **48 regression tests passed**, all 12 browser scope cases passed, and the unpacked-MV3 smoke test passed. HQ trace refinement also blends instead of snapping after the navigation animation.


## Scrollbar, performance and GPU release

- The metadata sidebar and image list use a thin, transparent-track scrollbar with
  a stable gutter. Space is reserved before overflow, so metadata growth cannot
  shrink/reposition the scope canvas.
- Image analysis reuses the decoded preview, runs at idle time, and caches small
  summaries for 60 seconds (128 entries), instead of decoding another full image.
- Hot detail responses avoid repeated extension IPC; cache is bounded to 24 MiB,
  32 entries and 60 seconds. Transient failures are not cached.
- List rendering reuses existing rows/thumbnails; offscreen rows skip layout/paint.
- `node tests/browser-features.cjs` click-tests fielded search, multi-select with the
  selection bar, click-to-copy, keyboard shortcuts/help and preference restore after reload.
- `node tests/browser-performance.cjs` measures the real unpacked extension with
  three generated 3840×2561 JPEGs and a controlled 20 ms metadata response delay.
  It checks scope width with and without overflowing metadata and measures
  navigation-to-first-scope latency. Set `EXTENSION_PATH` to a comparison checkout,
  `BASELINE=1` for old layout, and `RESULT_PATH` to write JSON evidence.
- Native scrollbars are enabled explicitly in UI tests: Playwright's default
  `--hide-scrollbars` would otherwise hide the layout regression.

## Round 2 fixes

- Parsers: EXIF/TIFF value expansion has a per-parse budget (1024 entries, large values up to ~4 chars per
  source byte, max 4 MiB of JSON). Values beyond it appear as `{ truncated, count, first }` and the EXIF
  object gets `_truncated` counts. `parseTiffInfo` reads only the tags it uses.
- Parsers: BYTE/UNDEFINED EXIF values of 65+ bytes (MakerNote, PrintIM, ...) are returned losslessly as
  `{ bytes, hex }`; text-like tags (ExifVersion, UserComment, ComponentsConfiguration, XP*, GPS
  processing method) keep the number-array form.
- Parsers: XMP extraction is linear (indexOf scans with the same match rules as before) and XMP text
  is capped at 16 MiB per file; real Photoshop XMP (several MiB) still parses completely.
- Parsers: truncated GIF/BMP no longer throw; any parser throw becomes `imageInfo._error` instead of a
  failed metadata response or a missing ZIP entry. AVIF/HEIF `ftyp` size is clamped to 4 KiB.
- List rows read only image headers: `GET_IMAGE_METADATA` with `listOnly: true` asks for
  `Range: bytes=0-65535` (206: size from `Content-Range`; 200: the stream is cancelled once
  the header is complete: JPEG up to SOS, PNG up to IDAT, GIF header, AVIF/HEIF up to the
  `mdat` after `meta`). WebP with EXIF/XMP, TIFF and unknown formats are read in full.
  Prefix results are cached apart from full results. The details view still reads the
  whole file, so every field stays visible there (`modules/prefix-rules.js`).
- Base64 for the preview and the ZIP download uses native `toBase64` or 48 KiB `btoa`
  chunks (12 MiB: about 500 ms down to about 100 ms in Node, identical output).
- ZIP export: one export at a time ("Export already running"), four fetches at a time
  with a 30 s limit per image and a 4-minute total limit (what finished is packed, the
  rest is listed as failed), and `IMV_EXPORT_PROGRESS {done, total}` messages to the tab.
  Non-image bodies (HTML login walls, JSON) are skipped with a reason. Entry names come
  from the URL with the extension of the real file type, are capped at 100 characters
  and deduplicated; `data:` images become `image-<n>.<ext>`.
- Page-created `blob:` URLs can't be read by the extension service worker; they are
  reported as unsupported. The service worker can't send the page's Referer either.
- After an extension update, the toolbar button and context menu re-inject the content
  scripts into tabs that were open before (`scripting` permission). An overlay left on the
  page by the previous version's script is removed first, so only one overlay opens.
- Scopes and preview never keep showing the previous image when the new image's pixels cannot be read
  (cross-origin, over 12 MiB, non-`image/*` type, HTTP error, CSP). The stale frame is cleared and dimmed, and a
  note says `Pixels unavailable: <reason>`. Pixel preview modes fall back to the plain image and say why.
- Full-screen preview shows a canvas copy (no PNG `toDataURL`, which also works for tainted canvases). False colour
  is about 5x faster with identical output.
- Scopes read back only what they draw. The histogram bins the fast sample. Waveform and vectorscope copy only their
  lattice rows (about 2.5 MiB instead of 23 MiB per navigation). GPU traces upload one instanced 6-float record
  per segment. The traces are identical to before (`tests/scopes-round2.test.cjs` compares them with the
  pre-change modules in `tests/fixtures/legacy-8f9a828/`).
- The full-screen scope redraws on `imv-scope-rendered` and during transitions only. The scope settings
  outside-click listener exists only while the panel is open. Closing the overlay releases the scope frame cache
  and the WebGL state.
- Theme variables live on `#imv-overlay-root` instead of the page's `:root`. The backdrop blur is static, and only
  its opacity animates.
- The overlay is isolated from the page (R10). It lives in an open shadow root on `#imv-overlay-host`, a direct child of `<html>`,
  inside a modal `<dialog>`. The dialog is in the browser top layer, so the overlay paints above page modals and fullscreen elements, and an
  `html` filter or transform does not move it. The host resets `all`, forces `direction: ltr` and undoes `html { zoom }`.
  `content.css` and `css/scopes.css` are no longer injected into every page by the manifest. On the first open, the content script
  fetches them as web-accessible resources and adopts them as constructable stylesheets, which later opens reuse. The overlay stays
  hidden until they load. A wheel over the overlay that no overlay scroller can take is cancelled, so the page behind never scrolls;
  page styles are not touched. Shortcut checks use `composedPath()[0]`, because `event.target` at document level is only the host.
  `tests/browser-isolation.cjs` covers this.
- Status line reads "Found N images." (proper plural) without claiming which image is shown.
- Dates: list metadata carries `dateSource` (`exif` | `xmp` | `http`). An HTTP Last-Modified fallback is shown
  as local `YYYY-MM-DD HH:MM`, prefixed "Modified" in list cards and labelled "File modified (server)" in the
  detail Image section (capture dates: "Captured"). The raw header stays visible in "Raw Fetch Info".
- File sizes, percentages and decimal aspect ratios use `Intl.NumberFormat` with the browser locale
  (`ImageMetaShared.formatNumber`), so decimals are consistently commas or dots.
- ZIP export in the overlay: while an export runs, Download All and the selection bar's Download
  show `Exporting 12/40…` and are disabled (re-enabled when it finishes, fails or the overlay closes;
  progress messages after closing are ignored). The status line then reads e.g.
  `ZIP started: 38/40 images (2 failed: not an image, timeout)` with failure reasons grouped
  (`3× timeout`); the export response carries `failureReasons` (one per failed item). A second
  export says `Export already running.` (`modules/export-progress.js`).
