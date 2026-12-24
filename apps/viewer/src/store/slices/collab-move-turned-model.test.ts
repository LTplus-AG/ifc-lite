/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { getEntityPlacement } from '@ifc-lite/collab';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { pathForEntity } from '@/lib/collab/entity-paths';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';

it('a move in a shared room keeps the axes of the file and shows them as the model stands (#14907)', async () => {
  // Without its own placement the wall moves through the room's document, as it does for everyone who joined.
  await seedRectangleWall(WALL_UNITS[0].unit, 1, (step) => step.replace('#51=IFCLOCALPLACEMENT(#41,#52);', '#51=IFCLOCALPLACEMENT(#41,$);'));
  const state = useViewerStore.getState(), model = state.models.get(WALL_MODEL)!, data = model.ifcDataStore!;
  try {
    await state.startCollab({ roomId: `turned-move-14907-${crypto.randomUUID()}`, role: 'admin', seed: { models: [{
      modelId: WALL_MODEL, name: 'fixture.ifc', store: data, isIfcx: false,
      meshes: model.geometryResult!.meshes, idOffset: model.idOffset, schemaVersion: 'IFC4',
    }] } });
    const { doc } = useViewerStore.getState().collabSession!, path = pathForEntity(data, WALL)!;
    const from = getEntityPlacement(doc, path)?.location ?? [0, 0, 0];
    state.setModelRotation([WALL_MODEL], { angle: Math.PI / 2, pivot: [0, 0, 0] });
    state.clearPendingMeshTranslations();
    assert.ok(state.translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
    assert.deepEqual(getEntityPlacement(doc, path)!.location, [from[0] + 1, from[1], from[2]]);
    const now = useViewerStore.getState();
    const shown = now.pendingMeshTranslations!.get(toGlobalIdFromModels(now.models, WALL_MODEL, WALL))!;
    assert.ok(Math.hypot(shown[0], shown[1], shown[2] + 1) < 1e-9, `${shown}`); // the file's +x stands to the north, -z
  } finally {
    useViewerStore.getState().stopCollab();
    useViewerStore.getState().clearPendingMeshTranslations();
  }
});
