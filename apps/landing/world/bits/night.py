# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Packs land.f32 of night.mjs and the lamps of stop `site` into the two pictures on the lit bit, north up.

land.webp: light, square root of value / LAND. lamps.webp: red the lamps where they really stand, green the mountains without the haze over them, blue the lamps
near the rim that red leaves out, which come up before the site level takes over. Square roots as well.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

WORLD = Path(__file__).resolve().parents[2] / "public" / "world"
LAND = 0.12  # the brightest value kept, the same number is in src/world/levels/bits/die.glsl.ts
LAMPS = 1024
FADE = 0.42  # share of the way to the middle over which the lamps thin out

out = WORLD / "bits"
light = np.fromfile(Path(sys.argv[1]) / "land.f32", np.float32)
size = round((light.size / 4) ** 0.5)
light = light.reshape(size, size, 4)[::-1, :, :3]
print("light: median", np.median(light, (0, 1)), "99%", np.percentile(light, 99, (0, 1)))
land = (np.sqrt(np.clip(light / LAND, 0, 1)) * 255 + 0.5).astype(np.uint8)
Image.fromarray(land).resize((512, 512), Image.LANCZOS).save(out / "land.webp", quality=88, method=6)

# Eight bytes a lamp: x and z as uint16 across the ground, height, strength, warmth. See site/lamps.ts.
lamps = np.fromfile(WORLD / "site" / "lamps-wide.bin", np.uint8).reshape(-1, 8)
at = lamps[:, :4].copy().view("<u2") / 65535 * LAMPS - 0.5
power = (lamps[:, 6] / 255.0) ** 2 * 4 + 0.12


def drift(points, cells, seed):
    """Smooth noise in -1..1 over the ground, `cells` swells across."""
    grid = np.random.default_rng(seed).uniform(-1, 1, (cells + 2, cells + 2))
    p = points / LAMPS * cells
    c = np.clip(p.astype(int), 0, cells)
    f = p - c
    f = f * f * (3 - 2 * f)
    x, z = c.T
    top = grid[z, x] * (1 - f[:, 0]) + grid[z, x + 1] * f[:, 0]
    low = grid[z + 1, x] * (1 - f[:, 0]) + grid[z + 1, x + 1] * f[:, 0]
    return top * (1 - f[:, 1]) + low * f[:, 1]


# The survey of the lamps is a rectangle. A fade along its sides would show it, so they thin out one by one towards a
# rounded outline with bays and headlands that stays inside it.
low, high = at.min(axis=0), at.max(axis=0)
aside = np.abs((at - (low + high) / 2) / ((high - low) / 2))
round_ = 1 - (aside**2.4).sum(axis=1) ** (1 / 2.4)
bays = 0.13 * drift(at, 7, 3) + 0.07 * drift(at, 19, 4)
clear = np.clip((round_ - 0.06 + bays) / FADE, 0, 1) * np.clip((1 - aside.max(axis=1)) / 0.12, 0, 1)
random = np.random.default_rng(1).random(len(at))
stay = np.clip((clear - random * 0.8) / 0.2, 0, 1)
# The site level's own way at the sides, with its own dice, see src/world/levels/site/lamps.ts.
place = (lamps[:, :4].copy().view("<u2") / 65535 * 2 - 1).astype(np.float32)
own = np.modf(np.sin(place @ np.float32([12.9898, 78.233])) * np.float32(43758.5453))[0] % 1
later = np.clip((np.clip((1 - aside.max(axis=1)) / 0.3, 0, 1) - own * 0.8) / 0.2, 0, 1)


def drawn(powers):
    """The lamps as small round spots, light added up."""
    glow = np.zeros((LAMPS + 16, LAMPS + 16))
    for (x, z), p in zip(at, powers):
        if p <= 0:
            continue
        wide = 0.5 + 0.11 * p
        c, r = round(x), round(z)
        gx = np.exp(-((np.arange(c - 4, c + 5) - x) ** 2) / (2 * wide * wide))
        gz = np.exp(-((np.arange(r - 4, r + 5) - z) ** 2) / (2 * wide * wide))
        glow[r + 4 : r + 13, c + 4 : c + 13] += np.outer(gz, gx) * (0.05 * min(1, p / 0.12) + 0.055 * p * p)
    return np.clip(glow[8:-8, 8:-8], 0, 1)


inner = drawn(power * stay)
grey = light.mean(axis=2)
# The mean over a sixteenth of the ground: what is brighter than that is snow, not haze.
haze = Image.fromarray(grey.astype(np.float32)).resize((16, 16), Image.BOX).resize((size, size), Image.BICUBIC)
relief = np.clip(grey / np.asarray(haze) - 0.8, 0, 1.2) / 1.2
# Towards the rim the twilight hides the ground.
far = np.linspace(-1, 1, size)
relief *= np.clip((1 - np.maximum(np.abs(far)[None, :], np.abs(far)[:, None])) / 0.12, 0, 1)
relief = np.asarray(Image.fromarray(relief.astype(np.float32)).resize((LAMPS, LAMPS), Image.LANCZOS))
both = np.stack([inner, np.clip(relief, 0, 1), np.clip(drawn(power * np.maximum(stay, later)) - inner, 0, 1)], axis=2)
picture = (np.sqrt(both) * 255 + 0.5).astype(np.uint8)
print("lamps: mean", both.mean((0, 1)))
Image.fromarray(picture).save(out / "lamps.webp", quality=72, method=6)
for name in ("land.webp", "lamps.webp"):
    print(name, f"{(out / name).stat().st_size / 1000:.0f} kB")
