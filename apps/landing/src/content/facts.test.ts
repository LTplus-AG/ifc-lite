/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { facts as viewerFacts } from './facts.ts';

const house = 'AC20-FZK-Haus.ifc';
const tower = '01_Snowdon_Towers_Sample_Structural(1).ifc';
const run = {
  run: 123, attempt: 2, commit: 'a'.repeat(40), artifact: 321, digest: 'sha256:' + 'a'.repeat(64),
  environment: { runtime: 'browser-wasm', cacheMode: 'default', buildMode: 'production', uploadMode: 'timed' },
  models: {
    [house]: {
      timestamp: '2026-06-20T23:59:00.000Z', sha256: 'b'.repeat(64),
      metrics: { firstVisibleGeometryMs: 351, totalWallClockMs: 2400, fileSizeMB: 4.56, entityCount: 12345, totalMeshes: 321 },
    },
    [tower]: {
      timestamp: '2026-06-21T00:00:02.000Z', sha256: 'c'.repeat(64),
      metrics: { firstVisibleGeometryMs: 231, totalWallClockMs: 1200, fileSizeMB: 7.89, entityCount: 65432, totalMeshes: 2345 },
    },
  },
};

test('one CI attempt preserves both models, including when the second loads faster', () => {
  const facts = viewerFacts(run);
  assert.equal(facts['viewer.commit'], 'aaaaaaaaaaaa');
  assert.equal(facts['viewer.recorded'], '2026-06-21 00:00 UTC');
  assert.equal(facts['viewer.source'], 'https://github.com/LTplus-AG/ifc-lite/actions/runs/123/attempts/2');
  assert.equal(facts['house.first'], '351');
  assert.equal(facts['tower.first'], '231');
  assert.equal(facts['house.load'], '2.400');
  assert.equal(facts['tower.load'], '1.200');
  assert.equal(facts['tower.share'], '50.0%');
  assert.equal(facts['house.entities'], '12,345');
  assert.equal(facts['tower.entities'], '65,432');
  assert.equal(facts['house.size'], '4.56');
  assert.equal(facts['tower.size'], '7.89');
  assert.equal(facts['house.meshes'], '321');
  assert.equal(facts['tower.meshes'], '2,345');
});

test('reject partial, mixed or invalid viewer data and never infer an absent count', () => {
  assert.throws(() => viewerFacts({ ...run, models: { [house]: run.models[house] } }));
  assert.throws(() => viewerFacts({ ...run, environment: { ...run.environment, buildMode: 'development' } }));
  const row = run.models[tower];
  const changeTower = (change: object) => viewerFacts({
    ...run, models: { ...run.models, [tower]: { ...row, ...change } },
  });
  assert.equal(changeTower({ metrics: { ...row.metrics, entityCount: null } })['tower.entities'], '');
  for (const change of [
    { timestamp: '2026-06-22T00:00:00.000Z' }, { timestamp: 'invalid' }, { sha256: run.models[house].sha256 },
    ...[{ totalWallClockMs: 0 }, { firstVisibleGeometryMs: 1300 }, { totalMeshes: 0 }, { fileSizeMB: NaN }]
      .map(values => ({ metrics: { ...row.metrics, ...values } })),
  ]) assert.throws(() => changeTower(change), /viewer CI/);
});

for (const field of ['commit', 'digest', 'sha256'] as const) {
  test(`reject an array that coerces to a valid ${field}`, () => {
    const model = run.models[house];
    const invalid = field === 'sha256'
      ? { ...run, models: { ...run.models, [house]: { ...model, sha256: [model.sha256] } } }
      : { ...run, [field]: [run[field]] };
    assert.throws(() => viewerFacts(invalid), /viewer CI/);
  });
}
