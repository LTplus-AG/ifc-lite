/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An element that is meshed again because it was moved or turned takes along
 * everything the file places relative to it, not only doors and windows in its
 * openings (#14992).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import type { RemeshRequest, RemeshResult } from '@ifc-lite/geometry/remesh';
import { planElementTransform } from '@/lib/element-transform/plan';
import { useViewerStore } from '@/store';
import { WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { CHAIR, DOOR, HANDLE, NAMES, ON_WALL, SHELF, WALL, WINDOW, withHostedElements } from '@/test/hosted-on-wall-fixture';
import { expandAffectedSet } from './affected-set';
import { setRemeshClientFactory } from './remesh-service';

const state = () => useViewerStore.getState();
const seed = (rewrite: (step: string) => string = (step) => step) =>
  seedRectangleWall(WALL_UNITS[0].unit, 1, (step) => rewrite(withHostedElements(1)(step)));
const target = () => ({ dataStore: state().models.get(WALL_MODEL)!.ifcDataStore!, view: state().mutationViews.get(WALL_MODEL)! });
const missing = (ids: Iterable<number>, wanted: readonly number[]) => { const has = new Set(ids); return wanted.filter((id) => !has.has(id)).map((id) => NAMES.get(id)); };

afterEach(() => { setRemeshClientFactory(null); state().clearPendingMeshTranslations(); });

it('what stands on a moved or turned wall is meshed again with it, and nothing else (#14992)', async () => {
  await seed();
  const { dataStore, view } = target(), affected = expandAffectedSet(dataStore, view, [WALL], 'hostsChanged');
  assert.deepEqual(missing(affected, [WALL, ...ON_WALL]), []);
  assert.equal(affected.has(CHAIR), false);
});

it('the Move command writes a wall and what stands on it once when both are selected (#14992)', async () => {
  await seed();
  const plan = planElementTransform({ ...target(), selected: [WALL, WINDOW, SHELF, HANDLE], storeyOf: () => 40 });
  // The door fills an opening of the wall but stands on the storey, so the command writes it too.
  assert.deepEqual(plan.roots.map((root) => root.expressId).sort((a, b) => a - b), [WALL, DOOR]);
});

it('what stands on a moved slab is meshed again with it (#14992)', async () => {
  await seed((step) => step.replace('IFCWALL(', 'IFCSLAB(').replace('.STANDARD.)', '.FLOOR.)'));
  const asked: number[] = [];
  setRemeshClientFactory(async () => ({ alive: true, setConfig: () => {}, dispose: () => {},
    styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
    remesh: async (request: RemeshRequest): Promise<RemeshResult> => { asked.push(...request.targets); return { meshes: [], csgFailures: 0, ms: { prepass: 0, produce: 0 } }; } }));
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const moved = [...(state().pendingMeshTranslations?.keys() ?? [])].map((id) => id - state().models.get(WALL_MODEL)!.idOffset);
  assert.deepEqual(missing([...asked, ...moved], [WALL, ...ON_WALL]), []);
});
