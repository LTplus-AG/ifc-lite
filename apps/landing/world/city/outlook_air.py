# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""outlook_air.py STEM OUT.exr view|pano: lays summer air and thin high cloud over a render of `outlook.py`."""
import os
import sys

import cv2
import numpy as np
import OpenEXR
from PIL import Image

import lawn

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "blender"))
from bolt_tone import agx  # noqa: E402

VIEW = (72.0, 172.0, -25.0, 30.0)
EYE_KM = 0.0098  # above the lake
EYE = (8.0, -2.5, 8.4)  # metres from the plot
GRASS = np.array([0.088, 0.112, 0.050], "f4")  # bright enough at the exposure of the room to be the lawn of the building level


def cloud(compass, height):
    """Streaks of cirrus on a sheet 9 km up, thickest halfway to the zenith."""
    rng = np.random.default_rng(31)
    away = 9 / np.tan(np.maximum(height, np.radians(1.5)))
    x, y = np.sin(compass) * away, np.cos(compass) * away
    a = np.radians(28)
    u, v = x * np.cos(a) + y * np.sin(a), -x * np.sin(a) + y * np.cos(a)
    total = np.zeros_like(u, dtype="f4")
    for k, (along, across) in enumerate(((60, 22), (26, 8), (11, 3.2), (5, 1.3), (2.2, 0.6))):
        table = rng.random((256, 256)).astype("f4")
        table = np.pad(table, ((0, 4), (0, 4)), mode="wrap")
        total += cv2.remap(table, ((u / along + 0.15 * np.sin(v / 9)) % 256 + 1).astype("f4"), ((v / across) % 256 + 1).astype("f4"), cv2.INTER_CUBIC) / 1.55 ** k
    total = (total - total.min()) / np.ptp(total)
    return np.clip((total - 0.43) / 0.40, 0, 1) ** 1.6 * np.clip((np.degrees(height) - 3) / 10, 0, 1)


def mown(raw, far, compass, height):
    """The rendered blades repeat every few metres and mirror too little sky: keep them as grain on an even lawn.
    What stands higher than the grass is no lawn."""
    down = height < np.radians(-3)
    away = np.where(down, EYE[2] / np.maximum(np.tan(-height), 1e-3), 1e4)
    x, y = EYE[0] + away * np.sin(compass), EYE[1] + away * np.cos(compass)
    close = down & (np.abs(far * 1000 / np.hypot(away, EYE[2]) - 1) < 0.02) & (lawn.inside(x, y) > -1.6)
    # Which pixel is lawn the picture itself knows best: it is green there.
    soft = cv2.GaussianBlur(raw, (0, 0), 1.0)
    share = np.clip((soft[..., 1] / np.maximum(soft[..., 0], 1e-4) - 1.12) / 0.16, 0, 1)
    share = cv2.GaussianBlur((share * close).astype("f4"), (0, 0), 0.7)
    grey = raw.mean(-1)
    around = cv2.GaussianBlur(grey * share, (0, 0), 6) / np.maximum(cv2.GaussianBlur(share, (0, 0), 6), 1e-3)
    # The shadows of the trees stay.
    lit = around / max(float(np.median(around[share > 0.5])), 1e-4) if (share > 0.5).any() else np.ones_like(around)
    shade = 0.36 + 0.64 * np.clip((lit - 0.35) / 0.35, 0, 1)
    grain = np.clip(grey / np.maximum(around, 1e-4), 0.5, 1.7) ** 0.8
    patches = 1 + 0.07 * np.sin(0.41 * x + 0.23 * y) * np.sin(0.19 * x - 0.37 * y + 1) + 0.04 * np.sin(1.3 * x + 0.9 * y)
    return raw * (1 - share[..., None]) + GRASS * (patches * grain * shade * share)[..., None]


def read(path):
    with OpenEXR.File(path) as file:
        channels = file.channels()
        return np.asarray(next(iter(channels.values())).pixels, dtype="f4")


def write(path, image):
    """Half float RGB; opens everywhere."""
    header = {"compression": OpenEXR.ZIP_COMPRESSION, "type": OpenEXR.scanlineimage}
    with OpenEXR.File(header, {"RGB": image.astype("f2")}) as file:
        file.write(path)


def main():
    stem, out, mode = sys.argv[1:4]
    raw = read(f"{stem}-raw-0001.exr")[..., :3]
    far = read(f"{stem}-far-0001.exr")
    far = (far if far.ndim == 2 else far[..., 0]).astype("f4") * 200.0
    h, w = far.shape
    left, right, low, high = VIEW if mode == "view" else (-180.0, 180.0, -90.0, 90.0)
    compass = np.radians(left + (np.arange(w) + 0.5) / w * (right - left))[None].repeat(h, 0)
    height = np.radians(high - (np.arange(h) + 0.5) / h * (high - low))[:, None].repeat(w, 1)
    sky = far > 198
    raw = mown(raw, far, compass, height)
    # Colour of the air: the sky by direction, taken above the highest ridge and brightened towards the horizon.
    row = int((high - 13.0) / (high - low) * h)
    band = raw[row] * np.array([1.30, 1.20, 1.06], "f4")
    band = cv2.GaussianBlur(np.concatenate([band] * 3)[None], (0, 0), w / 40)[0][w:2 * w]
    end = EYE_KM + far * np.sin(height)

    def column(scale):
        rise = np.maximum(end, 0) - EYE_KM
        level = np.abs(rise) < 2e-3
        slope = scale * (np.exp(-EYE_KM / scale) - np.exp(-np.maximum(end, 0) / scale)) / np.where(level, 1, rise)
        return far * np.where(level, np.exp(-EYE_KM / scale), slope)
    loss = column(7.6)[..., None] * np.array([0.0052, 0.0122, 0.0280], "f4") + column(1.2)[..., None] * np.array([0.0330, 0.0350, 0.0370], "f4")
    keep = np.where(sky[..., None], 1.0, np.exp(-loss))
    veil = band[None] * np.array([0.80, 0.88, 0.98], "f4")
    image = raw * keep + veil * (1 - keep)
    # The far lake mirrors hazy hills, while the render mirrors clear dark ones. Give it the colour of the hills as
    # they look through the air, growing with distance, and keep the grain of its waves.
    hills = (height > np.radians(0.3)) & (height < np.radians(3.5))
    first, last = np.flatnonzero(hills[:, 0])[[0, -1]]
    mirror = image[first:last + 1].mean(0)
    mirror = cv2.GaussianBlur(np.concatenate([mirror] * 3)[None], (0, 0), w / 50)[0][w:2 * w] if mode != "view" else cv2.GaussianBlur(mirror[None], (0, 0), w / 50)[0]
    water = (end < 0.0004 + 3e-4 * far) & ~sky  # half a pixel of doubt, more far out
    grain = raw.mean(-1)
    grain = np.clip(grain / np.maximum(cv2.GaussianBlur(grain, (0, 0), sigmaX=w / 40, sigmaY=1.2), 1e-4), 0.75, 1.3)[..., None]
    away = np.clip((np.log(np.maximum(far, 1e-3)) - np.log(0.07)) / (np.log(0.75) - np.log(0.07)), 0, 1)
    lake = (water * 0.90 * away * away * (3 - 2 * away))[..., None]
    image = image * (1 - lake) + mirror[None] * 0.94 * grain * lake
    # Summer haze brightens the lowest sky.
    glow = np.exp(-np.maximum(height, 0) / np.radians(5.0))[..., None] * sky[..., None]
    image = image * (1 - 0.35 * glow) + band[None] * 1.06 * 0.35 * glow
    wisp = (cloud(compass, height) * sky)[..., None]
    image = image + wisp * band.mean(0).max() * np.array([0.46, 0.44, 0.42], "f4")
    write(out + ".part", image)
    os.replace(out + ".part", out)
    print(os.path.basename(out), image.shape, "sky", band.mean(0), "median", np.median(image, (0, 1)))
    # A look through the page's tone curve.
    Image.fromarray((np.clip(agx(image), 0, 1) * 255 + 0.5).astype("u1")).save(out.replace(".exr", ".png"))


main()
