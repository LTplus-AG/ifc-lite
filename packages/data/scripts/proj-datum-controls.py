# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

"""Offline PROJ reference points and candidate operations for #16114.
Run with pyproj 3.8.0 and its unmodified data directory. Redirect stdout to JSON.
"""

import json
import math
import sys


def si(value, unit):
    if isinstance(unit, dict):
        return value * unit["conversion_factor"]
    return value * {"metre": 1, "degree": math.pi / 180, "unity": 1}[unit]


def operation(steps):
    """Represent small rotations about the geocentre in Position Vector signs."""
    total = [0.0] * 7
    result = {"operations": []}
    for step in steps:
        method = step["method"]
        params = {key: si(*val) for key, val in step["par"].items()}
        identifier = step["id"]
        inverse = method.startswith("Inverse of")
        if identifier:
            prefix = "-" if identifier["authority"].startswith("INVERSE") else ""
            code = str(identifier["code"])
            result["operations"].append(prefix + code)
            # Tokyo 1892's longitude correction is absent from the projection.
            # Other longitude rotations already have a +pm in the source.
            if code in ("5133", "5134"):
                result["meridian"] = math.degrees(params["Longitude offset"])
        if "Longitude rotation" in method:
            continue
        if "Geographic2D offsets" in method:
            if any(params.values()):
                return None
            continue
        if not any(name in method for name in (
            "Position Vector", "Coordinate Frame", "Geocentric translations", "Badekas"
        )) or "dependent" in method:
            return None

        def xyz(kind):
            return [next((v for name, v in params.items()
                          if name.startswith(axis + "-axis " + kind)), 0.0)
                    for axis in "XYZ"]

        sign = -1 if "Coordinate Frame" in method or "CF" in method else 1
        translation = xyz("translation")
        rotations = [sign * value for value in xyz("rotation")]
        scale = params.get("Scale difference", 0.0)
        if "Badekas" in method:
            # Moving the origin from the pivot P adds P - (1 + scale) R P.
            pivot = [params[f"Ordinate {i} of evaluation point"] for i in (1, 2, 3)]
            x, y, z = pivot
            a, b, c = rotations
            rotated = [x-c*y+b*z, c*x+y-a*z, -b*x+a*y+z]
            translation = [t+p-(1+scale)*r for t, p, r in zip(translation, pivot, rotated)]
        values = translation + [r * (180*3600/math.pi) for r in rotations] + [scale * 1e6]
        # First-order composition. The independent point test measures the residual.
        total = [u-v if inverse else u+v for u, v in zip(total, values)]
    result["towgs84"] = [round(x, 10) for x in total]
    return result


def transformations(transform):
    for step in transform.operations:
        data = step.to_json_dict()
        if data["type"] == "Conversion":
            continue
        yield dict(method=data["method"]["name"], id=data.get("id"),
                   par={p["name"]: [p["value"], p.get("unit")]
                        for p in data.get("parameters", []) if "value" in p})


def collect():
    import pyproj
    from pyproj.aoi import AreaOfInterest
    from pyproj.crs import CoordinateOperation
    from pyproj.database import query_crs_info, get_database_metadata
    from pyproj.enums import PJType
    from pyproj.transformer import TransformerGroup
    pyproj.network.set_network_enabled(False)
    codes = sorted({int(i.code) for i in query_crs_info(
        auth_name="EPSG", pj_types=[PJType.PROJECTED_CRS], allow_deprecated=False)})
    systems, operations, ids = [], [], {}
    for code in codes:
        crs = pyproj.CRS.from_epsg(code)
        system = dict(code=code, name=crs.name, dirs=[axis.direction for axis in crs.axis_info],
                      unit=crs.axis_info[0].unit_conversion_factor)
        systems.append(system)
        area = crs.area_of_use
        east = area.east + (360 if area.east < area.west else 0)
        pm = crs.prime_meridian
        origin = math.degrees(pm.longitude * pm.unit_conversion_factor)
        degrees = math.degrees(crs.geodetic_crs.axis_info[0].unit_conversion_factor)
        try:
            project = pyproj.Transformer.from_crs(crs.geodetic_crs, crs, always_xy=True)
        except pyproj.exceptions.ProjError as error:
            print(code, error, file=sys.stderr)
            continue
        points = []
        # Preserve the evaluation order of the original samples. Controls for
        # local meridians and non-degree units were sampled separately.
        local = origin != 0 or abs(degrees - 1) > 1e-10

        def sample(low, high, side):
            if local:
                return low + (high-low) * {0: .5, -1: .2, 1: .8}[side]
            return (low+high)/2 + side * ((high-low)*.3)

        for i, j in ((0, 0), (-1, -1), (1, -1), (-1, 1), (1, 1)):
            lon = sample(area.west, east, i)
            lat = sample(area.south, area.north, j)
            if lon > 180:
                lon -= 360
            group = TransformerGroup(crs.geodetic_crs, 4326, always_xy=True,
                                     area_of_interest=AreaOfInterest(lon-.02, lat-.02, lon+.02, lat+.02))
            transform = group.transformers[0]
            source = ((lon-origin)/degrees, lat/degrees) if local else (lon, lat)
            x, y = project.transform(*source, errcheck=True)
            u, v = transform.transform(*source, errcheck=True)
            key = (transform.description, transform.definition)
            if key not in ids:
                ids[key] = len(operations)
                operations.append(operation(transformations(transform)))
            points.append(dict(x=x, y=y, lon=u, lat=v, op=ids[key], acc=transform.accuracy,
                               best=group.best_available, ball="allpark" in transform.description))
        system["points"] = points
    codes = {step.lstrip("-") for op in operations if op for step in op["operations"]}
    areas = {code: CoordinateOperation.from_authority("EPSG", code).area_of_use.bounds
             for code in sorted(codes, key=int)}
    return dict(systems=systems, operations=operations, areas=areas, proj=pyproj.proj_version_str,
                epsg=get_database_metadata("EPSG.VERSION"))


if __name__ == "__main__":
    json.dump(collect(), sys.stdout, allow_nan=False)
