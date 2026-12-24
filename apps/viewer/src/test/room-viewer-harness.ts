/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer store in a shared room, for tests of what its edits are for everyone else.
 *
 * Real parts throughout: a file is shared by the owner's own seed, the store joins through its own `startCollab` and
 * edits through its own actions, and others build their model from the document. Only the transport is replaced.
 */

import { register } from 'node:module';
import assert from 'node:assert/strict';

register('./collab-session-race-hook.mjs', import.meta.url);

import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records.js';
import { entityForPath, registerStoreSlot } from '@/lib/collab/entity-paths.js';
import { roomSlotPath, roomSlotRef } from '@/lib/collab/model-slot-ref.js';
import { joiner, ownerShare, roomYjs, type RoomDoc } from './collab-room-harness.js';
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
export function person(doc: RoomDoc, blobs: collab.MemoryBlobStore) {
  const copy: RoomDoc = collab.createCollabDoc();
  const { reconstructor, store, notices } = joiner(copy, blobs, 'person');
  return {
    async now(): Promise<IfcDataStore> {
      roomYjs.applyUpdate(copy, roomYjs.encodeStateAsUpdate(doc));
      await reconstructor.reconstruct();
      assert.deepEqual(notices, []);
      const model = [...store.get().models.values()][0]?.ifcDataStore;
      assert.ok(model);
      return model;
    },
  };
}

/** The viewer store in a room where `file` was shared: as someone who joined, or with the file itself open, as the owner.
 * `shared` is what the room got of it, when the owner had edited it before. */
export async function joinRoom(file: string, { owner = false, schema = 'IFC4', shared = file }: { owner?: boolean; schema?: 'IFC4' | 'IFC2X3'; shared?: string } = {}) {
  const own = await parseStep(file), seeded = shared === file ? own : await parseStep(shared), owners: RoomDoc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
  for (const store of new Set([own, seeded])) registerStoreSlot(store, SLOT);
  await ownerShare(owners, blobs, [{
    modelId: 'owner', name: 'walls.ifc', store: seeded, isIfcx: false, meshes: [], idOffset: 0,
    schemaVersion: schema, fileName: 'walls.ifc', portableStepSource: new TextEncoder().encode(shared),
  }], new Map([['owner', SLOT]]));
  let session!: CollabSession;
  hook.__collabSessionCreated = (created) => {
    session = created;
    roomYjs.applyUpdate(created.doc as RoomDoc, roomYjs.encodeStateAsUpdate(owners));
  };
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
  useViewerStore.setState(initial, true);
}
