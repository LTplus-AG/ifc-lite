# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Modelling kit for the room and the steel connection: boxes with real-world UVs, rolled sections, materials.

Everything is in IFC coordinates (Z up, metres). UV set 0 is metres divided by the material's tile size, with U
along the grain, so the page can reuse the same tiling textures.
"""
import math
import os
import random

import bmesh
import bpy
from mathutils import Matrix, Vector

TEX = {"dir": ""}
TILE = {"floor": 3.4, "concrete": 1.805, "larch": 1.89, "oak": 1.0, "deck": 1.89, "wool": 0.27, "steel": 0.6, "galv": 0.8}


class Part:
    """Collects geometry for one object; `done()` links it."""

    def __init__(self, name, material, tile="steel"):
        self.name, self.material, self.tile = name, material, TILE.get(tile, 1.0)
        self.bm = bmesh.new()
        self.uv = self.bm.loops.layers.uv.new("UVMap")
        self.rng = random.Random(name)

    def map(self, faces, axis=None, matrix=None):
        """Box projection. `axis` is the grain direction (0, 1, 2); the default is each face's longer side."""
        inv = matrix.inverted() if matrix else None
        off = (self.rng.random(), self.rng.random())
        for f in faces:
            pts = [inv @ l.vert.co if inv else l.vert.co for l in f.loops]
            n = inv.to_3x3() @ f.normal if inv else f.normal
            k = max(range(3), key=lambda i: abs(n[i]))
            a, b = [i for i in range(3) if i != k]
            size = [max(p[i] for p in pts) - min(p[i] for p in pts) for i in (a, b)]
            if (axis == b) if axis in (a, b) else size[1] > size[0]:
                a, b = b, a
            for loop, p in zip(f.loops, pts):
                loop[self.uv].uv = (p[a] / self.tile + off[0], p[b] / self.tile + off[1])

    def box(self, x0, x1, y0, y1, z0, z1, bevel=0.0, axis=None, matrix=None, segments=2):
        made = bmesh.ops.create_cube(self.bm, size=1.0)["verts"]
        size = Vector((x1 - x0, y1 - y0, z1 - z0))
        mid = Vector((x0 + x1, y0 + y1, z0 + z1)) / 2
        for v in made:
            v.co = Vector((v.co.x * size.x, v.co.y * size.y, v.co.z * size.z)) + mid
        faces = {f for v in made for f in v.link_faces}
        if bevel:
            edges = {e for v in made for e in v.link_edges}
            out = bmesh.ops.bevel(self.bm, geom=list(edges), offset=bevel, segments=segments, profile=0.6, affect="EDGES")
            faces = {f for f in faces if f.is_valid} | set(out["faces"])
            faces |= {f for v in out["verts"] for f in v.link_faces}
        self.bm.normal_update()
        self.map(faces, axis)
        if matrix:
            for v in {v for f in faces for v in f.verts}:
                v.co = matrix @ v.co
        return faces

    def sweep(self, ring, path, close=True, caps=True, smooth=True, u_scale=None):
        """Sweeps a 2D ring [(a, b)] along frames [(origin, axis_a, axis_b)]; U runs along the path."""
        rows, lengths, total = [], [0.0], 0.0
        for i, (o, a, b) in enumerate(path):
            rows.append([self.bm.verts.new(Vector(o) + Vector(a) * p + Vector(b) * q) for p, q in ring])
            if i:
                total += (Vector(o) - Vector(path[i - 1][0])).length
                lengths.append(total)
        girth = [0.0]
        for i in range(len(ring)):
            p, q = ring[i], ring[(i + 1) % len(ring)]
            girth.append(girth[-1] + math.hypot(q[0] - p[0], q[1] - p[1]))
        n = len(ring) if close else len(ring) - 1
        tile = u_scale or self.tile
        for i in range(len(rows) - 1):
            for j in range(n):
                k = (j + 1) % len(ring)
                f = self.bm.faces.new((rows[i][j], rows[i][k], rows[i + 1][k], rows[i + 1][j]))
                f.smooth = smooth
                for loop, (s, g) in zip(f.loops, ((i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j))):
                    loop[self.uv].uv = (lengths[s] / tile, girth[g] / tile)
        if caps and close:
            ends = [self.bm.faces.new(rows[0][::-1]), self.bm.faces.new(rows[-1])]
            self.bm.normal_update()
            self.map(ends)
        return rows

    def tube(self, points, radius, sides=12, caps=True):
        """A round bar or cable through `points`."""
        pts = [Vector(p) for p in points]
        ring = [(math.cos(t) * radius, math.sin(t) * radius) for t in (math.tau * i / sides for i in range(sides))]
        path, up = [], None
        for i, p in enumerate(pts):
            d = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
            if up is None:
                up = Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0))
            a = up.cross(d).normalized()
            up = d.cross(a).normalized()
            path.append((p, a, up))
        self.sweep(ring, path, caps=caps)

    def lathe(self, profile, center, sides=32, axis=(0, 0, 1)):
        """Turns [(radius, height)] about an axis through `center`."""
        turn = Vector((0, 0, 1)).rotation_difference(Vector(axis)).to_matrix()
        rows = [[self.bm.verts.new(Vector(center) + turn @ Vector((r * math.cos(t), r * math.sin(t), h)))
                 for t in (math.tau * i / sides for i in range(sides))] for r, h in profile]
        for i in range(len(rows) - 1):
            for j in range(sides):
                k = (j + 1) % sides
                f = self.bm.faces.new((rows[i][j], rows[i][k], rows[i + 1][k], rows[i + 1][j]))
                f.smooth = True
                for loop, (s, t) in zip(f.loops, ((i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j))):
                    loop[self.uv].uv = (t / sides, s / max(1, len(rows) - 1))

    def done(self, smooth_angle=40, props=None):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        mesh.materials.append(self.material)
        obj = bpy.data.objects.new(self.name, mesh)
        bpy.context.collection.objects.link(obj)
        if smooth_angle:
            bpy.ops.object.select_all(action="DESELECT")
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.shade_smooth_by_angle(angle=math.radians(smooth_angle))
        for key, value in (props or {}).items():
            obj[key] = value
        return obj


def section(h, b, tw, tf, r, tip=0.002, fillet=6):
    """Outline of a rolled I section about its centre: [(across flange, along web)], root fillets, eased flange tips."""
    out = []
    quarter = []
    for x, y, cx, cy, a0, a1, rad, n in (
        (0, 0, b / 2 - tip, h / 2 - tip, 90, 0, tip, 2),
        (0, 0, b / 2 - tip, h / 2 - tf + tip, 0, -90, tip, 2),
        (0, 0, tw / 2 + r, h / 2 - tf - r, 90, 180, r, fillet),
    ):
        for i in range(n + 1):
            t = math.radians(a0 + (a1 - a0) * i / n)
            quarter.append((cx + math.cos(t) * rad, cy + math.sin(t) * rad))
    out += quarter
    out += [(x, -y) for x, y in reversed(quarter)]
    out += [(-x, -y) for x, y in quarter]
    out += [(-x, y) for x, y in reversed(quarter)]
    return out


def _image(name, data):
    image = bpy.data.images.load(os.path.join(TEX["dir"], name), check_existing=True)
    image.colorspace_settings.name = "Non-Color" if data else "sRGB"
    return image


def flat(name, color, rough=0.5, metallic=0.0, **inputs):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metallic
    for key, value in inputs.items():
        bsdf.inputs[key.replace("_", " ")].default_value = value
    return mat


def textured(name, base, normal=1.0, rough=(0.0, 1.0), tint=(1, 1, 1), metallic=0.0, ext="jpg"):
    """Base colour, roughness and normal from `<base>_{Diffuse,Rough,nor_gl}`; `rough` remaps 0..1 to a range."""
    mat = flat(name, (0.8, 0.8, 0.8), metallic=metallic)
    tree = mat.node_tree
    bsdf = tree.nodes["Principled BSDF"]

    def tex(kind, data):
        node = tree.nodes.new("ShaderNodeTexImage")
        node.image = _image(f"{base}_{kind}.{ext}", data)
        return node

    color = tex("Diffuse", False)
    mix = tree.nodes.new("ShaderNodeVectorMath")
    mix.operation = "MULTIPLY"
    mix.inputs[1].default_value = tint
    tree.links.new(color.outputs["Color"], mix.inputs[0])
    tree.links.new(mix.outputs[0], bsdf.inputs["Base Color"])
    ramp = tree.nodes.new("ShaderNodeMapRange")
    ramp.inputs["To Min"].default_value, ramp.inputs["To Max"].default_value = rough
    tree.links.new(tex("Rough", True).outputs["Color"], ramp.inputs["Value"])
    tree.links.new(ramp.outputs["Result"], bsdf.inputs["Roughness"])
    bump = tree.nodes.new("ShaderNodeNormalMap")
    bump.uv_map = "UVMap"
    bump.inputs["Strength"].default_value = normal
    tree.links.new(tex("nor_gl", True).outputs["Color"], bump.inputs["Color"])
    tree.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def picture(name, file, rough=0.7):
    """One image over UV 0..1, for sheets of paper and book spines."""
    mat = flat(name, (1, 1, 1), rough)
    node = mat.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = _image(file, False)
    mat.node_tree.links.new(node.outputs["Color"], mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
    return mat


def glass(name="Glass"):
    """Architectural glass: thin, no refraction, and light passes it as if it were open (no caustic noise)."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.remove(tree.nodes["Principled BSDF"])
    new = tree.nodes.new
    clear, gloss, mix, path, pick = (new("ShaderNodeBsdfTransparent"), new("ShaderNodeBsdfGlossy"), new("ShaderNodeMixShader"),
                                     new("ShaderNodeLightPath"), new("ShaderNodeMixShader"))
    clear.inputs["Color"].default_value = (0.90, 0.925, 0.915, 1)
    gloss.inputs["Roughness"].default_value = 0.0
    # Schlick on either side of the sheet (the Fresnel node turns a sheet seen from behind into a mirror), then two
    # surfaces together, as in coated insulating glass. paneMaterial in levels/space/view.ts does the same sum.
    shape = new("ShaderNodeNewGeometry")

    def step(kind, a, b, op=None):
        node = new(kind)
        node.operation = op
        for socket, given in zip(node.inputs, (a, b)):
            if isinstance(given, (int, float)):
                socket.default_value = given
            else:
                tree.links.new(given, socket)
        return node.outputs["Value"]

    facing = step("ShaderNodeMath", step("ShaderNodeVectorMath", shape.outputs["Incoming"], shape.outputs["Normal"], "DOT_PRODUCT"), 0.0, "ABSOLUTE")
    single = step("ShaderNodeMath", step("ShaderNodeMath", step("ShaderNodeMath", step("ShaderNodeMath", 1.0, facing, "SUBTRACT"), 5.0, "POWER"), 0.96, "MULTIPLY"), 0.04, "ADD")
    value = step("ShaderNodeMath", step("ShaderNodeMath", single, 2.0, "MULTIPLY"), step("ShaderNodeMath", single, 1.0, "ADD"), "DIVIDE")
    tree.links.new(value, mix.inputs[0])
    tree.links.new(clear.outputs[0], mix.inputs[1])
    tree.links.new(gloss.outputs[0], mix.inputs[2])
    tree.links.new(path.outputs["Is Camera Ray"], pick.inputs[0])
    tree.links.new(clear.outputs[0], pick.inputs[1])
    tree.links.new(mix.outputs[0], pick.inputs[2])
    tree.links.new(pick.outputs[0], tree.nodes["Material Output"].inputs["Surface"])
    return mat


def load_model(folder, name, location, rotation=0.0, scale=1.0, keep=None):
    """Imports a Poly Haven glTF, joins its meshes and stands it on `location` (centre of its footprint)."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(folder, name, f"{name}.gltf"))
    new = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in new if o.type == "MESH"]
    if keep:
        meshes = [o for o in meshes if keep(o)]
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        world = o.matrix_world.copy()
        o.parent = None
        o.matrix_world = world
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.object
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for o in [o for o in bpy.data.objects if o not in before and o != obj]:
        bpy.data.objects.remove(o)
    pts = [v.co for v in obj.data.vertices]
    low = Vector([min(p[i] for p in pts) for i in range(3)])
    high = Vector([max(p[i] for p in pts) for i in range(3)])
    base = Vector(((low.x + high.x) / 2, (low.y + high.y) / 2, low.z))
    obj.data.transform(Matrix.Translation(-base))
    obj.matrix_world = Matrix.LocRotScale(Vector(location), Matrix.Rotation(math.radians(rotation), 3, "Z").to_quaternion(), Vector((scale,) * 3))
    obj.name = name
    print(f"[kit] {name} {len(obj.data.polygons)} faces, size {tuple(round(v, 2) for v in (high - low) * scale)}")
    return obj
