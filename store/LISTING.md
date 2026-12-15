# Chrome Web Store listing — copy/paste source

Upload: `dist/image-metadata-viewer-<version>.zip` (build with `python3 store/package.py`).

## Store listing tab

**Name** (from manifest): Image Metadata Viewer – EXIF, Histogram & Scopes

**Summary** (from manifest description, ≤132 chars):
Inspect every image on a page: EXIF, XMP, IPTC, GPS, colour profile, histogram, waveform and vectorscope. Export as ZIP.

**Category:** Tools  (alternative: Photos)

**Language:** English

**Description:**

```
See everything about the images on any web page — camera, lens, exposure, location, colour profile and real pixel scopes — in one fast, clean viewer.

Click the toolbar button (or right-click an image) and Image Metadata Viewer lists every image on the page, including lazy-loaded, srcset/<picture>, CSS-background and carousel images. Pick one to see its full metadata and live scopes.

PHOTOGRAPHER-FRIENDLY DETAILS
• Summary at a glance: camera and lens, "1/250 s · f/2.8 · ISO 400 · −0.7 EV · 33 mm (50 mm eq.)", capture time with time zone, location, colour profile
• Decoded EXIF: exposure program, metering, flash, white balance, orientation, focal length with 35 mm equivalent
• XMP and IPTC: title, creator, copyright, rating, colour label, keywords, Lightroom develop settings
• GPS coordinates, altitude and direction, with an OpenStreetMap link
• Colour & format: ICC profile name (sRGB, Display P3, Adobe RGB…), bit depth, alpha, JPEG progressive / chroma subsampling / estimated quality
• Complete raw EXIF, XMP, IPTC and HTTP fetch info

SCOPES AND PREVIEW MODES
• Histogram with shadow/highlight clipping indicators, waveform and vectorscope — GPU-accelerated
• Preview modes: false colour, focus peaking, alpha, clipping (blown highlights red, crushed shadows blue), fullscreen
• Image analysis: brightness, saturation, hue, tonal range, contrast, edge density, dominant colours

FIND THE RIGHT IMAGE FAST
• Sort by size, resolution, aspect ratio, date, brightness, saturation, hue…
• Filter by format: JPEG, PNG, WebP, AVIF, HEIF, JPEG XL, GIF, SVG, BMP, TIFF, ICO
• Search with fields: camera:canon iso>800 w>2000 focal:24..70 date:2024 -png
• Groups resized variants of the same image and shows the largest
• Multi-select, copy URLs or metadata as JSON, download as ZIP with JSON/CSV summaries
• Keyboard shortcuts for everything (press ? in the viewer)

PRIVATE BY DESIGN
• No accounts, no tracking, no analytics, no servers. Everything runs in your browser.
• Images are read straight from the website that hosts them, only when you open the viewer.
• Open source (MIT): https://github.com/CuckCodingClan/chrome-image-meta-viewer
```

**Graphic assets** (in `dist/store-assets/` after `node store/assets.cjs`):
- Store icon 128×128: `icons/icon128.png`
- Screenshots 1280×800: `screenshot-1-overview.png` … `screenshot-5-*.png`
- Small promo tile 440×280: `promo-small-440x280.png`
- Marquee 1400×560 (optional): `promo-marquee-1400x560.png`

**Official URL:** none (needs a verified domain) — leave empty.
**Homepage URL:** https://github.com/CuckCodingClan/chrome-image-meta-viewer
**Support URL:** https://github.com/CuckCodingClan/chrome-image-meta-viewer/issues
**Mature content:** No

## Privacy practices tab

**Single purpose:**
```
Show the metadata (EXIF, XMP, IPTC, dimensions, colour profile) and pixel scopes (histogram, waveform, vectorscope) of the images on the web page the user is viewing, and let the user export them.
```

**Permission justifications:**

- **host permission (<all_urls>):**
```
The user can open the viewer on any website. The extension needs to read the page to list its images and fetch those images from their hosts (often a different CDN domain) to parse metadata and compute histograms. Nothing runs or is fetched until the user clicks the toolbar button or the context-menu entry.
```
- **contextMenus:**
```
Adds "View image metadata" to the right-click menu on images, opening the viewer on that image.
```
- **downloads:**
```
Saves the ZIP export (selected images plus a JSON/CSV metadata summary) that the user explicitly requests.
```
- **scripting:**
```
After the extension is installed or updated, tabs that were already open have no content script. When the user clicks the toolbar button in such a tab, the extension injects its own packaged content scripts so the viewer opens without a page reload. No remote code is injected.
```
- **storage:**
```
Saves the user's viewer settings (sort, search, filters, scope and preview mode, list width) locally on the device.
```

**Remote code:** No, I am not using remote code.

**Data usage:** tick nothing in "collects" (the extension collects no user data). Certify all three:
- I do not sell or transfer user data to third parties, outside of the approved use cases
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:**
https://github.com/CuckCodingClan/chrome-image-meta-viewer/blob/main/PRIVACY.md

## Distribution tab

- Visibility: **Public**
- Regions: all regions
- Pricing: free
