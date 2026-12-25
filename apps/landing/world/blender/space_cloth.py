# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""A wool coat hung by its loop from a magnet on the column. Simulated once; the result is cached in WORK_DIR."""
import math
import os

import bmesh
import bpy
from mathutils import Matrix, Vector

from space_kit import Part, flat, textured

HOOK = Vector((9.565, -3.33, 8.52))


def _shell(bm, uv, rings, closed=True):
    """Quads between consecutive rings of points."""
    rows = [[bm.verts.new(p) for p in ring] for ring in rings]
    for i in range(len(rows) - 1):
        n = len(rows[i])
        for j in range(n if closed else n - 1):
            k = (j + 1) % n
            f = bm.faces.new((rows[i][j], rows[i][k], rows[i + 1][k], rows[i + 1][j]))
            for loop, (a, b) in zip(f.loops, ((i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j))):
                loop[uv].uv = (b * 0.027 / 0.27, a * 0.025 / 0.27)
    return rows


def _pattern():
    """Body open at the front with a turned collar, two sleeves joined at the shoulders. Local: x width, y depth, z up."""
    mesh = bpy.data.meshes.new("Coat")
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    body, n, rows = [], 44, 40
    for i in range(rows + 1):
        t = i / rows
        z = 0.02 - 1.02 * t
        if t < 0.10:
            w = 0.075 + (0.225 - 0.075) * math.sin(t / 0.10 * math.pi / 2)
        else:
            w = 0.225 + 0.055 * t
        d = 0.055 + 0.055 * min(1, t * 4)
        ring = []
        for j in range(n + 1):  # From the front edge around the back to the other front edge, overlapping slightly.
            a = -math.pi / 2 + 0.16 + (math.tau - 0.32) * j / n
            ring.append(Vector((math.cos(a) * w, math.sin(a) * d, z)))
        body.append(ring)
    rows_v = _shell(bm, uv, body, closed=False)
    neck = rows_v[0]
    collar = [[v.co.copy() for v in neck], [Vector((v.co.x * 1.10, v.co.y * 1.25 + 0.012, v.co.z + 0.055)) for v in neck],
              [Vector((v.co.x * 1.42, v.co.y * 1.7 + 0.018, v.co.z - 0.018)) for v in neck]]
    _shell(bm, uv, collar, closed=False)
    for s in (-1, 1):
        rings = []
        for i in range(27):
            t = i / 26
            c = Vector((s * (0.205 + 0.085 * math.sin(t * 1.5)), 0.0, -0.06 - 0.60 * t))
            r = 0.082 - 0.022 * t
            rings.append([c + Vector((math.cos(a) * r, math.sin(a) * r * 0.85, 0)) for a in (math.tau * j / 16 for j in range(16))])
        _shell(bm, uv, rings)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0008)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new("Coat", mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def _simulate(obj):
    group = obj.vertex_groups.new(name="pin")
    top = max(v.co.z for v in obj.data.vertices)
    for v in obj.data.vertices:
        near = math.exp(-((v.co.x / 0.055) ** 2)) if v.co.y > 0 and v.co.z > top - 0.085 else 0
        sleeve = 0.0
        if near > 0.3 or sleeve:
            group.add([v.index], min(1.0, near), "REPLACE")
    cloth = obj.modifiers.new("Cloth", "CLOTH")
    s = cloth.settings
    s.quality, s.mass, s.tension_stiffness, s.compression_stiffness, s.shear_stiffness, s.bending_stiffness = 8, 0.45, 25, 25, 12, 1.6
    s.vertex_group_mass = "pin"
    s.pin_stiffness = 1
    cloth.collision_settings.use_self_collision = True
    cloth.collision_settings.self_distance_min = 0.004
    cloth.collision_settings.distance_min = 0.004
    cloth.point_cache.frame_end = 90
    scene = bpy.context.scene
    scene.frame_end = 90
    for frame in range(1, 91):
        scene.frame_set(frame)
    bpy.context.view_layer.update()
    mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    obj.modifiers.clear()
    obj.data = mesh
    scene.frame_set(1)


def coat(work):
    wool = textured("CoatWool", "poly_wool_herringbone", 1.0, (0.75, 1.0), (1.25, 1.02, 0.72))
    cache = os.path.join(work, "coat.blend")
    if os.path.exists(cache):
        with bpy.data.libraries.load(cache, link=False) as (source, target):
            target.meshes = [m for m in source.meshes if m.startswith("CoatResult")]
        obj = bpy.data.objects.new("Coat", target.meshes[0])
        bpy.context.collection.objects.link(obj)
    else:
        wall_mesh = bpy.data.meshes.new("CoatWall")
        wall_mesh.from_pydata([(-1, 0.14, -2), (1, 0.14, -2), (1, 0.14, 1), (-1, 0.14, 1)], [], [(0, 1, 2, 3)])
        wall = bpy.data.objects.new("CoatWall", wall_mesh)
        bpy.context.collection.objects.link(wall)
        wall.modifiers.new("Collision", "COLLISION")
        wall.collision.thickness_outer = 0.006
        obj = _pattern()
        _simulate(obj)
        bpy.data.objects.remove(wall)
        obj.data.name = "CoatResult"
        bpy.data.libraries.write(cache, {obj.data}, fake_user=True)
    obj.data.materials.clear()
    obj.data.materials.append(wool)
    for p in obj.data.polygons:
        p.use_smooth = True
    thick = obj.modifiers.new("Solidify", "SOLIDIFY")
    thick.thickness, thick.offset = 0.0035, 1
    smooth = obj.modifiers.new("Subsurf", "SUBSURF")
    smooth.levels = smooth.render_levels = 1
    # The pattern's back (+y) goes against the column's west flange, whose face looks to -x.
    obj.matrix_world = Matrix.Translation(HOOK + Vector((-0.145, 0, -0.045))) @ Matrix.Rotation(math.radians(-90), 4, "Z")
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    for name in ("Solidify", "Subsurf"):
        bpy.ops.object.modifier_apply(modifier=name)
    hook = Part("CoatHook", flat("HookSteel", (0.05, 0.05, 0.052), 0.35, 1.0))
    hook.lathe([(0.0004, 0.0), (0.021, 0.0), (0.021, 0.009), (0.0004, 0.009)], HOOK + Vector((0.005, 0, 0)), 28, (-1, 0, 0))
    hook.tube([HOOK, HOOK + Vector((-0.055, 0, -0.004)), HOOK + Vector((-0.064, 0, 0.018))], 0.004, 10)
    return [obj, hook.done()]
