# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Three trees for every outdoor stop: linden (15 m), plane (9 m) and blue spruce (17 m), each near and far.

    tools/blender.sh world/blender/shared_trees.py OUT_DIR [KIND...] [test [only]]

KIND-near.blend   object KIND-near: real wood and one sheet per leaf, for path-traced pictures
KIND-far.blend    object KIND-far: cards cut from the near tree, a stem, normals that round the crown
KIND-far.glb      the same for the page, picture inside; COLOR_0 darkens the inner crown
`test` renders near beside far, `only` skips the growing. Metres, Z up, foot of the trunk at the origin. Instance them, never join them.
Cards need scene.cycles.transparent_max_bounces = 64, or stacked cut-outs turn black.
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector  # noqa: E402

import lib  # noqa: E402
import materials  # noqa: E402
import tree_grow as grow  # noqa: E402

TILE = 512
KINDS = {
    "linden": dict(seed=21, tone="linden", bark="grey", cell=1.75, stem=0.055),
    "plane": dict(seed=5, tone="plane", bark="plane", cell=1.25, stem=0.035),
    "spruce": dict(seed=9, tone="spruce", bark="grey", cell=0.95, stem=0.06),
}


def shape(kind):
    """Wood and leaf corners of one tree."""
    rng = np.random.default_rng(KINDS[kind]["seed"])
    if kind == "linden":
        targets = grow.fill(rng, grow.lobes(rng, 15.0, 9.0, 2.6, 30), 7200)
        targets = targets[(targets[:, 2] > 2.3) & (targets[:, 2] < 15)]
        tree = grow.crown(rng, targets, 2.9, 0.42, step=0.32, kill=0.62)
        leaves = grow.sprays(rng, tree, np.array([0, 0, 6.0]), 6, 7, 0.62, 0.145, 12, 0.85, 0.35)
    elif kind == "plane":
        targets = grow.fill(rng, grow.lobes(rng, 9.2, 4.1, 2.7, 18), 3000)
        targets = targets[targets[:, 2] > 2.6]
        tree = grow.crown(rng, targets, 2.7, 0.21, step=0.24, reach=3.0, kill=0.45)
        leaves = grow.sprays(rng, tree, np.array([0, 0, 5.0]), 6, 6, 0.42, 0.165, 8, 1.0, 0.3)
    else:
        tree = grow.spire(rng, 17.0, 3.6, 0.7, 0.19)
        leaves = grow.sprays(rng, tree, np.array([0, 0, 4.0]), 3, 3, 0.30, 0.115, 13, 0.3, 0.12, 0.2)
    return tree, leaves


def mesh_of(name, verts, quads, slots, mats, smooth=None):
    mesh = bpy.data.meshes.new(name)
    mesh.vertices.add(len(verts))
    mesh.vertices.foreach_set("co", verts.astype("f4").ravel())
    mesh.loops.add(quads.size)
    mesh.loops.foreach_set("vertex_index", quads.astype("i4").ravel())
    mesh.polygons.add(len(quads))
    mesh.polygons.foreach_set("loop_start", np.arange(0, quads.size, 4, dtype="i4"))
    mesh.polygons.foreach_set("material_index", slots.astype("i4"))
    if smooth is not None:
        mesh.polygons.foreach_set("use_smooth", smooth)
    for m in mats:
        mesh.materials.append(m)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def near(kind, tree, leaves):
    spec = KINDS[kind]
    verts, quads, _ = grow.tubes(tree)
    corners = leaves.reshape(-1, 3)
    all_quads = np.concatenate([quads, np.arange(len(corners)).reshape(-1, 4) + len(verts)])
    leafy = np.arange(len(all_quads)) >= len(quads)
    return mesh_of(f"{kind}-near", np.concatenate([verts, corners]), all_quads, leafy, [materials.bark(spec["bark"]), materials.leaf(spec["tone"])], ~leafy)


def clusters(leaves, cell):
    """Leaves gathered in cells: centre, share of the fullest, spread."""
    centre = leaves.mean(1)
    keys = np.floor(centre / cell).astype(int)
    _, owner, count = np.unique(keys, axis=0, return_inverse=True, return_counts=True)
    owner = owner.ravel()
    middle = np.stack([np.bincount(owner, centre[:, k]) / count for k in range(3)], 1)
    return centre, middle, np.minimum(1, count / np.percentile(count, 80)), count


def portraits(kind, tree, leaves, out):
    """Four real bunches of this tree on one square picture, colour spread under the edges."""
    spec, scene = KINDS[kind], bpy.context.scene
    centre, middle, full, _ = clusters(leaves, spec["cell"])
    half = spec["cell"] * 0.92
    axis = np.array([0, 0, middle[:, 2].mean()])
    outer = np.linalg.norm(middle[:, :2], axis=1)
    pick = np.nonzero(full > 0.75)[0]
    pick = pick[np.argsort(-outer[pick])][:40:10]
    world = bpy.data.worlds.new("even light")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (1, 1, 1, 1)
    before, scene.world = scene.world, world
    wood_v, wood_q, _ = grow.tubes(tree, 0.0, (6, 5, 4, 3))
    page = np.zeros((TILE * 2, TILE * 2, 4), np.float32)
    scene.render.film_transparent, scene.view_settings.view_transform, scene.view_settings.look = True, "Raw", "None"
    scene.render.image_settings.file_format, scene.render.image_settings.color_mode = "OPEN_EXR", "RGBA"
    scene.render.resolution_x = scene.render.resolution_y = TILE
    scene.cycles.samples = 48
    for n, c in enumerate(pick):
        at = middle[c]
        mine = leaves[np.linalg.norm(centre - at, axis=1) < half * (0.86 + 0.14 * np.sin(centre[:, 2] * 9 + centre[:, 0] * 7))]
        twigs = wood_q[(np.linalg.norm(wood_v[wood_q[:, 0]] - at, axis=1) < half * 0.8)]
        verts = np.concatenate([wood_v, mine.reshape(-1, 3)])
        quads = np.concatenate([twigs, np.arange(len(mine) * 4).reshape(-1, 4) + len(wood_v)])
        bunch = mesh_of("bunch", verts, quads, np.arange(len(quads)) >= len(twigs), [materials.bark(spec["bark"]), materials.leaf(spec["tone"])])
        away = Vector(at - axis).normalized()
        if kind == "spruce":
            away = Vector((at[0], at[1], 3.0)).normalized()
        data = bpy.data.cameras.new("portrait")
        data.type, data.ortho_scale = "ORTHO", half * 2.08
        camera = bpy.data.objects.new("portrait", data)
        camera.location, camera.rotation_euler = Vector(at) + away * 20, (-away).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(camera)
        scene.camera, scene.render.filepath = camera, os.path.join(out, "portrait.exr")
        bpy.ops.render.render(write_still=True)
        image = bpy.data.images.load(scene.render.filepath, check_existing=False)
        pixels = np.empty(TILE * TILE * 4, np.float32)
        image.pixels.foreach_get(pixels)
        row, column = divmod(n, 2)
        page[row * TILE:(row + 1) * TILE, column * TILE:(column + 1) * TILE] = pixels.reshape(TILE, TILE, 4)
        bpy.data.images.remove(image)
        bpy.data.objects.remove(bunch)
        bpy.data.objects.remove(camera)
    os.remove(scene.render.filepath)
    scene.world = before
    scene.render.film_transparent = False
    return spread(page)


def spread(page, rounds=40):
    """Colour under the transparent part, so that small mip levels do not turn dark."""
    alpha = np.clip(page[..., 3], 0, 1)
    colour, weight = np.where(alpha[..., None] > 0.05, page[..., :3] / np.maximum(alpha, 0.05)[..., None], 0), (alpha > 0.05).astype(np.float32)
    mean = (colour * weight[..., None]).sum((0, 1)) / weight.sum()
    for _ in range(rounds):
        total, count = colour * weight[..., None], weight.copy()
        for axis, step in ((0, 1), (0, -1), (1, 1), (1, -1)):
            total += np.roll(colour * weight[..., None], step, axis)
            count += np.roll(weight, step, axis)
        fresh = (weight == 0) & (count > 0)
        colour[fresh], weight[fresh] = total[fresh] / count[fresh][..., None], 1
    colour[weight == 0] = mean
    colour = colour * 0.88  # A bunch is lit less than an open sheet: its leaves shade one another.
    srgb = np.where(colour < 0.0031308, colour * 12.92, 1.055 * np.maximum(colour, 0.0031308) ** (1 / 2.4) - 0.055)
    return np.dstack([np.clip(srgb, 0, 1), alpha])


def card_material(kind, page, out):
    image = bpy.data.images.new(f"{kind}-leaves", page.shape[1], page.shape[0], alpha=True)
    image.pixels.foreach_set(page.astype("f4").ravel())
    image.filepath_raw, image.file_format = os.path.join(out, f"{kind}-leaves.png"), "PNG"
    image.save()
    image.pack()
    material = bpy.data.materials.new(f"{kind} leaf cards")
    material.use_nodes = True
    tree = material.node_tree
    shader, picture = tree.nodes["Principled BSDF"], tree.nodes.new("ShaderNodeTexImage")
    picture.image = image
    cut = tree.nodes.new("ShaderNodeMath")
    cut.operation, cut.inputs[1].default_value = "GREATER_THAN", 0.4
    tree.links.new(picture.outputs["Color"], shader.inputs["Base Color"])
    tree.links.new(picture.outputs["Alpha"], cut.inputs[0])
    tree.links.new(cut.outputs[0], shader.inputs["Alpha"])
    shader.inputs["Roughness"].default_value = 0.6
    shader.inputs["Specular IOR Level"].default_value = 0.2
    return material


def for_tracing(material):
    """Path tracing lights a card by its true face and lets light through; the rounded normals are for the page."""
    tree = material.node_tree
    new, link = tree.nodes.new, tree.links.new
    face, through, both = new("ShaderNodeNewGeometry"), new("ShaderNodeBsdfTranslucent"), new("ShaderNodeMixShader")
    clear, cut = new("ShaderNodeBsdfTransparent"), new("ShaderNodeMixShader")
    shader, picture = tree.nodes["Principled BSDF"], tree.nodes["Image Texture"]
    alpha = shader.inputs["Alpha"].links[0].from_socket
    tree.links.remove(shader.inputs["Alpha"].links[0])
    shader.inputs["Alpha"].default_value, both.inputs[0].default_value = 1.0, 0.4
    link(face.outputs["True Normal"], shader.inputs["Normal"])
    link(face.outputs["True Normal"], through.inputs["Normal"])
    link(picture.outputs["Color"], through.inputs["Color"])
    link(shader.outputs[0], both.inputs[1])
    link(through.outputs[0], both.inputs[2])
    link(alpha, cut.inputs[0])
    link(clear.outputs[0], cut.inputs[1])
    link(both.outputs[0], cut.inputs[2])
    link(cut.outputs[0], tree.nodes["Material Output"].inputs["Surface"])


def far(kind, tree, leaves, out):
    """Two crossed cards for every bunch, and the stem with its main limbs."""
    spec, rng = KINDS[kind], np.random.default_rng(3)
    cards = card_material(kind, portraits(kind, tree, leaves, out), out)
    _, middle, full, _ = clusters(leaves, spec["cell"])
    wood_v, wood_q, _ = grow.tubes(tree, spec["stem"], (6, 4, 4, 3))
    axis = np.array([0, 0, middle[:, 2].mean()])
    verts, uvs = [], []
    for at, share in zip(middle, full):
        if share < 0.06:
            continue
        out_way = grow.unit(at - axis)
        for turn in range(2 if share > 0.3 else 1):
            facing = grow.unit(out_way * (0.9 if turn == 0 else 0.1) + rng.normal(0, 0.62, 3) + [0, 0, 0.35 * (1 - turn)])
            if kind == "spruce":  # Limbs lie flat: the cards do too, one looking up, one out.
                facing = grow.unit(np.array([at[0], at[1], 0]) * (0.25 if turn == 0 else 1.0) + rng.normal(0, 0.25, 3) + [0, 0, 1.0 if turn == 0 else 0.35])
            side = grow.unit(np.cross([0, 0, 1.0], facing) + 1e-6)
            up = np.cross(facing, side)
            spin = rng.uniform(-0.5, 0.5) if kind == "spruce" else rng.uniform(0, 6.28)
            side, up = side * math.cos(spin) + up * math.sin(spin), up * math.cos(spin) - side * math.sin(spin)
            sit = axis + (at - axis) * 0.95  # The cards reach beyond their bunch.
            half = spec["cell"] * 0.95 * (0.62 + 0.38 * share)
            row, column = divmod(rng.integers(4), 2)
            for u, v in ((0, 0), (1, 0), (1, 1), (0, 1)):
                verts.append(sit + side * (2 * u - 1) * half + up * (2 * v - 1) * half)
                uvs.append(((column + u) / 2, (row + v) / 2))
    verts, uvs = np.array(verts), np.array(uvs)
    quads = np.concatenate([wood_q, np.arange(len(verts)).reshape(-1, 4) + len(wood_v)])
    leafy = np.arange(len(quads)) >= len(wood_q)
    bark = bpy.data.materials.new(f"{kind} far bark")
    bark.use_nodes = True
    tone = {"grey": (0.066, 0.056, 0.047), "plane": (0.24, 0.22, 0.155)}[spec["bark"]]
    bark.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*tone, 1)
    bark.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.9
    obj = mesh_of(f"{kind}-far", np.concatenate([wood_v, verts]), quads, leafy, [bark, cards], np.ones(len(quads), bool))
    mesh = obj.data
    uv = np.zeros((quads.size, 2), "f4")
    uv[len(wood_q) * 4:] = uvs
    mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", uv.ravel())
    # Shade: how deep inside the crown, and how low.
    extent = np.abs(middle - axis).max(0)
    deep = np.linalg.norm((verts - axis) / extent, axis=1)
    low = np.clip((verts[:, 2] - middle[:, 2].min()) / np.ptp(middle[:, 2]), 0, 1)
    shade = np.clip(0.30 + 0.55 * np.clip(deep, 0, 1) ** 2 + 0.25 * low, 0.25, 1.0)
    colour = np.ones((len(mesh.vertices), 4), "f4")
    colour[:len(wood_v), :3], colour[len(wood_v):, :3] = 0.55, shade[:, None]
    mesh.color_attributes.new("Shade", "BYTE_COLOR", "POINT").data.foreach_set("color", colour.ravel())
    normals = np.empty(len(mesh.vertices) * 3, "f4")
    mesh.vertices.foreach_get("normal", normals)
    normals = normals.reshape(-1, 3)
    normals[len(wood_v):] = grow.unit((verts - axis * [1, 1, 0.75]) / extent)
    mesh.normals_split_custom_set_from_vertices(normals.tolist())
    return obj


def save(obj, path):
    """One object with everything it needs in a .blend of its own."""
    bpy.data.libraries.write(path, {obj}, compress=True, fake_user=True)


def export(obj, path):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_yup=True, export_image_format="WEBP", export_image_quality=80,
                              export_vertex_color="NAME", export_vertex_color_name="Shade", export_animations=False)


def trial(out, kinds, width=2000):
    """Near beside far under the sun of anchors.json."""
    import building_light as light
    for name, chosen in [("all", kinds)] + [(k, [k]) for k in kinds]:
        scene = lib.reset(96)
        scene.cycles.transparent_max_bounces = 64
        light.sky()
        light.sun()
        light.exposure(0.9)
        bpy.ops.mesh.primitive_plane_add(size=600)
        bpy.context.object.data.materials.append(materials.grass())
        x, last = 0, 0
        for kind in chosen:
            wide = {"linden": 19, "plane": 11, "spruce": 9}[kind]
            for version in ("near", "far"):
                with bpy.data.libraries.load(os.path.join(out, f"{kind}-{version}.blend")) as (source, target):
                    target.objects = [n for n in source.objects if n == f"{kind}-{version}"]
                obj = target.objects[0]
                scene.collection.objects.link(obj)
                obj.location, obj.hide_render, last = (x, 0, 0), False, x
                x += wide
        height = 0.62 if len(chosen) == 1 else 0.36
        camera = lib.orbit_camera("trial", (last / 2, 0, 7.5), 25, 2, x * (2.6 if chosen == ["spruce"] else 1.75), math.degrees(2 * math.atan(height * 0.32)))
        lib.plate(os.path.join(out, f"trial-{name}.png"), camera, width, round(width * height), 96)


def main():
    out, *rest = lib.args()
    os.makedirs(out, exist_ok=True)
    kinds = [k for k in rest if k in KINDS] or list(KINDS)
    for kind in kinds if "only" not in rest else []:
        lib.reset(48)
        tree, leaves = shape(kind)
        size = np.concatenate([tree.points, leaves.reshape(-1, 3)])
        print(f"[trees] {kind}: {len(tree.points)} branch points, {len(leaves)} leaves, crown {np.ptp(size[:, 0]):.1f} x {np.ptp(size[:, 1]):.1f} m, {size[:, 2].max():.1f} m high")
        a = near(kind, tree, leaves)
        save(a, os.path.join(out, f"{kind}-near.blend"))
        a.hide_render = True
        b = far(kind, tree, leaves, out)
        export(b, os.path.join(out, f"{kind}-far.glb"))
        for_tracing(b.data.materials[1])
        save(b, os.path.join(out, f"{kind}-far.blend"))
        print(f"[trees] {kind}: near {len(a.data.polygons)} quads, far {len(b.data.polygons) * 2} triangles, glb {os.path.getsize(os.path.join(out, f'{kind}-far.glb')) / 1000:.0f} kB")
    if "test" in rest:
        trial(out, kinds)


if __name__ == "__main__":
    main()
