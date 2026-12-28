# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The sheets on the table, cut from the real model: python space_drawings.py TEX_DIR (needs numpy, pillow)

sheet-plan: storey OG2 cut 1.2 m above its floor, 1:50. sheet-section: the building cut along y = -3.2, 1:50.
sheet-detail: the beam-to-column connection from its bounds in terrace.json, 1:5. All A1 landscape.
"""
import json
import os
import struct
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont

out = sys.argv[1]
MODEL = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "public", "world", "model", "terrace.glb")
W, H = 2523, 1782  # A1 at 3 px per mm
MM = 3.0
INK, GREY, RED = (24, 24, 23), (120, 119, 114), (205, 30, 32)
FONT = next((p for p in ("/usr/share/fonts/truetype/liberation/LiberationSansNarrow-Regular.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
                         "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf") if os.path.exists(p)), None)


def font(mm):
    return ImageFont.truetype(FONT, round(mm * MM * 1.35)) if FONT else ImageFont.load_default()


def triangles(keep):
    """World-space triangles in IFC axes for the elements `keep(extras)` accepts."""
    raw = open(MODEL, "rb").read()
    size = struct.unpack("<I", raw[12:16])[0]
    doc, blob = json.loads(raw[20:20 + size]), raw[28 + size:]
    kinds = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}

    def read(index):
        a = doc["accessors"][index]
        view = doc["bufferViews"][a["bufferView"]]
        n = {"SCALAR": 1, "VEC3": 3}[a["type"]]
        start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
        kind = np.dtype(kinds[a["componentType"]])
        step = view.get("byteStride") or kind.itemsize * n
        rows = np.ndarray((a["count"], step), np.uint8, blob, start) if a["count"] * step + start <= len(blob) else None
        if rows is None:  # The last vertex of an interleaved view may stop short of a full stride.
            return np.stack([np.frombuffer(blob, kind, n, start + i * step) for i in range(a["count"])])
        return rows[:, :kind.itemsize * n].copy().view(kind).reshape(-1, n)

    for node in doc["nodes"]:
        info = node.get("extras", {})
        if "mesh" not in node or not keep(info):
            continue
        shift = np.array(node.get("translation", (0, 0, 0)))
        for prim in doc["meshes"][node["mesh"]]["primitives"]:
            p = read(prim["attributes"]["POSITION"]) + shift
            ifc = np.stack([p[:, 0], -p[:, 2], p[:, 1]], 1)
            index = read(prim["indices"])[:, 0] if "indices" in prim else np.arange(len(p))
            yield info, ifc[index].reshape(-1, 3, 3)


def cut(tris, axis, value):
    """Segments where triangles cross the plane axis = value."""
    d = tris[:, :, axis] - value
    segs = []
    for t, s in zip(tris[(d.min(1) < 0) & (d.max(1) > 0)], d[(d.min(1) < 0) & (d.max(1) > 0)]):
        pts = [t[i] + (t[(i + 1) % 3] - t[i]) * (s[i] / (s[i] - s[(i + 1) % 3])) for i in range(3) if s[i] * s[(i + 1) % 3] < 0]
        if len(pts) == 2:
            segs.append(pts)
    return segs


class Sheet:
    def __init__(self, title, number, scale):
        self.image = Image.new("RGB", (W, H), (250, 249, 245))
        self.d = ImageDraw.Draw(self.image)
        self.scale = 1000 / scale * MM  # px per metre
        m = round(10 * MM)
        self.d.rectangle((m, m, W - m, H - m), outline=INK, width=2)
        w, h = round(185 * MM), round(48 * MM)
        x, y = W - m - w, H - m - h
        self.d.rectangle((x, y, x + w, y + h), outline=INK, width=3)
        for k, (name, value) in enumerate((("Project", "Terrace"), ("Drawing", title), ("Scale", f"1:{scale}"), ("Sheet", number))):
            yy = y + k * h / 4
            self.d.line((x, yy, x + w, yy), fill=INK, width=1)
            self.d.text((x + 9, yy + 7), name, font=font(2.6), fill=GREY)
            self.d.text((x + 110, yy + 4), value, font=font(4.2), fill=INK)
        self.d.rectangle((x + w - 60, y + h - 60, x + w - 18, y + h - 18), fill=RED)

    def place(self, u, v):
        self.u, self.v = u, v

    def at(self, x, y):
        return self.u + x * self.scale, self.v - y * self.scale

    def segs(self, segs, a, b, width, fill=INK):
        for p, q in segs:
            self.d.line((*self.at(p[a], p[b]), *self.at(q[a], q[b])), fill=fill, width=width)

    def chain(self, stops, level, text=lambda v: f"{v:.2f}", upright=False):
        """A dimension chain through `stops`."""
        for s0, s1 in zip(stops, stops[1:]):
            a, b = (self.at(level, s0), self.at(level, s1)) if upright else (self.at(s0, level), self.at(s1, level))
            self.d.line((*a, *b), fill=INK, width=2)
            for x, y in (a, b):
                self.d.line((x - 8, y + 8, x + 8, y - 8), fill=INK, width=3)
            mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
            self.d.text((mid[0] + (10 if upright else -22), mid[1] - (12 if upright else 36)), text(abs(s1 - s0)), font=font(2.6), fill=INK)

    def save(self, name):
        self.image.save(os.path.join(out, name), quality=93)


def main():
    plan = Sheet("OG2, floor plan", "A-102", 50)
    plan.place(W / 2 - 40, H / 2 - 40)
    for info, tris in triangles(lambda e: e.get("storey") == "OG2" and e.get("discipline") != "services"):
        heavy = info["type"] in ("IfcWall", "IfcColumn")
        plan.segs(cut(tris, 2, 8.0), 0, 1, 6 if heavy else 2)
        if info["type"] == "IfcSlab":
            plan.segs(cut(tris, 2, 6.72), 0, 1, 2, GREY)
    for i in range(9):
        x = -13 + 3.25 * i
        px, top = plan.at(x, 8.6)
        plan.d.line((px, top, px, plan.at(x, -8.2)[1]), fill=GREY, width=1)
        plan.d.ellipse((px - 26, top - 52, px + 26, top), outline=INK, width=2)
        plan.d.text((px - 9, top - 45), str(i + 1), font=font(4), fill=INK)
    plan.chain([-13 + 3.25 * i for i in range(9)], -7.6)
    plan.chain([-13, 13], -8.6)
    plan.chain([-6.5, -5, 0, 5, 6.5], -14.2, upright=True)
    x, y = plan.at(9.75, -3.25)
    plan.d.ellipse((x - 66, y - 60, x + 70, y + 64), outline=RED, width=6)
    plan.save("sheet-plan.jpg")

    section = Sheet("Section A-A", "A-201", 50)
    section.place(W / 2 - 40, H * 0.80)
    for info, tris in triangles(lambda e: e.get("discipline") != "services" or "Duct" in e.get("name", "")):
        heavy = info["type"] in ("IfcSlab", "IfcWall", "IfcColumn", "IfcBeam")
        section.segs(cut(tris, 1, -3.2), 0, 2, 6 if heavy else 2)
    section.d.line((60, section.at(0, 0)[1], W - 60, section.at(0, 0)[1]), fill=INK, width=7)
    section.chain([0, 3.4, 6.8, 10.2, 13.6, 17], 14.2, upright=True)
    section.save("sheet-section.jpg")

    with open(os.path.join(os.path.dirname(MODEL), "terrace.json"), encoding="utf8") as f:
        node = [e for e in json.load(f)["elements"] if e["name"].startswith("OG2 Node ") and "north " not in e["name"].replace("stiffener", "")[:16] and e.get("bounds")]
    detail = Sheet("OG2 node 9.75 / -3.25", "S-301", 5)
    s = detail.scale
    for view, (a, b), (cx, cy) in (("West", (1, 2), (W * 0.27, H * 0.46)), ("South", (0, 2), (W * 0.66, H * 0.46))):
        base = (9.6, -3.25, 9.35)
        for e in node:
            lo, hi = e["bounds"]["min"], e["bounds"]["max"]
            if lo[2] > 10.3 or hi[2] < 8.9:
                continue
            x0, x1 = cx + (max(lo[a], base[a] - 0.45) - base[a]) * s, cx + (min(hi[a], base[a] + 0.45) - base[a]) * s
            y0, y1 = cy - (min(hi[b], base[b] + 0.36) - base[b]) * s, cy - (max(lo[b], base[b] - 0.36) - base[b]) * s
            if x1 > x0 and y1 > y0:
                detail.d.rectangle((x0, y0, x1, y1), outline=INK, width=2 if "Bolt" in e["name"] else 4)
        detail.d.text((cx - 60, cy + 0.40 * s), f"View {view}", font=font(4.5), fill=INK)
    detail.save("sheet-detail.jpg")
    print(f"node parts: {len(node)}")


main()
