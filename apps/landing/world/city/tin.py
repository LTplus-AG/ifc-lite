# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Few triangles that follow a height grid to within a set error everywhere, checked cell by cell."""
import numpy as np
from scipy.interpolate import LinearNDInterpolator
from scipy.spatial import Delaunay


def tin(grid, max_error, weight=1.0, rounds=14, start=32):
    """grid: heights, rows by columns; weight: where errors count more. Returns points as (column, row) and triangles as indices into them."""
    rows, cols = grid.shape
    along = lambda size: np.unique(np.linspace(0, size - 1, max(2, size // start + 1)).round().astype(int))
    r, c = (a.ravel() for a in np.meshgrid(along(rows), along(cols), indexing="ij"))
    chosen = np.zeros(grid.shape, bool)
    chosen[r, c] = True
    everywhere = np.stack(np.meshgrid(np.arange(cols), np.arange(rows)), -1).reshape(-1, 2)
    block = start // 2
    for turn in range(rounds):
        r, c = np.nonzero(chosen)
        points = np.stack([c, r], 1)
        mesh = Delaunay(points)
        flat = LinearNDInterpolator(mesh, grid[r, c].astype("f8"))(everywhere).reshape(grid.shape)
        error = np.abs(np.nan_to_num(flat - grid, nan=0.0)) * weight
        if turn == rounds - 1 or error.max() <= max_error:
            break
        # The worst cell of every block that is off; blocks shrink so later rounds place points finely.
        size = max(4, block)
        tall, wide = -(-rows // size) * size, -(-cols // size) * size
        padded = np.zeros((tall, wide), "f4")
        padded[:rows, :cols] = error
        cells = padded.reshape(tall // size, size, wide // size, size).swapaxes(1, 2).reshape(tall // size, wide // size, -1)
        worst = cells.argmax(-1)
        i, j = np.nonzero(cells.max(-1) > max_error)
        chosen[i * size + worst[i, j] // size, j * size + worst[i, j] % size] = True
        block = int(block * 0.86)
    print("tin", len(points), "points, off by", round(float(error.max()), 2), "at most,", round(float((error > max_error).mean() * 100), 3), "% over", flush=True)
    return points, mesh.simplices
