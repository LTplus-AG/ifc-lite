# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Encodes the stills of plates.mjs: uv run --no-project --with pillow --with numpy python world/point/plates.py FOLDER

Needs ffmpeg with libaom. The change to luma and chroma happens here, rounded to the nearest step: Pillow's own AVIF
writer loses up to a step of red and blue, which shows as a green tint in pictures as dark as these.
"""
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

WORLD = Path(__file__).resolve().parents[2] / "public" / "world"
# Width and crf (lower is better and larger) of the full and the small file.
SIZES = {"plate": ((2560, 22), (1280, 28)), "plate-p": ((1438, 22), (958, 28))}
TAGS = "-color_range pc -colorspace smpte170m -color_primaries bt709 -color_trc iec61966-2-1"


def encode(picture, path, crf):
    """8 bit, full range, chroma at full size, BT.601 matrix, sRGB."""
    red, green, blue = np.moveaxis(np.asarray(picture, np.float64), 2, 0)
    luma = 0.299 * red + 0.587 * green + 0.114 * blue
    planes = np.stack([luma, (blue - luma) / 1.772 + 128, (red - luma) / 1.402 + 128]).round().clip(0, 255).astype(np.uint8)
    size = f"{picture.width}x{picture.height}"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv444p", "-s", size, "-color_range", "pc", "-i", "-",
         "-frames:v", "1", "-c:v", "libaom-av1", "-still-picture", "1", "-crf", str(crf), "-b:v", "0", "-cpu-used", "4",
         *TAGS.split(), str(path)],
        input=planes.tobytes(), check=True,
    )


for stop in ("point", "bits"):
    for name, ((_, full), (width, small)) in SIZES.items():
        source = Path(sys.argv[1]) / f"{stop}-{name}.png"
        if not source.exists():
            continue
        picture = Image.open(source).convert("RGB")
        half = picture.resize((width, round(picture.height * width / picture.width)), Image.LANCZOS)
        for image, target, crf in ((picture, f"{name}.avif", full), (half, f"{name}-s.avif", small)):
            path = WORLD / stop / target
            encode(image, path, crf)
            print(f"{path.relative_to(WORLD)} {image.width}x{image.height} {path.stat().st_size / 1000:.0f} kB")
