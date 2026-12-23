# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""quarter.py WORK_DIR OUT_DIR [step ...]: the city level's geometry and ground pictures.

Steps: survey (reads the models once into WORK_DIR/quarter.npz), land, houses, trees, ground.
Units are metres, building axes; files are Y up.
"""
import json
import math
import os
import struct
import sys

import cv2
import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

import boats
import frame
import outlook_parts
import photo
import plot_shapes
import roofs as dressing
import survey
from tin import tin

HALF = 512.0  # the modelled quarter
DEEP = 700.0  # houses reach this far
LAKE = frame.LAKE - frame.H0
EYE = np.array([-556.0, -181.0])  # the city stop's camera on the map
AHEAD = 72.0  # and the compass bearing it looks along


def write_glb(path, meshes):
    """meshes: {name: {attribute: array}}; triangles are lists of corners, indices come from `glb.mjs`."""
    blob, views, accessors, nodes, items = b"", [], [], [], []
    kinds = {np.dtype("f4"): 5126, np.dtype("u1"): 5121, np.dtype("u2"): 5123, np.dtype("i2"): 5122}
    for name, attributes in meshes.items():
        where = {}
        for key, array in attributes.items():
            data = np.ascontiguousarray(array)
            accessor = {"bufferView": len(views), "componentType": kinds[data.dtype], "count": len(data), "type": {2: "VEC2", 3: "VEC3", 4: "VEC4"}[data.shape[1]]}
            if data.dtype != np.float32:
                accessor["normalized"] = True
            else:
                accessor.update(min=data.min(0).tolist(), max=data.max(0).tolist())
            raw = data.tobytes()
            views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(raw), "target": 34962})
            blob += raw + b"\0" * (-len(raw) % 4)
            where[key] = len(accessors)
            accessors.append(accessor)
        nodes.append({"mesh": len(items), "name": name})
        items.append({"name": name, "primitives": [{"attributes": where}]})
    text = json.dumps({"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": items,
                       "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(blob)}]}).encode()
    text += b" " * (-len(text) % 4)
    with open(path, "wb") as out:
        out.write(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(blob)))
        out.write(struct.pack("<II", len(text), 0x4E4F534A) + text + struct.pack("<II", len(blob), 0x004E4942) + blob)
    print(os.path.basename(path), len(text) + len(blob) >> 10, "kB raw", flush=True)


def up(p):
    return np.stack([p[..., 0], p[..., 2], -p[..., 1]], -1).astype("f4")


def do_survey(work, out):
    builds = [b for b in frame.buildings(1650) if not (b["low"][0] < 14 and b["high"][0] > -14 and b["low"][1] < 8 and b["high"][1] > -8)]
    near = [b for b in builds if max(abs(b["centre"][0]), abs(b["centre"][1])) < DEEP]
    far = [b for b in builds if max(abs(b["centre"][0]), abs(b["centre"][1])) >= DEEP and b["centre"][1] > -400]
    walls, info = survey.facades(near)
    roofs = np.concatenate([b["Roof"] for b in near])
    centre = np.concatenate([np.repeat(b["centre"][None, :2], len(b["Roof"]), 0) for b in near])
    far_roof = np.concatenate([b["Roof"] for b in far])
    far_centre = np.concatenate([np.repeat(b["centre"][None, :2], len(b["Roof"]), 0) for b in far])
    far_wall = np.concatenate([b["Wall"] for b in far])
    trees = survey.trees(HALF, near)
    # Crowns of the next streets: many where the camera rests its eye, the larger ones all round for the way in.
    outer = survey.trees(1000.0, builds)
    x, y = outer[:, 0], outer[:, 1]
    turn = np.degrees(np.arctan2(x - EYE[0], y - EYE[1])) - AHEAD
    next_, ahead = np.maximum(abs(x), abs(y)) > HALF, abs(turn) < 40
    rest = outer[next_ & ~ahead & (outer[:, 4] > 3.0)]
    trees = np.concatenate([trees, outer[next_ & ahead & (outer[:, 4] > 2.0)], rest[np.argsort(-rest[:, 4])[:2400]]])
    np.savez(f"{work}/quarter.npz", walls=walls, info=info, roofs=roofs, centre=centre, far_roof=far_roof, far_centre=far_centre, far_wall=far_wall, trees=trees)
    print("near", len(near), len(walls), len(roofs), "far", len(far), len(far_wall), len(far_roof), "trees", len(trees))


def painted(tone):
    """One linear colour a triangle as square roots in bytes, one row a corner."""
    full = np.concatenate([np.sqrt(np.clip(tone, 0, 1)), np.ones((len(tone), 1))], 1)
    return np.repeat((full * 255 + 0.5).astype("u1"), 3, 0)


def round_walls(walls, length, height):
    """Round towers, which the model builds of many narrow walls: (rows, place round the circle 0..1 a corner, radius)."""
    rows = np.flatnonzero((length < 2.6) & (height > 7))
    ends = np.round(walls[rows][..., :2] * 5).astype(np.int64)
    _, node = np.unique(ends.reshape(-1, 2), axis=0, return_inverse=True)
    node = node.reshape(-1, 3)
    links = coo_matrix((np.ones(node.size), (np.repeat(np.arange(len(rows)), 3), node.ravel())))
    _, chain = connected_components(links @ links.T, directed=False)
    for one in np.flatnonzero(np.bincount(chain) >= 12):
        own = rows[chain == one]
        x, y = walls[own][..., :2].reshape(-1, 2).T
        (a, b, c), *_ = np.linalg.lstsq(np.stack([2 * x, 2 * y, np.ones(len(x))], 1), x * x + y * y, rcond=None)
        radius = math.sqrt(max(c + a * a + b * b, 0))
        if not 1.5 < radius < 9 or np.abs(np.hypot(x - a, y - b) - radius).max() > 0.35:
            continue
        angle = np.arctan2(y - b, x - a).reshape(-1, 3)
        first = angle[:, :1]
        angle = first + (angle - first + np.pi) % (2 * np.pi) - np.pi
        yield own, angle / (2 * np.pi) + 0.5, radius


def whole(roll):
    """Dice rolls as whole bytes that still pick the plaster the exact roll picks in the building's level."""
    plaster = lambda number: np.searchsorted([row[0] for row in outlook_parts.PLASTER], number, side="right")
    down = np.floor(roll * 255)
    return np.clip(down + np.sign(plaster(roll) - plaster(down / 255)), 0, 255).astype("u1")


def do_houses(work, out):
    data = np.load(f"{work}/quarter.npz")
    walls, info, roofs = data["walls"], data["info"], data["roofs"]
    # One seed per building part: its walls share info[..., 4].
    seed = info[:, 0, 4].astype(int)
    length, height = info[:, 0, 2], info[:, 0, 3]
    u, v = info[..., 0], info[..., 1]
    bays = np.maximum(1, np.round((length - 0.6) / 3.0))
    # Terrain slopes, so storeys hang from the eaves down: v counts from the top of the wall.
    storeys = np.maximum(1, np.round((height - 1.0) / 2.95))
    du = np.where(length[:, None] > 2.4, u / length[:, None] * bays[:, None], 0.02)
    dv = v - (height - storeys * 2.95 - 0.35)[:, None]
    dv = np.where((height > 2.6)[:, None], np.clip(dv / 2.95, 0, storeys[:, None] - 0.003), 0.985)
    rng = np.random.default_rng(12)
    parts = seed.max() + 1
    tall = np.zeros(parts)
    size = np.zeros(parts)
    np.maximum.at(tall, seed, storeys)
    np.maximum.at(size, seed, length)
    dice = rng.random((parts, 4))
    kind = np.where(size < 7, 3, np.where((tall >= 4) & (dice[:, 0] < 0.45), 1, np.where(dice[:, 0] < 0.72, 0, 2)))
    # Short end walls of flats have few windows.
    each = kind[seed]
    each = np.where((each == 1) & (length < 0.45 * size[seed]), 3, each)
    each = np.where((bays <= 1) & (length < 2.4), 3, each)
    colours = dice[seed, 1]
    rings = list(round_walls(walls, length, height))
    print("round towers", len(rings), [round(r, 1) for *_, r in rings])
    for own, turn, size_ in rings:
        # Windows run round a tower; plaster and kind come from the longest wall it stands at.
        du[own] = turn * max(4, round(2 * np.pi * size_ / 3.0)) + 1
        away = np.hypot(*(walls[..., :2].mean(1) - walls[own][..., :2].mean((0, 1))).T)
        host = np.where(away < size_ + 14, length, 0).argmax()
        each[own], colours[own] = kind[seed[host]], colours[host]
    tint = whole(colours)
    corner = lambda a: np.repeat(np.asarray(a)[:, None], 3, 1)
    bay = np.stack([du + corner(np.floor(dice[seed, 2] * 4)), dv + corner(np.floor(dice[seed, 3] * 4))], -1)
    # How far below its eaves and above the ground: the shader darkens the foot of a wall from this.
    foot = np.clip(v / 12.0, 0, 1)
    house = np.stack([corner(tint), corner(each * 60 + 20), (foot * 31).astype(int) * 8, np.full(u.shape, 255)], -1).astype("u1")
    # Eaves, chimneys, plant and one clean colour a roof.
    reach, cell = 1700.0, 0.6
    picture = frame.local_raster("dop", -reach, -reach, reach, reach, int(2 * reach / cell), int(2 * reach / cell), cv2.INTER_AREA)

    def seen(x, y):
        at = lambda v: np.clip(((v + reach) / cell).astype(int), 0, picture.shape[0] - 1)
        return (picture[at(-y), at(x)].astype("f4") / 255) ** 2.2
    _, lake = height_grid(HALF, 1025)

    def wet(x, y):
        at = lambda v: np.clip(np.round((v + HALF) / (2 * HALF) * 1024).astype(int), 0, 1024)
        return lake[at(-y), at(x)] & (np.maximum(np.abs(x), np.abs(y)) < HALF)
    top, tone = dressing.dressed(roofs, walls, data["centre"], seen, wet, seen_from=lambda x, y: (np.hypot(x - EYE[0], y - EYE[1]) < 470) | (np.hypot(x, y) < 260))
    afloat, varnish = boats.everything(outlook_parts.moored())
    garden, planted = plot_shapes.everything(plot_shapes.trees(data["trees"]))
    top, tone = np.concatenate([top, afloat, garden]), np.concatenate([tone, varnish, planted])
    print("roofs", len(roofs), "dressed", len(top), "of them on the plot", len(garden))
    meshes = {
        "walls": {"POSITION": up(walls).reshape(-1, 3), "TEXCOORD_0": (np.clip(bay / 64, 0, 1) * 8191).round().astype("u2").reshape(-1, 2) * 8, "COLOR_0": house.reshape(-1, 4)},
        "roofs": {"POSITION": up(top).reshape(-1, 3), "COLOR_0": painted(tone)},
    }
    write_glb(f"{work}/houses-raw.glb", meshes)
    # Phones: plain roofs and our plot, and only what the way in passes.
    close = lambda t: np.hypot(*t.mean(1)[:, :2].T) < 760
    few, bare = np.repeat(close(walls), 3), close(roofs)
    plain = {"walls": {k: a[few] for k, a in meshes["walls"].items()},
             "roofs": {"POSITION": up(np.concatenate([roofs[bare], garden])).reshape(-1, 3), "COLOR_0": painted(np.concatenate([tone[:len(roofs)][bare], planted]))}}
    write_glb(f"{work}/houses-s-raw.glb", plain)
    far_r, far_w = data["far_roof"], data["far_wall"]
    # Beyond the quarter only roofs travel, and only those the camera can see; the page drops walls from their rims.
    mid = far_r.mean(1)[:, :2] - EYE
    turn = np.degrees(np.arctan2(mid[:, 0], mid[:, 1])) - AHEAD
    before = (np.abs(turn) < 42) | (np.hypot(*(mid + EYE).T) < 900)
    write_glb(f"{work}/suburbs-raw.glb", {"roofs": {
        "POSITION": up(far_r[before]).reshape(-1, 3),
        "COLOR_0": painted(dressing.colours(far_r[before], data["far_centre"][before], seen))}})
    print("suburb roofs", int(before.sum()))
    # The same for Blender, unpacked.
    still, still_tone = dressing.dressed(roofs, walls, data["centre"], seen, wet, soffit=True)
    np.savez(f"{work}/houses.npz", walls=walls, bay=bay, kind=each, tint=colours, roofs=still, roof_tone=still_tone, far_roof=far_r, far_wall=far_w)


def height_grid(half, size):
    h = frame.local_raster("alti", -half, -half, half, half, size, size) - frame.H0
    lake = h < LAKE + 0.1
    lake = ndimage.binary_opening(lake, iterations=1)
    return np.where(lake, LAKE - 1.3, h), lake


def do_land(work, out):
    size = 1025
    h, lake = height_grid(HALF, size)
    lake = photo.shoreline(lake)
    # The waterline has to run true, and height errors there move it sideways: an even bank instead of a step.
    away = ndimage.gaussian_filter(ndimage.distance_transform_edt(~lake) - ndimage.distance_transform_edt(lake), 1.5)
    h = np.where(away > 0, np.minimum(h, LAKE + 0.45 * away), np.maximum(LAKE - 1.3, LAKE + 0.45 * away))
    h, lake, ours = plot_shapes.level(h, lake, HALF)
    p, f = tin(h, 0.75, np.maximum(1 + 1.6 * np.exp(-(away / 2.5) ** 2), 9.0 * ours))
    x, y = p[:, 0] / (size - 1) * 2 * HALF - HALF, HALF - p[:, 1] / (size - 1) * 2 * HALF
    z = h[p[:, 1], p[:, 0]]
    v = np.stack([x, y, z], -1)
    n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    f = np.where((n[:, 2] < 0)[:, None], f[:, ::-1], f)
    write_glb(f"{work}/land-raw.glb", {"land": {"POSITION": up(v[f]).reshape(-1, 3)}})
    np.savez(f"{work}/land.npz", v=v, f=f)
    np.save(f"{work}/lake.npy", lake)
    print("land", len(v), len(f))


def do_trees(work, out):
    """12 bytes a tree: x, z, ground (int16, 1/30 m), height and radius (uint8, 1/6 and 1/12 m), r g b, dice."""
    t = plot_shapes.trees(np.load(f"{work}/quarter.npz")["trees"])
    rng = np.random.default_rng(5)
    # Bushes nearby come after the trees, so the page can draw them with fewer leaves.
    t = t[np.argsort(np.hypot(t[:, 0], t[:, 1]) + 210.0 * (t[:, 3] < 3.5), kind="stable")]
    row = np.zeros(len(t), dtype=[("p", "<i2", 3), ("s", "u1", 2), ("c", "u1", 3), ("d", "u1")])
    row["p"] = np.round(np.stack([t[:, 0], t[:, 2], -t[:, 1]], 1) * 30)
    row["s"] = np.clip(np.stack([t[:, 3] * 6, t[:, 4] * 12], 1), 1, 255)
    row["c"] = np.clip(np.sqrt(np.clip(t[:, 5:8], 0, 1)) * 255, 0, 255)
    row["d"] = rng.integers(0, 256, len(t))
    row.tofile(f"{out}/trees.bin")
    np.save(f"{work}/trees.npy", t)
    print("trees", len(t), os.path.getsize(f"{out}/trees.bin") // 1000, "kB")


def write_picture(pixels, path, **options):
    """Under another name first: others read these files while they are made again."""
    stem, ending = os.path.splitext(path)
    Image.fromarray(pixels).save(f"{stem}.part{ending}", **options)
    os.replace(f"{stem}.part{ending}", path)


def do_ground(work, out):
    speed = int(os.environ.get("AVIF_SPEED", "4"))
    for name, half, size, quality in (("ground0", 102.4, 2048, 46), ("ground1", 409.6, 2048, 44)):
        page = photo.to_srgb8(photo.ground(-half, -half, half, half, size, size))
        write_picture(page, f"{work}/{name}.png")
        write_picture(page, f"{out}/{name}.avif", quality=quality, speed=speed)
        write_picture(cv2.resize(page, (size // 2, size // 2), interpolation=cv2.INTER_AREA), f"{out}/{name}-s.avif", quality=quality, speed=speed)
        print(name, os.path.getsize(f"{out}/{name}.avif") // 1000, "kB", flush=True)


if __name__ == "__main__":
    source, target, *steps = sys.argv[1:]
    for step in steps or ["survey", "land", "houses", "trees", "ground"]:
        globals()[f"do_{step}"](source, target)
