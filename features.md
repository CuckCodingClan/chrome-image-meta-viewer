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
- Exports the current visible or filtered scan result as a ZIP archive with the image files plus JSON/CSV metadata summaries via the list-panel download button.
- Works on all URLs covered by the extension permissions.

## Planned Features

Possible future items to track here:

1. User-configurable metadata fields and list columns.
2. Additional scan controls, such as domain rules, duplicate grouping, source-type toggles, visible-only scans, and minimum-size filters.
3. Saved preferences for sort, filter, search, and panel layout.
4. Better handling for inaccessible cross-origin resources where browser permissions allow it.
5. More export options, such as extra summary formats and richer scan-source data in exports.
6. Further duplicate detection and grouping, including trickier near-duplicate variants with noisy query strings.
7. Richer search, such as format aliases, dimension-aware matching, and fielded search for camera/lens/ISO-style queries.
8. Further metadata views, such as deeper scope statistics and additional analysis summaries beyond the current tone/channel and structure readouts.
9. Better list workflows, such as multi-select, favorites, bulk actions, and quick-copy actions beyond the current grouped-variant controls.
10. Additional parser depth for supported formats, including richer TIFF details and cursor-specific handling.
11. More keyboard shortcuts and navigation controls for common power-user actions.
12. OCR support for extracting text from images, with room for future search and export integration.
