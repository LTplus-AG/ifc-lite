# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The plot close up: level gravel up to the quay, grass blade by blade, clipped hedges. For stills of the quarter."""
import bpy
import lawn
import leaves
import numpy as np
from stage import plain_material

CELL = 204.8 / 410
QUAY = np.array([(-26, -39.6), (30, -39.6), (90, -40.9), (124, -42.6)], "f8")
HEDGES = ((53.0, -28.2, 53.0, 14.0), (53.0, -28.6, 88.0, -28.6))


def _axes(shape):
    x = -102.4 + (np.arange(shape[1]) + 0.5) * CELL
    y = 102.4 - (np.arange(shape[0]) + 0.5) * CELL
    return np.meshgrid(x, y)


def levelled(z):
    """The survey still holds the banks of the hedges and beds we took out: grade the gravel evenly."""
    z = z.astype("f4").copy()
    x, y = _axes(z.shape)

    def column(at):
        k = int((at + 102.4) / CELL)
        soft = np.convolve(np.pad(z[:, k - 2:k + 3].mean(1), 12, mode="edge"), np.ones(25) / 25, mode="valid")
        return soft[:, None]
    along = np.clip((x - 28.5) / (52.5 - 28.5), 0, 1)
    even = column(28.0) * (1 - along) + column(56.0) * along
    # Down to the level of the quay path over the last strides before it.
    down = np.clip((y + 29.0) / 14.0, 0, 1)
    down = down * down * (3 - 2 * down)
    even = -0.33 * (1 - down) + even * down
    # A mown lawn follows the survey without its bumps.
    smooth, core = z, np.array([1, 4, 6, 4, 1]) / 16
    for _ in range(4):
        smooth = np.apply_along_axis(np.convolve, 1, np.pad(smooth, ((0, 0), (2, 2)), mode="edge"), core, mode="valid")
        smooth = np.apply_along_axis(np.convolve, 0, np.pad(smooth, ((2, 2), (0, 0)), mode="edge"), core, mode="valid")
    plot = np.clip(np.minimum(np.minimum(x + 21, 30 - x), np.minimum(y + 36, 11 - y)), 0, 1)
    z = z * (1 - plot) + smooth * plot
    edge = np.minimum(np.minimum(x - 27.5, 53.5 - x), np.minimum(y + 31.0, 15.0 - y))
    weight = np.clip(edge / 1.5, 0, 1)
    z = z * (1 - weight) + even * weight
    wall = np.interp(x, QUAY[:, 0], QUAY[:, 1])
    path = (x > -26) & (x < 124) & (y > wall - 0.15) & (y < wall + 7.0)
    return np.where(path, np.maximum(z * 0.3 - 0.33 * 0.7, -0.36), z)


def _height(z, x, y):
    """Between the four cells around each place."""
    r, c = np.clip((102.4 - y) / CELL - 0.5, 0, z.shape[0] - 1.01), np.clip((x + 102.4) / CELL - 0.5, 0, z.shape[1] - 1.01)
    i, j = r.astype(int), c.astype(int)
    u, v = r - i, c - j
    return (z[i, j] * (1 - v) + z[i, j + 1] * v) * (1 - u) + (z[i + 1, j] * (1 - v) + z[i + 1, j + 1] * v) * u


def _sheets(name, corners, tone, materials):
    """Loose quads with one tone each."""
    mesh = bpy.data.meshes.new(name)
    count = len(corners)
    mesh.vertices.add(count * 4)
    mesh.vertices.foreach_set("co", corners.astype("f4").ravel())
    mesh.loops.add(count * 4)
    mesh.loops.foreach_set("vertex_index", np.arange(count * 4, dtype="i4"))
    mesh.polygons.add(count)
    mesh.polygons.foreach_set("loop_start", np.arange(0, count * 4, 4, dtype="i4"))
    vary = mesh.color_attributes.new("vary", "FLOAT_COLOR", "POINT")
    full = np.ones((count * 4, 4), "f4")
    full[:, :3] = np.repeat(tone, 4, 0)
    vary.data.foreach_set("color", full.ravel())
    mesh.update()
    mesh.materials.append(materials)
    return mesh


def _tuft(rng, half, count):
    """A patch of mown grass that thins out towards its rim, blades 3 to 6 cm long, leaning every way."""
    foot = np.concatenate([rng.normal(0, half * 0.62, (count, 2)).clip(-1.9 * half, 1.9 * half), np.full((count, 1), -0.015)], 1)
    turn, lean = rng.uniform(0, 2 * np.pi, count), rng.uniform(0.1, 0.9, count)
    way = np.stack([np.cos(turn), np.sin(turn), 0 * turn], 1)
    side = np.stack([-np.sin(turn), np.cos(turn), 0 * turn], 1) * rng.uniform(0.0025, 0.0045, (count, 1))
    tall = rng.uniform(0.03, 0.062, (count, 1))
    tip = foot + way * tall * np.sin(lean)[:, None] + [0, 0, 1] * tall * np.cos(lean)[:, None]
    corners = np.stack([foot - side, foot + side, tip + side * 0.35, tip - side * 0.35], 1)
    tone = rng.uniform(0.7, 1.3, (count, 1)) * (1 + rng.normal(0, 0.06, (count, 3)) * [1.4, 0.4, 0.8])
    dry = rng.random((count, 1)) < 0.06
    return corners, np.where(dry, tone * [2.0, 1.45, 2.0], tone)


def turf(z, material, half=0.25):
    rng = np.random.default_rng(12)
    meshes = [_sheets(f"turf {k}", *_tuft(rng, half, 2600), material) for k in range(5)]
    home = bpy.data.collections.new("turf")
    bpy.context.scene.collection.children.link(home)
    step = half * 2
    x, y = np.meshgrid(np.arange(-20, 30, step), np.arange(-35, 11, step))
    x, y = x.ravel() + rng.uniform(-0.05, 0.05, x.size), y.ravel() + rng.uniform(-0.05, 0.05, x.size)
    # The building stands on the middle of the plot.
    keep = (lawn.inside(x, y) > 0.16) & ~((np.abs(x) < 13.0) & (np.abs(y) < 6.5))
    x, y = x[keep], y[keep]
    east, north = _height(z, x + 0.3, y) - _height(z, x - 0.3, y), _height(z, x, y + 0.3) - _height(z, x, y - 0.3)
    for px, py, pz, sx, sy in zip(x, y, _height(z, x, y), east / 0.6, north / 0.6):
        obj = bpy.data.objects.new("turf", meshes[rng.integers(5)])
        obj.rotation_mode = "ZYX"  # turned first, then laid on the slope
        obj.rotation_euler[0], obj.rotation_euler[1] = np.arctan(sy), -np.arctan(sx)
        obj.location, obj.rotation_euler[2] = (px, py, pz), rng.uniform(0, 2 * np.pi)
        obj.scale[2] = rng.uniform(0.85, 1.15)
        patch = 1 + 0.10 * np.sin(px * 0.8 + 1.7 * np.sin(py * 0.45)) + rng.normal(0, 0.03)
        obj["leaf"] = [0.105 * patch, 0.150 * patch, 0.062 * patch]
        home.objects.link(obj)


def _bush(rng, long, deep, tall, count):
    """One metre and a half of clipped hedge: leaves in the outer hand's width of a box with soft corners."""
    p = rng.uniform(-1, 1, (count, 3))
    face = rng.choice(3, count, p=[0.12, 0.5, 0.38])
    p[np.arange(count), face] = np.where(rng.random(count) < 0.5, -1, 1) * rng.uniform(0.80, 1.0, count) ** 0.6
    p /= np.maximum(1, (np.abs(p) ** 8).sum(1) ** 0.125)[:, None]
    p = p * [long / 2 + 0.06, deep / 2, tall / 2] + [0, 0, tall / 2]
    p += rng.normal(0, 0.018, p.shape)
    normal = rng.normal(size=(count, 3))
    normal /= np.linalg.norm(normal, axis=1, keepdims=True)
    side = np.cross(normal, rng.normal(size=(count, 3)))
    side /= np.linalg.norm(side, axis=1, keepdims=True)
    leaf = rng.uniform(0.018, 0.032, (count, 1))
    along = np.cross(normal, side) * leaf
    side *= leaf * 0.6
    return np.stack([p - along, p + side, p + along, p - side], 1), rng.uniform(0.7, 1.3, (count, 1)) * np.ones(3)


def hedges(z, material):
    """Hornbeam between the plot and the courts next door, 1.7 m high."""
    rng = np.random.default_rng(8)
    long = 1.5
    meshes = [_sheets(f"hedge {k}", *_bush(rng, long, 0.75, 1.7, 26000), material) for k in range(3)]
    core = bpy.data.meshes.new("hedge core")
    a, b, c = long / 2, 0.24, 1.45
    core.from_pydata([(-a, -b, 0), (a, -b, 0), (a, b, 0), (-a, b, 0), (-a, -b, c), (a, -b, c), (a, b, c), (-a, b, c)], [],
                     [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (4, 5, 6, 7)])
    core.materials.append(plain_material("hedge core", (0.020, 0.032, 0.012), 1.0))
    for ax, ay, bx, by in HEDGES:
        length = np.hypot(bx - ax, by - ay)
        for s in np.arange(long / 2, length, long):
            x, y = ax + (bx - ax) * s / length, ay + (by - ay) * s / length
            for mesh in (meshes[rng.integers(3)], core):
                obj = bpy.data.objects.new("hedge", mesh)
                obj.location = (x, y, float(_height(z, np.array([x]), np.array([y]))[0]) - 0.08)
                obj.rotation_euler[2] = np.arctan2(by - ay, bx - ax)
                obj.scale[2] = rng.uniform(0.985, 1.015)
                obj["leaf"] = [0.092, 0.145, 0.044]
                bpy.context.collection.objects.link(obj)


def plot(z):
    """Grass and hedges on the levelled ground."""
    material = leaves.leaf_material("blades", 0.45)
    turf(z, material)
    hedges(z, material)
