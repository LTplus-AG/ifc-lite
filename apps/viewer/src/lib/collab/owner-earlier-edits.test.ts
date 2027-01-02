/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What others changed in a room before the owner's viewer listened (#15607).
 *
 * The owner shares through the real `startCollab` with the real seed. Someone else edits a copy of the document while
 * the seed waits for its confirmation, or while the owner is away; the rooms are kept in IndexedDB in between.
 */

import 'fake-indexeddb/auto';
import { register } from 'node:module';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

register('../../test/collab-session-race-hook.mjs', import.meta.url);

import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { useViewerStore } from '@/store';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records.js';
import { roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { entityForPath } from './entity-paths.js';
import { roomSlotPath, roomSlotRef } from './model-slot-ref.js';

const PATH = roomSlotPath(roomSlotRef(0), '3cUkl32yn9qRSPvBJVyWYp'), ADDED = roomSlotPath(roomSlotRef(0), '2zUkl32yn9qRSPvBJVyWYq');
const hook = globalThis as { __collabSessionCreated?: (session: CollabSession) => void; __collabCreateHold?: () => void };
const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
const text = (value: string) => ({ type: 'IfcLabel', value });
const SETS = [
  "#90=IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL('Old'),$);", "#91=IFCPROPERTYSINGLEVALUE('Note',$,IFCLABEL('Old'),$);",
  "#92=IFCPROPERTYSET('0pset00000000000000000',$,'Pset_Own',$,(#90,#91));",
  "#93=IFCRELDEFINESBYPROPERTIES('0relps0000000000000000',$,$,$,(#50),#92);",
].join('\n');

let session: CollabSession | undefined;

/** The owner shares the open model; `meanwhile` runs when everything is sent and the relay is asked about it. */
async function share(roomId: string, meanwhile?: () => void): Promise<void> {
  hook.__collabSessionCreated = (created) => { session = created; };
  let waiting = meanwhile;
  const stop = useViewerStore.subscribe(({ collabSeedPhase }) => {
    if (collabSeedPhase !== 'confirming' || !waiting) return;
    const run = waiting;
    waiting = undefined;
    run();
  });
  const { ifcDataStore, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
  try {
    await state().startCollab({ roomId, role: 'admin', seed: { models: [{
      modelId: WALL_MODEL, name: 'fixture.ifc', store: ifcDataStore!, isIfcx: false, meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
    }] } });
  } finally { stop(); }
  assert.equal(waiting, undefined, 'the seed got as far as asking the relay');
  assert.ok(state().collabSession, 'the owner is in the room');
}

/** Someone else edits the room; the owner's document gets it as one change. */
function someoneElse(edit: (doc: RoomDoc) => void): void {
  assert.ok(session);
  const doc = session.doc as RoomDoc, copy: RoomDoc = collab.createCollabDoc();
  roomYjs.applyUpdate(copy, roomYjs.encodeStateAsUpdate(doc));
  copy.transact(() => edit(copy));
  roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(copy));
}

const view = () => state().getMutationView(WALL_MODEL)!;
/** `Name` is slot 2: a room edit of an attribute with an IFC slot is written by position. */
const nameEdit = () => view().getPositionalMutationsForEntity(WALL)?.get(2);
const note = (name: string) => view().getPropertyValue(WALL, 'Pset_Own', name);
const added = () => entityForPath(state().models.get(WALL_MODEL)!.ifcDataStore!, ADDED);

beforeEach(async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1, (step) => step.replace('ENDSEC;\nEND-ISO', `${SETS}\nENDSEC;\nEND-ISO`));
  // As the app makes it: this view reads the sets of the file too.
  useViewerStore.setState({ mutationViews: new Map(), storeEditors: new Map() });
  modelEditTarget(state(), WALL_MODEL);
  assert.deepEqual([note('Status'), note('Note')], ['Old', 'Old']);
});
afterEach(() => {
  state().stopCollab();
  delete hook.__collabSessionCreated;
  delete hook.__collabCreateHold;
  session = undefined;
  useViewerStore.setState({ ...initial, storeEditors: new Map() }, true);
});

describe('edits by others that come before the owner listens (#15607)', () => {
  it('while the seed waits for its confirmation: a name, a property, a quantity, a deleted property and a new wall', async () => {
    await share(`earlier-${crypto.randomUUID()}`, () => someoneElse((doc) => {
      collab.setAttribute(doc, PATH, 'bsi::ifc::prop::Name', 'New');
      collab.setPropertyValue(doc, PATH, 'Pset_Own', 'Status', text('New'));
      collab.deletePropertyValue(doc, PATH, 'Pset_Own', 'Note');
      collab.setQuantityValue(doc, PATH, 'Qto_New', 'Length', 4, { type: 'IfcQuantityLength' });
      collab.createEntity(doc, ADDED, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::prop::Name': 'Added' } });
    }));
    assert.equal(nameEdit(), 'New');
    assert.equal(note('Status'), 'New');
    assert.equal(note('Note'), null);
    const [length] = view().getQuantitiesForEntity(WALL).find(({ name }) => name === 'Qto_New')?.quantities ?? [];
    assert.deepEqual([length?.name, length?.value, length?.type], ['Length', 4, QuantityType.Length]);
    assert.notEqual(added(), null);
  });

  it('while the owner is away: the same room is shared again with the model as it was', async () => {
    const roomId = `earlier-${crypto.randomUUID()}`;
    await share(roomId);
    // Not mirrored to the owner's view: it is a change the document has and this model does not.
    const doc = session!.doc as RoomDoc;
    doc.transact(() => {
      collab.setAttribute(doc, PATH, 'bsi::ifc::prop::Name', 'New');
      collab.deletePropertyValue(doc, PATH, 'Pset_Own', 'Status');
      collab.setPropertyValue(doc, PATH, 'Pset_Own', 'Note', text('New'));
    });
    const held = roomYjs.encodeStateAsUpdate(doc);
    state().stopCollab();
    await shareAgain(roomId, held);
    assert.equal(nameEdit(), 'New');
    assert.equal(note('Status'), null);
    assert.equal(note('Note'), 'New');
  });

  it('leaves what the owner edited meanwhile, and takes the rest', async () => {
    await share(`earlier-${crypto.randomUUID()}`, () => {
      someoneElse((doc) => {
        collab.setPropertyValue(doc, PATH, 'Pset_Own', 'Status', text('Theirs'));
        collab.setPropertyValue(doc, PATH, 'Pset_Own', 'Note', text('Theirs'));
      });
      view().setProperty(WALL, 'Pset_Own', 'Status', 'Mine', PropertyValueType.Label);
    });
    assert.equal(note('Status'), 'Mine');
    assert.equal(note('Note'), 'Theirs');
  });

  it('keeps the owner\'s value when someone else empties the set, and takes the other deletion', async () => {
    await share(`earlier-${crypto.randomUUID()}`, () => {
      someoneElse((doc) => {
        collab.deletePropertyValue(doc, PATH, 'Pset_Own', 'Status');
        collab.deletePropertyValue(doc, PATH, 'Pset_Own', 'Note');
      });
      view().setProperty(WALL, 'Pset_Own', 'Note', 'Mine', PropertyValueType.Label);
    });
    assert.equal(note('Note'), 'Mine');
    assert.equal(note('Status'), null);
  });

  it('keeps the owner\'s value when someone else empties the set and fills it again, and takes the rest', async () => {
    await share(`earlier-${crypto.randomUUID()}`, () => {
      someoneElse((doc) => {
        collab.deletePropertyValue(doc, PATH, 'Pset_Own', 'Status');
        collab.deletePropertyValue(doc, PATH, 'Pset_Own', 'Note');
        collab.setPropertyValue(doc, PATH, 'Pset_Own', 'Note', text('Theirs'));
        collab.setPropertyValue(doc, PATH, 'Pset_Own', 'More', text('Theirs'));
      });
      view().setProperty(WALL, 'Pset_Own', 'Note', 'Mine', PropertyValueType.Label);
    });
    assert.equal(note('Note'), 'Mine');
    assert.equal(note('Status'), null);
    assert.equal(note('More'), 'Theirs');
  });

  it('keeps the owner\'s value when the set was emptied while the owner was away', async () => {
    const roomId = `earlier-${crypto.randomUUID()}`;
    await share(roomId);
    const doc = session!.doc as RoomDoc;
    doc.transact(() => {
      collab.deletePropertyValue(doc, PATH, 'Pset_Own', 'Status');
      collab.deletePropertyValue(doc, PATH, 'Pset_Own', 'Note');
    });
    const held = roomYjs.encodeStateAsUpdate(doc);
    state().stopCollab();
    view().setProperty(WALL, 'Pset_Own', 'Note', 'Mine', PropertyValueType.Label);
    await shareAgain(roomId, held);
    assert.equal(note('Note'), 'Mine');
    assert.equal(note('Status'), null);
  });

  it('counts an edit the owner makes while the room connects as not in the seed', async () => {
    hook.__collabCreateHold = () => { view().setProperty(WALL, 'Pset_Own', 'Status', 'Mine', PropertyValueType.Label); };
    await share(`earlier-${crypto.randomUUID()}`, () => someoneElse((doc) => {
      collab.setPropertyValue(doc, PATH, 'Pset_Own', 'Status', text('Theirs'));
      collab.setPropertyValue(doc, PATH, 'Pset_Own', 'Note', text('Theirs'));
    }));
    assert.equal(note('Status'), 'Mine');
    assert.equal(note('Note'), 'Theirs');
  });

  it('writes nothing into the owner\'s model when nobody changed anything, on a first and a second share', async () => {
    const roomId = `earlier-${crypto.randomUUID()}`;
    await share(roomId);
    const first = roomYjs.encodeStateAsUpdate(session!.doc as RoomDoc);
    assert.equal(view().getMutationCount(), 0);
    state().stopCollab();
    await shareAgain(roomId, first);
    assert.equal(view().getMutationCount(), 0);
  });
});

/** Share into a room that already holds `update`, as the relay would send it. */
async function shareAgain(roomId: string, update: Uint8Array): Promise<void> {
  hook.__collabSessionCreated = (created) => {
    session = created;
    roomYjs.applyUpdate(created.doc as RoomDoc, update);
  };
  const { ifcDataStore, geometryResult, idOffset } = state().models.get(WALL_MODEL)!;
  await state().startCollab({ roomId, role: 'admin', seed: { models: [{
    modelId: WALL_MODEL, name: 'fixture.ifc', store: ifcDataStore!, isIfcx: false, meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
  }] } });
  assert.ok(state().collabSession, 'the owner is in the room again');
}
