# SPDX-License-Identifier: MPL-2.0
import subprocess
import sys
import tempfile
import unittest

import ifcopenshell

from pathlib import Path
from check import HERE, ORIGINALS


class RoundTrip(unittest.TestCase):
    def test_reserialize_and_losses(self):
        with tempfile.TemporaryDirectory(dir=HERE) as scratch:
            directory = Path(scratch)

            def run(expected):
                result = subprocess.run([sys.executable, "-B", HERE / "check.py", directory],
                                        text=True, capture_output=True)
                output = result.stdout + result.stderr
                self.assertEqual(result.returncode, expected, output)
                return output

            for path in ORIGINALS.glob("*.ifc"):
                ifcopenshell.open(str(path)).write(str(directory / path.name))
            self.assertIn("PASS 9/9", run(0))

            path = directory / "reassigned.ifc"
            model = ifcopenshell.open(str(path))
            beam, = model.by_type("IfcBeam")
            pset = beam.IsDefinedBy[0].RelatingPropertyDefinition
            mark, = (p for p in pset.HasProperties if p.Name == "Mark")
            mark.NominalValue = model.createIfcLabel("7")
            model.write(str(path))
            output = run(1)
            self.assertIn("FAIL 8/9", output)
            self.assertIn(f"reassigned.ifc/{beam.GlobalId}: Mark expected '007', got '7'", output)

            mark.NominalValue = None
            model.write(str(path))
            self.assertIn(f"reassigned.ifc/{beam.GlobalId}: missing Bench.Mark", run(1))

            path.rename(directory / "renamed.ifc")
            output = run(1)
            self.assertIn("Missing export: reassigned.ifc", output)
            self.assertIn("Unexpected IFC: renamed.ifc", output)


if __name__ == "__main__":
    unittest.main()
