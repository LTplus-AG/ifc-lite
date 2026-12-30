/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { facts as viewerFacts } from './facts.ts';

const house = 'AC20-FZK-Haus.ifc';
const tower = '01_Snowdon_Towers_Sample_Structural(1).ifc';
const run = {
  timestamp: '2026-06-20T23:59:00Z',
  environment: 'github-actions ubuntu-latest, viewer-benchmark-ci (headless Chrome, SwiftShader ANGLE), production build; per-metric median of 17 main push runs, 2026-06-19 to 2026-06-20',
  metrics: { totalWallClockMs: 2400, fileSizeMB: 4.56, entityCount: 12345 },
};

test('viewer figures use the two CI fixtures and their measured total, date and sample count', () => {
  const faster = { ...run, metrics: { ...run.metrics, totalWallClockMs: 1200 } };
  const facts = viewerFacts({ [tower]: faster, [house]: run, 'other.ifc': { ...run, environment: undefined } });
  assert.equal(facts['viewer.recorded'], '20 June 2026');
  assert.equal(facts['viewer.runs'], '17');
  assert.equal(facts['house.load'], '2.4');
  assert.equal(facts['tower.load'], '1.2');
  assert.equal(facts['tower.share'], '50.0%');
  assert.equal(facts['tower.entities'], '12,345');
  assert.equal(facts['tower.size'], '4.6');
});

test('refuse missing, mixed, unlabelled or invalid viewer data', () => {
  assert.throws(() => viewerFacts({ [house]: run }));
  for (const change of [
    { timestamp: '2026-06-21' }, { environment: undefined }, { environment: 'local' },
    { metrics: { ...run.metrics, totalWallClockMs: 0 } },
  ]) {
    assert.throws(() => viewerFacts({ [house]: run, [tower]: { ...run, ...change } }));
  }
  for (const change of [{ environment: 'local' }, { timestamp: 'invalid' }, { timestamp: '2026-02-30' }]) {
    const unknown = { ...run, ...change };
    assert.throws(() => viewerFacts({ [house]: unknown, [tower]: unknown }), /viewer CI/);
  }
});
