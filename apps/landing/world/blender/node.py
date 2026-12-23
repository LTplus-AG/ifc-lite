# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Stop 5, the beam-to-column connection: node.py WORK_DIR MODE [...]

    look [scale] [samples]    a quick frame at the rest pose: out/node-look.png
    plate [samples]           the rest pose at 2560 x 1440: out/node-plate.png
    prepare [scale]           culled and unwrapped geometry: out/node-stage.blend, node-raw.glb, node-bake.json
    bake [samples]            light on the steel, the room behind it: out/node-*.exr; run again to go on after a time limit

It stands in the finished room (space_scene.py), so its reflections and its background are real.
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bmesh  # noqa: E402
import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

import lib  # noqa: E402
import node_materials  # noqa: E402
import node_steel as steel  # noqa: E402
import node_welds  # noqa: E402
import space_bake as bake  # noqa: E402
import space_scene  # noqa: E402

NODE = (9.6, -3.25, 9.35)
REST = {"azimuth": -48, "elevation": 2, "distance": 0.9, "fov": 35}
NEAR = 1.15
WEB = -3.25 - 0.0145 / 2


def camera():
    cam = lib.orbit_camera("NodeRest", NODE, REST["azimuth"], REST["elevation"], REST["distance"], REST["fov"], near=0.01, far=5000)
    cam.data.dof.use_dof = True
    focus = Vector((steel.PLATE["x0"] - 0.012, *steel.HERO))
    view = (Vector(NODE) - cam.location).normalized()
    cam.data.dof.focus_distance = (focus - cam.location).dot(view)
    cam.data.dof.aperture_fstop = 5.6
    return cam


def marks():
    """What the fitter and the inspector left: a tick, torque lines, the piece mark, the red seal on the hero bolt."""
    white = node_materials.marker("MarkerWhite", (0.74, 0.73, 0.68))
    red = node_materials.marker("TorqueSeal", (0.72, 0.012, 0.018), 1.0)
    y0, z0 = steel.HERO
    # Seen from the west, south (-y) is on the right.
    tick = steel.bend([(-3.300, 9.346), (-3.309, 9.334), (-3.315, 9.329), (-3.327, 9.352), (-3.346, 9.379)])
    made = [steel.stroke("Tick", white, tick, 0.0052)]
    for i, (y, z) in enumerate([(y, z) for y in steel.BOLT_Y for z in steel.BOLT_Z]):
        if (y, z) == steel.HERO:
            continue
        a = (0.4, -0.7, 1.9, 0.9, 2.6, -0.3, 0.2, 1.2)[i]
        line = [(y + math.cos(a) * r, z + math.sin(a) * r) for r in (0.0195, 0.034)]
        made.append(steel.stroke(f"Torque{i}", white, line, 0.0036, seed=i))
    d = (0.5, 0.866)
    made.append(steel.stroke("SealPlate", red, [(y0 + d[0] * 0.0186, z0 + d[1] * 0.0186), (y0 + d[0] * 0.031, z0 + d[1] * 0.031)], 0.005))
    made.append(steel.stroke("SealWasher", red, [(y0 + d[0] * 0.0158, z0 + d[1] * 0.0158), (y0 + d[0] * 0.0184, z0 + d[1] * 0.0184)], 0.005, x=9.5262))
    made.append(steel.stroke("SealHead", red, [(y0 + d[0] * 0.0035, z0 + d[1] * 0.0035), (y0 + d[0] * 0.0141, z0 + d[1] * 0.0141)], 0.005, x=9.51375))
    # The piece mark: the assembly's own reference in the IFC file, by hand across the web.
    glyphs = {"T": (0.74, [[(0, 1), (0.62, 0.97)], [(0.33, 0.98), (0.29, 0)]]),
              "F": (0.80, [[(0, 1), (0.02, 0)], [(0, 0.98), (0.52, 1.03)], [(0.01, 0.52), (0.42, 0.56)]]),
              "0": (0.62, [[(0.30, 1), (0.08, 0.78), (0, 0.45), (0.10, 0.08), (0.28, 0), (0.46, 0.20), (0.52, 0.58), (0.42, 0.90), (0.26, 1.01)]]),
              "1": (0.30, [[(0, 0.74), (0.20, 1), (0.19, 0)]])}
    at, high = 9.170, 0.056
    for i, letter in enumerate("TF01"):
        advance, lines = glyphs[letter]
        drawn = [[(at + (u + 0.05 * w) * high, 9.428 + (w + 0.05 * i) * high) for u, w in points] for points in lines]
        made.append(steel.stroke(f"Mark{i}", white, [steel.bend(line) if len(line) > 3 else line for line in drawn], 0.0056, seed=10 * i, web=WEB))
        at += advance * high
    return made


def near_only(obj, radius=NEAR):
    """Keeps the part of a member that the stop can show; the rest stays as a ghost, and the room draws it on the page."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    for axis in range(3):
        for sign in (-1, 1):
            normal = Vector([sign if i == axis else 0 for i in range(3)])
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=Vector(NODE) + normal * radius, plane_no=normal)
    far = [f for f in bm.faces if max(abs(a - b) for a, b in zip(f.calc_center_median(), NODE)) > radius]
    bm.faces.index_update()
    bake.ghost(obj, bm, far)
    bm.to_mesh(obj.data)
    bm.free()


def prepare(work, out, cam, parts, scale):
    """`parts` is {group: [objects]} of the connection's own geometry."""
    with open(os.path.join(work, "eyes-node.json"), encoding="utf8") as f:
        eyes = [Vector(e) for e in json.load(f)]
    everything = [o for group in parts.values() for o in group]
    for obj in everything:
        bake.realise(obj)
        near_only(obj)
    everything = [o for o in everything if o.data.polygons]
    tree = bake.tree_of(everything)
    ids, report, made = {0: 0}, {"groups": {}}, []
    sizes = {"steel": (4096, 4096), "bolts": (2048, 2048), "hero": (1024, 1024)}
    cam.data.dof.use_dof = False
    kept = []
    for obj in everything:
        # Cut open at the edge of the picture, or without a floor like the welds, but solid all the same: only paint has two sides.
        before, after = bake.cull(obj, tree, eyes, solid=obj.name.startswith(("Column", "Beam", "EndPlate", "Stiffeners", "Welds", "Bolts", "HeroBolt")))
        print(f"[node] {obj.name}: {before} -> {after}")
        if after:
            kept.append(obj)
    # The numerals lie on the bolt heads, but do not cover them.
    heads = [o for o in kept if o.name.startswith(("Bolts", "HeroBolt"))]
    kept = heads + bake.uncover([o for o in kept if o not in heads])
    for name, objects in parts.items():
        seen = [o for o in objects if o in kept]
        merged = bake.merge(name, seen, ids)
        size = tuple(int(v * scale) for v in sizes[name])
        bake.unwrap(merged, eyes, size, angle=50, gap=4, power=1.35, own=node_welds.lay)
        made.append(merged)
        report["groups"][name] = {"size": size, "faces": len(merged.data.polygons)}
    report["parts"] = [k for k, _ in sorted(ids.items(), key=lambda kv: kv[1])]
    bpy.context.scene.camera = cam
    bake.stage(out, "node", made, report)


def main():
    work, mode, *rest = lib.args()
    out = os.path.join(work, "out")
    if mode == "bake":
        # What the camera sees past the steel, and what the steel mirrors: the room without the connection.
        def own(obj):
            return obj.name in ("steel", "bolts", "hero") or obj.name.startswith("Ghost")
        bake.light(work, "node", int(rest[0]) if rest else 512, [("view", None, (4096, 2048), 256, own), ("probe", (9.3, -3.62, 9.36), (1024, 512), 256, own)])
        return
    scene, objects = space_scene.build(work, detail=True)
    seal = marks()
    cam = camera()
    scene.view_settings.exposure = 1.1
    scene.cycles.caustics_reflective = False
    if mode == "look":
        scale = float(rest[0]) if rest else 0.5
        lib.plate(os.path.join(out, "node-look.png"), cam, int(2560 * scale), int(1440 * scale), int(rest[1]) if len(rest) > 1 else 128)
    elif mode == "plate":
        lib.plate(os.path.join(out, "node-plate.png"), cam, 2560, 1440, int(rest[0]) if rest else 1024)
        # Where the steel is: space_pack.py puts the room behind it as far out of focus as the page does.
        for obj in bpy.data.objects:
            obj.hide_render = obj.type == "MESH" and obj.get("group") != "steel" and obj not in seal
        scene.render.film_transparent, scene.render.image_settings.color_mode = True, "RGBA"
        lib.plate(os.path.join(out, "node-mask.png"), cam, 2560, 1440, 64)
    elif mode == "prepare":
        own = [o for o in objects if o.get("group") == "steel"]
        hero = [o for o in own if o.name.startswith("HeroBolt")] + [o for o in seal if o.name.startswith("Seal")]
        # Paint strokes go with the bolts: a small mesh keeps a third of a millimetre when its positions are rounded.
        bolts = [o for o in own if o.name.startswith("Bolts")] + [o for o in seal if o not in hero]
        rest_of = [o for o in own if o not in hero and o not in bolts]
        prepare(work, out, cam, {"steel": rest_of, "bolts": bolts, "hero": hero}, float(rest[0]) if rest else 1.0)
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main()
