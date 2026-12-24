/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14846: a comparison with a model that was reopened from its stored copy and then turned. Until #14787 the boxes of
 * its stored shapes are withheld, and a withheld box is no evidence that an element was given another shape.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import type { DiffEntry } from '@ifc-lite/diff';
import { ComparePanel } from '../components/viewer/ComparePanel.js';
import type { CompareRef } from '../lib/compare/buildFingerprints.js';
import { describeChange } from '../lib/compare/describeChange.js';
import { buildCompareReport, reportToCsv } from '../lib/compare/exportReport.js';
import { emptyPlacementState, importPlacements } from '../lib/model-placement/state.js';
import { useViewerStore } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import type { CompareResult } from '../store/slices/compareSlice.js';
import { cleanup, render } from '../test/render.js';
import { firstOpening, installBrowser, MODEL, reopen, restoreBrowser } from '../test/reopened-model-fixture.js';

before(installBrowser);
after(restoreBrowser);
beforeEach(() => { discardInstancedShards(); useViewerStore.setState({ mutationViews: new Map(), modelPlacement: emptyPlacementState() }); });
afterEach(() => { cleanup(); useViewerStore.setState({ compareResult: null, compareSelectedKey: null }); });

const models = () => useViewerStore.getState().models;
const turn = (angle: number) => useViewerStore.setState({ modelPlacement: importPlacements(emptyPlacementState(),
  new Map([[MODEL, { translation: [0, 0, 0], rotation: { angle, pivot: [0, 0, 0] }, locked: false }]])) });

const side = (id: number) => ({ ref: { modelId: MODEL, localId: id, globalId: id, meshed: true }, key: 'wall', ifcType: 'IfcWall' });
// Wall 2 is wall 1's box, half a metre along.
const entry = { key: 'wall', state: 'modified', changeKinds: ['geometry'], base: side(1), head: side(2) } as DiffEntry<CompareRef>;
const result = { baseModelId: MODEL, headModelId: MODEL, baseName: 'A', headName: 'B', scope: 'both', geometryUnavailable: false, excludedHiddenIds: new Set(),
  diff: { scope: 'both', excludedTypes: [], entries: [entry], byKey: new Map([['wall', entry]]), counts: { added: 0, modified: 1, deleted: 0, unchanged: 0 } } } as unknown as CompareResult;

it('#14846 the report does not say that an element was reshaped because its box is withheld', async () => {
  await firstOpening();
  await reopen();
  const read = () => { const [{ change, movedDistance }] = buildCompareReport(result, models()).rows; return [change, movedDistance]; };
  assert.deepEqual(read(), ['Moved', 0.5]);
  turn(Math.PI / 2);
  assert.equal(read()[0], 'Geometry changed');
  assert.doesNotMatch(reportToCsv(buildCompareReport(result, models())), /Reshaped|Moved,|0\.0000/, 'the CSV gives no distance');
  assert.equal(describeChange(entry, models())?.geometry?.reshaped, false);
  turn(0);
  assert.deepEqual(read(), ['Moved', 0.5], 'heading 0 brings the distance back');
});

it('#14846 the details of a selected change follow a turn of the model while they are open', async () => {
  await firstOpening();
  await reopen();
  useViewerStore.setState({ compareBaseModelId: MODEL, compareHeadModelId: MODEL, compareResult: result, compareSelectedKey: 'wall' });
  const panel = render(<ComparePanel />);
  const text = () => panel.textContent ?? '';
  assert.match(text(), /0\.5/, 'in place, it shows how far the element moved');
  act(() => turn(Math.PI / 2));
  assert.match(text(), /cannot be compared/);
  assert.doesNotMatch(text(), /Reshaped/i);
  act(() => turn(0));
  assert.match(text(), /0\.5/);
  assert.doesNotMatch(text(), /cannot be compared/);
});
