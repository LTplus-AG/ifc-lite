# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Packs a bake for the page: python space_pack.py OUT_DIR (space|node) [bake] [plate]   (needs numpy, opencv, OpenEXR, pillow, pillow-avif-plugin)

Each EXR becomes a WebP holding light / scale, sRGB-encoded, with `scale` written to <stop>.json. `-s` files are the phone's.
"""
import json
import os
import struct
import subprocess
import sys
import tempfile

import cv2
import numpy as np
import OpenEXR
from PIL import Image
import pillow_avif  # noqa: F401  registers AVIF

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.abspath(os.path.join(HERE, "..", ".."))
# The phone's copy of a texture as a share of the large one, where it is not half.
SMALL = {"props": 0.39, "floor": 0.44, "services": 0.42, "frames": 0.44, "shell": 0.36, "outside": 0.44}
QUALITY = {"floor": 74, "shell": 66, "frames": 66, "outside": 62, "steel": 78, "services": 62, "props": 70, "bolts": 80, "hero": 84}
# Share of texels allowed to clip, and the part of the sphere the page can see through the glass (u0, u1, v0, v1).
CLIP = 99.9
# Light below this on the joint's steel means a weld or a washer lies on it; its deepest real shadows are at 0.003.
COVERED = 0.0012
VIEW = (72.0, 172.0, -25.0, 30.0)
WIDE = 2048
# How far out of focus the room lies behind the joint, in texels of a sphere WIDE around.
BLUR = 9


def read(path):
    with OpenEXR.File(path) as f:
        channels = f.channels()
        for key in ("RGB", "RGBA"):
            if key in channels:
                return np.ascontiguousarray(channels[key].pixels[..., :3]).astype(np.float32)
        name = next(k for k in channels if k.endswith("R"))
        stem = name[:-1]
        return np.stack([channels[stem + c].pixels for c in "RGB"], -1).astype(np.float32)


def encode(a):
    a = np.clip(a, 0, 1)
    return np.where(a <= 0.0031308, a * 12.92, 1.055 * np.power(np.maximum(a, 1e-7), 1 / 2.4) - 0.055)


def shrink(a, size):
    return cv2.resize(a, size, interpolation=cv2.INTER_AREA)


def defleck(a):
    """Takes single hot texels down to their neighbourhood: fireflies, not light."""
    middle = cv2.medianBlur(np.ascontiguousarray(a), 3)
    hot = a.max(-1) > middle.max(-1) * 1.8 + 0.02
    return np.where(hot[..., None], middle, a)


def spread(a, covered=0.0):
    """Fills texels the bake never touched with the light around them, so tiny islands and small mips do not go black.
    Up to `covered` a texel lies under another part: it is filled too, with the one beside it, or it draws a black line there."""
    known = (a.max(-1) > covered).astype(np.float32)
    if covered:
        known = cv2.erode(known, np.ones((3, 3), np.uint8))
    levels = [(a * known[..., None], known)]
    while min(levels[-1][1].shape) > 2:
        c, k = levels[-1]
        size = (max(1, c.shape[1] // 2), max(1, c.shape[0] // 2))
        levels.append((shrink(c, size), shrink(k, size)))
    c, k = levels[-1]
    fill = c / np.maximum(k, 1e-6)[..., None]
    for c, k in reversed(levels[:-1]):
        fill = cv2.resize(fill, (c.shape[1], c.shape[0]), interpolation=cv2.INTER_LINEAR)
        own = np.clip(k, 0, 1)[..., None]
        fill = c + fill * (1 - own)
    return fill


def write(a, path, quality, small=0.5):
    image = Image.fromarray((a * 255 + 0.5).astype(np.uint8))
    image.save(path, quality=quality, method=6)
    if small:
        half = image.resize((max(1, round(image.width * small)), max(1, round(image.height * small))), Image.LANCZOS)
        half.save(path.replace(".webp", "-s.webp"), quality=max(46, quality - 14), method=6)


def light(source, target, quality, small=0.5, clip=CLIP, covered=0.0):
    a = spread(defleck(read(source)), covered)
    lit = a.max(-1)
    scale = float(np.percentile(lit[lit > 0], clip)) if (lit > 0).any() else 1.0
    write(encode(a / scale), target, quality, small)
    print(f"{os.path.basename(target):22} {os.path.getsize(target) / 1024:7.0f} KB  scale {scale:.3f}")
    return round(scale, 5)


def bokeh(a, radius):
    """Blurs linear light with a round aperture, so highlights open into discs. Wraps around east and west."""
    y, x = np.mgrid[-radius:radius + 1, -radius:radius + 1]
    disc = np.clip(radius + 0.5 - np.hypot(x, y), 0, 1).astype(np.float32)
    wide = np.concatenate([a[:, -2 * radius:], a, a[:, :2 * radius]], 1)
    return np.ascontiguousarray(cv2.filter2D(wide, -1, disc / disc.sum(), borderType=cv2.BORDER_REPLICATE)[:, 2 * radius:-2 * radius])


def picture(a, target, quality, clip=99.8):
    scale = float(np.percentile(a.max(-1), clip))
    write(encode(a / scale), target, quality)
    print(f"{os.path.basename(target):22} {os.path.getsize(target) / 1024:7.0f} KB  {a.shape[1]} x {a.shape[0]}")
    return {"scale": round(scale, 5), "window": (0.0, 1.0, 0.0, 1.0)}


def behind(plate, mask, fov=35.0):
    """The joint's still with the room behind it blurred like view.webp, so nothing jumps when the page fades from one to the other."""
    steel = np.asarray(Image.open(mask).convert("RGBA")).astype(np.float32)[..., 3:] / 255
    a = np.asarray(plate).astype(np.float32) / 255
    light = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    # BLUR texels of a sphere WIDE around, in pixels of the still at half its size.
    size = (plate.width // 2, plate.height // 2)
    radius = round(BLUR * 360 / WIDE * size[1] / fov)
    room = (steel < 0.004).astype(np.float32)
    parts = np.concatenate([shrink(light * room, size), shrink(room, size)[..., None]], -1)
    y, x = np.mgrid[-radius:radius + 1, -radius:radius + 1]
    disc = np.clip(radius + 0.5 - np.hypot(x, y), 0, 1).astype(np.float32)
    far = cv2.filter2D(parts, -1, disc / disc.sum(), borderType=cv2.BORDER_REFLECT)
    far = cv2.resize(far[..., :3] / np.maximum(far[..., 3:], 1e-3), plate.size, interpolation=cv2.INTER_LINEAR)
    # At a soft edge of the steel the room is already mixed in, sharp; so close to the edge that does not show.
    return Image.fromarray((np.where(steel > 0.996, a, a * steel + encode(far) * (1 - steel)) * 255 + 0.5).astype(np.uint8))


def outside(city, public):
    """The lake from the room: a sharp part, and the whole sphere coarsely around it. Both turned so that east is the middle."""
    around = read(os.path.join(city, "context-pano.exr"))
    h, w = around.shape[:2]
    around = np.roll(around, -w // 4, axis=1)
    west, east, low, high = VIEW
    window = [round(v, 6) for v in ((west - 90) / 360 + 0.5, (east - 90) / 360 + 0.5, (90 - high) / 180, (90 - low) / 180)]
    crop = os.path.join(city, "context-view.exr")
    if os.path.exists(crop):
        near = read(crop)
    else:
        print("no context-view.exr yet: the lake comes from the coarse panorama")
        near = np.ascontiguousarray(around[round(window[2] * h):round(window[3] * h), round(window[0] * w):round(window[1] * w)])
    view = picture(near, os.path.join(public, "view.webp"), 66)
    view["window"] = window
    # Seen only at the edge of the way in; its lawn repeats, so it stays out of focus.
    around = bokeh(shrink(np.ascontiguousarray(around), (WIDE, WIDE // 2)), 5)
    return {"view": view, "around": picture(around, os.path.join(public, "around.webp"), 88)}


def stray(name, p):
    """Triangles (n, 3 corners, xyz in the file's axes) that would hang in the open on the way into the room: the edges of
    the door opening, the walls' outer sides, the slab under the floor boards and under the terrace, the neighbours' panes."""
    x, up, south = p[..., 0], p[..., 1], p[..., 2]
    if name == "services":
        return np.zeros(len(p), bool)
    if name == "glass":
        return (x.max(1) < 3.25) | (south.max(1) < 0.01)
    n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    n /= np.maximum(np.linalg.norm(n, axis=1), 1e-12)[:, None]
    inside = (south < 4.9).all(1)
    level = np.abs(n[:, 1]) > 0.7
    hidden = np.where(level, n[:, 1] > 0, (x.min(1) < 3.245) | (south.min(1) < -0.003))
    return np.where(inside, hidden, (up.max(1) < 6.806) & (n[:, 1] < 0.5)) | (x.max(1) < 3.251)


def trim(faces, axis, limit):
    """Cuts triangles (n, 3 corners, values with x, up, south first) off below `limit`: what goes through a wall ends there."""
    done = [faces[faces[..., axis].min(1) >= limit]]
    for corners in faces[faces[..., axis].min(1) < limit]:
        ring = []
        for a, b in zip(corners, np.roll(corners, -1, axis=0)):
            if a[axis] >= limit:
                ring.append(a)
            if (a[axis] >= limit) != (b[axis] >= limit):
                ring.append(a + (b - a) * (limit - a[axis]) / (b[axis] - a[axis]))
        done += [np.stack([ring[0], ring[k], ring[k + 1]])[None] for k in range(1, len(ring) - 1)]
    return np.concatenate(done)


def slim(source, keep):
    """Baked light needs no normals; only the groups in `keep`, whose reflections move, hold on to theirs. The shell
    and the glass lose what `stray` names."""
    with open(source, "rb") as f:
        data = f.read()
    size = struct.unpack_from("<I", data, 12)[0]
    sheet = json.loads(data[20:20 + size])
    names = {node["mesh"]: node["name"] for node in sheet["nodes"] if "mesh" in node}
    for i, item in enumerate(sheet["meshes"]):
        for part in item["primitives"]:
            if names.get(i) not in keep:
                part["attributes"].pop("NORMAL", None)
    rest = bytearray(data[20 + size:])

    def values(k):
        a = sheet["accessors"][k]
        kind = {5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a["componentType"]]
        wide = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]
        start = 8 + sheet["bufferViews"][a["bufferView"]].get("byteOffset", 0) + a.get("byteOffset", 0)
        return np.frombuffer(bytes(rest), kind, a["count"] * wide, start).reshape(-1, wide)

    def add(like, a):
        """A new accessor of the same sort at the end of the file."""
        rest.extend(b"\0" * (-len(rest) % 4))
        sheet["bufferViews"].append({"buffer": 0, "byteOffset": len(rest) - 8, "byteLength": a.nbytes})
        rest.extend(a.tobytes())
        fresh = {"bufferView": len(sheet["bufferViews"]) - 1, "componentType": 5126, "type": sheet["accessors"][like]["type"], "count": len(a)}
        if a.shape[1] == 3:
            fresh.update(min=a.min(0).tolist(), max=a.max(0).tolist())
        sheet["accessors"].append(fresh)
        return len(sheet["accessors"]) - 1

    for i, item in enumerate(sheet["meshes"]):
        name = names.get(i)
        for part in item["primitives"] if name in ("shell", "glass", "services") else []:
            order = ["POSITION", *(k for k in part["attributes"] if k != "POSITION")]
            columns = [values(part["attributes"][k]) for k in order]
            faces = np.concatenate(columns, 1).astype(np.float64)[values(part.pop("indices")).reshape(-1, 3)]
            left = faces[~stray(name, faces[..., :3])]
            print(f"{name}: {len(faces) - len(left)} of {len(faces)} triangles left out")
            # The room's west wall stands at x = 3.25, the north wall at 0; the last whole ring of the ducts ends 8 cm before it.
            if name == "shell":
                # The first row of the ceiling has gaps where no eye went, so the ceiling starts at the second.
                above = left[..., 1].min(1) > 9.86
                left = np.concatenate([left[~above], trim(left[above], 0, 3.5)])
            flat = (left if name == "glass" else trim(trim(left, 0, 3.25), 2, 0.0799 if name == "services" else 0.0)).reshape(-1, faces.shape[2]).astype(np.float32)
            edges = np.cumsum([0, *(c.shape[1] for c in columns)])
            for k, a, b in zip(order, edges, edges[1:]):
                part["attributes"][k] = add(part["attributes"][k], np.ascontiguousarray(flat[:, a:b]))
    rest.extend(b"\0" * (-len(rest) % 4))
    struct.pack_into("<I", rest, 0, len(rest) - 8)
    sheet["buffers"][0]["byteLength"] = len(rest) - 8
    text = json.dumps(sheet).encode()
    text += b" " * (-len(text) % 4)
    target = source.replace("-raw.glb", "-slim.glb")
    with open(target, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 20 + len(text) + len(rest)) + struct.pack("<II", len(text), 0x4E4F534A) + text + rest)
    return target


def mesh(source, target, keep, coarse, finer=()):
    """Quantises and packs with meshopt. Part numbers stay whole numbers. The phone's copy may stray by `coarse` metres."""
    tools = os.path.join(APP, "node_modules", ".bin", "gltf-transform")
    phone, plain = (target.replace(".glb", end) for end in ("-s.glb", "-plain.glb"))
    quiet = {"check": True, "stdout": subprocess.DEVNULL}
    subprocess.run([tools, "optimize", slim(source, keep), plain, "--compress", "false", "--texture-compress", "false", "--simplify", "false", "--join", "false",
                    "--flatten", "false", "--instance", "false", "--palette", "false", "--prune-attributes", "false", "--weld", "true"], **quiet)
    # 16 bits: the usual 14 round to half a millimetre across the room, as much as some things lie apart.
    subprocess.run([tools, "meshopt", plain, target, "--level", "high", "--quantize-position", "16"], **quiet)
    subprocess.run(["node", os.path.join(os.path.dirname(os.path.abspath(__file__)), "space_phone.mjs"), plain, phone, str(coarse), *finer], check=True)
    os.remove(plain)
    for path in (target, phone):
        print(f"{os.path.basename(path):22} {os.path.getsize(path) / 1024:7.0f} KB")


def main():
    out, stop, *what = sys.argv[1:]
    home = os.path.join(APP, "public", "world", stop)
    os.makedirs(home, exist_ok=True)
    # Written aside and moved in together at the end, so an open page never meets half a set.
    public = tempfile.mkdtemp(prefix=f"{stop}-", dir=os.path.join(APP, "node_modules"))
    if not what or "bake" in what:
        with open(os.path.join(out, f"{stop}-bake.json"), encoding="utf8") as f:
            report = json.load(f)
        sheet = {"parts": report["parts"], "groups": {}}
        for name in report["groups"]:
            sheet["groups"][name] = light(os.path.join(out, f"{stop}-{name}.exr"), os.path.join(public, f"{name}.webp"), QUALITY.get(name, 70), SMALL.get(name, 0.5),
                                          covered=COVERED if name == "steel" else 0.0)
        sheet["probe"] = light(os.path.join(out, f"{stop}-probe.exr"), os.path.join(public, "probe.webp"), 80, None, 99.95)
        if stop == "space":
            sheet.update(outside(os.path.join(out, "..", "..", "city"), public))
        else:
            # Out of focus behind the steel, so it stays small.
            sheet["view"] = picture(bokeh(shrink(read(os.path.join(out, f"{stop}-view.exr")), (WIDE, WIDE // 2)), BLUR), os.path.join(public, "view.webp"), 92)
        mesh(os.path.join(out, f"{stop}-raw.glb"), os.path.join(public, f"{stop}.glb"), {"floor", "steel", "glass", "bolts", "hero"},
             # The bolt stop takes over the round heads, whose outline must not have moved by then.
             *((0.015, ("steel=0.001",)) if stop == "space" else (0.0005, ("bolts=0.0001", "hero=0.0001"))))
        with open(os.path.join(public, f"{stop}.json"), "w", encoding="utf8") as f:
            json.dump(sheet, f)
    if not what or "plate" in what:
        plate = Image.open(os.path.join(out, f"{stop}-plate.png")).convert("RGB")
        if stop == "node":
            plate = behind(plate, os.path.join(out, "node-mask.png"))
        plate.save(os.path.join(public, "plate.avif"), quality=62, speed=3)
        plate.resize((1280, 720), Image.LANCZOS).save(os.path.join(public, "plate-s.avif"), quality=56, speed=3)
        # Neither stop has a pose of its own for upright screens: they see the middle, at full height.
        tall = plate.crop((704, 0, 1856, 1440))
        tall.save(os.path.join(public, "plate-p.avif"), quality=62, speed=3)
        tall.resize((576, 720), Image.LANCZOS).save(os.path.join(public, "plate-p-s.avif"), quality=56, speed=3)
    for name in os.listdir(public):
        os.replace(os.path.join(public, name), os.path.join(home, name))
    os.rmdir(public)
    public = home
    total = sum(os.path.getsize(os.path.join(public, n)) for n in os.listdir(public) if "-s." not in n)
    small = {n: os.path.getsize(os.path.join(public, n)) for n in os.listdir(public)}
    phone = sum(small.get(n.replace(".", "-s.", 1), s) for n, s in small.items() if "-s." not in n)
    print(f"{stop}: {total / 1e6:.2f} MB, phone {phone / 1e6:.2f} MB")


main()
