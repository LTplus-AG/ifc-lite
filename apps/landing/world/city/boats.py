# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Shapes of the small boats and jetties before the plot, for the page and for stills."""
import math

import numpy as np

LAKE = -1.45
# Boats lying too close together for `outlook_parts.moored` to part, read off the same photograph: x, y, length, width, blue cover.
CLOSE = ((65.7, -73.5, 6.4, 2.3, 0), (72.4, -72.7, 8.2, 2.7, 0), (75.7, -73.0, 8.4, 2.6, 0), (88.4, -73.8, 7.4, 2.4, 0), (91.5, -74.0, 7.8, 2.7, 1),
         (94.9, -74.3, 7.4, 2.6, 0), (104.2, -75.0, 6.4, 2.5, 1), (107.8, -74.5, 7.4, 2.3, 0), (61.6, -83.8, 8.0, 2.4, 0), (65.1, -83.0, 7.8, 2.6, 0),
         (78.2, -84.0, 8.0, 2.8, 0), (95.6, -111.8, 8.6, 2.7, 1), (98.6, -111.5, 7.8, 2.8, 0), (101.8, -111.0, 7.8, 2.6, 0), (104.6, -110.3, 8.4, 2.8, 0),
         (111.2, -110.8, 6.8, 2.6, 0), (113.8, -109.0, 8.4, 2.6, 1), (117.0, -109.0, 8.4, 2.6, 0))
JETTIES = (((109.3, -42.5), (109.3, -59.0)), ((104.0, -58.6), (125.6, -59.6)), ((125.0, -59.0), (123.2, -116.0)), ((60.5, -77.6), (124.4, -80.9)),
           ((61.0, -122.6), (123.6, -114.8)))


def boat(length, width, cover, stations=15):
    """Hull and deck cover of a small yacht as one smooth skin: vertices, faces, and the first face of the cover."""
    points, faces = [], []
    for i in range(stations):
        s = i / (stations - 1)  # stern to bow
        beam = width / 2 * (0.80 + 0.20 * math.sin(math.pi * min(1, s * 1.35))) * (1 - max(0, (s - 0.45) / 0.55) ** 2.3)
        sheer = 0.42 + 0.035 * length + 0.16 * (2 * s - 0.9) ** 2
        x = (s - 0.5) * length + 0.10 * length * max(0, s - 0.8)
        for across, up in ((-1.0, sheer), (-0.93, sheer * 0.45), (-0.68, -0.12), (0, -0.35), (0.68, -0.12), (0.93, sheer * 0.45), (1.0, sheer)):
            points.append((x - 0.05 * length * s * (sheer - up), across * beam, up))
        ridge = cover * math.sin(math.pi * min(1, max(0, (s - 0.02) / 0.80))) ** 0.45 if s < 0.82 else 0.05
        for across in (-0.97, -0.5, 0, 0.5, 0.97):
            points.append((x, across * beam, sheer + 0.02 + ridge * (1 - abs(across) ** 1.7)))
    for i in range(stations - 1):
        p, q = i * 12, (i + 1) * 12
        faces += [(p + k, q + k, q + k + 1, p + k + 1) for k in range(6)]
    first = len(faces)
    faces.insert(0, tuple(range(6, -1, -1)))
    for i in range(stations - 1):
        p, q = i * 12 + 7, (i + 1) * 12 + 7
        faces += [(p + k, p + k + 1, q + k + 1, q + k) for k in range(4)]
    faces.append((7, 8, 9, 10, 11))
    return points, faces, first + 1


def everything(boats):
    """All boats and jetties as triangles with a linear colour each, light enough for the page."""
    rng = np.random.default_rng(6)
    rows = [tuple(row) for row in boats] + [(x, y, length, width, math.pi / 2, 0.5, 0.5, 0.5 + 0.4 * blue) for x, y, length, width, blue in CLOSE]
    shapes, tones = [], []
    for x, y, length, width, heading, *seen in rows:
        points, faces, first = boat(float(length), float(np.clip(width, 0.28 * length, 0.36 * length)), rng.uniform(0.35, 0.75), 7)
        heading = heading + (math.pi if rng.random() < 0.5 else 0)
        c, s = math.cos(heading), math.sin(heading)
        p = np.array(points) @ np.array([[c, s, 0], [-s, c, 0], [0, 0, 1]]) + [x, y, LAKE]
        hull = np.array([(0.62, 0.62, 0.60), (0.52, 0.51, 0.47), (0.05, 0.07, 0.13)])[rng.choice(3, p=[0.6, 0.32, 0.08])]
        cover = np.array((0.055, 0.085, 0.20) if seen[2] > seen[0] * 1.25 else ((0.42, 0.40, 0.36), (0.06, 0.12, 0.10), (0.50, 0.49, 0.46))[rng.integers(3)])
        for n, face in enumerate(faces):
            for m in range(1, len(face) - 1):
                shapes.append(p[[face[0], face[m], face[m + 1]]])
                tones.append(cover if n >= first else hull)
    for (ax, ay), (bx, by) in JETTIES:
        long = math.hypot(bx - ax, by - ay)
        side = np.array([-(by - ay), bx - ax, 0]) / long * 0.95
        a, b, up = np.array([ax, ay, LAKE + 0.71]), np.array([bx, by, LAKE + 0.71]), np.array([0, 0, -0.3])
        for p, q, r, t in ((a - side, b - side, b + side, a + side), (a - side, b - side, b - side + up, a - side + up), (a + side, b + side, b + side + up, a + side + up)):
            shapes += [np.stack([p, q, r]), np.stack([p, r, t])]
            tones += [np.array((0.30, 0.29, 0.27))] * 2
    return np.array(shapes, "f4"), np.array(tones, "f4")
