# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Casts Fragment Mono as a distance field: public/world/point/type.webp, one cell per ASCII character
and, in the last cell, an empty box for every other one.

    uv run --no-project --with fonttools --with brotli --with numpy --with pillow python world/point/type.py

A cell is 64 x 128 texels, 16 to a row from U+0020. The advance spans texels 2..62, the baseline sits 30 texels above
the cell's lower edge. Values run linearly from +SPREAD outside to -SPREAD inside, in em. src/world/levels/point/type.ts
holds the same numbers.
"""
from pathlib import Path

import numpy as np
from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont
from PIL import Image

HERE = Path(__file__).resolve().parent
FONT = HERE / "../../../../packages/brand/fonts/fragment-mono-latin.woff2"
OUT = HERE / "../../public/world/point/type.webp"
CELL_W, CELL_H, PAD, BASE, COLS, ROWS = 64, 128, 2, 30, 16, 6
SPREAD = 0.12
ADVANCE = 0.618
PX_EM = (CELL_W - 2 * PAD) / ADVANCE


class Flat(BasePen):
    """Outlines as line segments, curves cut into 24 pieces."""

    def __init__(self, glyphs):
        super().__init__(glyphs)
        self.segments, self.at, self.start = [], None, None

    def _moveTo(self, p):
        self.at = self.start = p

    def _lineTo(self, p):
        if p != self.at:
            self.segments.append((self.at, p))
        self.at = p

    def _qCurveToOne(self, c, p):
        a = self.at
        for i in range(1, 25):
            t = i / 24
            self._lineTo(tuple((1 - t) ** 2 * a[k] + 2 * t * (1 - t) * c[k] + t * t * p[k] for k in (0, 1)))

    def _closePath(self):
        self._lineTo(self.start)


def field(segments):
    """Signed distance in em at every texel centre, negative inside (non-zero winding)."""
    x = (np.arange(CELL_W) + 0.5 - PAD) / PX_EM
    y = (CELL_H - np.arange(CELL_H) - 0.5 - BASE) / PX_EM
    px, py = np.meshgrid(x, y)
    if not segments:
        return np.full(px.shape, SPREAD)
    best, winding = np.full(px.shape, 9.0), np.zeros(px.shape, int)
    for (ax, ay), (bx, by) in np.array(segments, float) / 1000:
        dx, dy = bx - ax, by - ay
        t = np.clip(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy), 0, 1)
        best = np.minimum(best, np.hypot(px - ax - t * dx, py - ay - t * dy))
        side = dx * (py - ay) - (px - ax) * dy
        winding += ((ay <= py) & (by > py) & (side > 0)).astype(int) - ((ay > py) & (by <= py) & (side < 0))
    return np.where(winding != 0, -best, best)


def main():
    font = TTFont(FONT)
    cmap, glyphs = font.getBestCmap(), font.getGlyphSet()
    sheet = np.full((ROWS * CELL_H, COLS * CELL_W), 255, np.uint8)
    for code in range(32, 127):
        pen = Flat(glyphs)
        glyphs[cmap[code]].draw(pen)
        value = np.clip(0.5 + field(pen.segments) / (2 * SPREAD), 0, 1)
        row, col = divmod(code - 32, COLS)
        sheet[row * CELL_H:(row + 1) * CELL_H, col * CELL_W:(col + 1) * CELL_W] = np.round(value * 255)
    # Clockwise outside, the other way round inside.
    corners = [[(90, 0), (90, 700), (528, 700), (528, 0)], [(150, 60), (468, 60), (468, 640), (150, 640)]]
    box = [(ring[i], ring[(i + 1) % 4]) for ring in corners for i in range(4)]
    sheet[-CELL_H:, -CELL_W:] = np.round(np.clip(0.5 + field(box) / (2 * SPREAD), 0, 1) * 255)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(sheet).convert("RGB").save(OUT, lossless=True, quality=100, method=6)
    print(OUT, sheet.shape, OUT.stat().st_size)


main()
