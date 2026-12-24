# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The page's own tone curve, so a path-traced still and the live picture agree.

    uv run --with numpy --with pillow --with OpenEXR python world/blender/bolt_tone.py IN.exr OUT.png EXPOSURE
"""
import sys

import numpy as np
import OpenEXR
from PIL import Image

# src/world/shaders/common.ts holds the same numbers for the page.
AGX_IN = np.array([[0.49118, 0.10471, 0.07966], [0.27925, 0.65311, 0.17490], [0.10625, 0.11957, 0.62231]])
AGX_MIX = np.array([[1.10739, -0.01227, -0.03348], [0.06471, 1.17638, 0.00478], [0.04327, 0.00207, 1.26184]])
AGX_OUT = np.array([[1.57159, -0.18131, -0.11443], [-0.64637, 1.11901, -0.26316], [-0.20483, -0.05631, 1.08860]])


def read(path):
    """Linear RGB as float32."""
    with OpenEXR.File(path) as f:
        channels = f.channels()
        if "RGB" in channels:
            return channels["RGB"].pixels.astype(np.float32)
        if "RGBA" in channels:
            return channels["RGBA"].pixels[..., :3].astype(np.float32)
        return np.stack([channels[c].pixels for c in "RGB"], -1).astype(np.float32)


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - 0.055)


def agx(linear, exposure=1.0):
    """Scene-linear to display sRGB, 0..1: AgX with the Medium High Contrast look."""
    x = (np.log2(np.maximum(linear * exposure @ AGX_IN, 1e-10)) + 2.08861) * 0.152746
    room = np.where(x >= 0, 1.17745 - 0.53387, 0.53387)
    bend = np.where(x >= 0, 1.18233, 2.35369)
    u = x / room
    curve = 0.53387 + room * u / (1 + np.abs(u) ** bend) ** (1 / bend)
    return srgb(np.maximum(curve @ AGX_MIX, 0) ** 2.4 @ AGX_OUT)


if __name__ == "__main__":
    picture = read(sys.argv[1])
    print("mean", picture.mean((0, 1)), "p50", np.median(picture), "p99", np.percentile(picture, 99))
    Image.fromarray((agx(picture, float(sys.argv[3])) * 255 + 0.5).astype(np.uint8)).save(sys.argv[2])
