# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The camera's way through the page in IFC axes and metres: the rest poses of src/world/journey.ts and what route.ts does
between them, so that neither a still nor what is left out of a model can drift from the page."""
import functools
import math
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
JOURNEY = os.path.join(HERE, "..", "..", "src", "world", "journey.ts")


@functools.lru_cache
def stops():
    """Stop id -> dict(focus=(x, y, z), azimuth, elevation, distance, fov, unit), distances in metres."""
    with open(JOURNEY, encoding="utf8") as f:
        text = f.read()
    number = r"(-?[\d.]+)"
    pattern = (r"id: '(\w+)'.*?unit: " + number + r", origin: \[" + ", ".join([number] * 3) + r"\], azimuth: " + number
               + r", elevation: " + number + r", distance: " + number + r", fov: " + number)
    found, at, unit_before = {}, [0.0, 0.0, 0.0], None
    for match in re.finditer(pattern, text):
        name, values = match.group(1), [float(v) for v in match.groups()[1:]]
        unit, origin = values[0], values[1:4]
        if unit_before is not None:
            at = [a + o * unit_before for a, o in zip(at, origin)]
        unit_before = unit
        found[name] = dict(focus=(at[0], -at[2], at[1]), azimuth=values[4], elevation=values[5], distance=values[6] * unit, fov=values[7], unit=unit)
    return found


def _braces(name, key):
    """The numbers in `key: { ... }` of a stop in journey.ts, or None."""
    with open(JOURNEY, encoding="utf8") as f:
        found = re.search(rf"id: '{name}'[^\n]*?{key}: \{{(.*?)\}}", f.read())
    return found and [float(v) for v in re.findall(r"-?[\d.]+", found.group(1))]


@functools.lru_cache
def _rests(tall):
    """restOf() of route.ts for every stop in order; distances in metres."""
    rests = []
    for name, pose in stops().items():
        rest, turned = dict(pose, name=name, right=0.0, up=0.0), _braces(name, "upright") if tall else None
        if turned:
            turn, scale, right, up = turned
            rest.update(distance=pose["distance"] / scale, azimuth=pose["azimuth"] - turn, right=right * pose["unit"] / pose["distance"], up=up * pose["unit"] / pose["distance"])
        rests.append(rest)
    return rests


def _tangent(before, after):
    return 2 * before * after / (before + after) if before * after > 0 else 0.0


def _hermite(f, y0, y1, m0, m1):
    return (2 * f**3 - 3 * f**2 + 1) * y0 + (f**3 - 2 * f**2 + f) * m0 + (3 * f**2 - 2 * f**3) * y1 + (f**3 - f**2) * m1


def _smooth(start, end, x):
    u = min(1.0, max(0.0, (x - start) / (end - start)))
    return u * u * (3 - 2 * u)


def _drift(k, rests):
    """drift() of route.ts: which way the focus slides at stop k."""
    origin = lambda n: [v - w for v, w in zip(rests[n]["focus"], rests[n - 1]["focus"])]
    span = lambda n: rests[n]["distance"] - rests[n + 1]["distance"]
    ahead = [v / span(k) for v in origin(k + 1)]
    behind, size = math.hypot(*origin(k)) / span(k - 1), math.hypot(*ahead)
    return [v * (behind / size if size > behind else 1.0) for v in ahead]


def at(p, tall=False):
    """The camera at journey position p, 1 <= p < 8, on a wide or an upright screen: poseInBase() of route.ts."""
    k, rests = int(p), _rests(tall)
    f = p - k
    here, there = rests[k], rests[k + 1]
    zoom = lambda n: math.log(rests[n]["distance"] / rests[n + 1]["distance"])
    d0, d1 = here["distance"], there["distance"]
    distance = d0 * math.exp(-_hermite(f, 0, zoom(k), _tangent(zoom(k - 1), zoom(k)), _tangent(zoom(k), zoom(k + 1))))
    w = min(1.0, max(0.0, (distance - d1) / (d0 - d1)))
    leave, arrive = _drift(k, rests), _drift(k + 1, rests)

    def spline(key):
        a, b, c, d = (rests[n][key] for n in range(k - 1, k + 3))
        return _hermite(f, b, c, _tangent(b - a, c - b), _tangent(c - b, d - c))

    closer, down = 0.0, 0.0
    if onward := _braces(here["name"], "onward"):
        share = _smooth(*onward[2:4], f) * (1 - _smooth(*onward[4:6], f))
        closer, down = onward[0] * share, onward[1] * share
    azimuth, elevation, seen = spline("azimuth"), spline("elevation"), distance * (1 - closer)
    az, el, right, up = math.radians(azimuth), math.radians(elevation), -spline("right") * seen, (down - spline("up")) * seen
    aside = (math.cos(az) * right - math.sin(az) * math.sin(el) * up, math.sin(az) * right + math.cos(az) * math.sin(el) * up, math.cos(el) * up)
    focus = []
    for axis in range(3):
        away = there["focus"][axis] - here["focus"][axis]
        slope = away / (d0 - d1)
        bend = (leave[axis] - slope) * (1 - w) * w * w + (slope - arrive[axis]) * w * (1 - w) ** 2
        focus.append(here["focus"][axis] + away * (1 - w) + (d0 - d1) * bend + aside[axis])
    return dict(t=f, tall=tall, focus=tuple(focus), azimuth=azimuth, elevation=elevation, distance=seen, fov=spline("fov"))


def upright(name):
    """The rest pose of a stop on an upright screen."""
    return at(list(stops()).index(name), tall=True)


def eye(pose):
    """Camera position of a pose."""
    az, el = math.radians(pose["azimuth"]), math.radians(pose["elevation"])
    d, (x, y, z) = pose["distance"], pose["focus"]
    return (x + math.sin(az) * math.cos(el) * d, y - math.cos(az) * math.cos(el) * d, z + math.sin(el) * d)


def way(start, end, count):
    """Poses from p = start to p = end for deciding what is ever seen: every second one on an upright screen, and in turn
    as on the page, a little closer and further off, so that small changes to the way ask for no new model."""
    out = []
    for i in range(count):
        pose = at(start + (end - start) * i / (count - 1), tall=i % 2 == 1)
        out.append(dict(pose, distance=pose["distance"] * (1.0, 0.94, 1.2)[i // 2 % 3]))
    return out
