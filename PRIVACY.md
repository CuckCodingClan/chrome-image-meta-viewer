# Privacy policy — Image Metadata Viewer

_Last updated: 2026-12-15_

Image Metadata Viewer is a browser extension that shows information about the images on the
web page you are viewing. It is open source:
https://github.com/CuckCodingClan/chrome-image-meta-viewer

## What the extension does with data

- **No collection.** The extension does not collect, store on a server, sell, share or transmit
  any personal data, browsing history, page content or usage analytics. It has no server and
  contains no analytics, tracking, advertising or remote code.
- **Images you inspect.** When you open the viewer on a page, the extension reads that page to
  find its images and downloads those images (or the first bytes of each) directly from the
  website that hosts them, exactly as the page itself does, to read their metadata (EXIF, XMP,
  IPTC, dimensions, colour profile) and compute histograms. This happens only when you click the
  toolbar button or the image context-menu entry. The results are shown in the viewer and kept in
  memory only while it is open.
- **Settings.** Your viewer preferences (sort order, search text, filters, scope and preview
  mode, list width) are saved with `chrome.storage.local` on your own device. They are never
  sent anywhere. Uninstalling the extension deletes them.
- **Downloads.** When you use "Download", the selected images and a metadata summary are saved
  as a ZIP file to your computer through Chrome's downloads API. Nothing is uploaded.
- **Map links.** If an image contains GPS coordinates, the viewer can show an "Open in map"
  link. Clicking it opens OpenStreetMap in a new tab with those coordinates; nothing is sent
  unless you click.

## Permissions

| Permission | Why |
|---|---|
| Access to all websites (`<all_urls>`) | To find images on whatever page you choose to inspect and to fetch those images from their hosts for metadata. |
| `contextMenus` | Adds "View image metadata" to the right-click menu of images. |
| `downloads` | Saves the ZIP export you request. |
| `scripting` | Re-attaches the viewer to tabs that were open before the extension was installed or updated. |
| `storage` | Remembers your viewer settings on your device. |

## Contact

Questions or concerns: open an issue at
https://github.com/CuckCodingClan/chrome-image-meta-viewer/issues
