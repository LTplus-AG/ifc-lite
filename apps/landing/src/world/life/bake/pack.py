# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Packs the life maps for the page: python pack.py SOURCE_DIR city|building|storey   (numpy, opencv, OpenEXR, pillow-avif-plugin)"""
import os
import sys

import cv2
import numpy as np
import OpenEXR
from PIL import Image
import pillow_avif  # noqa: F401  registers AVIF

HERE = os.path.dirname(os.path.abspath(__file__))
LIFE = os.path.abspath(os.path.join(HERE, "..", "..", "..", "..", "public", "world", "life"))
SOURCE = sys.argv[1]


def read(name):
    path = name if os.path.isabs(name) else os.path.join(SOURCE, f"{name}-0001.exr")
    with OpenEXR.File(path) as file:
        channels = file.channels()
        for key in ("RGB", "RGBA"):
            if key in channels:
                return np.ascontiguousarray(channels[key].pixels[..., :3]).astype("f4")
        return np.stack([np.asarray(c.pixels, dtype="f4") for c in channels.values()], -1)


def write(image, name, quality, **more):
    path = os.path.join(LIFE, name)
    Image.fromarray(np.clip(image * 255 + 0.5, 0, 255).astype("u1")).save(path, quality=quality, **more)
    print(f"{name:20} {os.path.getsize(path) / 1024:6.0f} KB")


def share(part, whole, size):
    """How much of the light at each pixel came from one lamp."""
    small = [cv2.resize(p, size, interpolation=cv2.INTER_AREA) @ np.array([0.2126, 0.7152, 0.0722], "f4") for p in (part, whole)]
    return np.clip(small[0] / np.maximum(small[1], 1e-5), 0, 1)


def city():
    """world/site/plate.py: the live level with and without its sun, both with the tone curve undone."""
    whole = read(os.path.join(SOURCE, "plate-light.exr"))
    write(share(read(os.path.join(SOURCE, "plate-sunlight.exr")), whole, (1024, 576)), "city-sun.avif", 40, speed=2)


def house(stop):
    sun = share(read(f"{stop}-sun"), read(f"{stop}-all"), (1024, 576))
    leaves = np.zeros_like(sun)
    if os.path.exists(os.path.join(SOURCE, f"{stop}-leaves-0001.exr")):
        leaves = cv2.resize(cv2.GaussianBlur(np.clip(read(f"{stop}-leaves")[..., 0], 0, 1), (5, 5), 0), sun.shape[::-1], interpolation=cv2.INTER_AREA)
    write(np.stack([sun, leaves, np.zeros_like(sun)], -1), f"{stop}-sun.avif", 40, speed=2)


os.makedirs(LIFE, exist_ok=True)
{"city": city, "building": lambda: house("building"), "storey": lambda: house("storey")}[sys.argv[2]]()
