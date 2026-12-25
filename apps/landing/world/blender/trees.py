# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Grows multi-stem garden trees (birch, serviceberry) as real geometry: tubes for wood, one folded sheet per leaf."""
import math
import random

import bpy
from mathutils import Matrix, Quaternion, Vector


def _tube(verts, faces, points, radii, sides):
    base = len(verts)
    for i, p in enumerate(points):
        ahead = (points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)]).normalized()
        turn = Vector((0, 0, 1)).rotation_difference(ahead)
        for s in range(sides):
            a = 2 * math.pi * s / sides
            verts.append(p + turn @ Vector((math.cos(a) * radii[i], math.sin(a) * radii[i], 0)))
    for i in range(len(points) - 1):
        for s in range(sides):
            a, b = base + i * sides + s, base + i * sides + (s + 1) % sides
            faces.append((a, b, b + sides, a + sides))


class Tree:
    """`twigs` keeps the end of every last-order shoot, so a light version can hang leaf cards there."""

    def __init__(self, seed=1, height=8.0, stems=3, spread=0.35, leaf=0.075, density=1.0, open_crown=0.28):
        self.rng = random.Random(seed)
        self.leaf, self.density = leaf, density
        self.wood_v, self.wood_f, self.leaf_v, self.leaf_f, self.twigs = [], [], [], [], []
        self.wood_mat = []
        for s in range(stems):
            around = 2 * math.pi * (s + self.rng.random() * 0.5) / stems
            lean = spread * (0.35 + 0.65 * self.rng.random()) if stems > 1 else 0.04
            direction = Vector((math.cos(around) * lean, math.sin(around) * lean, 1)).normalized()
            start = Vector((math.cos(around), math.sin(around), 0)) * (0.1 if stems > 1 else 0)
            length = height * (0.82 + 0.25 * self.rng.random())
            self._shoot(start, direction, length, length * 0.0095 + 0.012, 0, open_crown)

    def _shoot(self, start, direction, length, radius, order, bare):
        rng = self.rng
        steps = max(3, int(length / (0.32 if order < 2 else 0.12)))
        points, radii, p, d = [start.copy()], [radius], start.copy(), direction.copy()
        wander = (0.05, 0.10, 0.16, 0.22)[order]
        for i in range(steps):
            d += Vector((rng.gauss(0, wander), rng.gauss(0, wander), rng.gauss(0, wander * 0.6)))
            d.z += (0.05, 0.05, 0.0, -0.05)[order]
            d.normalize()
            p = p + d * (length / steps)
            points.append(p.copy())
            radii.append(max(0.0016, radius * (1 - 0.93 * ((i + 1) / steps) ** 0.9)))
        _tube(self.wood_v, self.wood_f, points, radii, (8, 6, 4, 3)[order])
        self.wood_mat += [order] * (len(self.wood_f) - len(self.wood_mat))
        if order == 3:
            self.twigs.append((points[-1], points[0]))
            self._leaves(points)
            return
        count = int((length * (4.2, 5.0, 8.5)[order]) * (self.density if order else 1))
        for c in range(max(2, count)):
            t = bare + (1 - bare) * (c + rng.random()) / max(2, count)
            k = min(int(t * steps), steps - 1)
            at = points[k].lerp(points[k + 1], t * steps - k)
            ahead = (points[k + 1] - points[k]).normalized()
            side = ahead.orthogonal().normalized()
            side = Quaternion(ahead, c * 2.4 + rng.random() * 0.8) @ side
            angle = math.radians((48, 50, 55)[order] + rng.gauss(0, 8))
            out = (ahead * math.cos(angle) + side * math.sin(angle)).normalized()
            taper = (1 - t) ** 0.75
            child = ((length * 0.46 * taper + 0.35), (length * 0.42 * taper + 0.18), rng.uniform(0.18, 0.42))[order]
            self._shoot(at, out, child, max(0.002, radii[k] * (0.5, 0.5, 0.45)[order]), order + 1, 0.15)

    def _leaves(self, points):
        rng = self.rng
        for i in range(1, len(points)):
            for _ in range(3):
                size = self.leaf * rng.uniform(0.7, 1.25)
                hang = Vector((rng.gauss(0, 0.6), rng.gauss(0, 0.6), rng.gauss(-0.35, 0.4))).normalized()
                face = Quaternion(hang, rng.uniform(0, 2 * math.pi)) @ hang.orthogonal().normalized()
                wide = hang.cross(face) * size * 0.38
                at = points[i] + hang * 0.015
                base = len(self.leaf_v)
                fold = face * size * 0.1
                self.leaf_v += [at, at + hang * size * 0.5 + wide + fold, at + hang * size, at + hang * size * 0.5 - wide + fold]
                self.leaf_f.append((base, base + 1, base + 2, base + 3))

    def objects(self, name, bark, twig, foliage):
        """Two meshes, wood and leaves, at the origin."""
        made = []
        for part, verts, faces, material in (("wood", self.wood_v, self.wood_f, bark), ("leaves", self.leaf_v, self.leaf_f, foliage)):
            mesh = bpy.data.meshes.new(f"{name} {part}")
            mesh.from_pydata([tuple(v) for v in verts], [], faces)
            mesh.materials.append(material)
            if part == "wood":
                mesh.materials.append(twig)
                mesh.polygons.foreach_set("material_index", [min(order, 1) for order in self.wood_mat])
                mesh.attributes.new("order", "INT", "FACE").data.foreach_set("value", self.wood_mat)
                mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
            made.append(bpy.data.objects.new(f"{name} {part}", mesh))
        return made


def tuft(seed, blades=70, height=0.7, radius=0.12, width=0.006, droop=0.5):
    """One clump of ornamental grass: arched, tapering blades."""
    rng = random.Random(seed)
    verts, faces = [], []
    for _ in range(blades):
        a, r = rng.uniform(0, 2 * math.pi), radius * math.sqrt(rng.random())
        root = Vector((math.cos(a) * r, math.sin(a) * r, 0))
        out = Vector((math.cos(a + rng.gauss(0, 0.5)), math.sin(a + rng.gauss(0, 0.5)), 0))
        h, lean = height * rng.uniform(0.55, 1.1), droop * rng.uniform(0.3, 1.1)
        side = out.cross(Vector((0, 0, 1))) * width * rng.uniform(0.7, 1.3)
        base, n = len(verts), 4
        for i in range(n + 1):
            t = i / n
            p = root + out * (lean * h * t * t) + Vector((0, 0, h * (t - 0.28 * lean * t * t)))
            w = side * (1 - t) ** 0.6
            verts += [p - w, p + w]
        for i in range(n):
            k = base + i * 2
            faces.append((k, k + 1, k + 3, k + 2))
    return [tuple(v) for v in verts], faces


def shrub(seed, size=0.6, leaves=900, leaf=0.035):
    """A loose cushion of leaves around a few hidden shoots."""
    rng = random.Random(seed)
    verts, faces = [], []
    lumps = [(Vector((rng.gauss(0, 0.3), rng.gauss(0, 0.3), rng.uniform(0.25, 0.7))) * size, size * rng.uniform(0.25, 0.42)) for _ in range(9)]
    for _ in range(leaves):
        c, r = rng.choice(lumps)
        n = Vector((rng.gauss(0, 1), rng.gauss(0, 1), rng.gauss(0.25, 1))).normalized()
        at = c + n * r * rng.uniform(0.6, 1.08)
        if at.z < 0.01:
            continue
        turn = Matrix.Rotation(rng.uniform(0, 6.28), 3, n) @ n.to_track_quat("Z", "Y").to_matrix()
        s = leaf * rng.uniform(0.6, 1.3)
        base = len(verts)
        for q in ((0, 0, 0), (0.4, 0.5, 0.12), (0, 1, 0), (-0.4, 0.5, 0.12)):
            verts.append(tuple(at + turn @ (Vector(q) * s)))
        faces.append((base, base + 1, base + 2, base + 3))
    return verts, faces


def clipped(seed, length, depth, height, leaves=5000, leaf=0.045):
    """A piece of clipped hedge along X: leaves in the outer hand's width of a box, a few shoots over the cut."""
    rng = random.Random(seed)
    # The dense twigs inside, so that no light shows through.
    a, b = length / 2, depth / 2 - 0.13
    verts = [(x, y, z) for z in (0, height - 0.12) for x, y in ((-a, -b), (a, -b), (a, b), (-a, b))]
    faces = [(4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    for _ in range(leaves):
        on_top = rng.random() < depth / (depth + 2 * height)
        deep = abs(rng.gauss(0, 0.07)) - (0.06 if rng.random() < 0.08 else 0)
        x = rng.uniform(-length / 2, length / 2)
        if on_top:
            at, n = Vector((x, rng.uniform(-depth / 2, depth / 2), height - deep)), Vector((0, 0, 1))
        else:
            side = rng.choice((-1, 1))
            z = height * (1 - rng.random() ** 1.15)
            at, n = Vector((x, side * (depth / 2 - deep - 0.05 * z / height), z)), Vector((0, side, 0.25))
        n = (n + Vector((rng.gauss(0, 0.45), rng.gauss(0, 0.45), rng.gauss(0, 0.45)))).normalized()
        turn = Matrix.Rotation(rng.uniform(0, 6.28), 3, n) @ n.to_track_quat("Z", "Y").to_matrix()
        s, base = leaf * rng.uniform(0.7, 1.4), len(verts)
        for q in ((0, 0, 0), (0.4, 0.5, 0.12), (0, 1, 0), (-0.4, 0.5, 0.12)):
            verts.append(tuple(at + turn @ (Vector(q) * s)))
        faces.append((base, base + 1, base + 2, base + 3))
    return verts, faces
