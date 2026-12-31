# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Select one complete main viewer run. Never modify the regression baseline."""
import argparse
from datetime import datetime, timedelta
import hashlib
import io
import json
import math
from pathlib import Path
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[2]
REPO = 'LTplus-AG/ifc-lite'
MODELS = ['ara3d/AC20-FZK-Haus.ifc', 'various/01_Snowdon_Towers_Sample_Structural(1).ifc']
ENV = dict(runtime='browser-wasm', cacheMode='default', buildMode='production', uploadMode='timed')


def api(path, binary=False):
    data = subprocess.check_output(['gh', 'api', f'repos/{REPO}/actions/{path}'], timeout=45)
    return data if binary else json.loads(data)


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def timestamp(value):
    require(value.endswith('Z'), 'expected UTC timestamp')
    return datetime.fromisoformat(value[:-1] + '+00:00')


def measurements(raw, digest, job, fixtures, baseline):
    require('sha256:' + hashlib.sha256(raw).hexdigest() == digest, 'artifact digest mismatch')
    steps = {s['name']: s for s in job['steps']}
    for name in ('Verify benchmark fixtures', 'Run viewer benchmark'):
        require(steps[name]['conclusion'] == 'success', name)
    step = steps['Run viewer benchmark']
    start = timestamp(step['started_at'])
    end = timestamp(step['completed_at']) + timedelta(seconds=1)  # Actions truncates seconds
    rows = {}
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        for entry in archive.infolist():
            name = Path(entry.filename).name
            require(not name.startswith('failure-'), 'failed attempt in artifact')
            if not (name.startswith('viewer-') and name.endswith('.json')):
                continue
            require(entry.file_size <= 2_000_000, 'oversized viewer record')
            record = json.loads(archive.read(entry))
            key = record['file']
            require(key in fixtures and key not in rows, 'unknown or duplicate fixture')
            require(start <= timestamp(record['timestamp']) < end, 'different run attempt')
            require(record['environment'] == ENV, 'changed viewer environment')
            health = record.get('gpuHealth')
            require(isinstance(health, dict) and health.get('contaminated') is False,
                    f'{key}: contaminated or unverified GPU sample')
            m = record['metrics']
            for k in ['firstVisibleGeometryMs', 'totalWallClockMs', 'streamCompleteMs', 'fileSizeMB']:
                require(type(m[k]) in (float, int) and math.isfinite(m[k]) and m[k] > 0, k)
            require(m['firstVisibleGeometryMs'] <= m['totalWallClockMs'], 'inverted timings')
            require(m['canvasHasContent'] is True and m['metadataFailedMs'] is None, 'incomplete render')
            require(m['fileSizeMB'] == record['sizeMB'] == round(fixtures[key]['size'] / 2**20, 2),
                    'fixture size mismatch')
            expected = baseline[key]['metrics']
            require(m['totalMeshes'] == expected['totalMeshes'] > 0, 'mesh coverage changed')
            if m['entityCount'] is not None:
                require(m['entityCount'] == expected['entityCount'], 'entity coverage changed')
            rows[key] = dict(timestamp=record['timestamp'], sha256=fixtures[key]['sha256'],
                             metrics={k: m[k] for k in ('fileSizeMB', 'totalMeshes', 'entityCount',
                                                        'firstVisibleGeometryMs', 'totalWallClockMs')})
    require(rows.keys() == fixtures.keys(), 'incomplete viewer pair')
    return {k: rows[k] for k in fixtures}


def successful_runs():
    # Stop requesting pages as soon as the caller selects a viewer attempt.
    page, size = 1, 30
    while True:
        data = api(f'workflows/benchmark.yml/runs?branch=main&status=success&per_page={size}&page={page}')
        runs = data['workflow_runs']
        yield from sorted(runs, key=lambda r: r['run_number'], reverse=True)
        if len(runs) < size:
            return
        page += 1


def latest(repo, ref):
    def git(*args):
        return subprocess.check_output(['git', '-C', str(repo), *args], text=True).strip()

    def fixtures(rev):
        files = json.loads(git('show', rev + ':tests/models/manifest.json'))['files']
        return {Path(p).name: next(f for f in files if f['path'] == p) for p in MODELS}

    head = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}')
    models = fixtures(head)
    baseline = json.loads(git('show', head + ':tests/benchmark/baseline.json'))
    # Prefer the newest run number, never the quickest timing or a retry of an older revision.
    for run in successful_runs():
        if (run['event'] not in ('push', 'schedule', 'workflow_dispatch') or
                run['head_branch'] != 'main' or run['conclusion'] != 'success' or
                run['head_repository']['full_name'].lower() != REPO.lower()):
            continue
        sha, rid, attempt = run['head_sha'], run['id'], run['run_attempt']
        jobs = api(f'runs/{rid}/attempts/{attempt}/jobs')['jobs']
        job = next((j for j in jobs if j['name'] == 'Viewer benchmark (advisory)'), None)
        if not job or job['conclusion'] == 'skipped':  # diagnostic dispatch
            continue
        require(job['conclusion'] == 'success' and job['head_sha'] == sha, 'unverified job')
        git('merge-base', '--is-ancestor', sha, head)
        require(fixtures(sha) == models, 'fixture manifest changed')
        artifacts = api(f'runs/{rid}/artifacts')['artifacts']
        artifact, = [a for a in artifacts if a['name'] == 'benchmark-results' and not a['expired']]
        require(artifact['workflow_run']['head_sha'] == sha and artifact['workflow_run']['id'] == rid,
                'wrong artifact')
        raw = api(f'artifacts/{artifact["id"]}/zip', binary=True)
        rows = measurements(raw, artifact['digest'], job, models, baseline)
        return dict(run=rid, attempt=attempt, commit=sha, artifact=artifact['id'],
                    digest=artifact['digest'], environment=ENV, models=rows)
    raise ValueError('no successful main viewer benchmark found')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, default=ROOT)
    parser.add_argument('--ref', default='origin/main')
    parser.add_argument('--output', type=Path, default=ROOT / 'apps/landing/viewer-ci.json')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    result = latest(args.repo, args.ref)
    print(f'https://github.com/{REPO}/actions/runs/{result["run"]}/attempts/{result["attempt"]}',
          result['commit'])
    if args.check:
        require(json.loads(args.output.read_text()) == result, 'review a fresh viewer snapshot before publication')
    else:
        args.output.write_text(json.dumps(result, indent=2) + '\n')
