/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15004: on a freshly opened model (no mutation view registered yet, as
 * before anything is selected), the wall under the cursor hosts a door, a
 * window or an opening as the very first action. Pointing alone registers no
 * edit state and leaves the export unchanged.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { readHostedFill } from '@ifc-lite/create';
import { useViewerStore } from '@/store';
import { cleanup } from '@/test/render.js';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { editedModelBytes } from '@/lib/export/edited-model-bytes';
import type { SnapResult } from '@/lib/snap/types';
import '../builtin.js';
import { commandPointerDown, commandPointerMove, getCommandRuntime } from '../runtime.js';
import { setRequestRemesh } from '../transaction.js';
import type { HostedPlaceGesture } from './hosted-place.js';

const at = (x: number, y: number): SnapResult => ({ local: [x, y], winner: null, guides: [], locked: false });
const gesture = () => getCommandRuntime().gesture as HostedPlaceGesture;

let restoreRemesh: () => void = () => {};
let wallGuid = '';

/** Reopen the fixture with a 6 m wall along storey +x as imported data, and no mutation view. */
async function openFreshModelWithWall(): Promise<void> {
  const view = await seedModelingSession();
  const added = useViewerStore.getState().addWall(MODEL_ID, STOREY, { Start: [0, 0, 0], End: [6, 0, 0], Thickness: 0.2, Height: 3 });
  assert.ok('expressId' in added);
  wallGuid = String(view.getNewEntity(added.expressId)!.attributes[0]);
  const bytes = editedModelBytes(useViewerStore.getState().models.get(MODEL_ID)!.ifcDataStore!, view);
  await seedModelingSession({ step: new TextDecoder().decode(bytes) });
  useViewerStore.setState({ mutationViews: new Map(), storeEditors: new Map() });
}

beforeEach(async () => {
  restoreRemesh = setRequestRemesh(() => {});
  await openFreshModelWithWall();
});
afterEach(() => {
  restoreRemesh();
  useViewerStore.getState().exitModelWorkspace();
  cleanup();
});

describe('hosted placement as the first action on a freshly opened model (#15004)', () => {
  for (const [tool, ifcClass] of [['door.place', 'IFCDOOR'], ['window.place', 'IFCWINDOW'], ['opening.place', 'IFCOPENINGELEMENT']] as const) {
    it(`${tool} finds the imported wall and places into it`, () => {
      const s0 = useViewerStore.getState();
      const dataStore = s0.models.get(MODEL_ID)!.ifcDataStore!;
      const wall = [...dataStore.entityIndex.byId.keys()].find((id) => dataStore.entities.getGlobalId(id) === wallGuid);
      assert.ok(wall, 'the wall is imported data in the reopened model');
      assert.equal(s0.mutationViews.size, 0, 'a freshly opened model has no mutation view');
      const exportBefore = editedModelBytes(dataStore, null);

      s0.startCommand(tool);
      act(() => { commandPointerMove(at(2, 0.05)); });
      assert.equal(gesture().host?.expressId, wall, 'the wall under the cursor is the host');

      const s1 = useViewerStore.getState();
      assert.equal(s1.mutationViews.size, 0, 'pointing registers no mutation view');
      assert.equal(s1.storeEditors.size, 0, 'pointing caches no editor');
      assert.equal(s1.mutationVersion, s0.mutationVersion, 'pointing is not an edit');
      assert.deepEqual(editedModelBytes(dataStore, s1.mutationViews.get(MODEL_ID) ?? null), exportBefore, 'pointing leaves the export unchanged');

      act(() => { commandPointerDown(at(2, 0.05)); });
      const view = useViewerStore.getState().mutationViews.get(MODEL_ID);
      assert.ok(view, 'the commit registers the live view');
      const placed = view.getNewEntities().filter((e) => e.type.toUpperCase() === ifcClass).map((e) => e.expressId);
      assert.equal(placed.length, 1, `one ${ifcClass} placed`);
      assert.equal(readHostedFill(dataStore, placed[0], view)?.hostId, wall, 'hosted by the imported wall');
    });
  }
});
