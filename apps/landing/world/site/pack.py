# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""pack.py WORK_DIR OUT_DIR [step ...]: folds the relief, light and lamps into the files the page loads.

Steps: colour light relief lakes lamps glow noise. The GLBs still need tools: see build.sh.
"""
import os
import sys

import cv2
import numpy as np
import trimesh
from PIL import Image
from scipy import ndimage
from scipy.spatial import Delaunay

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "city"))
import frame  # noqa: E402
from relief import REACH, RINGS  # noqa: E402
from tin import tin  # noqa: E402

ORDER = ["wide", "alps", "mid", "near", "home"]
COLOUR = {"wide": (1024, 42), "alps": (3072, 36), "mid": (3072, 35), "near": (2048, 40), "home": (1536, 44)}
LIGHT = {"wide": (512, 52), "alps": (2048, 38), "mid": (2048, 38), "near": (1024, 52), "home": (1024, 52)}
GRID = {"wide": (513, 190), "alps": (2049, 72), "mid": (1025, 19), "near": (1025, 5), "home": (1025, 1.5)}
ELEVATIONS = [-2.0 + 0.5 * i for i in range(21)] + [9.0 + i for i in range(13)]
FIRST_LIGHT = (-3.0, 25.0)  # keep in step with src/world/levels/site/country.ts


FOCUS = ((-60e3, 15e3), (6e3, 75e3), 0.78)  # x and south-going z of the Alps' dense part; see country.ts


def focus(image, size):
    """Spreads the Alps' picture unevenly: `share` of each side shows the peaks behind the city."""
    half, places = 75e3, []
    for start, end in FOCUS[:2]:
        rest = (1 - FOCUS[2]) / (2 * half - (end - start))
        knots = [0, (start + half) * rest, (start + half) * rest + FOCUS[2], 1]
        places.append(np.interp((np.arange(size) + 0.5) / size, knots, [-half, start, end, half]))
    n = image.shape[0]
    u, v = np.meshgrid((places[0] + half) / (2 * half) * n - 0.5, (places[1] + half) / (2 * half) * n - 0.5)
    # Outside the dense part many pixels fall on one: soften first, then take the sharp ones where they fit.
    soft = cv2.remap(cv2.GaussianBlur(image, (0, 0), 1.2 * n / size), u.astype("f4"), v.astype("f4"), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    sharp = cv2.remap(image, u.astype("f4"), v.astype("f4"), cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    x, z = np.meshgrid(*places)
    dense = (x > FOCUS[0][0]) & (x < FOCUS[0][1]) & (z > FOCUS[1][0]) & (z < FOCUS[1][1])
    return np.where(dense[..., None] if image.ndim == 3 else dense, sharp, soft)


def quiet(image, ring):
    """Softens what no camera sees sharply, so it costs next to nothing: land outside the view of the rest pose.

    Two cameras count: the first stands 17 km out, 22 degrees east of north, and looks back over the city; the second
    stands over the lake before the plot and looks along compass 72. Works on a picture of the whole ring.
    """
    if ring not in ("mid", "alps"):
        return image
    half, size = RINGS[ring][0], image.shape[0]
    axis = (np.arange(size) + 0.5) / size * 2 * half - half
    x, z = np.meshgrid(axis, axis)
    sharp = np.zeros((size, size), "f4")
    for east, south, compass, wide in ((7500, -18500, 202, 44), (-2000, 700, 72, 42)):
        way = np.radians(compass)
        along, across = np.sin(way) * (x - east) - np.cos(way) * (z - south), np.cos(way) * (x - east) + np.sin(way) * (z - south)
        sharp = np.maximum(sharp, np.clip((np.radians(wide) - np.abs(np.arctan2(across, along))) / np.radians(7), 0, 1))
    sharp = sharp.astype("f4")
    soft = cv2.GaussianBlur(image, (0, 0), 90 / (2 * half / size) if ring == "alps" else 2.4 * size / 2048)
    return image * (sharp[..., None] if image.ndim == 3 else sharp) + soft * (1 - (sharp[..., None] if image.ndim == 3 else sharp))


def smaller(image, size):
    return cv2.resize(image, (size, size), interpolation=cv2.INTER_AREA) if image.shape[0] != size else image


def save(image, path, quality, small=None):
    options = {"quality": quality, "speed": int(os.environ.get("AVIF_SPEED", "4"))} if path.endswith("avif") else {"quality": quality, "method": 6}
    stem, ext = os.path.splitext(path)
    for target, picture in [(path, image)] + ([(f"{stem}-s{ext}", smaller(image, small))] if small else []):
        # Whole or not at all: a page may be loading the old one right now.
        Image.fromarray(picture).save(f"{stem}.part{ext}", **options)
        os.replace(f"{stem}.part{ext}", target)
    print(os.path.basename(path), os.path.getsize(path) // 1000, "kB", flush=True)


def colour(work, out, ring):
    size, quality = COLOUR[ring]
    image = cv2.imread(f"{work}/{ring}-c.png")[..., ::-1]
    linear = quiet((image.astype("f4") / 255) ** 2.2, ring)
    linear = np.clip(focus(linear, size) if ring == "alps" else smaller(linear, size), 0, 1)
    save((linear ** (1 / 2.2) * 255 + 0.5).astype("u1"), f"{out}/{ring}.avif", quality, size // 2)


def light(work, out, ring):
    """Red: first sun. Green: lean towards the sunrise. Blue: sky. Alpha: 0 on lakes."""
    size, quality = LIGHT[ring]
    first = done = None
    for i in range(len(ELEVATIONS) - 1, -1, -1):  # walk down from the morning; stop at the first dark step
        grey = cv2.imread(f"{work}/{ring}-sun-{i:02d}.png", cv2.IMREAD_UNCHANGED)
        lit = np.minimum(grey.astype("f4") * (4 / 65535), 1)
        if first is None:
            first, done = np.full(lit.shape, ELEVATIONS[-1] + 1.0, "f4"), np.zeros(lit.shape, bool)
        step = ELEVATIONS[i] - (ELEVATIONS[i - 1] if i else ELEVATIONS[0] - 0.5)
        done |= lit < 0.03
        first -= np.where(done, 0, lit * step).astype("f4")
    red = np.clip((first - FIRST_LIGHT[0]) / FIRST_LIGHT[1], 0, 1)
    half, _ = RINGS[ring]
    h = np.load(f"{work}/{ring}-h.npy")
    h = h if ring == "alps" else smaller(h, size)
    gy, gx = np.gradient(h, 2 * half / h.shape[0])
    norm = np.sqrt(1 + gx * gx + gy * gy)
    bearing = np.radians(108.0)
    lean = (-gx * np.sin(bearing) + gy * np.cos(bearing)) / norm
    sky = cv2.imread(f"{work}/{ring}-sky.png", cv2.IMREAD_UNCHANGED).astype("f4") / 65535 / 0.8
    lake = np.load(f"{work}/{ring}-w.npy").astype("f4")
    lake = lake if ring == "alps" else smaller(lake, size)
    lake = np.clip((ndimage.gaussian_filter(lake, 0.7) - 0.5) * 2.5 + 0.5, 0, 1)
    red, lean, sky = (quiet(a.astype("f4"), ring) for a in (red, lean, sky))
    if ring == "alps":
        red, lean, sky, lake = (np.clip(focus(a.astype("f4"), size), -1, 1) for a in (red, lean, sky, lake))
    baked = np.stack([smaller(red, size), lean * 0.5 + 0.5, np.clip(smaller(sky, size), 0, 1), np.clip(1 - lake, 0, 1)], -1)
    # Under water the values never show; flat ones compress to nothing.
    baked[..., :3] = np.where(lake[..., None] > 0.98, 0.5, baked[..., :3])
    data = (baked * 255 + 0.5).astype("u1")
    save(data, f"{out}/{ring}-light.avif", quality, size // 2)


def glb(path, vertices, faces):
    trimesh.Trimesh(vertices, faces, process=False).export(path)


def relief(work, out, ring):
    """A triangle mesh that follows the relief to within a set error, with a hole for the next ring and a skirt."""
    size, error = GRID[ring]
    half, _ = RINGS[ring]
    h = np.load(f"{work}/{ring}-h.npy")
    # The lake bed lies well under the water, or the two surfaces fight at a distance.
    h = h - 14 * ndimage.binary_erosion(np.load(f"{work}/{ring}-w.npy"), iterations=1)
    axis = (np.linspace(0, 1, size) * h.shape[0] - 0.5).astype("f4")
    blur = cv2.GaussianBlur(h, (0, 0), max(0.4, h.shape[0] / size * 0.4))
    u, v = np.meshgrid(axis, axis)
    grid = cv2.remap(blur, u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    measure = grid
    if ring == "alps":  # the hero looks south: elsewhere the mesh may be twice as far off
        along = np.linspace(-half, half, size)
        ahead = (along > -62e3) & (along < 20e3), (along > 0) & (along < 76e3)
        measure = grid * (0.42 + 0.58 * ndimage.gaussian_filter(np.outer(ahead[1], ahead[0]).astype("f4"), 25))
    points, faces = tin(measure, error)
    x = points[:, 0] / (size - 1) * 2 * half - half
    y = -(points[:, 1] / (size - 1) * 2 * half - half)
    z = grid[points[:, 1], points[:, 0]].astype("f8")
    at = ORDER.index(ring)
    if at + 1 < len(ORDER):
        inner = RINGS[ORDER[at + 1]][0]
        gone = (np.abs(x[faces]) < inner * 0.985).all(1) & (np.abs(y[faces]) < inner * 0.985).all(1)
        faces = faces[~gone]
        # Dip under the finer ring where the two overlap.
        z -= np.where(np.maximum(abs(x), abs(y)) < inner * 0.995, error * 3, 0)
    rim = np.where((abs(abs(x) - half) < 1e-3 * half) | (abs(abs(y) - half) < 1e-3 * half))[0]
    vertices = np.stack([x, z, -y], 1)
    if ring != "wide":
        order = rim[np.argsort(np.arctan2(y[rim], x[rim]))]
        low = vertices[order] - [0, error * 14, 0]
        n, base = len(order), len(vertices)
        a, b, c, d = order, np.roll(order, -1), base + np.arange(n), base + np.roll(np.arange(n), -1)
        vertices = np.concatenate([vertices, low])
        faces = np.concatenate([faces, np.stack([a, c, b], 1), np.stack([b, c, d], 1), np.stack([a, b, c], 1), np.stack([b, d, c], 1)])
    normal = np.cross(vertices[faces[:, 1]] - vertices[faces[:, 0]], vertices[faces[:, 2]] - vertices[faces[:, 0]])
    count = len(faces) if ring == "wide" else len(faces) - 4 * len(rim)
    flip = normal[:, 1] < 0
    flip[count:] = False
    faces = np.where(flip[:, None], faces[:, ::-1], faces)
    glb(f"{work}/{ring}-raw.glb", vertices, faces)
    print(ring, len(vertices), "points", len(faces), "triangles", flush=True)


def lakes(work, out):
    """Lake surfaces a little larger than the lakes; the land's own mask cuts the shore."""
    import pyogrio
    from shapely.geometry import Polygon
    data = pyogrio.read_dataframe(f"{frame.DATA}/tlmr/swissTLMRegio_Product_LV95.gpkg", layer="tlmregio_landcover_landcover",
                                  columns=["objval"], where="objval IN ('See', 'Stausee')")
    raw = np.load(f"{work}/alps-h.npy")
    half, size = RINGS["alps"]
    all_v, all_f, base = [], [], 0
    for shape in data.geometry:
        for part in getattr(shape, "geoms", [shape]):
            ring = np.array(part.exterior.coords)
            x, y = frame.to_local(ring[:, 0], ring[:, 1])
            flat = Polygon(np.stack([x, y], 1)).buffer(0)
            far = max(abs(flat.centroid.x), abs(flat.centroid.y))
            if flat.is_empty or far > 74000 or flat.area < (2.5e5 if far < 30000 else 1e6):
                continue
            level = np.nanmedian(ring[:, 2]) if ring.shape[1] > 2 else np.nan
            grown = flat.simplify(60).buffer(260).simplify(60)
            x0, y0, x1, y1 = grown.bounds
            pitch = 2500
            gx, gy = np.meshgrid(np.arange(x0, x1, pitch), np.arange(y0, y1, pitch))
            edge = np.array(grown.segmentize(1200).exterior.coords)[:-1]
            points = np.concatenate([edge, np.stack([gx.ravel(), gy.ravel()], 1)])
            inside = np.zeros(len(points), bool)
            inside[:len(edge)] = True
            from shapely import contains_xy
            inside[len(edge):] = contains_xy(grown.buffer(-300), points[len(edge):, 0], points[len(edge):, 1])
            points = points[inside]
            tri = Delaunay(points).simplices
            middle = points[tri].mean(1)
            tri = tri[contains_xy(grown, middle[:, 0], middle[:, 1])]
            inner = flat.buffer(-80)
            probe = (inner if not inner.is_empty else flat).representative_point()
            col, row = int((probe.x + half) / (2 * half) * size), int((half - probe.y) / (2 * half) * size)
            bent = raw[row, col] + frame.H0 + (probe.x ** 2 + probe.y ** 2) / REACH
            if not np.isfinite(level) or abs(level - bent) > 8 or level < 100:
                level = bent
            if abs(level - frame.LAKE) < 1.5:
                level = frame.LAKE
            z = level - frame.H0 - (points ** 2).sum(1) / REACH - 0.4
            a, b, c = (points[tri[:, k]] for k in range(3))
            turn = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
            tri = np.where((turn < 0)[:, None], tri[:, ::-1], tri)
            all_v.append(np.stack([points[:, 0], z, -points[:, 1]], 1))
            all_f.append(tri + base)
            base += len(points)
    glb(f"{work}/lakes-raw.glb", np.concatenate(all_v), np.concatenate(all_f))
    print("lakes", len(all_v), base, "points")


def lamps(work, out):
    for name, reach, keep in (("wide", 250000, 27000), ("near", 27000, 30000)):
        rows = np.load(f"{work}/lights-{name}.npy")
        rng = np.random.default_rng(3)
        if name == "near":  # thin the countryside before the town
            r = np.hypot(rows[:, 0], rows[:, 1])
            weight = np.clip(1.5 - r / 22000, 0.25, 1) * (0.35 + rows[:, 2])
        else:
            r = np.maximum(abs(rows[:, 0]), abs(rows[:, 1]))
            weight = 0.02 + 0.98 * np.clip((r - 13000) / 12000, 0, 1)
            # The camera falls towards the middle: many lamps there, or the land would seem to go dark on the way.
            weight *= 0.35 + 2.6 * np.exp(-(r / 80000) ** 2)
        rows = rows[rng.choice(len(rows), min(keep, len(rows)), replace=False, p=weight / weight.sum())]
        height = np.zeros(len(rows), "f4")
        for ring in ORDER:
            half, size = RINGS[ring]
            h = np.load(f"{work}/{ring}-h.npy", mmap_mode="r")
            inside = np.maximum(abs(rows[:, 0]), abs(rows[:, 1])) < half * 0.99
            c = ((rows[inside, 0] + half) / (2 * half) * size).astype(int)
            r = ((half - rows[inside, 1]) / (2 * half) * size).astype(int)
            height[inside] = h[r, c]
        order = np.lexsort((rows[:, 1] // (reach / 32), rows[:, 0] // (reach / 32)))
        data = np.zeros(len(rows), dtype=[("x", "<u2"), ("z", "<u2"), ("h", "<u2"), ("g", "u1", 2)])
        data["x"] = np.clip((rows[:, 0] / reach * 0.5 + 0.5) * 65535, 0, 65535)
        data["z"] = np.clip((-rows[:, 1] / reach * 0.5 + 0.5) * 65535, 0, 65535)
        data["h"] = np.clip((height + 8 + 10000) * 4, 0, 65535)
        data["g"] = np.clip(np.stack([np.sqrt(rows[:, 2]), rows[:, 3]], 1) * 255, 0, 255)
        data[order].tofile(f"{out}/lamps-{name}.bin")
        data[order][rng.random(len(data)) < 0.45].tofile(f"{out}/lamps-{name}-s.bin")
        print("lamps", name, len(data))


def glow(work, out):
    """Red: street light on the ground. Green: hollows where mist collects. 54 km square.

    Blue: the same hollows for the whole of the Alps, 150 km square.
    """
    size, half = 1024, 27000
    rows = np.load(f"{work}/lights-near.npy")
    image = np.zeros((size, size), "f4")
    u, v = ((rows[:, 0] + half) / (2 * half) * size).astype(int), ((half - rows[:, 1]) / (2 * half) * size).astype(int)
    np.add.at(image, (v.clip(0, size - 1), u.clip(0, size - 1)), rows[:, 2])
    lamp = np.clip(ndimage.gaussian_filter(image, 1.3) * 0.55 + ndimage.gaussian_filter(image, 6) * 1.1, 0, 1)
    ring_half, _ = RINGS["alps"]
    h = np.load(f"{work}/alps-h.npy")
    axis = np.linspace(-half, half, size)
    x, y = np.meshgrid(axis, -axis)
    scale = h.shape[0] / (2 * ring_half)
    z = cv2.remap(cv2.GaussianBlur(h, (0, 0), 1.5), ((x + ring_half) * scale).astype("f4"), ((ring_half - y) * scale).astype("f4"), cv2.INTER_LINEAR)
    z = z + (x * x + y * y) / REACH
    hollow = ndimage.gaussian_filter(z, 45) - z
    mist = 1 / (1 + np.exp(-(hollow - 55) / 45)) * np.clip((420 - z) / 260, 0, 1)
    clear = np.exp(-((x + 800) ** 2 + (y + 500) ** 2) / (2 * 3600.0 ** 2))
    mist = ndimage.gaussian_filter(mist * (1 - 0.95 * clear), 3)
    axis = (np.arange(size) + 0.5) / size * 2 * ring_half - ring_half
    x, y = np.meshgrid(axis, -axis)
    z = cv2.resize(cv2.GaussianBlur(h, (0, 0), 1.5), (size, size), interpolation=cv2.INTER_AREA) + (x * x + y * y) / REACH
    # Valleys above the lake country lie higher the deeper they cut into the Alps: only the hollow counts there.
    hollow = ndimage.gaussian_filter(z, 2400 / (2 * ring_half / size)) - z
    broad = 1 / (1 + np.exp(-(hollow - 70) / 50)) * np.clip((560 - z) / 300, 0, 1)
    broad = ndimage.gaussian_filter(broad, 1.0)
    save((np.stack([lamp, np.clip(mist, 0, 1), np.clip(broad, 0, 1)], -1) * 255).astype("u1"), f"{out}/glow.webp", 72, 512)


def noise(work, out):
    """Two tiling cloud fields for mist, water and ground grain."""
    rng, size = np.random.default_rng(9), 512
    f = np.hypot(*np.meshgrid(np.fft.fftfreq(size), np.fft.fftfreq(size)))
    f[0, 0] = 1
    fields = []
    for power in (1.55, 1.25):
        field = np.fft.ifft2(np.fft.fft2(rng.normal(size=(size, size))) / f ** power * (f > 1.5 / size)).real
        rank = field.ravel().argsort().argsort().reshape(size, size) / size ** 2
        fields.append(0.5 * rank + 0.5 * np.clip((field / field.std()) * 0.18 + 0.5, 0, 1))
    save((np.stack([*fields, np.full((size, size), 0.5)], -1) * 255).astype("u1"), f"{out}/noise.webp", 80)


if __name__ == "__main__":
    source, target, *steps = sys.argv[1:]
    os.makedirs(target, exist_ok=True)
    for step in steps or ["colour", "light", "relief", "lakes", "lamps", "glow", "noise"]:
        name, _, only = step.partition(":")
        job = globals()[name]
        if name in ("colour", "light", "relief"):
            for each in [only] if only else ORDER:
                job(source, target, each)
        else:
            job(source, target)
