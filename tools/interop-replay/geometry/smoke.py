# SPDX-License-Identifier: MPL-2.0
"""Exercise the offline scorer through its command-line interface."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent
report = json.loads((root / "measurements.json").read_text(encoding="utf-8"))


def check(path, expected):
    path.write_text(json.dumps(report), encoding="utf-8")
    run = subprocess.run([sys.executable, str(root / "score.py"), str(path)],
                         capture_output=True, text=True)
    result = json.loads(run.stdout)
    if run.returncode != expected or result["pass"] != (expected == 0):
        raise RuntimeError(run)
    return result


with tempfile.TemporaryDirectory(dir=root) as directory:
    path = Path(directory) / "report.json"
    check(path, 0)
    report["walls"][0]["volume_m3"] += 0.0001
    check(path, 0)
    report["walls"][2]["volume_m3"] = 22.05419921875  # Window left uncut
    if [f["step_id"] for f in check(path, 1)["failures"]] != [42]:
        raise RuntimeError("expected only the uncut window to fail")
    report["walls"].pop()
    check(path, 2)
    report["walls"].append(report["walls"][0])
    check(path, 2)
print("PASS: sample, tolerance boundary, uncut window, missing and duplicate walls")
