# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""context.py OUT.glb [half]: the surroundings of the parcel for the levels inside it.

Terrain, lake, neighbours and trees within `half` metres, in building coordinates turned to glTF's Y up.
"""
import io
import sys

import cv2
import numpy as np
import trimesh
from PIL import Image
from trimesh.visual.material import PBRMaterial

import frame
import photo
import survey


def up(points):
    """IFC (x, y, z) to glTF (x, z, -y)."""
    return np.stack([points[..., 0], points[..., 2], -points[..., 1]], -1)


def terrain(half, step):
    n = int(2 * half / step) + 1
    axis = np.linspace(-half, half, n)
    size = int(half * 4)
    height = frame.local_raster("alti", -half, -half, half, half, size, size)
    x, y = np.meshgrid(axis, axis[::-1])
    u, v = (x + half) * 2 - 0.5, (half - y) * 2 - 0.5
    z = cv2.remap(height, u.astype("f4"), v.astype("f4"), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) - frame.H0
    z = np.where(z < frame.LAKE - frame.H0 + 0.12, frame.LAKE - frame.H0 - 1.2, z)
    vertices = np.stack([x, y, z], -1).reshape(-1, 3)
    uv = np.stack([(x + half) / (2 * half), (y + half) / (2 * half)], -1).reshape(-1, 2)
    i = np.arange(n * n).reshape(n, n)
    a, b, c, d = i[:-1, :-1].ravel(), i[:-1, 1:].ravel(), i[1:, :-1].ravel(), i[1:, 1:].ravel()
    faces = np.concatenate([np.stack([a, c, b], 1), np.stack([b, c, d], 1)])
    return vertices, faces, uv


def crown(rng, blob, x, y, z, height, radius):
    """A lumpy ellipsoid from 25 % of the tree's height up to its top."""
    low = z + height * (0.22 if height > 6 else 0.1)
    half = (z + height - low) / 2
    p = blob.vertices * [radius, radius, half]
    a = blob.vertices * 3.1 + rng.uniform(0, 9, 3)
    lump = 1 + 0.16 * (np.sin(a[:, 0]) + np.sin(a[:, 1] * 1.3) * np.sin(a[:, 2] * 1.7)) + rng.normal(0, 0.05, len(p))
    return p * lump[:, None] + [x, y, low + half]


def main():
    out, half = sys.argv[1], float(sys.argv[2]) if len(sys.argv) > 2 else 150.0
    scene = trimesh.Scene()

    def add(name, vertices, faces, material, uv=None, colours=None):
        mesh = trimesh.Trimesh(up(vertices), faces, process=False)
        if colours is not None:
            mesh.visual = trimesh.visual.ColorVisuals(mesh, vertex_colors=colours)
            mesh.visual.material = material
        else:
            mesh.visual = trimesh.visual.TextureVisuals(uv=uv, material=material)
        scene.add_geometry(mesh, node_name=name, geom_name=name)

    print("photo", flush=True)
    picture = photo.to_srgb8(photo.ground(-half, -half, half, half, 3000, 3000))
    data = io.BytesIO()
    Image.fromarray(picture).save(data, "JPEG", quality=90)
    image = Image.open(data)
    ground = PBRMaterial(name="context-ground", baseColorTexture=image, roughnessFactor=0.95, metallicFactor=0)
    vertices, faces, uv = terrain(half, 1.0)
    add("context-terrain", vertices, faces, ground, uv)
    lake = frame.LAKE - frame.H0
    square = np.array([[-half, -half, lake], [half, -half, lake], [half, -20, lake], [-half, -20, lake]])
    add("context-lake", square, [[0, 1, 2], [0, 2, 3]], PBRMaterial(name="context-water", baseColorFactor=(0.03, 0.09, 0.09, 1.0), roughnessFactor=0.06, metallicFactor=0), np.zeros((4, 2)))

    print("buildings", flush=True)
    builds = survey.buildings_near(half)
    roof = np.concatenate([b["Roof"] for b in builds])
    roof_uv = (roof[..., :2] + half) / (2 * half)
    add("context-roofs", roof.reshape(-1, 3), np.arange(len(roof) * 3).reshape(-1, 3), PBRMaterial(name="context-roof", baseColorTexture=image, roughnessFactor=0.9, metallicFactor=0, doubleSided=True), roof_uv.reshape(-1, 2))
    walls, info = survey.facades(builds)
    add("context-walls", walls.reshape(-1, 3), np.arange(len(walls) * 3).reshape(-1, 3), PBRMaterial(name="context-wall", baseColorFactor=(0.72, 0.69, 0.63, 1.0), roughnessFactor=0.9, metallicFactor=0, doubleSided=True), info[..., :2].reshape(-1, 2))

    print("trees", flush=True)
    rng, blob = np.random.default_rng(7), trimesh.creation.icosphere(subdivisions=2)
    pole = trimesh.creation.cylinder(radius=1, height=1, sections=6)
    cv, cf, cc, tv, tf = [], [], [], [], []
    for i, (x, y, z, height, radius, r, g, b) in enumerate(survey.trees(half, builds)):
        cv.append(crown(rng, blob, x, y, z, height, radius))
        cf.append(blob.faces + i * len(blob.vertices))
        shade = np.clip(np.array([r, g, b]) * 1.1 * rng.normal(1, 0.06, (len(blob.vertices), 1)), 0, 1)
        cc.append(np.concatenate([shade * 255, np.full((len(shade), 1), 255)], 1).astype("u1"))
        tv.append(pole.vertices * [0.03 * height * 0.5 + 0.06, 0.03 * height * 0.5 + 0.06, height * 0.5] + [x, y, z + height * 0.25])
        tf.append(pole.faces + i * len(pole.vertices))
    add("context-crowns", np.concatenate(cv), np.concatenate(cf), PBRMaterial(name="context-leaves", roughnessFactor=0.85, metallicFactor=0), colours=np.concatenate(cc))
    add("context-trunks", np.concatenate(tv), np.concatenate(tf), PBRMaterial(name="context-bark", baseColorFactor=(0.16, 0.12, 0.09, 1.0), roughnessFactor=0.95, metallicFactor=0), np.zeros((sum(map(len, tv)), 2)))
    scene.export(out)
    print(out, len(builds), "building parts", len(cv), "trees")


main()
