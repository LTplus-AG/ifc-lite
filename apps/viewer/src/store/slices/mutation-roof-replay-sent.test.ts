/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14866: a roof edit made before the room, undone and redone in it while the room fails, is still an edit the room does not hold. */

import '@/test/setup-dom.js';
import { strict as assert } from 'node:assert';
import { it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { getFootprintRoofPlaneParts } from '@ifc-lite/create';
import { pathForEntity, pathForGuid, registerEntityPath, registerStoreSlot } from '@/lib/collab/entity-paths.js';
import { roomSlotRef } from '@/lib/collab/model-slot-ref.js';
import { bindRoomPropertyApi } from '@/lib/collab/room-property-api.js';
import { unsentEdits } from '@/lib/collab/sent-edits.js';
import { setRequestRemesh } from '@/lib/commands/modeling/transaction';
import { useViewerStore } from '@/store';
import { fakeSession } from '@/test/collab-room-harness.js';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { revertedMutationIds } from './mutation-inverse-registry.js';
import { modelEditTarget } from './mutation-modelling-records.js';
import { editRoofIn } from './mutation-roof.js';

const PITCH = Math.PI / 6;
const { getPropertyValue, setPropertyValue, deletePropertyValue, getQuantityValue, setQuantityValue, deleteQuantityValue, declaredQuantity } = collab;
const api = { getPropertyValue, setPropertyValue, deletePropertyValue, getQuantityValue, setQuantityValue, deleteQuantityValue, declaredQuantity };

it('a failed replay of a roof edit notes nothing as sent (#14866)', async (t) => {
  const initial = useViewerStore.getState(), restoreRemesh = setRequestRemesh(() => {});
  t.after(() => { restoreRemesh(); bindRoomPropertyApi(api); useViewerStore.setState(initial, true); });

  t.mock.method(console, 'warn', () => {});
  await seedModelingSession();
  const state = () => useViewerStore.getState();
  const added = state().addRoof(MODEL_ID, STOREY, { Position: [0, 0, 3], Width: 10, Depth: 8, Thickness: 0.25, EdgeSlopes: [PITCH, 0, PITCH, 0] });
  assert.ok('expressId' in added, 'error' in added ? added.error : '');
  const roof = added.expressId, { dataStore, view } = modelEditTarget(state(), MODEL_ID)!;
  assert.ok(editRoofIn(useViewerStore, MODEL_ID, roof, { Overhang: 0.5 }).ok);

  // Only now the model is in a room.
  const doc = collab.createCollabDoc(), slot = roomSlotRef(0);
  registerStoreSlot(dataStore, slot);
  for (const id of [roof, ...getFootprintRoofPlaneParts(dataStore, view, roof)]) {
    collab.createEntity(doc, `/m0/${id}`, { ifcClass: 'IfcElement' });
    registerEntityPath(dataStore, id, `/m0/${id}`);
  }
  useViewerStore.setState({
    collabRoomId: 'roof', collabSession: fakeSession(doc), collabRoomModels: new Map([[MODEL_ID, slot]]), collabRole: 'editor',
    mirrorEntityCreate: (_model, id, type, guid) => {
      const path = pathForEntity(dataStore, id) ?? pathForGuid(dataStore, guid!);
      if (!collab.hasEntity(doc, path)) collab.createEntity(doc, path, { ifcClass: type });
      registerEntityPath(dataStore, id, path);
    },
    mirrorEntityRemove: () => {}, mirrorEntityGeometry: () => {},
  });
  // The roof's quantities go first, and then a plane's pitch fails.
  let quantities = 0, failures = 0;
  bindRoomPropertyApi({ ...api,
    setQuantityValue: (...args) => { quantities++; setQuantityValue(...args); },
    setPropertyValue: (...args) => {
      if (args[3] === 'PitchAngle' && args[4]?.source === 'derived') { failures++; throw new Error('offline'); }
      setPropertyValue(...args);
    } });
  const unsent = () => unsentEdits(view, revertedMutationIds(useViewerStore, MODEL_ID)).filter(({ psetName }) => psetName === 'Qto_RoofBaseQuantities').length;
  const before = unsent();
  assert.ok(before > 0);
  state().undo(MODEL_ID);
  state().redo(MODEL_ID);
  assert.ok(quantities > 0 && failures === 2, 'both replays had sent quantities when they failed');
  assert.equal(unsent(), before);
});
