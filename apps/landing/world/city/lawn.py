# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Where the lawns of the plot lie, for the painted ground and for the grass that stands on it. Local metres."""
import numpy as np

# Those of plot.py, the first one round the gravel court: x0, y0, x1, y1.
LAWNS = ((-26.2, -16.6, -17.0, 14.6), (19.0, -16.6, 30.6, 14.6), (-17.0, 9.5, 19.0, 14.6), (-22.0, -34.0, 30.6, -19.0), (33.6, -34.0, 53.2, 14.6))


def inside(x, y):
    """Metres inside the edge of the nearest lawn, negative outside. The edge wanders by a hand's width, as mown edges do."""
    wander = 0.06 * np.sin(0.7 * x + 0.5 * y) + 0.04 * np.sin(1.9 * x - 1.7 * y + 1.0) + 0.015 * np.sin(5.3 * x + 6.1 * y + 2.0)
    best = np.full(np.broadcast(x, y).shape, -1e3, "f4")
    for ax, ay, bx, by in LAWNS:
        best = np.maximum(best, np.minimum(np.minimum(x - ax, bx - x), np.minimum(y - ay, by - y)))
    return best + wander
