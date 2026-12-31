# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Exercise selection without accessing GitHub or a local Git checkout."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import unittest
import zipfile
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

spec = importlib.util.spec_from_file_location('viewer_ci', Path(__file__).with_name('refresh-viewer-ci.py'))
viewer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(viewer)


def run(number):
    return dict(id=number, run_number=number, run_attempt=1, head_sha='a' * 40,
                event='workflow_dispatch', head_branch='main', conclusion='success',
                head_repository={'full_name': viewer.REPO})


class Measurements(unittest.TestCase):
    def sample(self, **extra):
        key = 'model.ifc'
        stamp = '2026-12-30T08:19:17Z'
        metrics = dict(firstVisibleGeometryMs=100, totalWallClockMs=500, streamCompleteMs=450,
                       fileSizeMB=1, totalMeshes=10, entityCount=None, canvasHasContent=True,
                       metadataFailedMs=None)
        record = dict(file=key, timestamp=stamp, environment=viewer.ENV, sizeMB=1, metrics=metrics, **extra)
        data = io.BytesIO()
        with zipfile.ZipFile(data, 'w') as archive:
            archive.writestr('viewer-model.json', json.dumps(record))
        raw = data.getvalue()
        job = dict(steps=[dict(name=name, conclusion='success', started_at=stamp, completed_at=stamp)
                          for name in ('Verify benchmark fixtures', 'Run viewer benchmark')])
        return viewer.measurements(raw, 'sha256:' + hashlib.sha256(raw).hexdigest(), job,
                                   {key: dict(size=2**20, sha256='a' * 64)}, {key: dict(metrics=metrics)})

    def test_recovered_render_after_device_loss_is_excluded(self):
        self.assertIn('model.ifc', self.sample(gpuHealth={'contaminated': False}))
        with self.assertRaisesRegex(ValueError, 'GPU'):
            self.sample(gpuHealth={'contaminated': True, 'deviceLost': 1})

    def test_requires_explicit_clean_gpu_status(self):
        for extra in ({}, {'gpuHealth': None}, {'gpuHealth': {}},
                      {'gpuHealth': {'contaminated': 0}}, {'gpuHealth': {'contaminated': 'false'}}):
            with self.subTest(extra=extra), self.assertRaisesRegex(ValueError, 'GPU'):
                self.sample(**extra)


class Selection(unittest.TestCase):
    def select(self, second_page, bad_head=False):
        def api(path, binary=False):
            if path.startswith('workflows/'):
                page = int(parse_qs(urlsplit(path).query).get('page', ['1'])[0])
                if page == 2:
                    return {'workflow_runs': second_page}
                self.assertEqual(page, 1)
                return {'workflow_runs': [run(n) for n in range(3, 33)]}
            if path.endswith('/jobs'):
                number = int(path.split('/')[1])
                self.assertGreater(number, 1, 'fell back to an older run')
                return {'jobs': [dict(name='Viewer benchmark (advisory)',
                                      conclusion='skipped' if number > 2 else 'success',
                                      head_sha=('b' if bad_head else 'a') * 40)]}
            if path == 'runs/2/artifacts':
                return {'artifacts': [dict(id=7, name='benchmark-results', expired=False,
                                           workflow_run=dict(id=2, head_sha='a' * 40), digest='digest')]}
            self.assertEqual((path, binary), ('artifacts/7/zip', True))
            return b'archive'

        manifest = json.dumps({'files': [{'path': p} for p in viewer.MODELS]})
        with patch.object(viewer, 'api', api), patch.object(viewer, 'measurements', return_value={}), \
                patch.object(viewer.subprocess, 'check_output', return_value=manifest):
            return viewer.latest('.', 'HEAD')

    def test_skipped_first_page(self):
        self.assertEqual(self.select([run(2), run(1)])['run'], 2)

    def test_no_eligible_run(self):
        with self.assertRaisesRegex(ValueError, 'no successful'):
            self.select([])

    def test_invalid_candidate_stops_search(self):
        with self.assertRaisesRegex(ValueError, 'unverified job'):
            self.select([run(2), run(1)], bad_head=True)


if __name__ == '__main__':
    unittest.main()
