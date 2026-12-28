# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""plate.py PICTURE.png OUT_DIR [NO_SUN.png WORK_DIR]: the still as plate.avif (2560 wide) and plate-s.avif (1280 wide).

plate-p.avif and plate-p-s.avif are its middle for upright screens. These two stops keep their pose there (no
`upright` in journey.ts), so the screen shows that part and nothing else, up to four wide and five high.

`plate.py upright PICTURE.png OUT_DIR` writes only those two: for the site they are drawn with the lamps a phone loads.

With the picture without sun it also writes WORK_DIR/plate-light.exr and plate-sunlight.exr: all the light of the
still and the sun's part of it, half size, linear, for the clouds in src/world/life that take it away.
"""
import os
import subprocess
import sys

import cv2
import numpy as np
import OpenEXR
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "blender"))
from bolt_tone import AGX_IN, AGX_MIX, AGX_OUT  # noqa: E402

# Bytes a still may have.
MOST = 300_000


def linear(path):
    """Scene light of a picture the page has drawn: its tone curve backwards."""
    c = np.asarray(Image.open(path).convert("RGB"), "f4") / 255
    c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    y = np.maximum(c @ np.linalg.inv(AGX_OUT), 0) ** (1 / 2.4) @ np.linalg.inv(AGX_MIX) - 0.53387
    room = np.where(y >= 0, 1.17745 - 0.53387, 0.53387)
    bend = np.where(y >= 0, 1.18233, 2.35369)
    w = np.minimum(np.abs(y) / room, 0.985)
    x = np.sign(y) * room * w / (1 - w ** bend) ** (1 / bend)
    return np.maximum(2.0 ** (x / 0.152746 - 2.08861) @ np.linalg.inv(AGX_IN), 0).astype("f4")


def float_file(path, picture):
    half = cv2.resize(picture, (picture.shape[1] // 2, picture.shape[0] // 2), interpolation=cv2.INTER_AREA).astype("f2")
    with OpenEXR.File({"compression": OpenEXR.ZIP_COMPRESSION, "type": OpenEXR.scanlineimage}, {"RGB": half}) as file:
        file.write(path)


def encode(picture, path, crf):
    """AVIF with chroma at full size. Luma and chroma are rounded here: Pillow's writer tints dark pictures green."""
    red, green, blue = np.moveaxis(np.asarray(picture, "f8"), 2, 0)
    luma = 0.299 * red + 0.587 * green + 0.114 * blue
    planes = np.stack([luma, (blue - luma) / 1.772 + 128, (red - luma) / 1.402 + 128]).round().clip(0, 255).astype("u1")
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv444p", "-s", f"{picture.width}x{picture.height}",
         "-color_range", "pc", "-i", "-", "-frames:v", "1", "-c:v", "libaom-av1", "-still-picture", "1", "-crf", str(crf),
         "-b:v", "0", "-cpu-used", "4", "-color_range", "pc", "-colorspace", "smpte170m", "-color_primaries", "bt709",
         "-color_trc", "iec61966-2-1", path],
        input=planes.tobytes(), check=True,
    )


def main():
    upright = sys.argv[1] == "upright"
    source, out, *more = sys.argv[1 + upright:]
    full = Image.open(source).convert("RGB")
    middle = full.crop((704, 0, 1856, 1440))
    small = [picture.resize(size, Image.LANCZOS) for picture, size in ((full, (1280, 720)), (middle, (576, 720)))]
    for name, picture, best in (("plate", full, 24), ("plate-s", small[0], 28), ("plate-p", middle, 24), ("plate-p-s", small[1], 28)):
        if upright and not name.startswith("plate-p"):
            continue
        part = f"{out}/{name}.part.avif"
        for crf in range(best, 60, 2):
            encode(picture, part, crf)
            if os.path.getsize(part) < MOST:
                break
        os.replace(part, f"{out}/{name}.avif")
        print(name, picture.size, "crf", crf, os.path.getsize(f"{out}/{name}.avif") // 1000, "kB")
    if more:
        dark, work = more
        light = linear(source)
        sun = np.maximum(light - linear(dark), 0)
        float_file(f"{work}/plate-light.exr", light)
        float_file(f"{work}/plate-sunlight.exr", sun)
        print("sun's part", round(float(sun.sum() / light.sum()), 3))


main()
