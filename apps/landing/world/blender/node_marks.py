# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""What the fitter wrote on the connection with a paint marker. The bolt stop shows the strokes near its bolt as well."""
import math

import node_steel as steel

WHITE = (0.74, 0.73, 0.68)
WEB = -3.25 - 0.0145 / 2


def marks(white, lift):
    """Everything, `lift` metres above the steel."""
    return on_plate(white, lift) + on_web(white, lift)


def on_plate(white, lift):
    """A tick, and the torque line beside every bolt but the hero, which carries the red seal of the bolt stop instead."""
    # Seen from the west, south (-y) is on the right.
    # Between the two lowest bolts: under the hero it would lie in the bolt stop's upright picture.
    tick = steel.bend([(-3.300, 9.222), (-3.309, 9.210), (-3.315, 9.205), (-3.327, 9.228), (-3.346, 9.255)])
    made = [steel.stroke("Tick", white, tick, 0.0052, lift=lift)]
    for i, (y, z) in enumerate([(y, z) for y in steel.BOLT_Y for z in steel.BOLT_Z]):
        if (y, z) == steel.HERO:
            continue
        a = (0.4, -0.7, 1.9, 0.9, 2.6, -0.3, 0.2, 1.2)[i]
        line = [(y + math.cos(a) * r, z + math.sin(a) * r) for r in (0.0195, 0.034)]
        made.append(steel.stroke(f"Torque{i}", white, line, 0.0036, lift=lift, seed=i))
    return made


def on_web(white, lift):
    """The piece mark: the assembly's own reference in the IFC file, by hand across the web."""
    glyphs = {"T": (0.74, [[(0, 1), (0.62, 0.97)], [(0.33, 0.98), (0.29, 0)]]),
              "F": (0.80, [[(0, 1), (0.02, 0)], [(0, 0.98), (0.52, 1.03)], [(0.01, 0.52), (0.42, 0.56)]]),
              "0": (0.62, [[(0.30, 1), (0.08, 0.78), (0, 0.45), (0.10, 0.08), (0.28, 0), (0.46, 0.20), (0.52, 0.58), (0.42, 0.90), (0.26, 1.01)]]),
              "1": (0.30, [[(0, 0.74), (0.20, 1), (0.19, 0)]])}
    at, high, made = 9.170, 0.056, []
    for i, letter in enumerate("TF01"):
        advance, lines = glyphs[letter]
        drawn = [[(at + (u + 0.05 * w) * high, 9.428 + (w + 0.05 * i) * high) for u, w in points] for points in lines]
        made.append(steel.stroke(f"Mark{i}", white, [steel.bend(line) if len(line) > 3 else line for line in drawn], 0.0056, lift=lift, seed=10 * i, web=WEB))
        at += advance * high
    return made
