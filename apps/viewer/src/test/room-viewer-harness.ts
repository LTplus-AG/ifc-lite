/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer store in a shared room, for tests of what its edits are for everyone else.
 *
 * Real parts throughout: a file is shared by the owner's own seed, the store joins through its own `startCollab` and
 * edits through its own actions, and others build their model from the document. Only the transport is replaced.
 */

import 'fake-indexeddb/auto';
import { register } from 'node:module';
import assert from 'node:assert/strict';

register('./collab-session-race-hook.mjs', import.meta.url);

import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import { StepExporter } from '@ifc-lite/export';
import { deleteRemoteOverlayEntity } from '@/lib/collab/remote-entity-delete.js';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { collabAttemptApis } from '@/lib/collab/session-attempt.js';
import { placementIntoSource } from '@/lib/collab/placement-into-file.js';
import { StoreEditor, MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records.js';
import { entityForPath, registerStoreSlot } from '@/lib/collab/entity-paths.js';
import { roomSlotPath, roomSlotRef } from '@/lib/collab/model-slot-ref.js';
import { applyRemoteAttribute, attachRemoteApply } from '@/lib/collab/mutation-bridge.js';
import { applyRemoteQuantity } from '@/lib/collab/remote-apply-sets.js';
import { createRemoteOverlayEntity } from '@/lib/collab/remote-entity-create.js';
import { fakeSession, joiner, ownerShare, roomYjs, type RoomDoc } from './collab-room-harness.js';
import { fixtureModel, fixtureModels } from './store-fixture.js';

const SLOT = roomSlotRef(0);
const hook = globalThis as { __collabSessionCreated?: (session: CollabSession) => void };
const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
let rooms = 0;

/** Where the room has the element with this GlobalId. */
export const roomPath = (guid: string) => roomSlotPath(SLOT, guid);

/** A STEP file with these records. */
export const stepFile = (records: readonly string[], schema = 'IFC4') => [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('walls.ifc','',(''),(''),'','','');",
  `FILE_SCHEMA(('${schema}'));`, 'ENDSEC;', 'DATA;', ...records, 'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

export const parseStep = (text: string) =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).slice().buffer as ArrayBuffer, { disableWorkerScan: true });

/** Someone else in the room; `now` brings them up to date and returns their model. */
export function person(doc: RoomDoc, blobs: collab.BlobStore) {
  const copy: RoomDoc = collab.createCollabDoc();
  const { reconstructor, store, notices } = joiner(copy, blobs, 'person');
  return {
    async now(warning?: RegExp): Promise<IfcDataStore> {
      notices.length = 0;
      roomYjs.applyUpdate(copy, roomYjs.encodeStateAsUpdate(doc));
      await reconstructor.reconstruct();
      if (warning) assert.match(notices.join('\n'), warning);
      else assert.deepEqual(notices, []);
      const model = [...store.get().models.values()][0]?.ifcDataStore;
      assert.ok(model);
      return model;
    },
  };
}

/** The owner's model on their own computer; `follow` gives it what others did in the room since. */
function ownerModel(own: IfcDataStore, owners: RoomDoc) {
  const view = new MutablePropertyView(own.properties, 'owner'), refused: string[] = [], refuse = (reason: string) => { refused.push(reason); };
  attachRemoteApply(collabAttemptApis(collab).doc, fakeSession(owners), () => ({ modelId: 'owner', store: own }), {
    isLocallyDeleted: () => false, onRejectedWrite: refuse,
    onProperty: (_model, id, pset, prop, value, type, dataType, unit) => { view.setProperty(id, pset, prop, value, type, unit === undefined ? null : unit, false, dataType); },
    onPropertyDelete: (_model, id, pset, prop) => { view.deleteProperty(id, pset, prop); },
    onQuantity: (_model, id, qset, qty, value, declaration) => { const reason = applyRemoteQuantity(view, own, id, qset, qty, value, declaration); if (reason) refuse(reason); },
    onQuantityDelete: (_model, id, qset, qty) => { view.deleteQuantity(id, qset, qty); },
    onQsetDelete: (_model, id, qset) => { view.deleteQuantitySet(id, qset); },
    onAttribute: (_model, id, name, value) => { const reason = applyRemoteAttribute(view, own, id, name, value); if (reason) refuse(reason); },
    onEntityDelete: (_model, id) => { deleteRemoteOverlayEntity(own, view, id); },
    onPlacement: (_model, id, placement) => {
      assert.ok(placementIntoSource({ dataStore: own, movesAlongModel: true }, view, new StoreEditor(own, view), id, placement, undefined, false));
    },
    onEntityCreate: (target, path, ifcClass, attributes, source) => createRemoteOverlayEntity(target.store, view, path, ifcClass, attributes, refuse, source),
  });
  return {
    view,
    follow: (doc: RoomDoc, warning?: RegExp) => {
      refused.length = 0;
      roomYjs.applyUpdate(owners, roomYjs.encodeStateAsUpdate(doc));
      if (warning) {
        assert.match(refused.join('\n'), warning);
      } else assert.deepEqual(refused, [], 'the owner takes all of it');
    },
  };
}

/** The viewer store in a room where `file` was shared: as someone who joined, or with the file itself open, as the owner. */
export async function joinRoom(file: string, { owner = false, schema = 'IFC4', shared = file, initialDoc, beforeJoin, changeRoom, seededRoom }: {
  owner?: boolean; schema?: 'IFC2X3' | 'IFC4' | 'IFC4X3';
  /** Open a seeded room in another viewer with independent local edits. */
  seededRoom?: { update: Uint8Array; blobs: collab.BlobStore };
  /** What the room got of the file, when the owner had edited it before. */
  shared?: string;
  /** Existing room state to attach to instead of seeding a new room. */
  initialDoc?: Uint8Array;
  /** Extra room state present before this viewer joins. */
  beforeJoin?: (doc: RoomDoc) => void;
  /** Changes the room after the file was shared and before anyone joins. */
  changeRoom?: (doc: RoomDoc) => void;
} = {}) {
  const own = await parseStep(file), owners: RoomDoc = collab.createCollabDoc();
  // The store the viewer itself takes without a server, so that it finds what the owner uploads.
  const blobs = seededRoom?.blobs ?? await collab.createIndexedDbBlobStore();
  registerStoreSlot(own, SLOT);
  if (seededRoom) {
    roomYjs.applyUpdate(owners, seededRoom.update);
  } else {
    const seeded = shared === file ? own : await parseStep(shared);
    if (initialDoc) roomYjs.applyUpdate(owners, initialDoc);
    if (seeded !== own) registerStoreSlot(seeded, SLOT);
    await ownerShare(owners, blobs, [{
      modelId: 'owner', name: 'walls.ifc', store: seeded, isIfcx: false, meshes: [], idOffset: 0,
      schemaVersion: schema, fileName: 'walls.ifc', portableStepSource: new TextEncoder().encode(shared),
    }], new Map([['owner', SLOT]]));
  }
  beforeJoin?.(owners);
  changeRoom?.(owners);
  const owned = owner ? undefined : ownerModel(own, owners);
  let session!: CollabSession;
  hook.__collabSessionCreated = (created) => {
    session = created;
    roomYjs.applyUpdate(created.doc as RoomDoc, roomYjs.encodeStateAsUpdate(owners));
  };
  // Editors are put into the maps in place, so without new ones the owner's model would get those of the room before.
  useViewerStore.setState({
    mutationViews: new Map(), storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(), mutationBatchTags: new Map(),
    removedNewEntities: new Map(), removedMeshes: new Map(),
  });
  await state().startCollab({ roomId: `viewer-${++rooms}`, role: 'editor' });
  if (owner) {
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel('owner'), ifcDataStore: own, schemaVersion: schema }), collabRoomModels: new Map([['owner', SLOT]]),
    });
  }
  const modelId = [...state().collabRoomModels.keys()][0];
  assert.ok(modelId, 'joined');
  modelEditTarget(state(), modelId);
  useViewerStore.setState({ editEnabled: true });
  const doc = session.doc as RoomDoc;
  return {
    doc, blobs, modelId,
    store: () => state().models.get(modelId)!.ifcDataStore!,
    id: (guid: string) => entityForPath(state().models.get(modelId)!.ifcDataStore!, roomPath(guid))!,
    /** Waits until this model was built again after a change to the room, as it is a moment after each. */
    rebuilt: async () => {
      const model = () => state().models.get(modelId)!.ifcDataStore!, before = model();
      for (const end = Date.now() + 30_000; model() === before;) {
        assert.ok(Date.now() < end, 'the model was not built again');
        await new Promise((next) => setTimeout(next, 20));
      }
      modelEditTarget(state(), modelId);
    },
    /** The IFC file the owner saves now. */
    file: async (warning?: RegExp, incoming = doc) => {
      owned?.follow(incoming, warning);
      const view = owned?.view ?? state().mutationViews.get(modelId)!;
      if (warning) {
        const result = await exportModelStep({
          modelId: 'owner', dataStore: own, mutationView: view, options: { schema, applyMutations: true }, scheduleState: null,
        });
        assert.match(result.stats.warnings.join('\n'), warning);
        return parseStep(typeof result.content === 'string' ? result.content : new TextDecoder().decode(result.content));
      }
      return parseStep(new TextDecoder().decode(new StepExporter(own, view).export({ schema, applyMutations: true }).content as Uint8Array));
    },
    /** Someone who is in the room from now on. */
    person: () => person(doc, blobs),
    /** The model of someone who joins now. */
    late: () => person(doc, blobs).now(),
  };
}

/** Leave the room and bring the store back to what it was. */
export function leaveRoom(): void {
  state().stopCollab();
  delete hook.__collabSessionCreated;
  // The store fills `storeEditors` in place, so `initial` holds the last test's editor.
  useViewerStore.setState({ ...initial, storeEditors: new Map() }, true);
}
