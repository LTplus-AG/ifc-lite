# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The survey's relief in clean materials. An aerial photograph smears as soon as it is seen at a shallow angle, so it only
says what grows or lies where: meadow, tarmac, clay. Steps in the relief are the terrace walls they are in the street."""
import math

import bpy
import numpy as np

import building_shore
from nodes import Graph

# The lake road, y in metres, with its lines as on the aerial photograph.
ROAD = (23.0, 40.5)
LINES = (26.2, 31.2, 36.4)
STEEP = 0.95  # rise over run from which on a cell is wall
# Hedges and shrubs before the terrace walls: x0, x1, y, height. The gap is the drive between the villas.
ROWS = [(-101, -47, 41.0, 2.4), (-15, 36, 40.2, 2.2), (47, 101, 41.0, 2.3), (-60, -27.5, 21.0, 1.9), (54.5, 70, 20.8, 2.0)]


def _cover(path, points, half):
    """For each point the shares of green and of red clay in the photograph, evened out over about a metre."""
    image = bpy.data.images.load(path, check_existing=True)
    size = image.size[0]
    flat = np.empty(size * size * 4, "f4")
    image.pixels.foreach_get(flat)
    step = max(1, round(0.4 / (2 * half / size)))
    n = size // step
    rgb = flat.reshape(size, size, 4)[:n * step, :n * step, :3].reshape(n, step, n, step, 3).mean((1, 3))
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    green = ((g > r * 1.03) & (g > b * 1.05) | (r > b * 2.2) & (g > b * 1.8)).astype("f4")
    clay = ((r > g * 1.18) & (r > 0.42) & (b > 0.22)).astype("f4")
    out = []
    for mask in (green, clay):
        for _ in range(3):
            padded = np.pad(mask, 1, mode="edge")
            mask = sum(padded[1 + i:n + 1 + i, 1 + j:n + 1 + j] for i in (-1, 0, 1) for j in (-1, 0, 1)) / 9
        out.append(mask)
    at = np.clip(((points + half) / (2 * half) * n).astype(int), 0, n - 1)
    return out[0][at[:, 1], at[:, 0]], out[1][at[:, 1], at[:, 0]]


def cover(name, veil):
    """Meadow, tarmac or clay after the vertex attribute `tone`: red holds green, green holds clay, blue the road."""
    g = Graph(name)
    tone = g.tree.nodes.new("ShaderNodeAttribute")
    tone.attribute_name = "tone"
    green, clay, road = g.split(tone.outputs[0])
    grit = g.ramp(g.noise(14.0, 6, 0.7), 0.3, 0.7, 0.86, 1.1)
    patch = g.noise(0.12, 6, 0.6)
    meadow = g.blend(g.ramp(patch, 0.35, 0.68), (0.050, 0.088, 0.024), (0.105, 0.128, 0.044))
    meadow = g.tint(meadow, g.ramp(g.noise(1.9, 6, 0.68), 0.3, 0.7, 0.72, 1.18))
    tarmac = g.tint(g.blend(patch, (0.115, 0.113, 0.110), (0.165, 0.160, 0.152)), grit)
    # Edge lines run through, the middle one is dashed.
    dash = g.math("LESS_THAN", g.math("FRACT", g.mul(g.x, 1 / 6)), 0.5)
    line = 0.0
    for y, on in zip(LINES, (1.0, dash, 1.0)):
        line = g.math("MAXIMUM", line, g.mul(g.math("LESS_THAN", g.math("ABSOLUTE", g.math("SUBTRACT", g.y, y)), 0.07), on))
    tarmac = g.blend(g.mul(g.mul(line, road), g.ramp(g.noise(5.0, 5), 0.3, 0.55, 0.35, 0.85)), tarmac, (0.58, 0.57, 0.54))
    ground = g.blend(clay, tarmac, g.tint(g.blend(patch, (0.30, 0.185, 0.115), (0.36, 0.23, 0.15)), grit))
    edge = g.add(green, g.mul(g.math("SUBTRACT", g.noise(2.3, 5), 0.5), 0.35))
    g.set("Base Color", g.blend(g.ramp(edge, 0.42, 0.58), ground, meadow))
    g.set("Roughness", 0.95)
    g.set("Specular IOR Level", 0.15)
    return veil(g.material)


def dress(obj, path, half, veil):
    """Swaps the photograph on a height grid for materials."""
    mesh = obj.data
    at = np.empty(len(mesh.vertices) * 3, "f4")
    mesh.vertices.foreach_get("co", at)
    at = at.reshape(-1, 3)
    green, clay = _cover(path, at[:, :2], half)
    road = ((at[:, 1] > ROAD[0]) & (at[:, 1] < ROAD[1])).astype("f4")
    colour = np.stack([green * (1 - road), clay * (1 - road), road, np.ones_like(road)], -1)
    mesh.color_attributes.new("tone", "FLOAT_COLOR", "POINT").data.foreach_set("color", colour.astype("f4").ravel())
    normal = np.empty(len(mesh.polygons) * 3, "f4")
    mesh.polygons.foreach_get("normal", normal)
    steep = np.abs(normal.reshape(-1, 3)[:, 2]) < math.cos(math.atan(STEEP))
    mesh.materials.clear()
    mesh.materials.append(cover("cover", veil))
    mesh.materials.append(veil(building_shore.masonry(size=(0.7, 0.32), water=-90.0, moss=0.75)))
    mesh.polygons.foreach_set("material_index", steep.astype("i4"))


def even(z, cell=0.5):
    """Takes the crumbs out of a height grid: what stands less than two metres wide goes, steps stay."""
    n = z.shape[0]
    for pick in (np.min, np.max):
        padded = np.pad(z, 2, mode="edge")
        z = pick(np.stack([padded[2 + i:n + 2 + i, 2 + j:n + 2 + j] for i in (-2, 0, 2) for j in (-2, 0, 2)]), axis=0)
    return z


def shrubs(rng, z, half):
    """Rows for `forest`: x, y, z, height, radius and a colour. Clipped by eye, not by machine."""
    n, rows = z.shape[0], []
    for x0, x1, y0, tall in ROWS:
        x = x0
        while x < x1:
            height = tall * rng.uniform(0.75, 1.25)
            y = y0 + rng.uniform(-0.5, 0.5)
            row, column = (int((half - y) / (2 * half) * n), int((x + half) / (2 * half) * n))
            rows.append((x, y, float(z[min(n - 1, row), min(n - 1, column)]) - 0.22 * height, height * 1.22, height * 0.62, 0.1, 0.16, 0.05))
            x += height * rng.uniform(0.55, 0.85)
    return rows
