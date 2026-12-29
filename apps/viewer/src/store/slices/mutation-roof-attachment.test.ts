/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { IfcAPI, initSync } from '@ifc-lite/wasm';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { addRoofToStore } from '../../../../../packages/create/src/in-store/roof.js';
import { addWallToStore } from '../../../../../packages/create/src/in-store/wall.js';
import { setTopConstraintInStore } from '../../../../../packages/create/src/in-store/storey/storey-top-constraint.js';
import { addOrdinaryElementInStore } from '../../../../../packages/create/src/in-store/ordinary-element.js';
import { readAttachedTop } from '../../../../../packages/create/src/in-store/storey/storey-attached.js';
import { addSlabToStore } from '../../../../../packages/create/src/in-store/slab.js';
import { writeTopAttachment } from '../../../../../packages/create/src/in-store/storey/storey-attachment.js';
import { toGlobalIdFromModels } from '@/store/globalId';
import { pathForGuid, registerEntityPath, registerStoreSlot } from '@/lib/collab/entity-paths';
import { newStorey, exportText, meshWalls, insideMesh } from '../../../../../packages/create/src/in-store/wall-join-mesh.oracle.js';
const wasm = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
for (const movement of ['translate', 'position'] as const) it(`public roof ${movement} refits the actual attached wall and undoes both in one step (#9296)`, { skip: !existsSync(wasm) && 'Build WASM to check native wall geometry' }, async () => {
  initSync({ module: readFileSync(wasm) });
  const api = new IfcAPI();
  try {
    const s = await newStorey();
    const roof = addRoofToStore(s.editor, s.anchor, { Position: [0,0,4], Width: 10, Depth: 8, Thickness: .25, EdgeSlopes: [Math.PI / 6,0,Math.PI / 6,0], Overhang: .5 }).roofId;
    const wall = addWallToStore(s.editor, s.anchor, { Start: [5,0,0], End: [5,8,0], Height: 3, Thickness: .2 }).wallId;
    setTopConstraintInStore(s.store, s.editor, wall, { kind: 'roof', roofId: roof });
    useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: s.store }),
      editEnabled: true, collabRoomId: null, collabSession: null,
      mutationViews: new Map([['m', s.view]]), storeEditors: new Map([['m', s.editor]]),
      undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), removedNewEntities: new Map(),
      dirtyModels: new Set(), mutationVersion: 0, canCollabEdit: () => true,
    });
    const inside = (z: number) => insideMesh(meshWalls(api, exportText(s)).get(wall) ?? [], [5,z,-4]);
    assert.equal(inside(7.28), false);
    const state = useViewerStore.getState();
    const result = movement === 'translate' ? state.translateEntity('m', roof, [0,0,1]) : state.setEntityPosition('m', roof, [0,0,5]);
    assert.ok(result.ok, result.ok ? '' : result.reason);
    assert.equal(inside(7.28), true, 'the native wall reaches the lifted roof, through the public viewer action');
    state.undo('m');
    assert.equal(inside(6.28), true);
    assert.equal(inside(7.28), false, 'one Undo restores the wall and roof together');
  } finally { api.free(); }
});

type Storey = Awaited<ReturnType<typeof newStorey>>;
function seedViewer(s: Storey, mirrored: unknown[]): void {
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: s.store }),
    editEnabled: true, collabRoomId: null, collabSession: null,
    mutationViews: new Map([['m', s.view]]), storeEditors: new Map([['m', s.editor]]),
    undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(), removedNewEntities: new Map(),
    mutationMeshTranslations: new Map(), pendingMeshTranslations: null,
    dirtyModels: new Set(), mutationVersion: 0, canCollabEdit: () => true,
    mirrorPlacementEdit: (modelId, id, delta) => { mirrored.push([modelId, id, delta]); },
  });
}

for (const movement of ['translate', 'position'] as const) it(`public slab ${movement} with an attached wall mirrors the slab placement to the room (#9296)`, async () => {
  const s = await newStorey(), mirrored: unknown[] = [];
  const slab = addSlabToStore(s.editor, s.anchor, { Position: [0, 0, 4], Width: 10, Depth: 8, Thickness: .3, ExtrudedDirection: [0, 0, -1] }).slabId;
  const wall = addWallToStore(s.editor, s.anchor, { Start: [1, 2, 0], End: [9, 2, 0], Height: 3, Thickness: .2 }).wallId;
  setTopConstraintInStore(s.store, s.editor, wall, { kind: 'slab', slabId: slab });
  seedViewer(s, mirrored);
  const state = useViewerStore.getState();
  const result = movement === 'translate' ? state.translateEntity('m', slab, [0, 0, 1]) : state.setEntityPosition('m', slab, [0, 0, 5]);
  assert.ok(result.ok, result.ok ? '' : result.reason);
  assert.deepEqual(mirrored, [['m', slab, [0, 0, 1]]], 'peers receive the slab placement, as for any other move');
});

for (const movement of ['translate', 'position'] as const) it(`in a room, undo and redo of an attached ${movement} move the room copy too (#10810)`, async (t) => {
  const s = await newStorey(), mirrored: unknown[] = [];
  const slab = addSlabToStore(s.editor, s.anchor, { Position: [0, 0, 4], Width: 10, Depth: 8, Thickness: .3, ExtrudedDirection: [0, 0, -1] }).slabId;
  const wall = addWallToStore(s.editor, s.anchor, { Start: [1, 2, 0], End: [9, 2, 0], Height: 3, Thickness: .2 }).wallId;
  setTopConstraintInStore(s.store, s.editor, wall, { kind: 'slab', slabId: slab });
  seedViewer(s, mirrored);
  const slot = { slotId: 'm0', pathPrefix: '/m0' };
  registerStoreSlot(s.store, slot);
  const origCreate = useViewerStore.getState().mirrorEntityCreate;
  t.after(() => useViewerStore.setState({ mirrorEntityCreate: origCreate }));
  // 'm' is the room's model, so its atomic edits commit as copies: the record must follow the committed one.
  useViewerStore.setState({ collabRoomId: 'room', collabSession: { roomId: 'room', transact: (run: () => void) => run() } as never,
    collabRoomModels: new Map([['m', slot]]),
    mirrorEntityCreate: (_model, id, _type, guid) => {
      if (guid) registerEntityPath(s.store, id, pathForGuid(s.store, guid));
    } });
  const state = useViewerStore.getState();
  const result = movement === 'translate' ? state.translateEntity('m', slab, [0, 0, 1]) : state.setEntityPosition('m', slab, [0, 0, 5]);
  assert.ok(result.ok, result.ok ? '' : result.reason);
  mirrored.length = 0;
  // A peer's edit of the attached wall drops the batch's last write (its refit) from history: the slab's own
  // placement write must still carry the room's record.
  const stack = useViewerStore.getState().undoStacks.get('m')!;
  useViewerStore.setState({ undoStacks: new Map([['m', stack.slice(0, -1)]]) });
  useViewerStore.getState().undo('m');
  assert.deepEqual(mirrored, [['m', slab, [-0, -0, -1]]]);
  mirrored.length = 0;
  useViewerStore.getState().redo('m');
  assert.deepEqual(mirrored, [['m', slab, [0, 0, 1]]]);
});

it('a storey-attached wall keeps the plain move presentation and placement mirror (#9296)', async () => {
  const s = await newStorey(), mirrored: unknown[] = [];
  const wall = addWallToStore(s.editor, s.anchor, { Start: [1, 2, 0], End: [9, 2, 0], Height: 3, Thickness: .2 }).wallId;
  writeTopAttachment(s.view, wall, 'NextStoreyAbove', 'relative');
  seedViewer(s, mirrored);
  const result = useViewerStore.getState().translateEntity('m', wall, [1, 0, 0]);
  assert.ok(result.ok, result.ok ? '' : result.reason);
  const state = useViewerStore.getState();
  assert.deepEqual(state.pendingMeshTranslations?.get(toGlobalIdFromModels(state.models, 'm', wall)), [1, 0, -0]);
  assert.deepEqual(mirrored, [['m', wall, [1, 0, 0]]]);
});

for (const kind of ['column', 'beam', 'member'] as const) for (const movement of ['translate', 'position'] as const) {
  it(`#9352 a slab-bound ${kind} refits its own top through public ${movement} and one undo`, async () => {
    const s = await newStorey(), mirrored: unknown[] = [];
    const slab = addSlabToStore(s.editor, s.anchor, { Position: [0, 0, 4], Width: 10, Depth: 8, Thickness: .3, ExtrudedDirection: [0, 0, -1] }).slabId;
    const id = addOrdinaryElementInStore(s.editor, () => s.anchor, kind === 'column'
      ? { kind, params: { Position: [1, 2, 0], Width: .3, Depth: .3, Height: 3 } }
      : { kind, params: { Start: [1, 2, 0], End: [1, 2, 3], Width: .3, Height: .3 } });
    setTopConstraintInStore(s.store, s.editor, id, { kind: 'slab', slabId: slab });
    seedViewer(s, mirrored);
    const top = () => readAttachedTop({ dataStore: s.store, view: s.view, editor: s.editor }, id, kind === 'column' ? 'column' : 'linear');
    const state = useViewerStore.getState();
    const result = movement === 'translate' ? state.translateEntity('m', id, [1, 0, 1]) : state.setEntityPosition('m', id, [2, 2, 1]);
    assert.ok(result.ok, result.ok ? '' : result.reason);
    assert.ok(Math.abs(top()! - (kind === 'column' ? 2.7 : 3.7)) < 1e-8);
    state.undo('m');
    assert.ok(Math.abs(top()! - 3.7) < 1e-8, 'the placement and fitted shape undo together');
  });
}
