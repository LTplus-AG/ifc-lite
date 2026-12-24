# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The moorings before the plot: small boats under their covers."""
import math

import bpy
import numpy as np
import stage
from boats import LAKE, boat


def moorings(boats):
    """The boats where the photograph has them, under their covers. No masts before the lake."""
    rng = np.random.default_rng(6)
    hulls = [stage.plain_material("hull", tone, 0.18) for tone in ((0.70, 0.70, 0.68), (0.62, 0.61, 0.57), (0.05, 0.07, 0.13), (0.72, 0.72, 0.71))]
    covers = [stage.plain_material("cover", tone, 0.75) for tone in ((0.055, 0.085, 0.20), (0.42, 0.40, 0.36), (0.06, 0.12, 0.10), (0.55, 0.54, 0.51))]
    for x, y, length, width, heading, *seen in boats:
        points, faces, first = boat(float(length), float(np.clip(width, 0.28 * length, 0.36 * length)), rng.uniform(0.35, 0.75))
        mesh = bpy.data.meshes.new("boat")
        mesh.from_pydata(points, [], faces)
        mesh.materials.append(hulls[rng.choice(4, p=[0.45, 0.25, 0.08, 0.22])])
        mesh.materials.append(covers[0 if seen[2] > seen[0] * 1.25 else rng.integers(1, 4)])
        mesh.polygons.foreach_set("use_smooth", np.ones(len(faces), bool))
        mesh.polygons.foreach_set("material_index", (np.arange(len(faces)) >= first).astype("i4"))
        obj = bpy.data.objects.new("boat", mesh)
        obj.location, obj.rotation_euler = (x, y, LAKE), (0, 0, heading + (math.pi if rng.random() < 0.5 else 0))
        bpy.context.collection.objects.link(obj)
