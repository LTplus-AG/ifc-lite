# SPDX-License-Identifier: MPL-2.0
"""Check a directory of authoring-tool IFC exports against benchmark v1."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import subprocess
import sys
import tempfile

import ifcopenshell

HERE = Path(__file__).resolve().parent
V1 = HERE.parent / "v1"
ORIGINALS = V1 / "fixtures"


def read_cases(directory):
    result = subprocess.run(
        [sys.executable, "-B", V1 / "openshell_adapter.py", directory],
        capture_output=True, text=True,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or f"adapter exited {result.returncode}")
    return json.loads(result.stdout)


def score(document):
    with tempfile.TemporaryDirectory(dir=HERE) as scratch:
        path = Path(scratch) / "results.json"
        path.write_text(json.dumps(document), encoding="utf-8")
        result = subprocess.run(
            ["node", V1 / "benchmark.mjs", "score", path],
            capture_output=True, text=True,
        )
        if result.returncode not in (0, 1) or not result.stdout:
            raise RuntimeError(result.stderr.strip() or f"scorer exited {result.returncode}")
        return json.loads(result.stdout)


def diagnose_structure(path):
    # The adapter requires singleton relationships and aborts on a missing value.
    # Explain those failures without inventing substitute rows for the scorer.
    try:
        model = ifcopenshell.open(str(path))
        for kind in ("IfcWall", "IfcBeam"):
            for obj in model.by_type(kind):
                key = f"{path.name}/{obj.GlobalId}"
                links = obj.ContainedInStructure
                if len(links) != 1 or not links[0].RelatingStructure:
                    print(f"{key}: expected one valid IfcRelContainedInSpatialStructure, found {len(links)} links")
                sets = [r.RelatingPropertyDefinition for r in obj.IsDefinedBy
                        if r.is_a("IfcRelDefinesByProperties")
                        and getattr(r.RelatingPropertyDefinition, "Name", None) == "Bench"]
                if len(sets) != 1:
                    print(f"{key}: expected one occurrence property set Bench, found {len(sets)}")
                for pset in sets:
                    props = {p.Name: p for p in getattr(pset, "HasProperties", ())}
                    for field in ("Mark", "Factor"):
                        if getattr(props.get(field), "NominalValue", None) is None:
                            print(f"{key}: missing Bench.{field} or its NominalValue")
    except Exception as error:
        print(f"{path.name}: cannot inspect IFC: {error}")


def differences(original, exported):
    for case, rows in original["cases"].items():
        expected = {row["GlobalId"]: row for row in rows}
        actual = defaultdict(list)
        for row in exported["cases"][case]:
            actual[row["GlobalId"]].append(row)
        for guid, reference in expected.items():
            key = f"{case}.ifc/{guid}"
            hits = actual.get(guid, [])
            if not hits:
                print(f"{key}: missing {reference['type']} {reference['Name']!r} (check GlobalId preservation)")
            elif len(hits) > 1:
                print(f"{key}: duplicate GlobalId ({len(hits)} rows)")
            else:
                for field, value in reference.items():
                    found = hits[0][field]
                    if found != value:
                        print(f"{key}: {field} expected {value!r}, got {found!r}")
        for guid in actual.keys() - expected.keys():
            print(f"{case}.ifc/{guid}: unexpected rows {actual[guid]!r}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exports", type=Path)
    directory = parser.parse_args().exports
    if not directory.is_dir():
        parser.error(f"expected a directory: {directory}")
    names = {p.name for p in ORIGINALS.glob("*.ifc")}
    supplied = {p.name for p in directory.iterdir() if p.is_file() and p.suffix.lower() == ".ifc"}
    if names != supplied:
        for name in sorted(names - supplied):
            print(f"Missing export: {name}")
        for name in sorted(supplied - names):
            print(f"Unexpected IFC: {name}")
        return 1

    original = read_cases(ORIGINALS)
    if not score(original)["passed"]:
        raise RuntimeError("original fixtures failed v1 scoring")
    try:
        exported = read_cases(directory)
    except (RuntimeError, ValueError) as error:
        print(f"Cannot score exports: {str(error).splitlines()[-1]}", file=sys.stderr)
        for name in sorted(names):
            diagnose_structure(directory / name)
        return 1
    verdict = score(exported)
    print(f"{'PASS' if verdict['passed'] else 'FAIL'} {verdict['matched']}/{verdict['total']} rows")
    if not verdict["passed"]:
        differences(original, exported)
        for message in verdict["errors"]:
            print(f"v1: {message}")
        return 1
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError, ValueError) as error:
        sys.exit(f"Checker error: {error}")
