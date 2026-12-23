# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Turns the bolt's Blender output into the files the page loads.

    uv run --with numpy --with scipy --with pillow --with OpenEXR python world/blender/bolt_pack.py WORK_DIR PUBLIC/world [maps,light,env,shape,plate,upright,mesh,mesh-upright]
"""
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bolt_tone import agx, read, srgb  # noqa: E402

WORK, PUBLIC = sys.argv[1], sys.argv[2]
JOBS = (sys.argv[3] if len(sys.argv) > 3 else "maps,light,env,plate").split(",")
BOLT = os.path.join(PUBLIC, "bolt")
EXPOSURE = 1.8


def swap(path, write):
    """Writes beside the old file and renames, so a page that opens in between never reads half a file."""
    write(path + ".tmp")
    os.replace(path + ".tmp", path)


def avif(image, path, quality, small=None, **more):
    def save(picture, to):
        swap(to, lambda name: picture.save(name, "AVIF", quality=quality, speed=3, **more))

    save(image, path)
    if small:
        base, ext = os.path.splitext(path)
        scale = small / image.width
        save(image.resize((small, round(image.height * scale)), Image.LANCZOS), f"{base}-s{ext}")
    print(f"{path} {os.path.getsize(path) / 1024:.0f} kB")


def maps():
    for name, quality in (("micro", 62), ("grain", 56), ("wrench", 60), ("seal", 66), ("finish", 48), ("paint", 45), ("relief", 60)):
        picture = Image.open(os.path.join(WORK, f"bolt-{name}.png")).convert("RGB")
        avif(picture, os.path.join(BOLT, f"{name}.avif"), quality, picture.width // 2, subsampling="4:4:4")


def baked(name):
    """A bake in linear light. Blender's image.save() codes the pixels as sRGB although the file is an EXR (see lib.bake_lightmap).
    The still proves it: read as linear, the plate in the bolt's shade would be twice as bright as the still shows it."""
    v = read(os.path.join(WORK, name))
    return np.where(v <= 0.04045, v / 12.92, ((np.maximum(v, 0) + 0.055) / 1.055) ** 2.4)


def covered(image, key):
    """The visible face fills most of its lightmap; if it does not, another face was baked over it."""
    share = float((image.max(-1) > 0).mean())
    if key in ("plate", "web", "top") and share < 0.25:
        raise SystemExit(f"{key}: only {share:.1%} of the lightmap is lit, check lightmap_layer() in bolt.py")
    return image


def filled(image):
    """Spreads baked texels over the empty ones, so no dark rim shows at an island's edge."""
    empty = image.max(-1) <= 0
    if not empty.any() or empty.all():
        return image
    nearest = ndimage.distance_transform_edt(empty, return_distances=False, return_indices=True)
    return image[tuple(nearest)]


def light():
    """Sky and room light plus the sun's bounce. The page adds the sun itself, with its shadow."""
    scales = {}
    for key, size in (("plate", 1024), ("web", 256), ("weld", 256), ("washer", 256), ("top", 128)):
        total = baked(f"{key}-sky.exr") + baked(f"{key}-sun.exr")
        total = filled(covered(total, key))
        total = ndimage.gaussian_filter(total, (1.6, 1.6, 0))
        scale = float(np.percentile(total, 99.9))
        scales[key] = round(scale, 5)
        picture = Image.fromarray((srgb(total / scale) * 255 + 0.5).astype(np.uint8))
        avif(picture.resize((size, size), Image.LANCZOS), os.path.join(BOLT, f"{key}-lm.avif"), 60, size // 2)
    with open(os.path.join(BOLT, "light.json"), "w", encoding="utf8") as f:
        json.dump(scales, f)


def env():
    """What the metal mirrors: 128 x 64 half floats, RGB, bottom row first as WebGL wants it."""
    for source, target in (("env.exr", "env.bin"),):
        picture = read(os.path.join(WORK, source))
        h, w = picture.shape[:2]
        k = w // 128
        small = picture[: h // k * k, : w // k * k].reshape(h // k, k, w // k, k, 3).mean((1, 3))
        np.minimum(small, 60)[::-1].astype("<f2").tofile(os.path.join(BOLT, target))
        print(target, small.shape, "max", small.max().round(2))


def shape():
    """The steel round the head, from bolt-raw.glb. The phone's copy has a third of the triangles, where that moves nothing by more than a hair."""
    tools = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "node_modules", ".bin", "gltf-transform")
    with tempfile.TemporaryDirectory() as aside:
        whole, less, packed = (os.path.join(aside, f"{name}.glb") for name in ("whole", "less", "packed"))
        run = lambda *how: subprocess.run([tools, *how], check=True, stdout=subprocess.DEVNULL)  # noqa: E731
        run("weld", os.path.join(WORK, "bolt-raw.glb"), whole)
        run("simplify", whole, less, "--ratio", "0.33", "--error", "0.0002")
        for source, target in ((whole, "bolt.glb"), (less, "bolt-s.glb")):
            # 16 bits: the pattern of a texture in millimetres must not swim.
            run("meshopt", source, packed, "--level", "high", "--quantize-position", "16", "--quantize-texcoord", "16")
            swap(os.path.join(BOLT, target), lambda name: shutil.copyfile(packed, name))
            print(f"{target} {os.path.getsize(os.path.join(BOLT, target)) / 1024:.0f} kB")


def still(picture, path, small):
    """Packs a finished picture, 0 to 255 and not yet rounded. Fine noise keeps the soft greys free of bands."""
    noise = np.random.default_rng(1).random(picture.shape[:2])[..., None]
    coded = lambda shift: Image.fromarray(np.clip(picture - shift + noise, 0, 255).astype(np.uint8))  # noqa: E731
    more = dict(quality=74, subsampling="4:4:4")
    # On its way through AVIF dark grey gains a level or two of green, at any quality: measured, then taken off first.
    trial = io.BytesIO()
    coded(0).save(trial, "AVIF", speed=8, **more)
    shift = (np.asarray(Image.open(trial).convert("RGB"), np.float32) - picture).mean((0, 1))
    print(path, "colour shift taken off", shift.round(2))
    avif(coded(shift), path, small=small, **more)


def plate(name="plate", small=1280):
    still(agx(read(os.path.join(WORK, f"{name}.exr")), EXPOSURE) * 255, os.path.join(BOLT, f"{name}.avif"), small)


def upright():
    """The still for screens taller than wide, see `upright` in journey.ts."""
    plate("plate-p", 576)


def mesh(name="plate", source="mesh-still.png", small=1280):
    """The still of stop 7, from mesh_still.mjs: two by two pixels averaged into one, in light and not in code values."""
    image = np.asarray(Image.open(os.path.join(WORK, source)).convert("RGB"), np.float32) / 255
    h, w = image.shape[:2]
    half = (image.reshape(h // 2, 2, w // 2, 2, 3) ** 2.2).mean((1, 3)) ** (1 / 2.2)
    still(half * 255, os.path.join(PUBLIC, "mesh", f"{name}.avif"), small)


def mesh_upright():
    """Its still for screens taller than wide, from mesh_still.mjs with `upright`."""
    mesh("plate-p", "mesh-upright.png", 576)


for job in JOBS:
    {"maps": maps, "light": light, "env": env, "shape": shape, "plate": plate, "upright": upright, "mesh": mesh, "mesh-upright": mesh_upright}[job]()
