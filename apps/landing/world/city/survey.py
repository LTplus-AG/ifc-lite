# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Reads the quarter out of the swisstopo models: relief, trees one by one, and buildings with facade coordinates."""
import math

import cv2
import numpy as np
from scipy import ndimage

import frame

VIEW_GAP = (-14.0, -45.0, 24.0, -16.0)  # trees left out so the rooms look onto the lake: x0, y0, x1, y1
EYE = (8.0, -2.5)  # where the visitor stands on the upper floor
VIEW = (110.0, 205.0)  # compass bearings from there in which nothing may stand before the water


SHOT = (218.0, 262.0)  # compass bearings from the plot in which the camera of the city stop comes in low over the lake


def clears_view(x, y, radius):
    """True for trees that leave the rooms their view of the lake, and the city stop its view of the plot."""
    gx0, gy0, gx1, gy1 = VIEW_GAP
    gap = (x > gx0) & (x < gx1) & (y > gy0) & (y < gy1)
    away = np.hypot(x - EYE[0], y - EYE[1])
    bearing = np.degrees(np.arctan2(x - EYE[0], y - EYE[1])) % 360
    margin = np.degrees(np.arctan2(radius, np.maximum(away, 1)))
    before = (bearing + margin > VIEW[0]) & (bearing - margin < VIEW[1]) & (away < 160)
    toward = np.degrees(np.arctan2(x, y)) % 360
    hides = (toward > SHOT[0]) & (toward < SHOT[1]) & (np.hypot(x, y) < 100) & (y < 4 + radius)
    return ~(gap | before | hides)


def rasterise(triangles, x0, y1, step, shape):
    """Mask of ground covered by triangles (n, 3, 3) on a local grid."""
    mask = np.zeros(shape, np.uint8)
    points = np.stack([(triangles[..., 0] - x0) / step, (y1 - triangles[..., 1]) / step], -1)
    for tri in np.round(points * 16).astype(np.int32):
        cv2.fillConvexPoly(mask, tri, 1, shift=4)
    return mask


def trees(half, builds, colour=True):
    """One row per tree: x, y, ground z, height, crown radius, r, g, b (linear). Taken from the 0.5 m surface model."""
    size = int(half * 4)
    ground = frame.local_raster("alti", -half, -half, half, half, size, size)
    surface = frame.local_raster("surf", -half, -half, half, half, size, size)
    roofs = np.concatenate([b["Roof"] for b in builds])
    covered = cv2.dilate(rasterise(roofs, -half, half, 0.5, (size, size)), np.ones((5, 5), np.uint8))
    height = np.where(covered > 0, 0, np.clip(surface - ground, 0, 45))
    height[ground < frame.LAKE + 0.05] = 0
    crown = ndimage.binary_opening(height > 2.2, np.ones((3, 3)))
    smooth = ndimage.gaussian_filter(np.where(crown, height, 0), 1.8)
    peak = (smooth == ndimage.maximum_filter(smooth, size=9)) & (smooth > 1.8)
    labels, count = ndimage.label(peak)
    seeds = np.array(ndimage.center_of_mass(peak, labels, range(1, count + 1)))
    markers = np.zeros((size, size), np.int32)
    for i, (r, c) in enumerate(seeds):
        markers[int(r), int(c)] = i + 1
    _, (ri, ci) = ndimage.distance_transform_edt(markers == 0, return_indices=True)
    owner = np.where(crown, markers[ri, ci], 0)
    index = np.arange(1, count + 1)
    area = ndimage.sum(crown, owner, index) * 0.25
    top = ndimage.maximum(height, owner, index)
    base = ndimage.median(ground, owner, index)
    centre = np.array(ndimage.center_of_mass(crown, owner, index))
    x, y = -half + (centre[:, 1] + 0.5) / 2, half - (centre[:, 0] + 0.5) / 2
    radius = np.sqrt(area / math.pi) * 1.08
    out = np.stack([x, y, base - frame.H0, top, radius], 1)
    keep = (area > 3) & (top > 2.5) & np.isfinite(out).all(1)
    keep &= clears_view(x, y, radius)
    keep &= ~((abs(x) < 15) & (abs(y) < 9))
    if colour:
        photo = frame.local_raster("dop", -half, -half, half, half, size, size, cv2.INTER_AREA)
        linear = (photo.astype("f4") / 255) ** 2.2
        value = linear.sum(-1)
        sunny = value >= ndimage.median(value, owner, index)[np.maximum(owner, 1) - 1]
        rgb = [ndimage.mean(linear[..., k], np.where(sunny, owner, 0), index) for k in range(3)]
        rgb_max, rgb_min = np.max(rgb, 0), np.min(rgb, 0)
        keep &= ((rgb_max - rgb_min) / np.maximum(rgb_max, 1e-3) > 0.3) & (rgb_max < 0.5)
        out = np.concatenate([out, np.nan_to_num(np.stack(rgb, 1), nan=0.05)], 1)
    return out[keep]


def facades(builds):
    """Groups wall triangles into flat facades. Per corner: metres along the facade, metres above its foot.

    Returns triangles (n, 3, 3) and corner data (n, 3, 6): u, v, facade length, facade height, building seed, facade id.
    """
    tris, data, wall = [], [], 0
    for seed, build in enumerate(builds):
        w = build["Wall"]
        if not len(w):
            continue
        normal = np.cross(w[:, 1] - w[:, 0], w[:, 2] - w[:, 0])
        size = np.linalg.norm(normal, axis=1)
        ok = size > 1e-4
        w, normal = w[ok], normal[ok] / size[ok, None]
        angle = np.arctan2(normal[:, 1], normal[:, 0])
        offset = (w.mean(1) * normal).sum(1)
        key = np.stack([np.round(angle / 0.06), np.round(offset / 0.35)], 1).astype(int)
        for k in np.unique(key, axis=0):
            pick = (key == k).all(1)
            t = w[pick]
            along = np.array([-normal[pick][0, 1], normal[pick][0, 0]])
            along /= max(np.hypot(*along), 1e-6)
            u = t[..., 0] * along[0] + t[..., 1] * along[1]
            u -= u.min()
            foot = t[..., 2].min()
            v = t[..., 2] - foot
            full = np.ones_like(u)
            tris.append(t)
            data.append(np.stack([u, v, full * u.max(), full * v.max(), full * seed, full * wall], -1))
            wall += 1
    return np.concatenate(tris), np.concatenate(data)


def buildings_near(half):
    """Buildings inside the square, without anything standing on the parcel itself."""
    return [b for b in frame.buildings(half * 1.42)
            if abs(b["centre"][0]) < half and abs(b["centre"][1]) < half
            and not (b["low"][0] < 13 and b["high"][0] > -13 and b["low"][1] < 7 and b["high"][1] > -7)]
