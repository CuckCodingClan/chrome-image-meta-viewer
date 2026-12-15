#!/usr/bin/env python3
"""Generate the demo photos used for store screenshots (store/assets.cjs).

All images are synthetic (no third-party photos). Each JPEG carries realistic camera EXIF,
GPS, XMP (title, keywords, rating, place) and an sRGB ICC profile.
Requires Pillow. Usage: python3 store/demo/make_demo.py
"""
import math
import os
import random

from PIL import Image, ImageCms, ImageDraw, ImageFilter
from PIL.TiffImagePlugin import IFDRational as R

HERE = os.path.dirname(os.path.abspath(__file__))


def scene(w, h, seed, palette, sun=True, mountains=3, water=False):
    r = random.Random(seed)
    im = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(im)
    top, mid, bot = palette
    for y in range(h):
        t = y / h
        a, b, k = (top, mid, t / .55) if t < .55 else (mid, bot, (t - .55) / .45)
        d.line([(0, y), (w, y)], fill=tuple(int(a[i] + (b[i] - a[i]) * k) for i in range(3)))
    if sun:
        cx, cy, rad = int(w * r.uniform(.6, .8)), int(h * r.uniform(.25, .4)), int(h * .07)
        for g in range(6, 0, -1):
            e = rad * g // 2 + rad
            d.ellipse([cx - e, cy - e, cx + e, cy + e],
                      fill=tuple(min(255, int(mid[i] * .5 + 127 * (1 - g / 7) + 20)) for i in range(3)))
        d.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], fill=(255, 246, 225))
    for m in range(mountains):
        base, amp, shade = h * (.55 + m * .09), h * (.18 - m * .04), 40 + m * 28
        pts = [(0, h)] + [(x, base - amp * abs(math.sin(x / w * math.pi * (1.6 + m * .7) + seed + m)) - r.uniform(0, amp * .15))
                          for x in range(0, w + 40, 40)] + [(w, h)]
        col = tuple(max(0, int(c * (.35 + m * .12))) for c in bot)
        d.polygon(pts, fill=tuple(min(255, v + shade // 3) for v in col))
    if water:
        for y in range(int(h * .8), h, 3):
            d.line([(0, y), (w, y)], fill=tuple(int(v * .6) for v in mid))
    return im.filter(ImageFilter.GaussianBlur(1.1))


def dms(v):
    v = abs(v)
    deg, rem = int(v), (abs(v) - int(v)) * 60
    return (R(deg, 1), R(int(rem), 1), R(round((rem - int(rem)) * 6000), 100))


def save(im, name, cam, lens, exp, f, iso, ev, focal, f35, dt, off, gps, title, kw, rating, city, country, quality=90, prog=False):
    ex = Image.Exif()
    ex[0x010f], ex[0x0110] = cam
    ex[0x0131] = "Lightroom Classic 14.1"
    ex[0x0132] = dt
    ex[0x013b] = "Demo Photographer"
    ex[0x8298] = "© 2026 Demo Photographer".encode("utf-8")  # UTF-8, as cameras and Lightroom write it
    e = ex.get_ifd(0x8769)
    e.update({0x829a: R(*exp), 0x829d: R(int(f * 10), 10), 0x8827: iso, 0x9003: dt, 0x9011: off, 0x9204: R(*ev),
              0x9207: 5, 0x9209: 16, 0x920a: R(focal, 1), 0xa405: f35, 0xa403: 0, 0x8822: 3,
              0xa434: lens[1], 0xa433: lens[0], 0xa001: 1})
    lat, lon, alt = gps
    ex.get_ifd(0x8825).update({1: "N" if lat >= 0 else "S", 2: dms(lat), 3: "E" if lon >= 0 else "W", 4: dms(lon), 5: 0, 6: R(alt, 1)})
    lis = "".join(f"<rdf:li>{k}</rdf:li>" for k in kw)
    xmp = ('<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/">'
           '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description '
           'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" '
           f'xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmp:Rating="{rating}" photoshop:City="{city}" '
           f'photoshop:Country="{country}"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">{title}</rdf:li></rdf:Alt>'
           f'</dc:title><dc:subject><rdf:Bag>{lis}</rdf:Bag></dc:subject></rdf:Description></rdf:RDF></x:xmpmeta>'
           '<?xpacket end="w"?>').encode()
    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    im.save(os.path.join(HERE, name), "JPEG", quality=quality, exif=ex.tobytes(), icc_profile=icc, xmp=xmp,
            progressive=prog, subsampling=0 if quality >= 92 else 2)


def main():
    save(scene(2400, 1600, 1, ((38, 64, 120), (236, 150, 96), (70, 52, 60)), water=True), "alpine-dusk.jpg",
         ("FUJIFILM", "X-T5"), ("FUJIFILM", "XF16-55mmF2.8 R LM WR"), (1, 125), 5.6, 160, (-1, 3), 23, 35,
         "2026:08:14 20:31:07", "+02:00", (47.5162, 14.0122, 1890), "Alpine dusk", ["alps", "dusk", "mountains", "austria"],
         5, "Schladming", "Austria", 92, True)
    save(scene(1800, 2400, 2, ((90, 150, 210), (180, 210, 235), (40, 80, 60)), sun=False, mountains=2), "forest-ridge.jpg",
         ("SONY", "ILCE-7RM5"), ("SONY", "FE 24-70mm F2.8 GM II"), (1, 320), 8, 100, (0, 1), 35, 35,
         "2026:06:02 10:12:44", "+02:00", (46.8523, 15.2361, 1120), "Forest ridge", ["forest", "summer", "styria"],
         4, "Deutschlandsberg", "Austria")
    save(scene(2400, 1350, 3, ((18, 22, 48), (120, 60, 110), (20, 20, 30)), mountains=1), "city-night.jpg",
         ("Canon", "Canon EOS R6m2"), ("Canon", "RF35mm F1.8 MACRO IS STM"), (1, 60), 1.8, 3200, (-2, 3), 35, 35,
         "2026:11:28 18:05:51", "+01:00", (47.0707, 15.4395, 353), "Graz after sunset", ["city", "night", "graz"],
         3, "Graz", "Austria", 88)
    save(scene(2000, 2000, 4, ((250, 200, 140), (250, 170, 120), (120, 80, 60)), mountains=2), "desert-light.jpg",
         ("NIKON CORPORATION", "NIKON Z 8"), ("NIKON", "NIKKOR Z 70-200mm f/2.8 VR S"), (1, 1000), 4, 64, (1, 3), 135, 135,
         "2026:03:19 16:48:02", "-07:00", (36.0544, -112.1401, 2130), "Canyon light", ["desert", "canyon"],
         4, "Grand Canyon", "USA", 91)
    for i, (seed, pal) in enumerate([(5, ((60, 90, 140), (200, 200, 210), (80, 90, 70))),
                                     (6, ((30, 40, 70), (90, 120, 170), (30, 40, 50))),
                                     (7, ((140, 180, 220), (230, 220, 200), (110, 100, 80)))]):
        scene(1600, 1067, seed, pal, mountains=2).save(os.path.join(HERE, f"web-{i + 1}.webp"), "WEBP", quality=82)
    logo = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    d = ImageDraw.Draw(logo)
    d.rounded_rectangle([40, 40, 472, 472], 90, fill=(46, 52, 59, 255))
    d.ellipse([140, 140, 372, 372], fill=(255, 190, 60, 230))
    logo.save(os.path.join(HERE, "logo.png"))


if __name__ == "__main__":
    main()
