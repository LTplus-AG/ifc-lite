# SPDX-License-Identifier: MPL-2.0
"""Score one reader report against the analytic volumes in solids.ifc."""
import json
from decimal import Decimal
import sys

BOX = 5.875 * 0.96875 * 3.875
EXPECTED = {19: BOX / 2, 34: BOX * 0.75, 42: BOX - 1.5 * 1.75 * 0.96875}
TOLERANCE = Decimal("0.0001")


def score(report):
    if not isinstance(report, dict) or not isinstance(report.get("walls"), list):
        raise ValueError("expected an object with a walls array")
    reader = report.get("reader")
    if not isinstance(reader, str) or not reader.strip():
        raise ValueError("reader must be a nonempty string")
    seen = set()
    failures = []
    for row in report["walls"]:
        if not isinstance(row, dict):
            raise ValueError("expected a wall object")
        key = row.get("step_id")
        if type(key) is not int or key not in EXPECTED or key in seen:
            raise ValueError(f"unknown or duplicate wall ID {key!r}")
        seen.add(key)
        volume = row.get("volume_m3")
        if type(volume) not in (int, Decimal) or not Decimal(volume).is_finite():
            raise ValueError(f"#{key} needs a finite numeric volume_m3")
        error = abs(Decimal(volume) - Decimal(EXPECTED[key]))
        if error > TOLERANCE:
            failures.append({"step_id": key, "expected_m3": EXPECTED[key],
                             "actual_m3": str(volume), "absolute_error_m3": str(error)})
    missing = sorted(EXPECTED.keys() - seen)
    if missing:
        raise ValueError(f"missing walls {missing}")
    return {"reader": reader, "pass": not failures, "tolerance_m3": float(TOLERANCE),
            "checked": len(seen), "failures": failures}


if __name__ == "__main__":
    try:
        if len(sys.argv) != 2:
            raise ValueError("usage: python3 score.py REPORT.json")
        with open(sys.argv[1], encoding="utf-8") as source:
            result = score(json.load(source, parse_float=Decimal))
    except (OSError, ValueError, ArithmeticError) as exc:
        print(json.dumps({"pass": False, "error": str(exc)}))
        sys.exit(2)
    print(json.dumps(result))
    sys.exit(0 if result["pass"] else 1)
