# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Our plot: garden, quay and boats, all invented. The one list of places and colours for every level that shows them.

The building level builds them in full, the city level (`plot_shapes.py`, `photo.py`) the same things simpler. Metres in the
building's axes: x along the long side, y towards the hill, z up. No Blender in here.
"""
import math

LAKE, FACE = -1.45, -40.7  # the water, and the front of the wall
# x0, x1, y0, y1. The garden takes the place of the survey in here.
GARDEN = (-26.0, 53.0, -40.0, 21.0)
# Zones as (material, x0, x1, y0, y1, height). Later zones lie on top.
GROUND = [
    ("gravel", -26.2, 53.2, -40.2, 21.2, -0.012),
    ("grass", -26.2, 30.6, -16.6, 14.6, -0.006),
    ("grass", -22.0, 30.6, -34.0, -19.0, -0.006),
    ("grass", 33.6, 53.2, -34.0, 14.6, -0.006),
    ("gravel", -17, 19, -16.8, 9.5, 0.0),
    ("paving", -15.0, 16.0, -9.6, -6.9, 0.02),
    ("paving", 13.4, 16.0, -6.9, 9.0, 0.02),
]
BEDS = [(-12.0, -1.5, -13.6, -10.8), (2.2, 9.6, -13.9, -11.2), (16.9, 18.7, -8.5, 7.0), (12.2, 15.4, -16.4, -14.0)]
# Marigolds along the path, as on the aerial photograph.
FLOWERS = [(-48.0, -26.5, 12.2, 13.8), (-10.5, 11.5, 12.2, 13.8), (27.0, 28.6, -8.5, 4.5)]
HEDGES = [(-26.0, 20.6, 29.0, 20.6), (34.2, 20.6, 53.0, 20.6), (53.0, 20.2, 53.0, -20.0)]
HEDGE = 1.7  # metres high
# x, y, seed, height, stems. Nothing tall south of the house: the rooms look onto the lake.
TREES = [(-8.8, -12.0, 5, 7.8, 4), (17.9, 3.2, 14, 8.6, 3), (-18.8, -2.0, 9, 9.6, 3)]
# Size and middle of the quay's walls; the coping lies on them.
WALLS = (((79.8, 0.6, 2.4), (13.5, -40.4, -1.36)), ((0.6, 12.6, 2.4), (-26.4, -34.2, -1.36)), ((0.6, 12.6, 2.4), (53.4, -34.2, -1.36)))
# x and y of the middle, length, beam, heading in degrees, hull, stripe, canvas. Six metres, as on the photograph.
BOATS = [(5.6, -42.05, 6.2, 2.15, 181.5, (0.62, 0.61, 0.57), (0.045, 0.06, 0.12), (0.040, 0.060, 0.135)),
         (17.3, -42.0, 5.3, 1.9, 2.5, (0.50, 0.485, 0.43), (0.20, 0.035, 0.03), (0.30, 0.285, 0.25)),
         (27.4, -43.9, 6.6, 2.2, 64.0, (0.040, 0.055, 0.075), (0.42, 0.40, 0.36), (0.050, 0.095, 0.080))]
# Shrubs before the terrace walls along the lake road: x0, x1, y, height. The gap is the drive between the villas.
ROWS = [(-101, -47, 41.0, 2.4), (-15, 36, 40.2, 2.2), (47, 101, 41.0, 2.3), (-60, -27.5, 21.0, 1.9), (54.5, 70, 20.8, 2.0)]

# The court needs these places: x, y, reach.
CLEAR = [(0.0, 0.0, 19.0)]
# No surveyed tree may stand between the visitor and the house, at stop 2 or on the way to stop 3: azimuths as in
# journey.ts, and reach.
VIEW = (-75.0, 33.0, 110.0)


def in_view(x, y):
    return VIEW[0] < math.degrees(math.atan2(x, -y)) < VIEW[1] and math.hypot(x, y) < VIEW[2]


def in_the_way(x, y, height):
    """Whether a surveyed tree gives way to the new house and to the view of it."""
    return height > 3.4 and in_view(x, y) or any(math.hypot(x - a, y - b) < r for a, b, r in CLEAR)


def shrubs(rng, z, half):
    """Rows for `forest`: x, y, z, height, radius and a colour. Clipped by eye, not by machine. z: heights, rows north to south."""
    n, rows = z.shape[0], []
    for x0, x1, y0, tall in ROWS:
        x = x0
        while x < x1:
            height = tall * rng.uniform(0.75, 1.25)
            y = y0 + rng.uniform(-0.5, 0.5)
            row, column = (int((half - y) / (2 * half) * n), int((x + half) / (2 * half) * n))
            rows.append((x, y, float(z[min(n - 1, row), min(n - 1, column)]) - 0.22 * height, height * 1.22, height * 0.62, 0.1, 0.16, 0.05))
            x += height * rng.uniform(0.55, 0.85)
    return rows
