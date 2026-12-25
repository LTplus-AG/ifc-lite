# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Light at the corners of slatted wood. Corners lie in the dark gaps between the slats, so what is baked there is not
the colour one sees. The numbers are those of the same tables in the stills."""
import numpy as np

SUNNY = np.array([0.33, 0.20, 0.115])  # Slats that face the sky, in the sun.
OTHER = 1.6


def tables(points, triangles, light, places, reach=1.3, floor=0.35, top=1.0):
    """`points` Z up, `places` (x, y) of the tables. Returns the light with their wood mended."""
    near = np.zeros(len(points), bool)
    for x, y in places:
        near |= np.hypot(points[:, 0] - x, points[:, 1] - y) < reach
    wood = near & (points[:, 2] > floor) & (points[:, 2] < top) & (light[:, 0] > 1.25 * light[:, 2])
    a, b, c = (points[triangles[:, k]] for k in range(3))
    normal = np.cross(b - a, c - a)
    flat = np.zeros(len(points), bool)
    flat[triangles[np.abs(normal[:, 2]) > 0.9 * np.maximum(np.linalg.norm(normal, axis=1), 1e-12)]] = True
    mended = light.copy()
    mended[wood & ~flat] = np.minimum(light[wood & ~flat] * OTHER, SUNNY)
    mended[wood & flat] = SUNNY
    print(f"[tints] wood of {len(places)} tables: {(wood & flat).sum()} corners on top, {(wood & ~flat).sum()} others")
    return mended
