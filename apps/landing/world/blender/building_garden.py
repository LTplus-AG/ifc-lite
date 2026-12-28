# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Bake of everything around the house at stop 2: trees and plants, small things, the neighbours, in one GLB."""
import math
import os

import bmesh
import bpy
import numpy as np

import bakes
import building_context
import building_live as live
import building_site
import coplanar
import foliage
import parts
import seen as seen_by
import tints

CLOSE = 165.0  # Surveyed trees this near to the visitor at rest, and in the picture, keep all their branches.
AROUND = 58.0  # So do those next to the house, which stop 3 sees from above.
# Cards lie deeper in the crown than the leaves one sees. Gain and power from both stills over the page at the same spots.
CARD_LIGHT = {"linden": (0.37, 0.6), "plane": ((0.577, 0.546, 0.595), 0.6), "spruce": (0.37, 0.6), "trees": ((1.33, 1.16, 1.37),), "plants": (1.5,)}
# The upright camera flies low over these trees on its way to stop 3; world/tools/pack.mjs --aside leaves them out for phones.
ASIDE = ((-39.9, 1.6), (-47.3, -6.0))


def _framed(obj, eye, reach):
    heading = math.degrees(math.atan2(obj.location.x - eye.x, obj.location.y - eye.y))
    if math.hypot(obj.location.x, obj.location.y) < AROUND:
        return True
    return math.hypot(obj.location.x - eye.x, obj.location.y - eye.y) < reach and -42 < heading < 8


def _surveyed(out, samples, camera):
    """The real place's trees: light versions with their own light up close, portraits behind. Returns (cards, stems)."""
    trees = [o for o in bpy.context.scene.objects if o.get("context") == "context-tree"]
    close = [o for o in trees if _framed(o, camera.location, CLOSE)]
    folder, made, stems = os.path.join(out, "..", "..", "trees"), [], []
    aside = [min(close, key=lambda o: math.dist(o.location[:2], at)) for at in ASIDE]
    groups = [(kind, "survey", [o for o in close if o["kind"] == kind and o not in aside]) for kind in sorted({o["kind"] for o in close})]
    for kind, name, group in [*groups, *((o["kind"], f"aside{i}", [o]) for i, o in enumerate(aside, 1))]:
        leaf = next(m for m in group[0].data.materials if m.name.startswith("leaf"))
        cards, wood = foliage.instances(os.path.join(folder, f"{kind}-far.blend"), f"{kind}-far", group, leaf, group[0].data.materials[0])
        foliage.light_cards(cards, lambda small: bakes.to_vertices(small, samples, camera))
        foliage.brighten(cards, *CARD_LIGHT[kind])
        cards.name = f"far-leaves-{kind}-{name}"
        made.append(cards)
        stems.append(wood)
    made.append(foliage.forest(out, [o for o in trees if o not in close], samples, live.exr))
    print(f"[live] {len(close)} trees in full, {len(trees) - len(close)} as portraits")
    return made, stems


def _town(out, samples, camera):
    """The neighbours' walls and roofs, as far as they show, in one atlas."""
    town = foliage.join("far-town", [live.copies("context-walls"), live.copies("context-roofs")])
    bm = bmesh.new()
    bm.from_mesh(town.data)
    bm.faces.layers.int.new("part")
    seen = seen_by.faces(bm, list(town.data.materials), live.views_building(garden=True), live.fresh(out, "seen-town.npz", False))
    # Party walls of neighbouring houses share a plane, seen from hundreds of metres.
    seen -= coplanar.part_ways(bm, seen, gap=0.02, step=0.03)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.index not in seen], context="FACES")
    bm.to_mesh(town.data)
    bm.free()
    for obj in bpy.context.scene.objects:
        if obj.get("context") in ("context-walls", "context-roofs"):
            obj.hide_render = True
    bakes.atlas_uv(town, lambda c, n: max(0.2, min(1.0, 60 / max(1.0, c.length))))
    bakes.to_atlas(town, os.path.join(out, "far-town.exr"), 2048, samples, camera)
    return town


def _quay(out, samples, camera, edges):
    """The wall to the lake and its coping. Blocks and joints are finer than corners could carry, so it has an atlas."""
    whole, mats = parts.gather(edges, {}, cut=False)
    bmesh.ops.bisect_plane(whole, geom=whole.verts[:] + whole.edges[:] + whole.faces[:], plane_co=(0, 0, building_context.LAKE - 0.15), plane_no=(0, 0, -1), clear_outer=True)
    for axis, places in ((0, range(-20, 60, 10)), (1, (-34,))):  # Short pieces lie better in a square than one of eighty metres.
        for place in places:
            co, no = [0.0] * 3, [0.0] * 3
            co[axis], no[axis] = float(place), 1.0
            cut = bmesh.ops.bisect_plane(whole, geom=whole.verts[:] + whole.edges[:] + whole.faces[:], plane_co=co, plane_no=no)
            bmesh.ops.split_edges(whole, edges=[e for e in cut["geom_cut"] if isinstance(e, bmesh.types.BMEdge)])
    whole.normal_update()
    seen = seen_by.faces(whole, mats, live.views_building(garden=True), live.fresh(out, "seen-quay.npz", False))
    seen = parts.settle(whole, mats, seen)
    quay = parts.pull(whole, mats, lambda f: f.index in seen, "quay")
    for obj in edges:
        obj.hide_render = True
    bakes.atlas_uv(quay, lambda c, n: 1.0, margin=0.002)
    bakes.to_atlas(quay, os.path.join(out, "quay.exr"), 1536, samples, camera)
    return quay


def garden(out, samples):
    """Trees and plants as cards, wood and small things by vertex, neighbours and quay in an atlas each, everything in one GLB. Cut-outs
    and visibility are kept as they come, so a job that was stopped goes on there."""
    building_context.unveil()
    scene, camera = bpy.context.scene, live.rest_camera("building")
    made = [_lawn(), live.terrain()]
    leaves, wood = [], []
    for obj in [o for o in scene.objects if o.get("ground") == "tree"]:
        if obj.name.split(".")[0].endswith("leaves"):
            probe = foliage.probes(obj, f"probe {obj.name}", 11)
            bakes.to_vertices(probe, samples, camera)
            leaves.append(foliage.cards(obj, probe, f"cards {obj.name}", len(leaves)))
            bpy.data.objects.remove(probe)
        else:
            wood.append(_thin_wood(obj))
    made.append(foliage.brighten(foliage.join("leaves-leaves-trees", leaves), *CARD_LIGHT["trees"]))
    plants = [o for o in scene.objects if o.get("scatter") == "plant"]
    made.append(foliage.brighten(foliage.plants(out, plants, samples, camera, bakes, live.exr, hedge_runs=building_site.HEDGES), *CARD_LIGHT["plants"]))
    cards, stems = _surveyed(out, samples, camera)
    made += cards
    edges = [o for o in scene.objects if o.name.startswith(("edge quay", "edge coping"))]
    # The strakes lie half inside the hulls: in few triangles they would come through as black dashes.
    hidden = [o for o in scene.objects if o.name.startswith("prop strake")]
    small = [o for o in scene.objects if o.get("ground") in ("prop", "edge") and o not in edges and o not in hidden] + wood + stems
    whole, materials = parts.gather(small, {}, cut=False)
    seen = seen_by.faces(whole, materials, live.views_building(garden=True), live.fresh(out, "seen-garden.npz", False))
    seen = parts.settle(whole, materials, seen)
    # Hulls on their own: the packer takes triangles out of the trim, and slits in a white hull show.
    painted = {i for i, m in enumerate(materials) if m.name.startswith("gelcoat")}
    trim = parts.pull(whole, materials, lambda f: f.index in seen and f.material_index not in painted, "trim-garden")
    hulls = parts.pull(whole, materials, lambda f: f.index in seen and f.material_index in painted, "trim-hulls")
    for obj in small + hidden:
        obj.hide_render = True
    parts.shorten(trim, 1.2)
    for obj in (trim, hulls):
        bakes.to_vertices(obj, samples, camera)
    _wood(trim)
    made += [trim, hulls, _quay(out, samples, camera, edges), _town(out, samples, camera)]
    for obj in made:
        # What only the bake needed stays behind.
        for name in [a.name for a in obj.data.attributes if a.name in ("_ELEMENT", "tone", "part", "Shade") or a.name == "_PART" and not obj.name.startswith("leaves-")]:
            obj.data.attributes.remove(obj.data.attributes[name])
        for layer in [u for u in obj.data.uv_layers if len(obj.data.uv_layers) > 1 and u.name != "Lightmap"]:
            obj.data.uv_layers.remove(layer)
    bakes.export(os.path.join(out, "garden.glb"), made)


def _wood(obj):
    """The tables by the door in the colour of their wood."""
    mesh = obj.data
    mesh.calc_loop_triangles()
    points, light = (np.empty(len(mesh.vertices) * 3, "f4") for _ in range(2))
    triangles = np.empty(len(mesh.loop_triangles) * 3, "i4")
    mesh.vertices.foreach_get("co", points)
    mesh.attributes["_LIGHT"].data.foreach_get("vector", light)
    mesh.loop_triangles.foreach_get("vertices", triangles)
    mended = tints.tables(points.reshape(-1, 3), triangles.reshape(-1, 3), light.reshape(-1, 3), building_site.TABLES)
    mesh.attributes["_LIGHT"].data.foreach_set("vector", mended.astype("f4").ravel())


def _lawn():
    """The ground of the garden. The land around lies lower in places, so its edge hangs down."""
    obj = live.flat("ground", live.NEAR, -0.005)
    live.skirt(obj)
    return live.planar(obj, live.NEAR)


def _thin_wood(obj):
    """Stems and first branches only; the twigs are inside the leaf cards."""
    mesh = obj.data.copy()
    order = [0] * len(mesh.polygons)
    mesh.attributes["order"].data.foreach_get("value", order)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.faces[i] for i, o in enumerate(order) if o > 1], context="FACES")
    bm.to_mesh(mesh)
    bm.free()
    slim = bpy.data.objects.new(f"slim {obj.name}", mesh)
    slim.matrix_world = obj.matrix_world
    bpy.context.scene.collection.objects.link(slim)
    bakes.solo(slim)
    modifier = slim.modifiers.new("thin", "DECIMATE")
    modifier.ratio = 0.3
    bpy.ops.object.modifier_apply(modifier="thin")
    obj.hide_render = True
    return slim
