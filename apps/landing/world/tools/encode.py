# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Turns linear EXR files from Blender into what the page loads.

    uv run --with numpy --with pillow --with OpenEXR python world/tools/encode.py light IN.exr OUT.avif [--scale S] [--quality Q] [--small W]
    uv run ... encode.py plate IN.exr OUT.avif --exposure E [--quality Q] [--small W]

    uv run ... encode.py sheet DIR/NAME OUT.webp --columns C --rows R [--even] [--side PIXELS]
    uv run ... encode.py leaves OUT.webp        uv run ... encode.py cards KIND-leaves.png OUT.webp

light: sRGB-encoded after dividing by a scale, which it notes in scales.json beside OUT; the page multiplies it back.
`--mesh GLB` mends the black rims of its pieces.
plate: the page's own tone curve, so the still and the live picture agree. `--small` also writes OUT-s at that width.
sheet: cut-outs NAME-00.exr, NAME-01.exr ... side by side, holding half the light; `--even` divides each by its mean colour
instead, for cards that carry their colour themselves. leaves: four drawn leaf clusters, airy above, dense below.
"""
import argparse
import glob
import json
import os
import sys

import numpy as np
import OpenEXR
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "blender"))
from bolt_tone import agx, read, srgb  # noqa: E402


def drawn(path, pixels):
    """A picture of the page over a still. The same height is the same scale; a slightly narrower one is the middle of the still."""
    picture = np.asarray(Image.open(path).convert("RGB"), np.float32) / 255
    side = (pixels.shape[1] - picture.shape[1]) // 2
    if 0 < side < 8:
        picture = np.pad(picture, ((0, 0), (side, side), (0, 0)), "edge")
    if picture.shape != pixels.shape:
        raise ValueError(f"{path} is {picture.shape}, the still {pixels.shape}")
    return picture


def watered(pixels, lake, pale, dark):
    """The page's own lake in a still. It is where the page's picture changes between a pale and a dark lake."""
    change = (drawn(pale, pixels) - drawn(dark, pixels)).mean(-1)
    share = np.clip(change / np.percentile(change[change > 0.5 * change.max()], 50), 0, 1)
    share[share < 0.03] = 0
    print(f"water on {(share > 0).mean() * 100:.1f} % of {lake}")
    return pixels + (drawn(lake, pixels) - pixels) * share[..., None]


def ruled(pixels, lined, bare):
    """The page's white dimension lines on a still, where the page draws them. They are what differs between its two pictures."""
    with_lines, without = drawn(lined, pixels), drawn(bare, pixels)
    change = np.abs(with_lines - without).max(-1)
    ink = np.percentile(with_lines[change > 0.5 * change.max()], 90, axis=0)
    room = np.maximum(ink - without, 0.02)
    share = np.clip(((with_lines - without) * room).sum(-1) / (room ** 2).sum(-1), 0, 1)
    share[share < 0.03] = 0
    print(f"lines on {(share > 0).mean() * 100:.2f} % of {lined}")
    return pixels + (ink - pixels) * share[..., None]


def save(pixels, path, quality, width=None):
    noise = np.random.default_rng(1).random(pixels.shape[:2] + (1,), np.float32) - 0.5
    picture = Image.fromarray(np.clip(pixels * 255 + 0.5 + noise * 0.7, 0, 255).astype(np.uint8))
    if width and width < picture.width:
        picture = picture.resize((width, round(picture.height * width / picture.width)), Image.LANCZOS)
    options = {"speed": 3, "subsampling": "4:2:0"} if path.endswith(".avif") else {"method": 6}
    if path.endswith(".png"):
        options = {}
    # Written beside it and moved, so a page that loads meanwhile never gets half a picture.
    stem, ext = os.path.splitext(path)
    picture.save(f"{stem}.part{ext}", quality=quality, **options)
    os.replace(f"{stem}.part{ext}", path)
    print(f"{path} {picture.width}x{picture.height} {os.path.getsize(path) / 1000:.0f} kB")


def shrink(picture, size):
    """Colour and opacity on their own: together, Pillow makes everything transparent black."""
    return Image.merge("RGBA", [band.resize(size, Image.LANCZOS) for band in picture.split()])


def bleed(rgb, alpha, rounds=24):
    """Spreads colour into the empty part, so shrinking the picture never mixes in black."""
    known = alpha > 0.02
    colour = np.where(known[..., None], rgb / np.maximum(alpha, 0.02)[..., None], 0)
    weight = known.astype(np.float32)
    for _ in range(rounds):
        total, count = colour * weight[..., None], weight.copy()
        for axis, step in ((0, 1), (0, -1), (1, 1), (1, -1)):
            total += np.roll(colour * weight[..., None], step, axis)
            count += np.roll(weight, step, axis)
        fresh = (weight == 0) & (count > 0)
        colour[fresh] = total[fresh] / count[fresh][..., None]
        weight[fresh] = 1
    # Further out the mean colour: small versions of the picture average over it.
    colour[weight == 0] = (rgb.sum((0, 1)) / max(alpha.sum(), 1e-6))
    return colour


def _grow(mask, rounds):
    for _ in range(rounds):
        mask = mask | np.roll(mask, 1, 0) | np.roll(mask, -1, 0) | np.roll(mask, 1, 1) | np.roll(mask, -1, 1)
    return mask


def clear_edges(linear, glb, name, depth=3, wide=10):
    """Walls and floors run into each other. What lies inside the next one is black in the atlas, and a hairline of it
    shows in every corner. The last texels before it, or before the end of the piece, take the light from beside them.
    Pieces narrower than two `wide`, such as boards with real gaps between them, stay as they are."""
    with open(glb, "rb") as f:
        data = f.read()
    length = int.from_bytes(data[12:16], "little")
    scene, body = json.loads(data[20:20 + length]), data[28 + length:]
    height, width = linear.shape[:2]
    mask = Image.new("L", (width, height))
    pen = ImageDraw.Draw(mask)
    kinds = {5123: "<u2", 5125: "<u4", 5126: "<f4"}
    for mesh in [m for m in scene["meshes"] if m["name"] == name]:
        for primitive in mesh["primitives"]:
            both = []
            for index, count in ((primitive["attributes"]["TEXCOORD_0"], 2), (primitive["indices"], 1)):
                accessor = scene["accessors"][index]
                view = scene["bufferViews"][accessor["bufferView"]]
                start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
                both.append(np.frombuffer(body, kinds[accessor["componentType"]], accessor["count"] * count, start).reshape(-1, count))
            for triangle in (both[0] * (width, height) - 0.5)[both[1].reshape(-1, 3)]:
                pen.polygon([tuple(p) for p in triangle], fill=255)
    covered = np.asarray(mask) > 0
    inner = ~_grow(~covered | (linear.max(-1) < 0.002), depth)
    broad = covered & _grow(~_grow(~inner, wide - depth), wide + 2)
    colour, known = np.where(inner[..., None], linear, 0), inner.astype(np.float32)
    for _ in range(depth + 4):
        total, count = colour * known[..., None], known.copy()
        for axis, step in ((0, 1), (0, -1), (1, 1), (1, -1)):
            total += np.roll(colour * known[..., None], step, axis)
            count += np.roll(known, step, axis)
        fresh = (known == 0) & (count > 0)
        colour[fresh] = total[fresh] / count[fresh][..., None]
        known[fresh] = 1
    # Also what the bake spread into the empty part from a black rim.
    rim = _grow(broad, 5) & ~inner & (known > 0) & ~(covered & ~broad)
    rim &= linear.max(-1) < 0.8 * colour.max(-1)
    print(f"{name}: light mended on {rim.sum()} of {covered.sum()} texels")
    return np.where(rim[..., None], colour, linear)


def sheet(source, target, columns, rows, even, most):
    files = sorted(glob.glob(f"{source}-*.exr"))[: columns * rows]
    with OpenEXR.File(files[0]) as f:
        side = min(most, max(f.channels()[next(iter(f.channels()))].pixels.shape[:2]))
    page = np.zeros((rows * side, columns * side, 4), np.float32)
    for i, path in enumerate(files):
        with OpenEXR.File(path) as f:
            c = f.channels()
            rgba = c["RGBA"].pixels if "RGBA" in c else np.stack([c[k].pixels for k in "RGBA"], -1)
        alpha = np.clip(rgba[..., 3], 0, 1)
        colour = bleed(rgba[..., :3], alpha)
        if even:
            colour = colour / np.maximum((colour * alpha[..., None]).sum((0, 1)) / alpha.sum(), 1e-3)
        tile = np.dstack([srgb(colour / 2), alpha])
        # Stretched to a square; the card has the plant's real shape.
        as_image = shrink(Image.fromarray((np.clip(tile, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA"), (side, side))
        row, column = divmod(i, columns)
        page[row * side:(row + 1) * side, column * side:(column + 1) * side] = np.asarray(as_image, np.float32) / 255
    write_cutout(page, target)


def write_cutout(page, target, phone=True):
    """The sheet, and one of half the size for phones."""
    whole = Image.fromarray((np.clip(page, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA")
    stem, ext = os.path.splitext(target)
    half = shrink(whole, (whole.width // 2, whole.height // 2))
    for picture, path in ((whole, target), (half, f"{stem}-s{ext}"))[: 1 + phone]:
        picture.save(path, quality=78, alpha_quality=80, method=6, exact=True)
        print(f"{path} {picture.width}x{picture.height} {os.path.getsize(path) / 1000:.0f} kB")


def cards(source, target, side=512):
    """Leaf cards of shared_trees.py, divided by their mean colour: the page gives them their light and colour."""
    picture = np.asarray(Image.open(source).convert("RGBA"), np.float32) / 255
    linear, alpha = picture[..., :3] ** 2.2, picture[..., 3]
    linear = linear / ((linear * alpha[..., None]).sum((0, 1)) / alpha.sum())
    linear = bleed(linear * alpha[..., None], alpha)
    page = np.dstack([srgb(np.clip(linear / 2, 0, 1)), alpha])
    whole = Image.fromarray((np.clip(page, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA")
    write_cutout(np.asarray(shrink(whole, (side, side)), np.float32) / 255, target)


def leaves(target, side=256, seed=4):
    """Birch-like leaves, a little lighter on one half, thrown over a disc."""
    rng = np.random.default_rng(seed)
    grid = np.stack(np.meshgrid(np.arange(side * 2), np.arange(side * 2)), -1) / (side * 2)
    page = np.zeros((side * 2, side * 2, 4), np.float32)
    for row in (0, 1):
        for column in (0, 1):
            rgb, alpha = np.full((side * 2, side * 2), 0.5), np.zeros((side * 2, side * 2))
            for _ in range(46 if row == 0 else 110):
                r, a = 0.42 * np.sqrt(rng.random()), rng.random() * 6.283
                centre, turn, size = (0.5 + r * np.cos(a), 0.5 + r * np.sin(a)), rng.random() * 6.283, rng.uniform(0.045, 0.075)
                d = grid - centre
                u, v = d[..., 0] * np.cos(turn) + d[..., 1] * np.sin(turn), d[..., 1] * np.cos(turn) - d[..., 0] * np.sin(turn)
                squash = rng.uniform(0.35, 1.0)
                along = np.clip(u / size, -1, 1)
                width = size * 0.62 * squash * np.sqrt(np.maximum(0, 1 - along ** 2)) * (1 - 0.35 * along)
                cover = np.clip((width - np.abs(v)) * side * 2 + 0.5, 0, 1) * (np.abs(u) < size)
                tone = rng.uniform(0.32, 0.72) * np.where(v > 0, 1.12, 0.9)
                rgb = rgb * (1 - cover) + tone * cover
                alpha = np.maximum(alpha, cover)
            big = np.dstack([srgb(rgb)] * 3 + [alpha])
            small = big.reshape(side, 2, side, 2, 4).mean((1, 3))
            page[row * side:(row + 1) * side, column * side:(column + 1) * side] = small
    write_cutout(page, target, phone=False)


def main():
    if sys.argv[1] == "leaves":
        return leaves(sys.argv[2])
    if sys.argv[1] == "cards":
        return cards(sys.argv[2], sys.argv[3])
    parser = argparse.ArgumentParser()
    parser.add_argument("kind", choices=("light", "plate", "sheet"))
    parser.add_argument("source")
    parser.add_argument("target")
    parser.add_argument("--scale", type=float)
    parser.add_argument("--exposure", type=float, default=1.0)
    parser.add_argument("--quality", type=int, default=62)
    parser.add_argument("--small", type=int)
    parser.add_argument("--columns", type=int, default=1)
    parser.add_argument("--rows", type=int, default=1)
    parser.add_argument("--mesh", help="GLB whose mesh named as SOURCE lies in this atlas: mends black rims")
    parser.add_argument("--side", type=int, default=1024, help="largest side of one cut-out in a sheet")
    parser.add_argument("--even", action="store_true")
    parser.add_argument("--lines", nargs=2, metavar=("WITH", "WITHOUT"), help="two pictures of the page: lays what only the first one has over a plate")
    parser.add_argument("--water", nargs=3, metavar=("LAKE", "PALE", "DARK"), help="three pictures of the page: the lake of the first one goes into a plate")
    a = parser.parse_args()
    if a.kind == "sheet":
        return sheet(a.source, a.target, a.columns, a.rows, a.even, a.side)
    linear = np.nan_to_num(read(a.source))
    if a.mesh:
        linear = clear_edges(linear[..., :3], a.mesh, os.path.splitext(os.path.basename(a.source))[0])
    if a.kind == "light":
        scale = a.scale or float(max(0.5, np.percentile(linear.max(-1), 99.7)))
        pixels = srgb(linear / scale)
        note = os.path.join(os.path.dirname(a.target), "scales.json")
        known = {}
        if os.path.exists(note):
            with open(note, encoding="utf8") as f:
                known = json.load(f)
        known[os.path.splitext(os.path.basename(a.target))[0]] = round(scale, 4)
        with open(note, "w", encoding="utf8") as f:
            json.dump(known, f)
    else:
        pixels = agx(linear, a.exposure)
        if a.lines:
            pixels = ruled(pixels, *a.lines)
        if a.water:
            pixels = watered(pixels, *a.water)
    save(pixels, a.target, a.quality)
    if a.small:
        stem, ext = os.path.splitext(a.target)
        save(pixels, f"{stem}-s{ext}", a.quality, a.small)


main()
