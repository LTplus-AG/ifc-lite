# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Which element of the IFC file a hand-modelled part stands for, so hovering it can show the file's own facts.

Imported elements carry their expressId. The steel connection and the floor are modelled here in more detail than the
file has, so their vertices look up the element whose bounds they lie in. Ids are read from terrace.json on every run.
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SHEET = os.path.join(HERE, "..", "..", "public", "world", "model", "terrace.json")
# My object's name -> what the names of its elements start with.
NAMES = {
    "Column": ("OG2 Node Column HEB",), "Beam": ("OG2 Node Beam HEB",), "EndPlate": ("OG2 Node End plate",),
    "Stiffeners": ("OG2 Node Column stiffener", "OG2 Node Beam stiffener"), "Welds": ("OG2 Node Weld",),
    "Bolts": ("OG2 Node Bolt",), "HeroBolt": ("OG2 Node Bolt",), "Floor": ("OG2.01",),
}
SLACK = 0.012
_cache = []


def _elements():
    if not _cache:
        with open(SHEET, encoding="utf8") as f:
            sheet = json.load(f)
        _cache.extend(sheet["elements"] + sheet["spaces"])
    return _cache


def _away(p, bounds):
    return max(max(lo - v, v - hi, 0.0) for v, lo, hi in zip(p, bounds["min"], bounds["max"]))


def _volume(bounds):
    size = [hi - lo for lo, hi in zip(bounds["min"], bounds["max"])]
    return size[0] * size[1] * size[2]


def ids_of(obj):
    """One expressId per vertex; 0 where the file has nothing."""
    own = int(obj.get("expressId", 0))
    starts = NAMES.get(obj.name.split("~")[0].split(".")[0])
    if own or not starts:
        return [own] * len(obj.data.vertices)
    found = [e for e in _elements() if e["name"].startswith(starts)]
    if not found:
        raise SystemExit(f"terrace.json has no element named {starts}")
    if len(found) == 1:  # The column's foot and cap plate and the beam's end in the wall reach past the file's bounds.
        return [found[0]["expressId"]] * len(obj.data.vertices)
    out = []
    for v in obj.data.vertices:
        best = min(found, key=lambda e: (round(_away(v.co, e["bounds"]), 4), _volume(e["bounds"])))
        out.append(best["expressId"] if _away(v.co, best["bounds"]) < SLACK else 0)
    return out
