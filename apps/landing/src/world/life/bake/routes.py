# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""routes.py SITE_WORK_DIR: the railways and motorways the lights at the site stop run on, for site-routes.json.

Lines come from the swisstopo base vector tiles (GEO_DATA/vt/10_X_Y.pbf), heights from SITE_WORK_DIR/mid-h.npy, see
world/site. A route is the shortest way over the network between two places. Metres in the building's axes, x east and
y north, height above the parcel, and 1 where the way runs through a tunnel.
"""
import heapq
import json
import os
import sys

import cv2
import numpy as np
from shapely.geometry import LineString, shape

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "..", "..", "world", "site"))
import lights  # noqa: E402
import frame  # noqa: E402  (world/city, put on the path by lights)

OUT = os.path.join(HERE, "..", "..", "..", "..", "public", "world", "life", "site-routes.json")
MID = 24000.0
RAIL, ROAD = ("rail",), ("motorway",)
# From, to (LV95), class of way. Stations and junctions.
ROUTES = {
    "kuessnacht": ((2666230, 1211200), (2677226, 1216550), RAIL),
    "rotkreuz": ((2666230, 1211200), (2675450, 1221700), RAIL),
    "sursee": ((2666230, 1211200), (2650972, 1225700), RAIL),
    "hergiswil": ((2666230, 1211200), (2666350, 1204250), RAIL),
    "a14": ((2665132, 1213567), (2675565, 1222676), ROAD),
    "a2": ((2665132, 1213567), (2650950, 1225780), ROAD),
}


def network(wanted):
    """Every point of every line is a node; ends that lie within a few metres of each other are one."""
    nodes, edges, found = {}, {}, []

    def node(p):
        cell = (int(p[0] // 25), int(p[1] // 25))
        for i in range(-1, 2):
            for j in range(-1, 2):
                for k in nodes.get((cell[0] + i, cell[1] + j), ()):
                    if np.hypot(*(found[k] - p)) < 25:
                        return k
        found.append(np.array(p))
        nodes.setdefault(cell, []).append(len(found) - 1)
        return len(found) - 1

    for data, local in lights.tiles("10"):
        layer = data.get("transportation")
        for item in layer["features"] if layer else ():
            kind = item["properties"]
            if kind.get("class") not in wanted:
                continue
            geometry = shape(item["geometry"])
            for part in getattr(geometry, "geoms", [geometry]):
                if part.geom_type != "LineString":
                    continue
                line = local(part.coords, layer["extent"])
                if np.abs(line).min(0).max() > MID:
                    continue
                # Junctions often lie between two points of the through line, so it gets points every 100 m.
                keys = [node(p) for p in LineString(line).segmentize(100).coords]
                for a, b in zip(keys, keys[1:]):
                    # Sidings and yards only where the main line has a gap.
                    long = float(np.hypot(*(found[a] - found[b]))) * (4 if kind.get("service") else 1)
                    for u, v in ((a, b), (b, a)):
                        edges.setdefault(u, {})[v] = (long, kind.get("brunnel") == "tunnel")
    # Where a line stops short of the next one, at a junction drawn as two, a step leads across.
    points = np.array(found)
    for a in [k for k, others in edges.items() if len(others) == 1]:
        gaps = np.hypot(*(points - points[a]).T)
        for b in np.nonzero((gaps > 0) & (gaps < 200))[0]:
            for u, v in ((a, int(b)), (int(b), a)):
                edges.setdefault(u, {}).setdefault(v, (float(gaps[b]) * 5, False))
    return points, edges


def way(found, edges, start, goal):
    ends = [np.array(frame.to_local(*p)) for p in (start, goal)]
    a, b = (int(np.argmin(np.hypot(*(found - e).T))) for e in ends)
    best, before, queue = {a: 0.0}, {}, [(0.0, a)]
    while queue:
        so_far, at = heapq.heappop(queue)
        if at == b:
            break
        if so_far > best[at]:
            continue
        for other, (long, _) in edges[at].items():
            if so_far + long < best.get(other, 1e18):
                best[other], before[other] = so_far + long, at
                heapq.heappush(queue, (so_far + long, other))
    if b not in best:
        reached = found[list(best)]
        raise SystemExit(f"no way from {start}; closest to {goal}: {np.hypot(*(reached - ends[1]).T).min():.0f} m")
    path = [b]
    while path[-1] != a:
        path.append(before[path[-1]])
    path.reverse()
    dark = [edges[u][v][1] for u, v in zip(path, path[1:])]
    return found[path], np.array([*dark, dark[-1]]), [np.hypot(*(found[k] - e)) for k, e in ((a, ends[0]), (b, ends[1]))]


def main():
    ground = np.load(os.path.join(sys.argv[1], "mid-h.npy"))
    scale = ground.shape[0] / (2 * MID)
    nets = {wanted: network(wanted) for wanted in (RAIL, ROAD)}
    result = {}
    for name, (start, goal, wanted) in ROUTES.items():
        line, dark, miss = way(*nets[wanted], start, goal)
        keep = {tuple(p) for p in LineString(line).simplify(7).coords}
        # A tunnel is one straight piece: nobody sees what happens inside.
        chosen = [i for i, p in enumerate(line) if i in (0, len(line) - 1) or dark[i] != dark[i - 1] or (tuple(p) in keep and not dark[i])]
        line, dark = line[chosen], dark[chosen]
        u, v = ((line[:, 0] + MID) * scale - 0.5).astype("f4"), ((MID - line[:, 1]) * scale - 0.5).astype("f4")
        up = cv2.remap(ground.astype("f4"), u, v, cv2.INTER_LINEAR).ravel()
        result[name] = [[round(float(x)), round(float(y)), round(float(z)), int(d)] for (x, y), z, d in zip(line, up, dark)]
        long = np.hypot(*np.diff(line, axis=0).T).sum() / 1000
        print(f"{name:12} {len(line):4} points {long:5.1f} km, tunnel {dark.mean():.0%}, ends off by {miss[0]:.0f} and {miss[1]:.0f} m, height {up.min():.0f}..{up.max():.0f}")
    with open(OUT, "w", encoding="utf8") as file:
        json.dump(result, file, separators=(",", ":"))
    print(os.path.getsize(OUT), "bytes")


main()
