# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""facade.py OUT_DIR WORK_DIR: four kinds of Swiss facade, painted as a sheet of window bays.

One bay is 3.0 m wide and one storey 2.95 m high. Every kind has four bays by four storeys that differ, so the
repeat does not show. Colour is reflectance (sRGB); alpha is 0 on render, which each house tints, about 0.5 on
fixed parts and 1 on glass. `facade.webp` holds the kinds in two by two; `facade-K.png` are for Blender.
"""
import sys

import cv2
import numpy as np
from PIL import Image

W, H, PX = 3.0, 2.95, 512  # painted at twice the size, then halved


class Bay:
    def __init__(self, rng):
        self.rng = rng
        self.colour = np.full((PX, PX, 3), 0.80, "f4")
        self.mask = np.zeros((PX, PX), "f4")
        self.shade = np.ones((PX, PX), "f4")

    def rect(self, x0, y0, x1, y1):
        """Metres from the left and from the floor to pixels."""
        c = lambda v, s: int(np.clip(round(v / s * PX), 0, PX))
        return slice(PX - c(y1, H), PX - c(y0, H)), slice(c(x0, W), c(x1, W))

    def fill(self, box, colour, mask):
        r = self.rect(*box)
        self.colour[r] = colour
        self.mask[r] = mask

    def drop(self, box, strength, reach):
        """Soft occlusion below and beside something that sticks out or in."""
        soft = np.zeros((PX, PX), "f4")
        soft[self.rect(*box)] = 1
        soft = cv2.GaussianBlur(soft, (0, 0), reach / W * PX)
        self.shade *= 1 - strength * soft

    def glass(self, x0, y0, x1, y1, leaves, frame=(0.86, 0.86, 0.84), bar=0.045, transom=None):
        rng = self.rng
        inside = np.array([0.055, 0.06, 0.065]) * rng.uniform(0.6, 1.8)
        self.fill((x0, y0, x1, y1), frame, 0.5)
        width = (x1 - x0 - bar) / leaves
        curtain = rng.random()
        for i in range(leaves):
            a, b = x0 + bar + i * width, x0 + (i + 1) * width
            self.fill((a, y0 + bar, b, y1 - bar), inside, 1)
            if curtain < 0.45:
                w = (b - a) * rng.uniform(0.2, 0.5)
                side = a if i == 0 else b - w
                self.fill((side, y0 + bar, side + w, y1 - bar), np.array([0.42, 0.41, 0.38]) * rng.uniform(0.7, 1.1), 0.86)
            elif curtain < 0.6:
                low = y1 - bar - (y1 - y0) * rng.uniform(0.2, 0.7)
                self.fill((a, low, b, y1 - bar), np.array([0.5, 0.49, 0.46]), 0.8)
        if transom:
            self.fill((x0, transom, x1, transom + bar), frame, 0.5)
        self.drop((x0, y1 - 0.13, x1, y1), 0.55, 0.05)
        self.drop((x0, y0, x0 + 0.05, y1), 0.35, 0.04)

    def done(self):
        rng = self.rng
        grain = cv2.GaussianBlur(rng.normal(size=(PX, PX)).astype("f4"), (0, 0), 1.6) * 0.05
        streak = cv2.GaussianBlur(rng.normal(size=(PX, PX)).astype("f4"), (0, 0), sigmaX=5, sigmaY=90) * 0.5
        wall = np.clip(1 - self.mask * 2, 0, 1)
        tone = 1 + (grain + streak * 0.35) * wall
        rgb = np.clip(self.colour * (self.shade * tone)[..., None], 0, 1)
        half = lambda a: cv2.resize(a, (PX // 2, PX // 2), interpolation=cv2.INTER_AREA)
        return np.concatenate([half(rgb), half(self.mask)[..., None]], -1)


def classic(rng, shutter):
    b = Bay(rng)
    b.fill((0, 0, W, 0.10), (0.74, 0.72, 0.67), 0.2)
    b.drop((0, 0.0, W, 0.03), 0.3, 0.05)
    x0, x1, y0, y1 = 0.95, 2.05, 0.85, 2.45
    b.fill((x0 - 0.13, y0 - 0.12, x1 + 0.13, y1 + 0.13), (0.72, 0.70, 0.64), 0.35)
    b.fill((x0 - 0.2, y0 - 0.16, x1 + 0.2, y0 - 0.06), (0.76, 0.74, 0.68), 0.35)
    b.drop((x0 - 0.2, y0 - 0.26, x1 + 0.2, y0 - 0.16), 0.35, 0.05)
    b.glass(x0, y0, x1, y1, 2, transom=1.95)
    if rng.random() < 0.9:
        for a in (x0 - 0.70, x1 + 0.14):
            b.fill((a, y0, a + 0.56, y1), shutter, 0.5)
            for k in range(22):
                y = y0 + 0.06 + k * (y1 - y0 - 0.1) / 22
                b.fill((a + 0.06, y, a + 0.50, y + 0.022), np.array(shutter) * 0.62, 0.5)
            b.drop((a, y0 - 0.06, a + 0.56, y0), 0.3, 0.04)
    return b.done()


def balcony(rng, railing):
    b = Bay(rng)
    b.glass(0.2, 0.05, 1.75, 2.35, 2, (0.80, 0.80, 0.78))
    b.glass(1.95, 0.95, 2.85, 2.35, 1, (0.80, 0.80, 0.78))
    b.drop((0, 2.3, W, H), 0.75, 0.16)
    b.drop((0, 1.6, W, H), 0.35, 0.3)
    b.fill((0, 0, W, 0.24), (0.70, 0.69, 0.66), 0.3)
    b.fill((0, 0.30, W, 1.05), railing, 0.45)
    for k in range(11):
        x = k * W / 10
        b.fill((x - 0.012, 0.24, x + 0.012, 1.10), np.array(railing) * 0.6, 0.5)
    b.fill((0, 1.05, W, 1.12), (0.55, 0.55, 0.54), 0.5)
    if rng.random() < 0.3:
        tint = [(0.75, 0.62, 0.36), (0.70, 0.30, 0.16), (0.78, 0.76, 0.68)][rng.integers(3)]
        b.fill((0.05, 1.95, W - 0.05, 2.45), tint, 0.5)
        b.drop((0, 1.8, W, 1.95), 0.5, 0.08)
    if rng.random() < 0.4:
        for _ in range(26):
            x, y, r = rng.uniform(0.1, 2.9), rng.uniform(1.0, 1.35), rng.uniform(0.04, 0.12)
            b.fill((x - r, y - r, x + r, y + r), np.array([0.10, 0.20, 0.06]) * rng.uniform(0.6, 1.6), 0.5)
    return b.done()


def modern(rng):
    b = Bay(rng)
    wide = rng.random() < 0.6
    dark = (0.12, 0.125, 0.13)
    b.glass(0.35, 0.10, 2.65 if wide else 1.6, 2.45, 2 if wide else 1, dark, 0.055)
    if rng.random() < 0.35:
        y = rng.uniform(1.0, 2.1)
        for k in range(int((2.45 - y) / 0.07)):
            b.fill((0.40, y + k * 0.07, (2.6 if wide else 1.55), y + k * 0.07 + 0.045), (0.60, 0.60, 0.59), 0.5)
    b.fill((0.35, 0.10, 2.65 if wide else 1.6, 0.14), (0.4, 0.4, 0.4), 0.5)
    return b.done()


def plain(rng):
    b = Bay(rng)
    if rng.random() < 0.4:
        x = rng.uniform(0.6, 1.6)
        b.fill((x - 0.06, 1.05, x + 0.76, 2.31), (0.74, 0.73, 0.69), 0.35)
        b.glass(x, 1.1, x + 0.7, 2.25, 1)
    return b.done()


def main():
    out, work = sys.argv[1:3]
    rng = np.random.default_rng(21)
    shutters = [(0.10, 0.17, 0.12), (0.30, 0.31, 0.30), (0.10, 0.17, 0.12), (0.27, 0.14, 0.09)]
    rails = [(0.62, 0.62, 0.60), (0.42, 0.43, 0.44), (0.62, 0.62, 0.60), (0.42, 0.43, 0.44)]
    make = [lambda r, c: classic(rng, shutters[0]), lambda r, c: balcony(rng, rails[r % 2]), lambda r, c: modern(rng), lambda r, c: plain(rng)]
    sheets = []
    for kind, paint in enumerate(make):
        sheet = np.concatenate([np.concatenate([paint(r, c) for c in range(4)], 1) for r in range(4)], 0)
        data = (sheet * 255 + 0.5).astype("u1")
        Image.fromarray(data).save(f"{work}/facade-{kind}.png")
        sheets.append(data)
    full = np.concatenate([np.concatenate(sheets[:2], 1), np.concatenate(sheets[2:], 1)], 0)
    Image.fromarray(full).save(f"{out}/facade.webp", quality=76, method=6, exact=True, alpha_quality=70)
    small = cv2.resize(full, (1024, 1024), interpolation=cv2.INTER_AREA)
    Image.fromarray(small).save(f"{out}/facade-s.webp", quality=74, method=6, exact=True, alpha_quality=70)


main()
