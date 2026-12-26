/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14602: a guest of a room that does not say (readably) where its model is on the map must not edit that position:
 * the edit would be completed with 0 for the coordinates it leaves out, and reach the owner that way.
 */
import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, type StoreApi } from 'zustand/vanilla';
import * as collab from '@ifc-lite/collab';
import type { Mutation } from '@ifc-lite/mutations';
import { extractGeoreferencingOnDemand, IfcParser } from '@ifc-lite/parser';
import { buildGeometryResultFromMeshes } from './geometry-sync.js';
import { roomSlotRef } from './model-slot-ref.js';
import { createRoomReconstructor } from './room-reconstruct.js';
import { attachRoomSpatialContextMirror } from './room-spatial-context-mirror.js';
import { createRoomSpatialContext, decodeRoomSpatialContext } from './room-spatial-context.js';
import { buildShareSeed } from './share-scope.js';
import { geomApi, ownerShare, sweepApi } from '@/test/collab-room-harness.js';
import { parseIfcxViewerModel } from '@/hooks/ingest/viewerModelIngest.js';
import { useViewerStore, type ViewerState } from '@/store/index.js';
import { createCollabSlice } from '@/store/slices/collabSlice.js';
import { createDataSlice } from '@/store/slices/dataSlice.js';
import { createModelSlice } from '@/store/slices/modelSlice.js';
import { recordHistory } from '@/store/slices/mutation-history-record.js';
import { createMutationSlice } from '@/store/slices/mutationSlice.js';
import type { FederatedModel } from '@/store/types.js';

const PLACED = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Xg1sVn1v0Ju$yKqXb0AAC',$,'P',$,$,$,$,(#20),#10);
#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCBUILDING('0Xg1sVn1v0Ju$yKqXb0AAD',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#31=IFCRELAGGREGATES('0Xg1sVn1v0Ju$yKqXb0AAE',$,$,$,#1,(#30));
#40=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#11);
#41=IFCMAPCONVERSION(#20,#40,2600000.,1200000.,430.,0.,1.,$);
ENDSEC;
END-ISO-10303-21;
`;

type SlotRecord = Record<string, unknown>;

const createViewerStore = (): StoreApi<ViewerState> => createStore<ViewerState>()((set, get, store) => ({ ...useViewerStore.getInitialState(),
  ...createModelSlice(set, get, store), ...createDataSlice(set, get, store),
  ...createMutationSlice(set, get, store), ...createCollabSlice(set, get, store) }));

/** A guest, in the viewer's own store, of a room whose slot record is what `change` makes of the one written today. */
async function asGuest(
  change: (slot: SlotRecord) => SlotRecord,
  check: (guest: {
    edit: () => ReturnType<ViewerState['setGeorefField']>;
    slot: () => SlotRecord;
    write: (slot: SlotRecord) => void;
    rebuild: () => Promise<unknown>;
    state: () => ViewerState;
    /** Another edit of the guest, as the store records one. */
    record: (mutation: Mutation) => void;
    modelId: string;
    facts: SlotRecord;
    notices: string[];
    asOwner: () => Promise<{ api: StoreApi<ViewerState>; modelId: string; leave: () => void }>;
  }) => Promise<void> | void,
  { withFile = false } = {},
): Promise<void> {
  const bytes = new TextEncoder().encode(PLACED);
  const ifcDataStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer);
  assert.equal(extractGeoreferencingOnDemand(ifcDataStore)?.mapConversion?.northings, 1200000, 'the fixture states a position');
  const owner = { id: 'A', name: 'placed.ifc', ifcDataStore, geometryResult: buildGeometryResultFromMeshes([]), schemaVersion: 'IFC4',
    visible: true, collapsed: false, loadedAt: 0, fileSize: bytes.length, idOffset: 0, maxExpressId: 100, loadState: 'complete' } as FederatedModel;
  const seed = buildShareSeed(new Map([[owner.id, owner]]), owner.id, 'all');
  if (withFile) Object.assign(seed.models[0], { portableStepSource: bytes, portableStepSourceFormat: 'step' });
  const doc = collab.createCollabDoc(), blobStore = new collab.MemoryBlobStore();
  await ownerShare(doc, blobStore, seed.models, new Map([[owner.id, roomSlotRef(0)]]));
  const slots = doc.getMap<SlotRecord>('models');
  slots.set('m0', change(slots.get('m0')!));

  const roomId = 'old-room';
  const session = await collab.createCollabSession({ roomId, provider: 'memory', doc, user: { id: 'guest', name: 'Guest', color: '#123456' } });
  const api = createViewerStore();
  api.setState({ collabRoomId: roomId, collabRole: 'editor', collabSession: session, editEnabled: true });
  const notices: string[] = [];
  const reconstructor = createRoomReconstructor({
    roomId, session, collab, geomApi, sweepApi, blobStore,
    parseIfcx: (buffer) => parseIfcxViewerModel(buffer, undefined, { allowEmptyGeometry: true }),
    get: api.getState, setRoomModels: (models) => api.setState({ collabRoomModels: models }),
    notify: (message) => notices.push(message), applied: () => ({ loc: new Map(), yaw: new Map() }), reconcile: () => {},
  });
  const detach = attachRoomSpatialContextMirror(api, session);
  try {
    await reconstructor.reconstruct();
    const modelId = [...api.getState().models.keys()][0];
    assert.ok(modelId, 'the room became a model');
    await check({
      edit: () => api.getState().setGeorefField(modelId, 'mapConversion', 'eastings', 2600100),
      slot: () => slots.get('m0')!,
      // As the owner's client writes it: not through this guest's own session.
      write: (slot) => doc.transact(() => slots.set('m0', slot), 'owner'),
      rebuild: () => reconstructor.reconstruct(),
      record: (mutation) => api.setState(recordHistory(api.getState(), modelId, [mutation])),
      state: api.getState, modelId, notices,
      facts: createRoomSpatialContext(ifcDataStore),
      // The session that shared the file: its model is the file itself, not one rebuilt from the room.
      asOwner: async () => {
        const sharing = await collab.createCollabSession({ roomId, provider: 'memory', doc, user: { id: 'owner', name: 'Owner', color: '#654321' } });
        const own = createViewerStore();
        own.setState({ models: new Map([[owner.id, owner]]), activeModelId: owner.id, collabRoomId: roomId, collabRole: 'editor',
          collabSession: sharing, collabRoomModels: new Map([[owner.id, roomSlotRef(0)]]), editEnabled: true });
        const stop = attachRoomSpatialContextMirror(own, sharing);
        return { api: own, modelId: owner.id, leave: () => { stop(); sharing.dispose(); } };
      },
    });
  } finally { detach(); reconstructor.teardown(); session.dispose(); }
}

const withoutFacts = ({ spatialContext: _omitted, ...slot }: SlotRecord): SlotRecord => slot;
const withDamagedFacts = (slot: SlotRecord): SlotRecord => ({ ...slot, spatialContext: { ...(slot.spatialContext as SlotRecord), version: 2 } });
const position = (slot: SlotRecord) => {
  const map = decodeRoomSpatialContext(slot.spatialContext)?.georeferencing?.mapConversion;
  return [map?.eastings, map?.northings, map?.orthogonalHeight];
};

for (const [what, change] of [['says nothing about', withoutFacts], ['has damaged data on', withDamagedFacts]] as const) {
  it(`a guest cannot edit the position when the room ${what} it, and nothing reaches the room`, async () => {
    await asGuest(change, async ({ edit, slot, rebuild, state, modelId }) => {
      const before = JSON.stringify(slot());
      assert.equal(edit()?.message?.labelKey, 'properties.georef.unknownInRoom');
      assert.equal(state().georefMutations.get(modelId), undefined);
      assert.equal(JSON.stringify(slot()), before);
      await rebuild();
      assert.equal(edit()?.message?.labelKey, 'properties.georef.unknownInRoom', 'also after the room was read again');
    });
  });

  it(`the owner writes the facts of a room that ${what} the position: the guest can edit it, and keeps the rest`, async () => {
    await asGuest(change, async ({ edit, slot, write, facts, rebuild }) => {
      assert.ok(edit(), 'refused before');
      write({ ...slot(), spatialContext: facts });
      assert.equal(edit(), null);
      assert.deepEqual(position(slot()), [2600100, 1200000, 430]);
      await rebuild();
      assert.deepEqual(position(slot()), [2600100, 1200000, 430], 'also after the room was read again');
    });
  });
}

it('a room without the facts but with the owner\'s file attached is edited with what the file states', async () => {
  await asGuest(withoutFacts, ({ edit, slot, notices }) => {
    assert.deepEqual(notices, []);
    assert.equal(edit(), null);
    assert.deepEqual(position(slot()), [2600100, 1200000, 430]);
  }, { withFile: true });
});

it('damaged facts are not replaced by those of the attached file: the owner may have moved the model since', async () => {
  await asGuest(withDamagedFacts, ({ edit, slot }) => {
    const before = JSON.stringify(slot());
    assert.equal(edit()?.message?.labelKey, 'properties.georef.unknownInRoom');
    assert.equal(JSON.stringify(slot()), before);
  }, { withFile: true });
});

it('a room that says its model has no position lets a guest give it one', async () => {
  await asGuest((slot) => ({ ...slot, spatialContext: { ...(slot.spatialContext as SlotRecord), georeferencing: null } }), ({ edit, state, modelId }) => {
    assert.equal(edit(), null);
    assert.equal(state().georefMutations.get(modelId)?.mapConversion?.eastings, 2600100);
  });
});

const unchanged = (slot: SlotRecord): SlotRecord => slot;

for (const [what, change, withFile] of [
  ['become damaged', withDamagedFacts, false], ['become damaged, with the file attached', withDamagedFacts, true],
  ['go away', withoutFacts, false], ['go away, with the file attached', withoutFacts, true],
] as const) {
  it(`when the facts ${what}, an edit before the next rebuild is refused and the room stays as it is`, async () => {
    await asGuest(unchanged, ({ edit, slot, write }) => {
      write(change(slot()));
      const before = JSON.stringify(slot());
      assert.equal(edit()?.message?.labelKey, 'properties.georef.unknownInRoom');
      assert.equal(JSON.stringify(slot()), before);
    }, { withFile });
  });
}

it('a room that no longer states the position is edited with the attached file after the next rebuild', async () => {
  await asGuest(unchanged, async ({ edit, slot, write, rebuild }) => {
    write(withoutFacts(slot()));
    await rebuild();
    assert.equal(edit(), null);
    assert.deepEqual(position(slot()), [2600100, 1200000, 430]);
  }, { withFile: true });
});

it('facts that become damaged while a rebuild runs are not replaced by those it started with', async () => {
  await asGuest(unchanged, async ({ edit, slot, write, rebuild }) => {
    const running = rebuild();
    write(withDamagedFacts(slot()));
    const before = JSON.stringify(slot());
    await running;
    assert.equal(edit()?.message?.labelKey, 'properties.georef.unknownInRoom');
    assert.equal(JSON.stringify(slot()), before);
  });
});

for (const rebuilt of [false, true]) {
  for (const step of ['undo', 'redo'] as const) {
    for (const [what, change] of [['damaged', withDamagedFacts], ['missing', withoutFacts]] as const) {
      it(`${step} ${rebuilt ? 'after' : 'before'} the rebuild does not write over ${what} facts`, async () => {
        await asGuest(unchanged, async ({ edit, slot, write, rebuild, state, modelId }) => {
          assert.equal(edit(), null);
          if (step === 'redo') state().undo(modelId);
          assert.ok(state()[step === 'undo' ? 'canUndo' : 'canRedo'](modelId), 'there is a step to take');
          write(change(slot()));
          const before = JSON.stringify(slot());
          if (rebuilt) await rebuild();
          state()[step](modelId);
          assert.equal(JSON.stringify(slot()), before);
          assert.equal(state().georefMutations.get(modelId), undefined, 'no position is left that the room does not have');
          assert.ok(state().collabGeometryNotice, 'the guest is told');
        });
      });
    }
  }
}

const movedByTheOwner = (slot: SlotRecord): SlotRecord => {
  const next = structuredClone(slot);
  (next.spatialContext as { georeferencing: { mapConversion: { northings: number } } }).georeferencing.mapConversion.northings = 1200500;
  return next;
};

for (const [what, change] of [['become damaged', withDamagedFacts], ['go away', withoutFacts], ['are changed by the owner', movedByTheOwner]] as const) {
  it(`when the facts ${what}, the guest's position edit leaves its change set too, and other edits stay in it`, async () => {
    await asGuest(unchanged, ({ edit, slot, write, record, state, modelId }) => {
      const mine = state().createChangeSet('Mine');
      assert.equal(edit(), null);
      record({ id: 'other-edit', type: 'UPDATE_ATTRIBUTE', timestamp: 0, modelId, entityId: 30, attributeName: 'Name', oldValue: 'B', newValue: 'C' });
      const listed = () => state().changeSets.get(mine)!.mutations.map((mutation) => mutation.id);
      assert.equal(listed().length, 2, 'both edits are listed before');
      assert.match(state().exportChangeSet(mine)!, /georef\./, 'and exported');
      write(change(slot()));
      assert.deepEqual(listed(), ['other-edit']);
      assert.doesNotMatch(state().exportChangeSet(mine)!, /georef\./);
      assert.deepEqual((state().undoStacks.get(modelId) ?? []).map((mutation) => mutation.id), ['other-edit']);
    });
  });
}

for (const undone of [false, true]) {
  it(`a position edit${undone ? ' that was undone' : ''} also leaves an imported copy of its change set when the owner changes the position`, async () => {
    await asGuest(unchanged, ({ edit, slot, write, state, modelId }) => {
      const mine = state().createChangeSet('Mine');
      assert.equal(edit(), null);
      const imported = state().importChangeSet(state().exportChangeSet(mine)!)!;
      assert.notEqual(imported, mine, 'a copy, not the set itself');
      if (undone) state().undo(modelId);
      assert.equal(state().canRedo(modelId), undone);
      assert.match(state().exportChangeSet(imported)!, /georef\./, 'the copy lists the edit before');
      write(movedByTheOwner(slot()));
      assert.equal(state().canRedo(modelId), false);
      assert.equal(state().canUndo(modelId), false);
      assert.doesNotMatch(state().exportChangeSet(imported)!, /georef\./);
      assert.doesNotMatch(state().exportChangeSet(mine)!, /georef\./);
    });
  });
}

for (const how of ['an edit', 'an undo', 'a redo'] as const) {
  it(`${how} of the owner in the session that shares the file repairs damaged facts, and the guest goes on from the owner's values`, async () => {
    await asGuest(unchanged, async ({ edit, slot, write, rebuild, asOwner, state, modelId }) => {
      const owner = await asOwner();
      const move = (northings: number) => owner.api.getState().setGeorefField(owner.modelId, 'mapConversion', 'northings', northings);
      try {
        if (how !== 'an edit') assert.equal(move(1200500), null);
        if (how === 'a redo') owner.api.getState().undo(owner.modelId);
        write(withDamagedFacts(slot()));
        await rebuild();
        assert.ok(edit(), 'the guest is refused while the facts are damaged');
        if (how === 'an edit') assert.equal(move(1200500), null);
        else owner.api.getState()[how === 'an undo' ? 'undo' : 'redo'](owner.modelId);
        const northings = how === 'an undo' ? 1200000 : 1200500;
        assert.deepEqual(position(slot()), [2600000, northings, 430], 'the owner wrote readable facts');
        const seen = extractGeoreferencingOnDemand(state().models.get(modelId)!.ifcDataStore!)?.mapConversion;
        assert.deepEqual([seen?.eastings, seen?.northings, seen?.orthogonalHeight], [2600000, northings, 430], 'the guest sees them');
        assert.equal(edit(), null);
        assert.deepEqual(position(slot()), [2600100, northings, 430]);
      } finally { owner.leave(); }
    });
  });
}

it('one\'s own undo in a room is not taken for a change of somebody else: it can be redone', async () => {
  await asGuest(unchanged, ({ edit, slot, state, modelId }) => {
    assert.equal(edit(), null);
    state().undo(modelId);
    assert.deepEqual(position(slot()), [2600000, 1200000, 430]);
    assert.ok(!state().collabGeometryNotice, 'no collaborator is reported');
    state().redo(modelId);
    assert.deepEqual(position(slot()), [2600100, 1200000, 430]);
  });
});

it('a room that said "no position" and then has damaged facts refuses a first position before the next rebuild', async () => {
  await asGuest((slot) => ({ ...slot, spatialContext: { ...(slot.spatialContext as SlotRecord), georeferencing: null } }), ({ edit, slot, write }) => {
    write(withDamagedFacts(slot()));
    const before = JSON.stringify(slot());
    assert.equal(edit()?.message?.labelKey, 'properties.georef.unknownInRoom');
    assert.equal(JSON.stringify(slot()), before);
  });
});

for (const damaged of [Number.NaN, Number.POSITIVE_INFINITY]) {
  it(`${damaged} in place of "no position" is damaged, not unchanged, and "no position" again repairs it, both before the next rebuild`, async () => {
    const facts = (slot: SlotRecord, georeferencing: unknown): SlotRecord =>
      ({ ...slot, spatialContext: { ...(slot.spatialContext as SlotRecord), georeferencing } });
    await asGuest((slot) => facts(slot, null), ({ edit, slot, write }) => {
      write(facts(slot(), damaged));
      const before = slot();
      assert.equal(edit()?.message?.labelKey, 'properties.georef.unknownInRoom');
      assert.equal(slot(), before, 'nothing is published');
      write(facts(slot(), null));
      assert.equal(edit(), null, 'the guest can give the model a position again');
      assert.equal(position(slot())[0], 2600100);
    });
  });
}
