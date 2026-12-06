#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

"""Single-file benchmark driver for IfcOpenShell (pip venv).

Methodology: ifcopenshell.open (parse) + wall/slab by_type query +
ifcopenshell.geom.iterator with identical 5-type exclude list and host-accessible
vertex/face reads. Total volume (m^3) is accumulated outside the timed loop
using the exact same centroid-shifted divergence theorem as the JS/Rust drivers.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

import ifcopenshell
import ifcopenshell.geom
import numpy as np

EXCLUDE_TYPES = [
    "IfcOpeningElement",
    "IfcOpeningStandardCase",
    "IfcSpace",
    "IfcBuilding",
    "IfcBuildingStorey",
]


def product_volume_m3(verts: np.ndarray, faces: np.ndarray, matrix: np.ndarray) -> float:
    """Compute |signed_volume| in world m^3 from local verts (N,3), faces (M,3),
    and a 4x4 transform matrix (column-major or row-major 4x4)."""
    if verts.size == 0 or faces.size == 0:
        return 0.0
    # Transform local points into world coordinates (metres) using matrix.
    # IfcOpenShell matrix is 4x4 column-major (transposed row-major in numpy).
    m = matrix.reshape(4, 4, order="F")
    world = verts @ m[:3, :3].T + m[:3, 3]
    finite = np.all(np.isfinite(world), axis=1)
    if not np.any(finite):
        return 0.0
    valid = world[finite]
    lo = valid.min(axis=0)
    hi = valid.max(axis=0)
    ref = lo + (hi - lo) * 0.5
    shifted = world - ref
    tris = shifted[faces]
    cross = np.cross(tris[:, 1], tris[:, 2])
    dets = np.einsum("ij,ij->i", tris[:, 0], cross)
    dets = dets[np.isfinite(dets)]
    return float(abs(np.sum(dets) / 6.0))


def measure_once(path: str, threads: int, kernel: str, compute_volume: bool) -> dict:
    t0 = time.perf_counter()
    model = ifcopenshell.open(path)
    t_parse_ms = (time.perf_counter() - t0) * 1000.0

    tq0 = time.perf_counter()
    walls = len(model.by_type("IfcWall"))
    slabs = len(model.by_type("IfcSlab"))
    t_query_ms = (time.perf_counter() - tq0) * 1000.0

    settings = ifcopenshell.geom.settings()
    by_type: dict[str, int] = {}
    products = 0
    vertices = 0
    triangles = 0
    captured = [] if compute_volume else None

    tg0 = time.perf_counter()
    iterator = ifcopenshell.geom.iterator(
        settings,
        model,
        threads,
        geometry_library=kernel,
        exclude=EXCLUDE_TYPES,
    )
    if iterator.initialize():
        while True:
            shape = iterator.get()
            geom = shape.geometry
            verts = geom.verts
            faces = geom.faces
            n_tris = len(faces) // 3
            if n_tris > 0:
                products += 1
                vertices += len(verts) // 3
                triangles += n_tris
                ifc_type = model.by_id(shape.id).is_a()
                by_type[ifc_type] = by_type.get(ifc_type, 0) + 1
                if captured is not None:
                    captured.append((shape.id, verts, faces, shape.transformation.matrix))
            if not iterator.next():
                break
    t_geom_ms = (time.perf_counter() - tg0) * 1000.0

    volume_m3 = None
    if captured is not None:
        vol_sum = 0.0
        for _, verts, faces, mat in captured:
            v_arr = np.asarray(verts, dtype=np.float64).reshape(-1, 3)
            f_arr = np.asarray(faces, dtype=np.int64).reshape(-1, 3)
            m_arr = np.asarray(mat, dtype=np.float64).reshape(-1)
            vol_sum += product_volume_m3(v_arr, f_arr, m_arr)
        volume_m3 = round(vol_sum, 6)

    return {
        "tParseMs": t_parse_ms,
        "tQueryMs": t_query_ms,
        "tGeomMs": t_geom_ms,
        "tTotalMs": t_parse_ms + t_query_ms + t_geom_ms,
        "products": products,
        "productIds": sorted({entry[0] for entry in captured}) if captured is not None else None,
        "vertices": vertices,
        "triangles": triangles,
        "volumeM3": volume_m3,
        "walls": walls,
        "slabs": slabs,
        "byType": by_type,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("--threads", type=int, default=1)
    ap.add_argument("--kernel", default="hybrid-manifold-cgal-simple-opencascade")
    ap.add_argument("--iters", type=int, default=1)
    ap.add_argument("--warmup", type=int, default=0)
    ap.add_argument("--volume", action="store_true")
    ap.add_argument("--mode", default=None)
    args = ap.parse_args()

    size_bytes = os.path.getsize(args.file)
    file_name = Path(args.file).name
    engine = "ifcopenshell_1t" if args.threads == 1 else f"ifcopenshell_{args.threads}t"

    for _ in range(args.warmup):
        measure_once(args.file, args.threads, args.kernel, False)

    rows = []
    for it in range(args.iters):
        calc_vol = args.volume and it == args.iters - 1
        res = measure_once(args.file, args.threads, args.kernel, calc_vol)
        mode = args.mode or ("cold" if args.warmup == 0 and it == 0 else "warm")
        rows.append({
            "engine": engine,
            "version": f"{ifcopenshell.version} ({args.kernel})",
            "threads": args.threads,
            "file": file_name,
            "sizeBytes": size_bytes,
            "mode": mode,
            "iter": it,
            **res,
        })

    sys.stdout.write(json.dumps(rows) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
