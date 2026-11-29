# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

"""Score the IFC spec probes with the installed native ifclite_geom wheel."""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import json
from math import fsum, hypot, isfinite
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile

import canonical

PROBES = Path(__file__).with_name("spec_probes")
NUMERIC = {"volume", "area", "bbox", "colour"}


def numeric(value):
    return type(value) in (int, float) and isfinite(value)


def vector(value, size):
    return isinstance(value, list) and len(value) == size and all(map(numeric, value))


def valid_target(metric, value):
    if metric == "present":
        return type(value) is bool
    if metric == "orientation":
        return value == "outward"
    if metric == "bbox":
        return (isinstance(value, dict) and set(value) == {"min", "max"}
                and all(vector(point, 3) for point in value.values())
                and all(lo <= hi for lo, hi in zip(value["min"], value["max"])))
    if metric == "colour":
        return (isinstance(value, list) and bool(value)
                and any(all(vector(colour, size) for colour in value) for size in (3, 4))
                and all(0 <= channel <= 1 for colour in value for channel in colour)
                and len({tuple(colour) for colour in value}) == len(value))
    return metric in {"volume", "area"} and numeric(value) and value > 0


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def load_expectations(directory):
    fixtures = json.loads((directory / "expectations.json").read_text(), object_pairs_hook=unique_keys)
    if not fixtures or set(fixtures) != {path.name for path in directory.glob("*.ifc")}:
        raise ValueError("expectations must cover exactly the committed IFC files")
    for filename, fixture in fixtures.items():
        if set(fixture) - {"elements", "rtc_offset"} or not fixture.get("elements"):
            raise ValueError(f"{filename}: invalid fixture or empty elements")
        if "rtc_offset" in fixture and (
            not vector(fixture["rtc_offset"], 3) or not any(fixture["rtc_offset"])
        ):
            raise ValueError(f"{filename}: expected a nonzero RTC offset in world metres")
        for guid, probe in fixture["elements"].items():
            label = f"{filename}/{guid}"
            if not re.fullmatch(r"[0-3][0-9A-Za-z_$]{21}", guid):
                raise ValueError(f"{label}: not a compressed IFC GlobalId")
            if set(probe) - {"class", "why", "name", "checks", "xfail"}:
                raise ValueError(f"{label}: unknown probe fields")
            for field in ("class", "why", "name"):
                if not isinstance(probe.get(field), str) or not probe[field].strip():
                    raise ValueError(f"{label}: missing {field}")
            if "xfail" in probe and not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", probe["xfail"]):
                raise ValueError(f"{label}: xfail must name the known gap as a kebab-case tag")
            checks = probe.get("checks")
            if not checks or ("present" in checks and checks["present"] == {"value": False}
                              and len(checks) != 1):
                raise ValueError(f"{label}: expected checks, or a standalone absence check")
            for metric, check in checks.items():
                keys = {"value", "abs_tol"} if metric in NUMERIC else {"value"}
                if set(check) != keys or not valid_target(metric, check["value"]):
                    raise ValueError(f"{label}: invalid {metric} target or fields")
                if metric in NUMERIC and (not numeric(check["abs_tol"]) or check["abs_tol"] < 0):
                    raise ValueError(f"{label}: invalid {metric} abs_tol")
    return fixtures


def triangle_area(vertices, faces):
    def areas():
        for i in range(0, len(faces), 3):
            a, b, c = (vertices[index * 3:index * 3 + 3] for index in faces[i:i + 3])
            u = [q - p for p, q in zip(a, b)]
            v = [q - p for p, q in zip(a, c)]
            cross = [u[j] * v[k] - u[k] * v[j] for j, k in ((1, 2), (2, 0), (0, 1))]
            yield hypot(*cross) * 0.5
    return fsum(areas())


def mesh_metrics(vertices, faces, colours):
    if (len(vertices) % 3 or len(faces) % 3 or not all(map(isfinite, vertices))
            or any(index < 0 or index >= len(vertices) // 3 for index in faces)):
        raise ValueError("malformed mesh buffers")
    if not faces:
        return {"present": False}
    stats = canonical.element_record(0, "", vertices, faces)
    # canonical's volume is null unless the welded mesh is closed and coherently wound.
    signed = canonical.signed_volume(vertices, faces) if stats["volume"] is not None else None
    return {
        "present": True,
        "bbox": stats["bbox"],
        "area": triangle_area(vertices, faces),
        "volume": abs(signed) if signed is not None else None,
        "orientation": ("outward" if signed > 0 else "inward") if signed else None,
        "colour": [list(colour) for colour in sorted(set(map(tuple, colours)))],
    }


def unpack(blob, code):
    return [word for (word,) in struct.iter_unpack("<" + code, blob)]


def lite_metrics(element):
    if element is None:
        return {"present": False}
    vertices = unpack(element["vertices"], "d")
    faces = unpack(element["faces"], "I")
    colours = [element["color"]]
    if "palette" in element:
        ids = unpack(element["face_colors"], "Q")
        palette = element["palette"]
        if len(ids) != len(faces) // 3 or any(index >= len(palette) for index in ids):
            raise ValueError("invalid face colour indices")
        colours = [palette[index] for index in set(ids)]
    return mesh_metrics(vertices, faces, colours)


def within(actual, expected, tolerance):
    return numeric(actual) and abs(actual - expected) <= tolerance


def values_within(actual, expected, tolerance):
    return len(actual) == len(expected) and all(
        within(a, e, tolerance) for a, e in zip(actual, expected)
    )


def matches(metric, check, actual):
    expected = check["value"]
    if metric not in NUMERIC:
        return actual == expected
    if actual is None:
        return False
    tolerance = check["abs_tol"]
    if metric == "bbox":
        return all(values_within(actual[key], expected[key], tolerance) for key in ("min", "max"))
    if metric == "colour":
        channels = len(expected[0])
        samples = {tuple(colour[:channels]) for colour in actual}
        # Compare the colours actually assigned to faces. Palette order can vary.
        return len(samples) == len(expected) and all(
            sum(values_within(sample, colour, tolerance) for sample in samples) == 1
            for colour in expected
        )
    return within(actual, expected, tolerance)


def failed_checks(probe, actual):
    return [metric for metric, check in probe["checks"].items()
            if not matches(metric, check, actual.get(metric))]


def probe_result(probe, actual):
    failures = failed_checks(probe, actual)
    if "xfail" in probe:
        status = "XFAIL" if failures else "XPASS"
    else:
        status = "FAIL" if failures else "PASS"
    return {"status": status, "failed_checks": failures, "actual": actual}


def read_lite(path, fixture):
    import ifclite_geom

    source = path.read_bytes()
    entities = ifclite_geom.entity_data(source, type_properties=False, attributes=False)["entities"]
    ids = {}
    for step, entity in entities.items():
        guid = entity["global_id"]
        if guid not in fixture["elements"]:
            continue
        if guid in ids or entity["name"] != fixture["elements"][guid]["name"]:
            raise ValueError(f"{path.name}: duplicate GlobalId or mismatched Name for {guid}")
        ids[guid] = step
    if missing := fixture["elements"].keys() - ids.keys():
        raise ValueError(f"{path.name}: missing source GlobalId(s): {', '.join(sorted(missing))}")

    export = ifclite_geom.geometry_data_buffers(source, "medium")
    if export["units"] != "m" or export["up_axis"] != "Z":
        raise ValueError(f"{path.name}: expected the binding's Z-up metre buffers")
    rtc = export["rtc_offset"]
    if "rtc_offset" in fixture and not values_within(rtc, fixture["rtc_offset"], 1e-6):
        raise ValueError(f"{path.name}: expected RTC offset {fixture['rtc_offset']}, got {rtc}")
    return rtc, {guid: lite_metrics(export["elements"].get(step)) for guid, step in ids.items()}


def reference_results(path, probes):
    """Advisory comparison with the independently tessellated reference mesh."""
    try:
        import ifcopenshell
        import ifcopenshell.geom

        model = ifcopenshell.open(str(path))
        settings = ifcopenshell.geom.settings()
        settings.set("use-world-coords", True)
        settings.set("weld-vertices", True)
    except Exception as exc:
        return {guid: {"status": "SKIP", "reason": str(exc)} for guid in probes}

    results = {}
    for guid, probe in probes.items():
        try:
            shape = ifcopenshell.geom.create_shape(settings, model.by_guid(guid))
            geometry = shape.geometry
            materials = geometry.materials
            colours = []
            for index in set(geometry.material_ids):
                if index >= 0:
                    material = materials[index]
                    rgb = material.diffuse
                    transparency = material.transparency
                    colours.append((rgb.r(), rgb.g(), rgb.b(),
                                    1 - transparency if isfinite(transparency) else 1.0))
            actual = mesh_metrics(list(geometry.verts), list(geometry.faces), colours)
            failures = failed_checks(probe, actual)
            results[guid] = {"status": "FAIL" if failures else "PASS", "actual": actual,
                             "failed_checks": failures}
        except Exception as exc:
            results[guid] = {"status": "SKIP", "reason": str(exc)}
    return results


def write_reference_report(path, output):
    probes = json.load(sys.stdin)
    report = reference_results(Path(path), probes)
    Path(output).write_text(json.dumps(report, allow_nan=False))


def read_reference(path, probes):
    # A native reference-engine crash or timeout must leave the lite gate intact.
    try:
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "reference.json"
            subprocess.run(
                [sys.executable, "-c",
                 "import sys; from score_probes import write_reference_report; "
                 "write_reference_report(*sys.argv[1:])", str(path.resolve()), str(output)],
                cwd=Path(__file__).resolve().parent, input=json.dumps(probes), text=True,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30, check=True,
            )
            return json.loads(output.read_text())
    except (subprocess.SubprocessError, OSError, ValueError) as exc:
        return {guid: {"status": "SKIP", "reason": str(exc)} for guid in probes}


def score(directory, reference=False):
    rows = []
    for filename, fixture in load_expectations(directory).items():
        path = directory / filename
        rtc, actual = read_lite(path, fixture)
        probes = fixture["elements"]
        advisory = read_reference(path, probes) if reference else {}
        for guid, probe in probes.items():
            row = {"file": filename, "global_id": guid, "rtc_offset": rtc, **probe,
                   **probe_result(probe, actual[guid])}
            if reference:
                row["reference"] = advisory[guid]
            rows.append(row)
    return rows


def summarize(rows):
    counts = Counter(row["status"] for row in rows)
    passing = counts["PASS"] + counts["XPASS"]
    return passing, len(rows), int(bool(counts["FAIL"] or counts["XPASS"]))


def print_report(rows, reference=False):
    groups = defaultdict(Counter)
    reference_groups = defaultdict(Counter)
    for row in rows:
        group = row["class"]
        status = row["status"]
        groups[group][status] += 1
        if reference:
            reference_groups[group][row["reference"]["status"]] += 1
        if status != "PASS":
            detail = "; ".join(
                f"{key}={row['actual'].get(key)!r} (expected {row['checks'][key]['value']!r})"
                for key in row["failed_checks"]
            )
            if status == "XPASS":
                detail = f"remove xfail {row['xfail']} to promote"
            print(f"{status} {row['file']} / {row['name']}: {detail}")
    passing, total, _ = summarize(rows)
    print(f"\nscore: {passing}/{total}")
    print(f"{'Class':32} {'Pass':>4} {'Xfail':>5} {'Fail':>4} {'Xpass':>5}"
          + ("   Reference (pass/fail/skip)" if reference else ""))
    for group, counts in sorted(groups.items()):
        advisory = reference_groups[group]
        print(f"{group:32} {counts['PASS']:4} {counts['XFAIL']:5} {counts['FAIL']:4} {counts['XPASS']:5}"
              + (f"   {advisory['PASS']}/{advisory['FAIL']}/{advisory['SKIP']}" if reference else ""))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", type=Path, metavar="OUT", help="write the detailed score report")
    parser.add_argument("--reference", action="store_true", help="also compare with IfcOpenShell")
    args = parser.parse_args(argv)

    # Match the default native pass, even from a shell with the opt-in set.
    # Set this before importing the binding or entering its once-cached policy.
    os.environ.pop("IFC_LITE_LOCAL_FRAME", None)
    try:
        rows = score(PROBES, args.reference)
        print_report(rows, args.reference)
        passing, total, status = summarize(rows)
        if args.json:
            report = {"passing": passing, "total": total, "probes": rows}
            args.json.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")
    except (ImportError, OSError, RuntimeError, ValueError, TypeError, KeyError, struct.error) as exc:
        print(f"spec probes: {exc}", file=sys.stderr)
        return 2
    return status


if __name__ == "__main__":
    sys.exit(main())
