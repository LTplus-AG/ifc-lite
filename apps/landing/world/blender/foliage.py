# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Light versions of trees and plants for the page: leaf clusters become textured cards that keep their baked light."""
import math
import os
import random

import bpy
import numpy as np
from mathutils import Matrix, Vector

import hedges

CELL = 0.44


def probes(leaves, name, every=9):
    """A thinned copy of the leaves to bake light into; the full crown stays around it and shades it."""
    source, matrix = leaves.data, leaves.matrix_world
    verts, faces = [], []
    for i in range(0, len(source.polygons), every):
        poly = source.polygons[i]
        base = len(verts)
        # Pulled in a little, so it never lies exactly on the leaf it stands for.
        centre = poly.center
        verts += [tuple(matrix @ (centre.lerp(source.vertices[v].co, 0.8) + poly.normal * 0.0015)) for v in poly.vertices]
        faces.append(tuple(range(base, base + len(poly.vertices))))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.materials.append(leaves.active_material)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def cards(leaves, probe, name, seed=1, cell=CELL, size=1.75):
    """Crossed quads where the leaves are dense, coloured by the light the probes caught."""
    rng = random.Random(seed)
    matrix = leaves.matrix_world
    cells = {}
    for poly in leaves.data.polygons:
        p = matrix @ poly.center
        key = tuple(math.floor(c / cell) for c in p)
        entry = cells.setdefault(key, [Vector(), 0])
        entry[0] += p
        entry[1] += 1
    light = {}
    values = probe.data.attributes["_LIGHT"].data
    for poly in probe.data.polygons:
        key = tuple(math.floor(c / cell) for c in poly.center)
        total = light.setdefault(key, [Vector(), 0])
        for v in poly.vertices:
            total[0] += values[v].vector
            total[1] += 1
    average = sum((t[0] for t in light.values()), Vector()) / max(1, sum(t[1] for t in light.values()))

    def lit(p):
        """Light around a point, from the cells that touch it."""
        base = tuple(math.floor(c / cell - 0.5) for c in p)
        total, weight = Vector(), 0.0
        for dx in (0, 1):
            for dy in (0, 1):
                for dz in (0, 1):
                    key = (base[0] + dx, base[1] + dy, base[2] + dz)
                    if key in light:
                        centre = Vector((k + 0.5) * cell for k in key)
                        w = 1 / (0.05 + (centre - p).length)
                        total += light[key][0] / light[key][1] * w
                        weight += w
        return total / weight if weight else average

    dense = sorted(c[1] for c in cells.values())
    typical = dense[int(len(dense) * 0.75)] or 1
    verts, faces, uvs, colours = [], [], [], []
    for total, count in cells.values():
        centre = total / count
        fill = min(1.0, count / typical)
        for turn in range(2 if fill > 0.35 else 1):
            spin = Matrix.Rotation(rng.uniform(0, 6.28), 3, "Z") @ Matrix.Rotation(rng.uniform(0.2, 1.4) * (1 if turn else -1), 3, "X")
            half = cell * size * (0.55 + 0.45 * fill) / 2
            tile = (rng.randrange(2), 0 if fill > 0.6 else 1)
            base = len(verts)
            for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)):
                p = centre + spin @ Vector(((u - 0.5) * 2 * half, (v - 0.5) * 2 * half, 0))
                verts.append(tuple(p))
                colours.extend(lit(p))
                uvs.append(((tile[0] + u) / 2, (tile[1] + v) / 2))
            faces.append((base, base + 1, base + 2, base + 3))
    return _mesh(name, verts, faces, uvs, colours)


def _hosts(hosts):
    """Yields (child meshes, [matrix-free spots as (x, y, z, scale, turn)]) of each scatter object."""
    for host in hosts:
        if not host.children:
            continue
        spots = []
        for poly in host.data.polygons:
            c = poly.center
            edge = host.data.vertices[poly.vertices[1]].co - host.data.vertices[poly.vertices[0]].co
            spots.append((c.x, c.y, c.z, edge.length, math.atan2(edge.y, edge.x)))
        yield [child for child in host.children], spots


def _portrait(path, objects, exr, size, samples, turn=0.0):
    """Renders some meshes alone against nothing, from the south-east, high above the scene. Returns (width, height).
    A picture newer than the scene stays, so a stopped bake goes on where it was."""
    points = [Vector(p) for obj in objects for p in obj.bound_box]
    high = max(p.z for p in points) * 1.03
    wide = max(math.hypot(p.x, p.y) for p in points) * 1.7
    scene = os.path.join(os.path.dirname(path), "..", "stage.blend")
    if os.path.exists(path) and os.path.getmtime(path) > os.path.getmtime(scene):
        print(f"[foliage] keep {os.path.basename(path)}")
        return wide, high
    copies = []
    for obj in objects:
        copy = bpy.data.objects.new("portrait", obj.data)
        copy.location, copy.rotation_euler[2] = (0, 0, 900), turn
        bpy.context.scene.collection.objects.link(copy)
        copies.append(copy)
    data = bpy.data.cameras.new("portrait")
    data.type, data.ortho_scale, data.sensor_fit = "ORTHO", max(wide, high), "AUTO"
    camera = bpy.data.objects.new("portrait", data)
    away = Vector((math.sin(0.6), -math.cos(0.6), 0.06)).normalized()
    camera.location = Vector((0, 0, 900 + high / 2)) + away * 40
    camera.rotation_euler = (-away).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(camera)
    big = max(wide, high)
    exr(path, camera, max(8, round(size * wide / big)), max(8, round(size * high / big)), samples, True)
    for copy in copies:
        bpy.data.objects.remove(copy)
    return wide, high


def plants(out, hosts, samples, camera, bakes, exr=None, size=256, hedge_runs=()):
    """Every plant in the beds as two crossed cards, each lit where it stands; hedges as closed bodies with that light."""
    kinds, spots_of = {}, []
    for children, spots in _hosts(hosts):
        child = children[0]
        kind = kinds.setdefault(child.data.name, (len(kinds), child))[0]
        spots_of.append((kind, child, spots))
    sizes = {}
    for index, child in kinds.values():
        sizes[index] = _portrait(os.path.join(out, "cutouts", f"plants-{index:02d}.exr"), [child], exr, size, 48)
    grid = math.ceil(math.sqrt(len(kinds)))
    verts, faces, uvs, tones = [], [], [], []
    materials = []
    for kind, child, spots in spots_of:
        wide, high = sizes[kind]
        for x, y, z, scale, turn in spots:
            for cross in (0.3, 0.3 + math.pi / 2):
                c, s, w, h = math.cos(turn % 0.8 + cross), math.sin(turn % 0.8 + cross), wide * scale / 2, high * scale
                base = len(verts)
                for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)):
                    verts.append((x + c * w * (2 * u - 1), y + s * w * (2 * u - 1), z + v * h))
                    uvs.append(((kind % grid + u) / grid, 1 - (kind // grid + 1 - v) / grid))
                faces.append((base, base + 1, base + 2, base + 3))
                if child.active_material not in materials:
                    materials.append(child.active_material)
                tones.append(materials.index(child.active_material))
    probe = _mesh("probe plants", verts, faces, uvs, None)
    for m in materials:
        probe.data.materials.append(m)
    probe.data.polygons.foreach_set("material_index", tones)
    bakes.to_vertices(probe, samples, camera)
    # A plant shades itself; its flat probe does not.
    light = probe.data.attributes["_LIGHT"].data
    for v in light:
        v.vector = Vector(v.vector) * 0.8
    glow = np.array([v.vector for v in light]).reshape(-1, 4, 3)
    bpy.data.objects.remove(probe)
    quads, at, glow = hedges.solid(np.array(verts).reshape(-1, 4, 3), np.array(uvs).reshape(-1, 4, 2), glow, hedge_runs, grid)
    corners = quads.reshape(-1, 3).tolist()
    beds = _mesh("leaves-plants-beds", corners, [tuple(range(b, b + 4)) for b in range(0, len(corners), 4)], at.reshape(-1, 2).tolist(), glow.ravel())
    # Those on the upper terraces leave with their storey: parts as in parts.py, floors at 10.2 and 13.6 m.
    storey = [0.0 if foot[2] < 9 else 2.0 if foot[2] < 13.4 else 3.0 for foot in corners[::4] for _ in range(4)]
    beds.data.attributes.new("_PART", "FLOAT", "POINT").data.foreach_set("value", storey)
    return beds


def instances(path, name, places, leaf, bark):
    """A shared far tree at every place: its leaf cards as one mesh for baking light, its stems as another."""
    with bpy.data.libraries.load(path) as (source, target):
        target.objects = [n for n in source.objects if n == name]
    far = target.objects[0].data
    corners = np.empty(len(far.vertices) * 3, "f4")
    far.vertices.foreach_get("co", corners)
    corners = corners.reshape(-1, 3)
    normals = np.empty(len(far.loops) * 3, "f4")
    far.corner_normals.foreach_get("vector", normals)
    loops = np.empty(len(far.loops), "i4")
    far.loops.foreach_get("vertex_index", loops)
    uv = np.empty(len(far.loops) * 2, "f4")
    far.uv_layers[0].data.foreach_get("uv", uv)
    slot = np.empty(len(far.polygons), "i4")
    far.polygons.foreach_get("material_index", slot)
    quads, normals, uv = loops.reshape(-1, 4), normals.reshape(-1, 4, 3), uv.reshape(-1, 4, 2)
    out = []
    for part, material in ((1, leaf), (0, bark)):
        mine = quads[slot == part]
        verts, ways = [], []
        for place in places:
            matrix = np.array(place.matrix_world)
            verts.append(corners[mine].reshape(-1, 3) @ matrix[:3, :3].T + matrix[:3, 3])
            ways.append(normals[slot == part].reshape(-1, 3) @ np.linalg.inv(matrix[:3, :3]))
        verts, ways = np.concatenate(verts), np.concatenate(ways)
        ways /= np.linalg.norm(ways, axis=1, keepdims=True)
        if not part:  # The full tree stands in the same place while light is baked: just outside its bark, not in it.
            verts = verts + ways * 0.02
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(verts.tolist(), [], np.arange(len(verts)).reshape(-1, 4).tolist())
        mesh.materials.append(material)
        if part:
            mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", np.tile(uv[slot == part].reshape(-1, 2), (len(places), 1)).ravel())
            mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
            mesh.normals_split_custom_set_from_vertices(ways.tolist())
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        out.append(obj)
        print(f"[foliage] {name}: {len(places)} trees, {len(mesh.polygons)} {'cards' if part else 'stem faces'}")
    return out


def light_cards(cards, bake, share=0.12):
    """Bakes light at the middle of every card. Whole cards would stand in each other's shadow; leaves are far smaller,
    and the full crown around them gives the shade."""
    small = cards.copy()
    small.data = cards.data.copy()
    corners = np.empty(len(small.data.vertices) * 3, "f4")
    small.data.vertices.foreach_get("co", corners)
    quads = corners.reshape(-1, 4, 3)
    middle = quads.mean(1, keepdims=True)
    small.data.vertices.foreach_set("co", (middle + (quads - middle) * share).ravel())
    small.data.update()
    bpy.context.scene.collection.objects.link(small)
    cards.hide_render = True
    bake(small)
    light = np.empty(len(corners), "f4")
    small.data.attributes["_LIGHT"].data.foreach_get("vector", light)
    light = np.repeat(light.reshape(-1, 4, 3).mean(1, keepdims=True), 4, 1)
    cards.data.attributes.new("_LIGHT", "FLOAT_VECTOR", "POINT").data.foreach_set("vector", light.ravel())
    print(f"[foliage] {cards.name}: light {np.percentile(light.max(-1), (10, 50, 90)).round(3).tolist()}")
    bpy.data.objects.remove(small)


def brighten(cards, gain, power=1.0):
    """`gain`, one number or three, times light to the `power`: below 1 the shade gains more than what stands in the sun."""
    light = np.empty(len(cards.data.vertices) * 3, "f4")
    cards.data.attributes["_LIGHT"].data.foreach_get("vector", light)
    light = light.reshape(-1, 3)
    most = np.maximum(light.max(1, keepdims=True), 1e-5)
    cards.data.attributes["_LIGHT"].data.foreach_set("vector", (light * np.asarray(gain) * most ** (power - 1)).astype("f4").ravel())
    return cards


def forest(out, trees, samples, exr, size=512):
    """Surveyed trees further off: a portrait of each kind on crossed cards."""
    verts, faces, uvs, colours = [], [], [], []
    kinds = sorted({o["kind"] for o in trees})
    for kind, name in enumerate(kinds):
        group = [o for o in trees if o["kind"] == name]
        wide, high = _portrait(os.path.join(out, "cutouts", f"forest-{kind:02d}.exr"), group[:1], exr, size, 96)
        for n, tree in enumerate(group):
            (x, y, z), (across, _, up) = tree.location, tree.scale
            for cross in (0.35, 0.35 + math.pi / 2):
                c, s, w, h = math.cos(cross), math.sin(cross), wide * across / 2, high * up
                base = len(verts)
                for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)):
                    verts.append((x + c * w * (2 * u - 1), y + s * w * (2 * u - 1), z + v * h))
                    uvs.append(((kind + (u if n % 2 else 1 - u)) / len(kinds), v))
                    colours += (1.0, 1.0, 1.0)
                faces.append((base, base + 1, base + 2, base + 3))
    return _mesh("far-leaves-forest-trees", verts, faces, uvs, colours)


def _mesh(name, verts, faces, uvs, colours):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    layer = mesh.uv_layers.new(name="UVMap")
    for poly in mesh.polygons:
        for i in poly.loop_indices:
            layer.data[i].uv = uvs[mesh.loops[i].vertex_index]
    if colours is not None:
        mesh.attributes.new("_LIGHT", "FLOAT_VECTOR", "POINT").data.foreach_set("vector", colours)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    print(f"[foliage] {name}: {len(faces)} cards")
    return obj


def join(name, objects):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    if len(objects) > 1:
        bpy.ops.object.join()
    objects[0].name = name
    return objects[0]
