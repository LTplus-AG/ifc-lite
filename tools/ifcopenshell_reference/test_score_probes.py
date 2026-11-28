# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

"""Known answers for the spec probe ratchet (stdlib only)."""

import contextlib
import io
import json
from math import inf, nextafter
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import score_probes
from test_harness import unit_cube


class ScoreProbeKnownAnswers(unittest.TestCase):
    def test_closed_cube_area_volume_and_winding(self):
        vertices, faces = unit_cube()
        metrics = score_probes.mesh_metrics(vertices, faces, [])
        self.assertEqual(metrics["area"], 6)
        self.assertEqual(metrics["volume"], 1)
        self.assertEqual(metrics["orientation"], "outward")
        inward = [index for i in range(0, len(faces), 3)
                  for index in (faces[i], faces[i + 2], faces[i + 1])]
        self.assertEqual(score_probes.mesh_metrics(vertices, inward, [])["orientation"], "inward")
        mixed = faces[:]
        mixed[1], mixed[2] = mixed[2], mixed[1]
        for invalid in (faces[:-3], mixed):
            metrics = score_probes.mesh_metrics(vertices, invalid, [])
            self.assertIsNone(metrics["volume"])
            self.assertIsNone(metrics["orientation"])

    def test_inclusive_tolerance_edges_for_scalar_bbox_and_colour(self):
        # Binary-exact tolerance, with one representable value outside it.
        for actual, expected, accepted in (
            (1.125, 1, True), (0.875, 1, True),
            (nextafter(1.125, inf), 1, False), (nextafter(0.875, -inf), 1, False),
            (float("nan"), 1, False), (None, 1, False),
        ):
            with self.subTest(actual=actual):
                self.assertEqual(score_probes.matches("volume", {"value": expected, "abs_tol": 0.125},
                                                     actual), accepted)

        bounds = {"value": {"min": [-1, -1, 0], "max": [1, 1, 1]}, "abs_tol": 0.125}
        for upper, accepted in ((1.125, True), (nextafter(1.125, inf), False)):
            with self.subTest(upper=upper):
                self.assertEqual(score_probes.matches("bbox", bounds,
                    {"min": [-1, -1, 0], "max": [1, upper, 1]}), accepted)

        colours = {"value": [[1, 0, 0, 0.25]], "abs_tol": 0.125}
        for alpha, accepted in ((0.375, True), (nextafter(0.375, inf), False)):
            with self.subTest(alpha=alpha):
                self.assertEqual(score_probes.matches("colour", colours, [[1, 0, 0, alpha]]), accepted)
        self.assertTrue(score_probes.matches("colour", {"value": [[1, 0, 0]], "abs_tol": 0},
                                            [[1, 0, 0, 1]]))

    def test_indexed_colour_uses_assigned_faces(self):
        element = {
            "vertices": struct.pack("<12d", 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0),
            "faces": struct.pack("<6I", 0, 1, 2, 0, 2, 3),
            "color": [0, 0, 1, 1],
            "palette": [[0, 1, 0, 0.25], [0, 0, 1, 1], [1, 0, 0, 0.25]],
            "face_colors": struct.pack("<2Q", 2, 0),
        }
        expected = {"value": [[1, 0, 0, 0.25], [0, 1, 0, 0.25]], "abs_tol": 0}
        actual = score_probes.lite_metrics(element)["colour"]
        self.assertTrue(score_probes.matches("colour", expected, actual))
        element["face_colors"] = struct.pack("<2Q", 2, 2)
        actual = score_probes.lite_metrics(element)["colour"]
        self.assertFalse(score_probes.matches("colour", expected, actual))

    def test_reference_timeout_is_advisory(self):
        probes = {"p": {}}
        with patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired("worker", 30)):
            results = score_probes.read_reference(Path("probe.ifc"), probes)
        self.assertEqual(results["p"]["status"], "SKIP")

    def test_strict_xfail_exit_in_both_directions(self):
        # An empty tessellation must fail the presence check. Swap only the
        # manifest tag and geometry observation to test the CLI exit and score.
        guid = "0000000000000000000001"
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory / "probe.ifc").touch()
            manifest = directory / "expectations.json"
            report = directory / "report.json"
            for xfail, present, status, exit_code in (
                (False, True, "PASS", 0),
                (False, False, "FAIL", 1),
                (True, False, "XFAIL", 0),
                (True, True, "XPASS", 1),
            ):
                with self.subTest(status=status):
                    probe = {"name": "Unit body", "class": "Swept disk corners", "why": "A body has triangles",
                             "checks": {"present": {"value": True}}}
                    if xfail:
                        probe["xfail"] = "swept-disk-corners"
                    manifest.write_text(json.dumps({"probe.ifc": {"elements": {guid: probe}}}))
                    lite = ([0, 0, 0], {guid: {"present": present}})
                    with (patch.object(score_probes, "PROBES", directory),
                          patch.object(score_probes, "read_lite", return_value=lite),
                          contextlib.redirect_stdout(io.StringIO()) as stdout):
                        self.assertEqual(score_probes.main(["--json", str(report)]), exit_code)
                    result = json.loads(report.read_text())
                    self.assertEqual(result["probes"][0]["status"], status)
                    self.assertIn(f"score: {int(present)}/1", stdout.getvalue())

    def test_absence_requires_an_empty_tessellation(self):
        probe = {"checks": {"present": {"value": False}}}
        self.assertEqual(score_probes.probe_result(probe, {"present": False})["status"], "PASS")
        self.assertEqual(score_probes.probe_result(probe, {"present": True})["status"], "FAIL")
