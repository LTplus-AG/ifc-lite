# SPDX-License-Identifier: MPL-2.0
"""Read saved IFCX without loading either evaluator. Intersect the actual triangles."""
from pathlib import Path
from collections import Counter
from math import isfinite, isclose
import sys
import json


def section(mesh):
    # Transverse ray through the duct away from cap planes and triangle diagonals.
    x, z = .613, .047
    points = mesh['points']
    faces = mesh['faceVertexIndices']
    assert len(faces) % 3 == 0 and all(0 <= i < len(points) for i in faces)
    assert all(len(p) == 3 and all(map(isfinite, p)) for p in points)
    edges = Counter()
    hits = []
    for start in range(0, len(faces), 3):
        i, j, k = faces[start:start+3]
        edges.update([(i, j), (j, k), (k, i)])
        (a, b, c), (d, e, f), (g, h, l) = (points[t] for t in (i, j, k))
        det = (d-a)*(l-c)-(g-a)*(f-c)
        if det == 0:
            continue
        u = ((x-a)*(l-c)-(g-a)*(z-c))/det
        v = ((d-a)*(z-c)-(x-a)*(f-c))/det
        if u >= 0 and v >= 0 and u+v <= 1:
            hits.append((b+u*(e-b)+v*(h-b), det > 0))
    assert all(n == 1 and edges[j, i] == 1 for (i, j), n in edges.items())
    return sorted(hits)


def check(path, counts):
    nodes = {n['path']: n for n in json.loads(path.read_bytes())['data']}
    project = next(n for n in nodes.values() if 'A' in n.get('children', {}))
    for index, count in enumerate(counts):
        side = 'AB'[index]
        occurrence = nodes[project['children'][side]]
        assert occurrence['attributes']['usd::xformop']['transform'][3][1] == index*1.4
        body = nodes[occurrence['children']['Body']]
        hits = section(body['attributes']['usd::usdgeom::mesh'])
        bounds = [-.4012, -.4]
        for i in range(count):
            center = -.4 + (i+.5)*.8/count
            bounds.extend([center-.04, center+.04])
        bounds.extend([.4, .4012])
        assert len(hits) == len(bounds)
        for j, (y, positive) in enumerate(hits):
            assert isclose(y, bounds[j], rel_tol=0, abs_tol=1e-9), (side, j, y)
            assert positive == (j % 2 == 0)
        print(path.name, side, count, 'splitters, closed edges, outward section crossings')


if __name__ == '__main__':
    folder = Path(sys.argv[1])
    check(folder/'silencers.ifcx', [4, 4])
    check(folder/'five-four.ifcx', [5, 4])
    try:
        check(folder/'silencers.ifcx', [5, 4])
    except AssertionError:
        print('stale four-band substitution rejected')
    else:
        raise AssertionError('Failed to detect a stale bake')
