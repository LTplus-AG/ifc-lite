# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Where the garden meets the lake: the quay wall and the boats that lie at it."""
import math
import os
import random
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

import materials
from materials import _once
from nodes import Graph

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path += [os.path.join(HERE, "..", "city"), os.path.join(HERE, "..", "site")]
import harbour  # noqa: E402

LAKE, FACE = -1.45, -40.7  # the water, and the front of the wall
# x and y of the middle, length, beam, heading in degrees, hull, stripe, canvas. Six metres, as on the photograph.
BOATS = [(5.6, -42.05, 6.2, 2.15, 181.5, (0.62, 0.61, 0.57), (0.045, 0.06, 0.12), (0.040, 0.060, 0.135)),
         (17.3, -42.0, 5.3, 1.9, 2.5, (0.50, 0.485, 0.43), (0.20, 0.035, 0.03), (0.30, 0.285, 0.25)),
         (27.4, -43.9, 6.6, 2.2, 64.0, (0.040, 0.055, 0.075), (0.42, 0.40, 0.36), (0.050, 0.095, 0.080))]
RINGS = (2.0, 9.4, 14.3, 20.4, 25.0, 30.6, 39.0, -8.0, -17.0)


@_once
def masonry(name, size=(0.95, 0.4), water=LAKE, moss=0.0):
    """Sandstone blocks laid by hand, dark and green where the lake wets them, `moss` higher up as well."""
    g = Graph(name)
    row, ez = g.cell(g.add(g.z, g.add(0.02, g.mul(g.noise(0.7, 2), 0.03))), size[1])
    column, ea = g.cell(g.add(g.along, g.mul(g.random(row, 3.0), size[0])), size[0])
    joint = g.ramp(g.add(g.math("MINIMUM", ea, ez), g.mul(g.math("SUBTRACT", g.noise(11.0, 4), 0.5), 0.016)), 0.004, 0.018, 1.0, 0.0)
    seed, other = g.random(row, column), g.random(column, row)
    grain = g.ramp(g.noise(22.0, 6, 0.65), 0.3, 0.7, 0.78, 1.12)
    streak = g.ramp(g.noise((2.6, 2.6, 0.35), 6, 0.62), 0.42, 0.72, 1.0, 0.55)
    stone = g.blend(g.ramp(other, 0.3, 0.8), g.blend(seed, (0.120, 0.107, 0.084), (0.180, 0.160, 0.124)), (0.138, 0.134, 0.122))
    colour = g.tint(stone, g.mul(g.mul(grain, streak), g.ramp(other, 0.0, 1.0, 0.74, 1.14)))
    colour = g.blend(g.mul(joint, 0.75), colour, (0.075, 0.068, 0.055))
    ragged = g.add(g.z, g.add(g.mul(g.noise(1.3, 6), 0.34), g.mul(g.noise(9.0, 4), 0.08)))
    damp = g.ramp(ragged, water + 0.38, water + 0.80, 1.0, 0.0)
    weed = g.ramp(ragged, water + 0.26, water + 0.44, 1.0, 0.0)
    colour = g.blend(g.mul(damp, 0.72), colour, (0.055, 0.052, 0.040))
    colour = g.blend(g.mul(weed, g.ramp(g.noise(6.0, 5), 0.35, 0.6, 0.55, 0.95)), colour, (0.032, 0.046, 0.016))
    if moss:
        colour = g.blend(g.mul(g.ramp(g.noise(0.55, 7, 0.65), 0.40, 0.58), moss), colour, g.blend(g.noise(8.0, 4), (0.026, 0.048, 0.014), (0.062, 0.088, 0.028)))
    g.set("Base Color", colour)
    g.set("Roughness", g.mix(damp, 0.9, 0.38))
    # Every block stands a little further out or back than the next.
    g.bump(g.add(g.math("SUBTRACT", g.mul(g.noise(7.0, 6, 0.6), 0.55), joint), g.mul(seed, 0.5)), 0.03)
    return g.material


@_once
def paint(name, r, g_, b, roughness=0.18):
    """Gelcoat, rubber or rope."""
    g = Graph(name)
    g.set("Base Color", g.tint(g.blend(0.0, (r, g_, b), (r, g_, b)), g.ramp(g.noise(1.4, 4), 0.3, 0.7, 0.86, 1.05)))
    g.set("Roughness", roughness)
    return g.material


@_once
def gelcoat(name, hull, stripe):
    """A painted hull with its boot stripe along the waterline, and what the lake leaves on it."""
    g = Graph(name)
    colour = g.blend(g.math("LESS_THAN", g.z, LAKE + 0.15), hull, stripe)
    scum = g.mul(g.ramp(g.add(g.z, g.mul(g.noise(3.0, 5), 0.08)), LAKE + 0.06, LAKE + 0.14, 0.7, 0.0), 1.0)
    colour = g.blend(scum, g.tint(colour, g.ramp(g.noise(1.4, 4), 0.3, 0.7, 0.86, 1.05)), (0.06, 0.07, 0.035))
    g.set("Base Color", colour)
    g.set("Roughness", 0.2)
    return g.material


@_once
def canvas(name, r, g_, b):
    """A boat cover: bleached on top, stained in the folds, with seams."""
    g = Graph(name)
    fade = g.ramp(g.nz, 0.3, 0.95, 0.85, 1.35)
    stain = g.ramp(g.noise((1.3, 1.3, 3.0), 6, 0.62), 0.35, 0.68, 0.72, 1.08)
    g.set("Base Color", g.tint(g.blend(0.0, (r, g_, b), (r, g_, b)), g.mul(fade, stain)))
    g.set("Roughness", 0.88)
    g.bump(g.add(g.noise((2.2, 6.0, 2.0), 4, 0.5), g.mul(g.noise(260.0, 2), 0.05)), 0.05)
    return g.material


def _tube(name, points, radius, material, add):
    """A round bar through the points."""
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution = "3D", radius, 2
    line = curve.splines.new("POLY")
    line.points.add(len(points) - 1)
    for spot, at in zip(line.points, points):
        spot.co = (*at, 1)
    holder = bpy.data.objects.new(name, curve)
    mesh = bpy.data.meshes.new_from_object(holder)
    bpy.data.objects.remove(holder)
    for face in mesh.polygons:
        face.use_smooth = True
    return add(name, mesh, material)


def _rope(a, b, slack, add):
    a, b = Vector(a), Vector(b)
    points = [a.lerp(b, i / 14) - Vector((0, 0, slack * 4 * (i / 14) * (1 - i / 14))) for i in range(15)]
    _tube("prop rope", points, 0.011, paint(0.42, 0.38, 0.29, roughness=0.95), add)


def _ball(name, at, size, material, add):
    """A fender or a buoy."""
    import bmesh
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=14, v_segments=10, radius=1.0)
    bmesh.ops.transform(bm, matrix=Matrix.Diagonal((*size, 1)), verts=bm.verts)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for face in mesh.polygons:
        face.use_smooth = True
    return add(name, mesh, material, at)


def _rows(mesh, heights):
    """More points up the hull: the page keeps light and colour in the corners, and those of the plain hull lie under
    water or in the shade of the gunwale."""
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(mesh)
    for height in heights:
        hull = [f for f in bm.faces if f.material_index == 0]
        parts = {*hull, *(e for f in hull for e in f.edges), *(v for f in hull for v in f.verts)}
        bmesh.ops.bisect_plane(bm, geom=list(parts), plane_co=(0, 0, LAKE + height), plane_no=(0, 0, 1))
    # The page leaves out faces seen from behind, and harbour.boat lists those of the hull from inside.
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()


def boat(x, y, length, beam, heading, hull, stripe, cover, add, rng):
    """A day boat under its cover: hull with boot stripe, rubbing strake and gunwale, fenders, an outboard. Returns the
    two points it is tied up by."""
    stations = 41
    points, faces, first = harbour.boat(length, beam, 0.30, stations)
    place = Matrix.Translation((x, y, LAKE)) @ Matrix.Rotation(math.radians(heading), 4, "Z")
    sides = {side: [Vector(points[i * 12 + k]) for i in range(stations)] for side, k in ((-1, 0), (1, 6))}
    # The canvas is laced down over the gunwale: folds run from every lacing up to the ridge, and it sags between hoops.
    for i in range(stations):
        s = i / (stations - 1)
        for k in range(7, 12):
            px, py, pz = points[i * 12 + k]
            across = abs((k - 9) / 2)
            fold = math.sin(i * 1.55 + (k > 9) * 0.8) * 0.035 * across + rng.uniform(-0.008, 0.008)
            hoop = -0.055 * abs(math.sin(math.pi * s * 4.5)) * (1 - across)
            points[i * 12 + k] = (px, py * (1.06 if across == 1 else 1.0), pz + fold + hoop - (0.09 if across == 1 else 0.0))
    mesh = bpy.data.meshes.new("boat")
    mesh.from_pydata([place @ Vector(p) for p in points], [], faces)
    for material in (gelcoat(hull, stripe), canvas(*cover)):
        mesh.materials.append(material)
    for i, face in enumerate(mesh.polygons):
        face.use_smooth = True
        face.material_index = int(i >= first)
    _rows(mesh, (0.14, 0.16, 0.5))
    add("prop boat", mesh)
    rubber, wood = paint(0.03, 0.03, 0.032, roughness=0.6), paint(0.17, 0.085, 0.035, roughness=0.35)
    for side, edge in sides.items():
        _tube("prop gunwale", [place @ (p + Vector((0, side * 0.012, 0.0))) for p in edge], 0.030, wood, add)
        _tube("prop strake", [place @ Vector((p.x, p.y * 0.985 + side * 0.01, p.z * 0.76)) for p in edge], 0.022, rubber, add)
        for at in (0.24, 0.52, 0.72):
            p = edge[round(at * (stations - 1))]
            hung = place @ Vector((p.x, p.y + side * 0.10, p.z * 0.52))
            _ball("prop fender", hung, (0.085, 0.085, 0.24), paint(0.50, 0.50, 0.48, roughness=0.4) if side > 0 else paint(0.05, 0.07, 0.13, roughness=0.4), add)
            _tube("prop lace", [place @ p, hung + Vector((0, 0, 0.2))], 0.007, paint(0.42, 0.38, 0.29, roughness=0.95), add)
    stern = -length / 2
    motor = bpy.data.meshes.new("motor")
    w, d, h = 0.17, 0.24, 0.26
    corners = [(stern - 0.16 + sx * d * t, sy * w * t, z) for z, t in ((0.55, 0.85), (0.72, 1.0), (0.55 + 2 * h, 0.72)) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    motor.from_pydata([place @ Vector(p) for p in corners], [], [(3, 2, 1, 0), (8, 9, 10, 11)] + [(r + k, r + (k + 1) % 4, r + 4 + (k + 1) % 4, r + 4 + k) for r in (0, 4) for k in range(4)])
    add("prop motor", motor, paint(0.05, 0.052, 0.055, roughness=0.3))
    _tube("prop leg", [place @ Vector((stern - 0.14, 0, z)) for z in (0.6, -0.4)], 0.06, paint(0.10, 0.10, 0.105, roughness=0.4), add)
    return place @ (sides[1][-3] * 0.5 + sides[-1][-3] * 0.5), place @ (sides[1][1] * 0.5 + sides[-1][1] * 0.5)


def ladder(x, add):
    steel = materials.steel("graphite")
    for side in (-0.21, 0.21):
        _tube("prop ladder", [(x + side, FACE + 0.35, 0.02), (x + side, FACE + 0.2, 0.75), (x + side, FACE - 0.10, 0.75), (x + side, FACE - 0.14, 0.4), (x + side, FACE - 0.14, LAKE - 0.8)], 0.021, steel, add)
    for i in range(7):
        _tube("prop rung", [(x - 0.21, FACE - 0.14, -0.05 - 0.29 * i), (x + 0.21, FACE - 0.14, -0.05 - 0.29 * i)], 0.014, steel, add)


def quay(box, add, seed=5):
    """The wall to the lake with its coping, rings and ladder, and the boats."""
    rng = random.Random(seed)
    wall, coping = masonry(), materials.paving(size=(1.35, 0.7), tone=0.5)
    for size, at in (((79.8, 0.6, 2.4), (13.5, -40.4, -1.36)), ((0.6, 12.6, 2.4), (-26.4, -34.2, -1.36)), ((0.6, 12.6, 2.4), (53.4, -34.2, -1.36))):
        box("edge quay", size, at, wall)
        box("edge coping", tuple(s + 0.1 if s < 1 else s for s in size[:2]) + (0.22,), (at[0], at[1], -0.08), coping)
    iron = materials.steel("graphite")
    for x in RINGS:
        _ball("prop bolt", (x, FACE - 0.02, -0.42), (0.05, 0.04, 0.05), iron, add)
        _tube("prop ring", [(x + 0.095 * math.sin(a * math.pi / 8), FACE - 0.05, -0.53 + 0.095 * math.cos(a * math.pi / 8)) for a in range(17)], 0.011, iron, add)
    ladder(22.6, add)
    ties = [boat(*row, add, rng) for row in BOATS]
    for (bow, stern), rings in zip(ties[:2], ((2.0, 9.4), (20.4, 14.3))):
        for end, x in ((bow, rings[0]), (stern, rings[1])):
            _rope(end, (x, FACE - 0.06, -0.6), 0.12, add)
    # The third one lies out on its buoy with the stern to the wall.
    bow, stern = ties[2]
    buoy = Vector((bow.x + 1.5, bow.y - 0.7, LAKE + 0.06)) if bow.y < stern.y else Vector((stern.x - 1.4, stern.y - 1.1, LAKE + 0.06))
    _ball("prop buoy", buoy, (0.23, 0.23, 0.21), paint(0.62, 0.30, 0.05, roughness=0.4), add)
    _rope(bow if bow.y < stern.y else stern, buoy + Vector((0, 0, 0.16)), 0.05, add)
    for x in (25.0, 30.6):
        _rope(stern if bow.y < stern.y else bow, (x, FACE - 0.06, -0.6), 0.16, add)


def to_waterline(path, eye, frame, land):
    """The reflection picture sees below the shore, where no water shows it. Each column repeats its lowest stone there.

    `eye` is the visitor's mirror image, `frame` the picture's edges in degrees, `land` the relief around the house as
    (heights, half width) grids, finest first.
    """
    image = bpy.data.images.load(path)
    image.colorspace_settings.name = "Non-Color"
    width, height = image.size
    pixels = np.empty(width * height * image.channels, "f4")
    image.pixels.foreach_get(pixels)
    pixels = pixels.reshape(height, width, -1)  # The first row is the lowest.
    west, east, bottom, top = frame
    heading = np.radians(west + (np.arange(width) + 0.5) / width * (east - west))
    shore = np.full(width, 900.0)
    for away in np.arange(900.0, 5.0, -0.25):
        x, y = eye[0] + np.sin(heading) * away, eye[1] + np.cos(heading) * away
        dry = (x > -26.7) & (x < 53.7) & (y > FACE) & (y < 21)
        known = np.zeros(width, bool)
        for grid, half in land:
            n = grid.shape[0]
            inside = (np.abs(x) < half) & (np.abs(y) < half) & ~known
            row = np.clip(((half - y) / (2 * half) * n).astype(int), 0, n - 1)
            column = np.clip(((x + half) / (2 * half) * n).astype(int), 0, n - 1)
            dry |= inside & (grid[row, column] > LAKE + 0.35)
            known |= inside
        shore = np.where(dry, away, shore)
    rise = np.degrees(np.arctan((LAKE - eye[2]) / shore)) + 0.18
    line = np.clip(np.ceil((rise - bottom) / (top - bottom) * height).astype(int), 0, height - 1)
    lowest = pixels[line, np.arange(width)]
    pixels = np.where((np.arange(height)[:, None] < line)[..., None], lowest, pixels)
    image.pixels.foreach_set(pixels.astype("f4").ravel())
    image.filepath_raw, image.file_format = path, "OPEN_EXR"
    image.save()
