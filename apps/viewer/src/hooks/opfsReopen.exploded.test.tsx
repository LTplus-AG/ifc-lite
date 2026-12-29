/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: Exploded on a model opened again from the browser's stored copy. Its ordinary shapes are not in memory, so only
 * the repeated ones used to go up with their storey. The reopen, the scene and the hooks that lift the storeys are the real ones.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act, useRef } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { dismiss, getToasts } from '@/components/ui/toast-store.js';
import { usePlacementMutationDrain } from '@/components/viewer/usePlacementMutationDrain.js';
import { keepsFlatMeshesStored } from '@/lib/geometry-backing/stored-flat-meshes.js';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake.js';
import { emptyPlacementState } from '@/lib/model-placement/state.js';
import { getGlobalRenderer } from '@/lib/renderer-ref.js';
import { useViewerStore } from '@/store/index.js';
import { discardInstancedShards } from '@/store/instancedShardQueue.js';
import type { LevelDisplayMode } from '@/store/slices/levelDisplaySlice.js';
import { cleanup, render } from '@/test/render.js';
import { holdReads, modelNamed, shapes } from '@/test/reopened-model-control.js';
import { addStoredModel, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, wall } from '@/test/reopened-model-fixture.js';
import { useLevelDisplayEffect } from './useLevelDisplayEffect.js';

/** Two storeys at 0 m and 3 m. With a gap of 10 m the upper one goes up by 7 m. Walls 1, 2 and 5 are ordinary shapes; 3, 4 and 5 repeated ones. */
const storeys = (ground: string, upper: string) => `
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#11=IFCUNITASSIGNMENT((#10));
#12=IFCPROJECT('0pppTW4LLX4xv5uCqZZG05',$,'P',$,$,$,$,$,#11);
#13=IFCBUILDING('0qqqTW4LLX4xv5uCqZZG05',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#14=IFCBUILDINGSTOREY('0rrrTW4LLX4xv5uCqZZG05',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);
#15=IFCBUILDINGSTOREY('0sssTW4LLX4xv5uCqZZG05',$,'Upper',$,$,$,$,$,.ELEMENT.,3.);
#16=IFCRELAGGREGATES('0tttTW4LLX4xv5uCqZZG05',$,$,$,#12,(#13));
#17=IFCRELAGGREGATES('0uuuTW4LLX4xv5uCqZZG05',$,$,$,#13,(#14,#15));
#18=IFCRELCONTAINEDINSPATIALSTRUCTURE('0vvvTW4LLX4xv5uCqZZG05',$,$,$,(${ground}),#14);
#19=IFCRELCONTAINEDINSPATIALSTRUCTURE('0wwwTW4LLX4xv5uCqZZG05',$,$,$,(${upper}),#15);`;
const HOUSE = storeys('#2', '#1,#3,#4,#5');
const UP = [[1, 7], [2, 0], [3, 7], [4, 7], [5, 7]], DOWN = [[1, 0], [2, 0], [3, 0], [4, 0], [5, 0]];

const state = () => useViewerStore.getState();
const lifted = (id = MODEL) => [...state().appliedEntityLevelOffsets.get(id)?.offsets.keys() ?? []].sort((a, b) => a - b);
const isStored = () => keepsFlatMeshesStored(modelNamed(MODEL));
const messages = () => getToasts().filter(({ type }) => type === 'error').map(({ message }) => message);

/** The fixture leaves out the hashes a real load has for repeated shapes; Exploded knows those shapes by them. Then mount what lifts the storeys. */
function mount(): void {
  const geometry = modelNamed(MODEL).geometryResult;
  assert.ok(geometry);
  geometry.instancedGeometryHashes = new Map(OCCURRENCES.map(([id]) => [id, BigInt(id)]));
  render(<Viewport />);
}
function Viewport(): null {
  useLevelDisplayEffect();
  const pending = useViewerStore((s) => s.pendingMeshTranslations);
  const clearPending = useViewerStore((s) => s.clearPendingMeshTranslations);
  const rendererRef = useRef<Renderer | null>(getGlobalRenderer());
  usePlacementMutationDrain({ rendererRef, isInitialized: true, gpuRecoveryEpoch: 0, kind: 'translations', pending, clearPending });
  return null;
}
const show = (mode: LevelDisplayMode) => act(() => useViewerStore.setState({ levelDisplayMode: mode }));
const tick = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5); }); });
/** Wait until `done`, with every move carried out in the scene and in memory. */
async function until(done: () => boolean, what: string): Promise<void> {
  const ready = () => done() && !state().pendingMeshTranslations?.size;
  for (let i = 0; i < 200 && !ready(); i++) await tick();
  assert.ok(ready(), what);
}
/** The lowest point in metres of each element, ordinary and repeated shapes alike, as a clash run reads them. */
async function heights(ids = new Set([MODEL])): Promise<number[][]> {
  const lowest = new Map<number, Set<number>>();
  for (const [id, box] of await shapes(ids)) lowest.set(id, (lowest.get(id) ?? new Set<number>()).add(box[1] / 1000));
  return [...lowest].map(([id, all]) => [id, ...all]); // a second height shows an element that was torn apart
}

function fresh(): void {
  cleanup();
  discardInstancedShards();
  modelRotationBaker.clear();
  for (const { id } of getToasts()) dismiss(id);
  useViewerStore.setState({ levelDisplayMode: 'stacked', explodedGap: 10, appliedStoreyOffsets: new Map(), appliedEntityLevelOffsets: new Map(),
    pendingMeshTranslations: null, levelOffsetsBeforePending: null, mutationViews: new Map(), modelPlacement: emptyPlacementState() });
}
before(installBrowser);
after(restoreBrowser);
beforeEach(fresh);
afterEach(fresh);

it('Exploded lifts a reopened model as a whole, like on the first opening, and Stacked takes it down again', async () => {
  await firstOpening(OCCURRENCES, [], HOUSE);
  mount();
  show('exploded');
  await until(() => lifted().length === 4, 'setup: lifted on the first opening');
  assert.deepEqual(await heights(), UP, 'setup: the first opening');
  fresh();

  await reopen();
  const read = holdReads(MODEL);
  mount();
  show('exploded');
  await tick();
  assert.deepEqual([read.reads, lifted(), isStored()], [1, [], true], 'nothing goes up before the ordinary shapes are read');
  read.release();
  await until(() => lifted().length === 4, 'lifted once they are read');
  assert.deepEqual(await heights(), UP);
  assert.deepEqual([read.reads, isStored()], [1, false], 'read once');
  show('stacked');
  await until(() => lifted().length === 0, 'taken down');
  assert.deepEqual(await heights(), DOWN);
});

it('a stored model that is added while Exploded is on goes up too', async () => {
  await firstOpening(OCCURRENCES, [], HOUSE);
  await reopen();
  mount();
  show('exploded');
  await until(() => lifted().length === 4, 'setup: the first model is lifted');
  act(() => addStoredModel('late', [wall(1, 0, [1, 0, 0, 1])]));
  const id = state().toGlobalId('late', 1);
  await until(() => lifted('late').length === 1, 'the added one is lifted');
  assert.deepEqual(await heights(new Set(['late'])), [[id, 7]]);
});

it('without the shapes of one model all storeys go back to Stacked, and the user is told why', async () => {
  await firstOpening(OCCURRENCES, [], HOUSE);
  await reopen();
  addStoredModel('broken', null);
  mount();
  show('exploded');
  await until(() => state().levelDisplayMode === 'stacked' && lifted().length === 0, 'back to Stacked');
  assert.equal(messages().length, 1);
  assert.match(messages()[0], /“broken” stays where it was because some of its shapes could not be read/);
  assert.deepEqual(await heights(), DOWN);
});

it('switching back to Stacked withdraws the read, and the model keeps its shapes stored', async () => {
  await firstOpening(OCCURRENCES, [], HOUSE);
  await reopen();
  const read = holdReads(MODEL);
  mount();
  show('exploded');
  await tick();
  show('stacked');
  read.release();
  await tick();
  await tick();
  assert.deepEqual([read.reads, isStored(), lifted(), messages()], [1, true, [], []]);
  assert.deepEqual(await heights(), DOWN);
});

it('nothing is read for a model whose ordinary shapes all stay on the lowest storey', async () => {
  await firstOpening(OCCURRENCES, [], storeys('#1,#2,#5', '#3,#4'));
  await reopen();
  const read = holdReads(MODEL);
  mount();
  show('exploded');
  await until(() => lifted().length === 2, 'the repeated shapes go up');
  assert.deepEqual([read.reads, isStored(), lifted()], [0, true, [3, 4]]);
});
