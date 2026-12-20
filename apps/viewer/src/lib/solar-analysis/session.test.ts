/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { clearStudy, current, display, fail, patch, prepare, studyParticipants } from './session.js';

test('#13856 unfiltered studies record every participating model name', () => {
  const { models } = fixtureModels(
    { ...fixtureModel('a'), name: 'Roof.ifc' },
    { ...fixtureModel('b'), name: 'Tower.ifc' },
  );
  assert.deepEqual(studyParticipants(models, []), { ids: ['a', 'b'], names: ['Roof.ifc', 'Tower.ifc'] });
  assert.deepEqual(studyParticipants(models, ['b']), { ids: ['b'], names: ['Tower.ifc'] });
});

for (const input of ['weather', 'snapshot', 'study']) test(`#13856 changing ${input} cancels pending preparation immediately`, async t => {
  t.after(clearStudy);
  const grid = { size: 3, step: 100, heights: Array(9).fill(0) };
  const location = { latitude: 47, longitude: 8 };
  patch({ snapshot: { ...location, acquired: '', hash: '', osm: '{"elements":[]}',
    terrain: { near: grid, far: grid, elevation: 0, attribution: '' },
    settings: { origin: [0,0,0], radius: 100, terrainRadius: 100, horizonRadius: 500, excluded: [], overrides: {} },
  } });
  const pending = prepare({ year: 2025, month: 6, minutes: 10, step: 1,
    site: { ...location, zone: 'Europe/Zurich', east: [1,0,0], north: [0,0,-1] },
  }, [], [], '', 'No receivers');
  assert.ok(current().busy);
  if (input === 'study') {
    patch({ error: 'A save failed.' }); // #14190: news about something else
    display({
      version: 1, name: 'Saved', created: '2026-01-01T00:00:00.000Z', fingerprint: 'saved',
      options: { year: 2025, month: 6, minutes: 10, step: 1,
        site: { ...location, zone: 'Europe/Zurich', east: [1,0,0], north: [0,0,-1] } },
      faces: [], models: [], spec: { width: 1, height: 1, watts: 430, count: 1, margin: 0, gap: 0 },
      placements: [], pinned: [], excluded: [], metric: 'hours', active: '', viewpoint: null,
    }, null);
    assert.equal(current().busy, false);
    await pending;
    assert.equal(current().study?.name, 'Saved');
    assert.equal(current().error, 'A save failed.');
    return;
  }
  if (input === 'snapshot') patch({ snapshot: { ...current().snapshot!, hash: 'new' } });
  else patch({ weather: { site: '47,8', hash: 'replacement', data: {
    ...location, station: 'Replacement', distanceKm: 0, offset: 1,
    dni: [], ghi: [], dhi: [], wind: [], temperature: [],
  } } });
  assert.equal(current().busy, false);
  await pending;
  assert.ok(current().error);
  assert.notEqual(current().error, 'No receivers');
});

test('#14190 a failure without a reason is still shown', t => {
  t.after(clearStudy);
  for (const reason of [new Error(''), '']) {
    patch({ error: '' });
    fail(reason);
    assert.notEqual(current().error, '');
  }
});
