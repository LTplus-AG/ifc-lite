# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Faces that lie in one plane, look the same way and overlap. A path tracer picks one; a depth buffer flickers between
them. `part_ways` keeps the smaller surface where it is and sets the larger one back by a few millimetres."""
import numpy as np

GAP = 0.0035  # Metres. Nearer than this two faces count as one plane; world/tools/planes.mjs checks 2 mm after packing, which rounds.
STEP = 0.005  # How far the larger one goes back. Files store positions to 2 mm, those for phones to 4 mm.
LEAST = 1e-4  # Square metres of overlap that matter.


def _clip(a, b):
    """Area two triangles share, corners as (3, 2) arrays."""
    ring = [tuple(p) for p in a]
    turn = np.sign((b[1][0] - b[0][0]) * (b[2][1] - b[0][1]) - (b[1][1] - b[0][1]) * (b[2][0] - b[0][0]))
    for k in range(3):
        (x0, y0), (x1, y1) = b[k], b[(k + 1) % 3]
        side = [turn * ((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0)) for x, y in ring]
        out = []
        for i, p in enumerate(ring):
            j = (i + 1) % len(ring)
            if side[i] >= 0:
                out.append(p)
            if side[i] * side[j] < 0:
                s = side[i] / (side[i] - side[j])
                out.append((p[0] + (ring[j][0] - p[0]) * s, p[1] + (ring[j][1] - p[1]) * s))
        ring = out
        if len(ring) < 3:
            return 0.0
    return 0.5 * abs(sum(p[0] * q[1] - q[0] * p[1] for p, q in zip(ring, ring[1:] + ring[:1])))


def pairs(triangles, fresh=None, gap=GAP, least=LEAST / 10):
    """Overlapping pairs in an (n, 3, 3) array: rows (i, j, area). With `fresh`, only in planes that hold one of these."""
    normal = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    size = np.linalg.norm(normal, axis=1)
    normal /= np.maximum(size, 1e-20)[:, None]
    axis = np.abs(normal).max(1) > 0.99999
    found = {}
    for shift in (0.0, 0.5):
        # Upright and level faces get exact keys; tilted ones are looked for in two shifted grids.
        key = np.where(axis[:, None], np.round(normal) * 1000, np.floor(normal * 80 + shift)).astype(np.int64)
        order = np.nonzero(size > 2 * least)[0] if shift == 0 else np.nonzero((size > 2 * least) & ~axis)[0]
        if not len(order):
            continue
        _, group = np.unique(key[order], axis=0, return_inverse=True)
        group = group.ravel()
        for g in np.split(order[np.argsort(group, kind="stable")], np.cumsum(np.bincount(group))[:-1]):
            _in_direction(triangles, g, normal[g].mean(0), gap, least, found, fresh)
    return [(i, j, a) for (i, j), a in found.items()]


def _in_direction(triangles, g, n, gap, least, found, fresh):
    if len(g) < 2 or (fresh is not None and not fresh[g].any()):
        return
    n = n / np.linalg.norm(n)
    u = np.cross(n, (0, 0, 1) if abs(n[2]) < 0.9 else (1, 0, 0))
    u /= np.linalg.norm(u)
    v = np.cross(n, u)
    depth = (triangles[g] @ n).mean(1)
    order = np.argsort(depth)
    g, depth = g[order], depth[order]
    for part in np.split(np.arange(len(g)), np.nonzero(np.diff(depth) > gap)[0] + 1):
        if len(part) < 2 or (fresh is not None and not fresh[g[part]].any()):
            continue
        flat = np.stack([triangles[g[part]] @ u, triangles[g[part]] @ v], -1)
        lo, hi = flat.min(1), flat.max(1)
        order = np.argsort(lo[:, 0])
        lo, hi, flat, ids, z = lo[order], hi[order], flat[order], g[part][order], depth[part][order]
        end = np.searchsorted(lo[:, 0], hi[:, 0] - 1e-4)
        for i in np.nonzero(end > np.arange(len(ids)) + 1)[0]:
            j = np.arange(i + 1, end[i])
            j = j[(np.minimum(hi[i, 0], hi[j, 0]) - np.maximum(lo[i, 0], lo[j, 0])) * np.clip(np.minimum(hi[i, 1], hi[j, 1]) - np.maximum(lo[i, 1], lo[j, 1]), 0, None) > least]
            for k in j[np.abs(z[j] - z[i]) <= gap]:
                area = _clip(flat[i], flat[k])
                if area > least:
                    found[tuple(sorted((int(ids[i]), int(ids[k]))))] = area


def _triangles(bm, only):
    loops = [t for t in bm.calc_loop_triangles() if only is None or t[0].face.index in only]
    return np.array([[l.vert.co[:] for l in t] for t in loops], "f8"), np.array([t[0].face.index for t in loops])


def _surface(face):
    """The flat piece of one solid a face belongs to."""
    left, out = [face], {face}
    while left:
        f = left.pop()
        for e in f.edges:
            for g in e.link_faces:
                if g not in out and g.normal.dot(face.normal) > 0.9999 and abs((g.verts[0].co - face.verts[0].co).dot(face.normal)) < 1e-4:
                    out.add(g)
                    left.append(g)
    return out


def _thickness(face, limit=0.05):
    """How deep the solid goes behind a face."""
    seen, left, deep = {face}, [face], 0.0
    while left and len(seen) < 200 and deep < limit:
        for e in left.pop().edges:
            for g in e.link_faces:
                if g not in seen:
                    seen.add(g)
                    left.append(g)
                    deep = max(deep, *(-(v.co - face.verts[0].co).dot(face.normal) for v in g.verts))
    return deep


def part_ways(bm, only=None, first=lambda face: False, name=lambda face: "", rounds=6, gap=GAP, step=STEP):
    """Sets one of every two surfaces in the same plane back. `only` limits this to faces by number, `first(face)` never
    moves; `gap` and `step` grow with the distance they are seen from. Returns the numbers of faces that lay twice on the
    same spot of one surface and can go."""
    twice, moved = set(), None
    bm.faces.index_update()
    bm.faces.ensure_lookup_table()
    for turn in range(rounds):
        bm.normal_update()
        triangles, owner = _triangles(bm, only)
        clash = {}
        for i, j, area in pairs(triangles, None if moved is None else np.isin(owner, moved), gap):
            a, b = sorted((int(owner[i]), int(owner[j])))
            if a != b and a not in twice and b not in twice:
                clash[(a, b)] = clash.get((a, b), 0.0) + area
        clash = {k: v for k, v in clash.items() if v > LEAST}
        surface = {}
        for f in sorted({f for pair in clash for f in pair}):
            if f not in surface:
                whole = frozenset(_surface(bm.faces[f]))
                for g in whole:
                    surface.setdefault(g.index, whole)
        rank = lambda s: (any(first(f) for f in s), -sum(f.calc_area() for f in s), min(f.index for f in s))
        back, kinds = set(), {}
        for (a, b), area in clash.items():
            sa, sb = surface[a], surface[b]
            if sa is sb:
                twice.add(min((a, b), key=lambda i: bm.faces[i].calc_area()))
                continue
            lose, win = (sa, sb) if rank(sa) < rank(sb) else (sb, sa)
            deep = _thickness(next(iter(lose)))
            if deep < 3 * step and not any(first(f) for f in win) and _thickness(next(iter(win))) > deep:
                lose, win = win, lose
            back.add(lose)
            label = f"{name(next(iter(lose)))} behind {name(next(iter(win)))}"
            kinds[label] = kinds.get(label, 0.0) + area
        print(f"[coplanar] round {turn + 1}: {len(clash)} pairs, {sum(clash.values()):.3f} m2, {len(back)} surfaces set back, {len(twice)} faces double", flush=True)
        for label, area in sorted(kinds.items(), key=lambda k: -k[1])[:40 if turn == 0 else 6]:
            print(f"[coplanar]   {area * 1e4:9.0f} cm2  {label}")
        if not back:
            return twice
        moved = [f.index for whole in back for v in {v for f in whole for v in f.verts} for f in v.link_faces]
        for whole in back:
            face = next(iter(whole))
            shift = face.normal * -step * (1 + turn / 2)  # Longer each round, or two could chase each other for ever.
            for v in {v for f in whole for v in f.verts}:
                v.co += shift
    print("[coplanar] some faces still share a plane; world/tools/planes.mjs will name those that matter")
    return twice
