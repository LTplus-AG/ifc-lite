/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14822: an attribute edited by name in a shared room went into the document under a name nobody reads, so everyone
 * who built the model afterwards saw the old value.
 *
 * Real parts throughout: the viewer store joins through its own `startCollab` and edits through its own actions, and
 * someone else builds the model from the document. Only the transport is replaced.
 */

import 'fake-indexeddb/auto';
import { register } from 'node:module';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

register('../../test/collab-session-race-hook.mjs', import.meta.url);

import * as collab from '@ifc-lite/collab';
import type { CollabSession } from '@ifc-lite/collab';
import { PropertyValueType } from '@ifc-lite/data';
import { MergedExporter, StepExporter } from '@ifc-lite/export';
import { EntityExtractor, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { getLocale, registerLocale, setLocale } from '@/i18n/registry.js';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { shownWarning } from '@/lib/export/shown-warning.js';
import { useViewerStore } from '@/store';
import { revertedMutationIds } from '@/store/slices/mutation-inverse-registry.js';
import { modelEditTarget, recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { joiner, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { createModelMutationView } from '@/utils/model-mutation-view.js';
import { entityForPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotPath, roomSlotRef } from './model-slot-ref.js';
import { applyRemoteAttribute } from './mutation-bridge.js';
import { registerRoomSymbolicSource } from './room-symbolic-source.js';
import { mergedOmissions, roomMergeInput } from './room-merged-export.js';
import { roomStepExportSource } from './room-step-export.js';
import { unsentEdits } from './sent-edits.js';

const SLOT = roomSlotRef(0);
const SITE = '0site00000000000000000';
const WALL = '0wall00000000000000000', STOREY = '0storey000000000000000';
const STEP = [
  'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('walls.ifc','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  "#70=IFCGEOMETRICREPRESENTATIONCONTEXT('Second','Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  `#30=IFCBUILDINGSTOREY('${STOREY}',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);`,
  `#50=IFCWALL('${WALL}',$,'Wall','As drawn','Type A',$,$,$,$);`,
  `#60=IFCSITE('${SITE}',$,'Site',$,$,$,$,$,.ELEMENT.,(47,22,0),(8,33,0),$,$,$);`,
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#60));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50),#30);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

const hook = globalThis as { __collabSessionCreated?: (session: CollabSession) => void };
const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
const path = (guid: string) => roomSlotPath(SLOT, guid);
const names = ['Name', 'Description', 'ObjectType'] as const;
let rooms = 0;

const parse = (text: string) => new IfcParser().parseColumnar(new TextEncoder().encode(text).slice().buffer as ArrayBuffer, { disableWorkerScan: true });

/** A room the owner has just shared. */
async function ownersRoom() {
  const store = await parse(STEP), doc: RoomDoc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
  registerStoreSlot(store, SLOT);
  await ownerShare(doc, blobs, [{
    modelId: 'owner', name: 'walls.ifc', store, isIfcx: false, meshes: [], idOffset: 0,
    schemaVersion: 'IFC4', fileName: 'walls.ifc', portableStepSource: new TextEncoder().encode(STEP),
  }], new Map([['owner', SLOT]]));
  return { doc, blobs, store };
}

/** What someone who joins now has as their model. */
async function late({ doc, blobs }: { doc: RoomDoc; blobs: collab.MemoryBlobStore }) {
  const copy: RoomDoc = collab.createCollabDoc();
  roomYjs.applyUpdate(copy, roomYjs.encodeStateAsUpdate(doc));
  const { reconstructor, store, notices } = joiner(copy, blobs, 'late');
  await reconstructor.reconstruct();
  assert.deepEqual(notices, []);
  const model = [...store.get().models.values()][0].ifcDataStore!;
  return {
    model,
    /** Name, Description and ObjectType, in the table and in the full record. */
    wall: () => {
      const id = entityForPath(model, path(WALL))!, { entities } = model;
      const shown = [entities.getName(id), entities.getDescription(id), entities.getObjectType(id)];
      const record = model.getEntity(id)!.attributes;
      assert.deepEqual([2, 3, 4].map((slot) => record[slot] ?? ''), shown, 'table and record agree');
      return shown;
    },
  };
}

/** The viewer store as someone in that room: someone who joined, or with the file itself open, as the owner has. */
async function join({ owner = false } = {}) {
  const { doc: owners, blobs, store } = await ownersRoom();
  let session!: CollabSession;
  hook.__collabSessionCreated = (created) => {
    session = created;
    roomYjs.applyUpdate(created.doc as RoomDoc, roomYjs.encodeStateAsUpdate(owners));
  };
  await state().startCollab({ roomId: `attributes-${++rooms}`, role: 'editor' });
  if (owner) useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('owner'), ifcDataStore: store }), collabRoomModels: new Map([['owner', SLOT]]) });
  const modelId = [...state().collabRoomModels.keys()][0];
  assert.ok(modelId, 'joined');
  modelEditTarget(state(), modelId);
  useViewerStore.setState({ editEnabled: true });
  const id = (guid: string) => entityForPath(state().models.get(modelId)!.ifcDataStore!, path(guid))!;
  const doc = session.doc as RoomDoc;
  return {
    doc, blobs, modelId, id,
    edit: (name: string, value: string, before?: string, guid = WALL) => state().setAttribute(modelId, id(guid), name, value, before),
    late: () => late({ doc, blobs }),
  };
}

const attributes = (doc: RoomDoc, guid = WALL) => collab.entityToJSON(collab.getEntity(doc, path(guid))!).attributes;

afterEach(() => {
  state().stopCollab();
  delete hook.__collabSessionCreated;
  useViewerStore.setState(initial, true);
});

async function exported(model: IfcDataStore): Promise<string> {
  const source = roomStepExportSource(model, undefined, 'late');
  assert.ok(source);
  const { content } = await new StepExporter(source.dataStore, source.mutationView).exportAsync({ schema: 'IFC4', applyMutations: true, includeGeometry: true });
  return typeof content === 'string' ? content : new TextDecoder().decode(content);
}

async function roomWithEditedLatitude() {
  const room = await join({ owner: true });
  const latitude = [46, 57, 8, 123456];
  recordModellingCommit(useViewerStore, room.modelId, editor =>
    editor.setPositionalAttribute(room.id(SITE), 9, latitude));
  assert.deepEqual(attributes(room.doc, SITE)['bsi::ifc::prop::RefLatitude'], latitude);
  return room;
}

it('keeps a positional RefLatitude list when a late joiner saves (#15337)', async () => {
  const room = await roomWithEditedLatitude();
  const { model } = await room.late();
  const step = await exported(model);
  assert.match(step, /#60=IFCSITE\([^;]*,\(46,57,8,123456\),\(8,33,0\),/);
  const reopened = await parse(step);
  const site = reopened.entityIndex.byId.get(60);
  assert.ok(site);
  const extractor = new EntityExtractor(reopened.source);
  const siteAttributes = reopened.getEntity(60)!.attributes;
  assert.deepEqual(siteAttributes[9], [46, 57, 8, 123456]);
  assert.deepEqual(siteAttributes[10], [8, 33, 0]);
  // Both integers and STEP references decode to numbers. Neither angle may contain references.
  assert.deepEqual(extractor.referencesInList(site, 9), []);
  assert.deepEqual(extractor.referencesInList(site, 10), []);
});

it('saves a newer local change after a peer update and preserves lists through a late join (#15337)', async () => {
  const room = await join({ owner: true });
  const target = modelEditTarget(state(), room.modelId)!;
  // The compact wall table seeds the room. The portable STEP record also carries the unedited ObjectType.
  const wallId = room.id(WALL), objectType = 'bsi::ifc::prop::ObjectType';
  const initialType = target.dataStore.entities.getObjectType(wallId);
  assert.equal(target.dataStore.getEntity(wallId)?.attributes[4], 'Type A');
  assert.equal(attributes(room.doc)[objectType], initialType || undefined);
  const project = '0proj00000000000000000';
  assert.ok(room.edit('RepresentationContexts', '(#7,#70)', undefined, project));
  const peer = collab.createCollabDoc();
  roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(room.doc));
  const description = 'bsi::ifc::prop::Description', latitude = 'bsi::ifc::prop::RefLatitude';
  const longitude = 'bsi::ifc::prop::RefLongitude';
  collab.setAttribute(peer, path(WALL), description, 'From peer');
  collab.setAttribute(peer, path(SITE), latitude, [45, 12, 3]);
  collab.setAttribute(peer, path(SITE), longitude, [9, 10, 11]);
  roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(peer));

  // Prove the live viewer actually received the earlier positional edits before replacing them.
  assert.equal(target.view.getPositionalMutationsForEntity(wallId)?.get(3), 'From peer');
  assert.deepEqual(target.view.getPositionalMutationsForEntity(room.id(SITE))?.get(9), [45, 12, 3]);
  const newest = [46, 57, 8, 123456];
  assert.ok(room.edit('Description', 'From owner', 'From peer'));
  recordModellingCommit(useViewerStore, room.modelId, editor =>
    editor.setPositionalAttribute(room.id(SITE), 9, newest));

  async function checkSave(dataStore: IfcDataStore, modelId: string, text: string, angle: number[],
    mutationView?: ReturnType<typeof createModelMutationView>) {
    const { content, stats } = await exportModelStep({
      dataStore, modelId, mutationView, scheduleState: null,
      options: { schema: 'IFC4', applyMutations: true, includeGeometry: true },
    });
    assert.deepEqual(stats.warnings.filter(w => /Description|RefLatitude|RefLongitude|RepresentationContexts/.test(w)), []);
    const saved = await parse(typeof content === 'string' ? content : new TextDecoder().decode(content));
    assert.deepEqual(saved.getEntity(50)?.attributes.slice(2, 5), ['Wall', text, 'Type A']);
    const site = saved.entityIndex.byId.get(60), projectRecord = saved.entityIndex.byId.get(1);
    assert.ok(site && projectRecord);
    assert.deepEqual(saved.getEntity(60)?.attributes[9], angle);
    assert.deepEqual(saved.getEntity(60)?.attributes[10], [9, 10, 11]);
    // The parser decodes both integers and references to numbers. Check the actual STEP tokens too.
    const extractor = new EntityExtractor(saved.source);
    assert.deepEqual(extractor.referencesInList(site, 9), []);
    assert.deepEqual(extractor.referencesInList(site, 10), []);
    assert.deepEqual(extractor.referencesInList(projectRecord, 7), [7, 70]);
    for (const id of [7, 70]) assert.equal(saved.getEntity(id)?.type, 'IFCGEOMETRICREPRESENTATIONCONTEXT');
  }

  await checkSave(target.dataStore, room.modelId, 'From owner', newest, target.view);
  roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(room.doc));
  assert.equal(attributes(peer)[description], 'From owner');
  assert.equal(attributes(peer)[objectType], initialType || undefined);
  assert.deepEqual(attributes(peer, SITE)[latitude], newest);
  assert.deepEqual(attributes(peer, SITE)[longitude], [9, 10, 11]);

  // This joiner gets only the peer's current document and blobs, with no earlier edit history.
  const guest = await late({ doc: peer, blobs: room.blobs });
  assert.deepEqual(guest.wall(), ['Wall', 'From owner', initialType]);
  await checkSave(guest.model, 'late', 'From owner', newest);

  // Save again before publishing the guest's own edits. The snapshot still contains the owner's values.
  const view = createModelMutationView(guest.model, 'late');
  const guestAngle = [44, 2, 1];
  view.setAttribute(entityForPath(guest.model, path(WALL))!, 'Description', 'From guest', 'From owner');
  view.setPositionalAttribute(entityForPath(guest.model, path(SITE))!, 9, guestAngle);
  await checkSave(guest.model, 'late', 'From guest', guestAngle, view);
});

it('keeps the file latitude and warns once when the room lost the earlier list (#15337)', async () => {
  const room = await roomWithEditedLatitude();
  assert.ok(room.edit('RefLatitude', 'x', undefined, SITE));
  assert.equal(attributes(room.doc, SITE)['bsi::ifc::prop::RefLatitude'], 'x');
  const { model } = await room.late();
  const source = roomStepExportSource(model, undefined, 'late');
  assert.ok(source);
  const { content, stats } = new StepExporter(source.dataStore, source.mutationView).export({ schema: 'IFC4' });
  assert.match(new TextDecoder().decode(content), /#60=IFCSITE\([^;]*,\(47,22,0\),\(8,33,0\),/);
  const warnings = stats.warnings.filter(line => line.includes('RefLatitude not written'));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /earlier (list )?value may be missing/i);
});

describe('attributes edited in a shared room (#14822)', () => {
  it('reach everyone who builds the model afterwards, as do undo and redo', async () => {
    const room = await join();
    const before = ['Wall', 'As drawn', 'Type A'], after = ['Renamed', 'As built', 'Type B'];
    names.forEach((name, i) => room.edit(name, after[i], before[i]));
    const { model, wall } = await room.late();
    assert.deepEqual(wall(), after);
    assert.match(await exported(model), /'Renamed','As built','Type B'/);
    for (const _ of names) state().undo(room.modelId);
    assert.deepEqual((await room.late()).wall(), before);
    for (const _ of names) state().redo(room.modelId);
    assert.deepEqual((await room.late()).wall(), after);
    assert.deepEqual(names.filter((name) => name in attributes(room.doc)), [], 'there is one value, in one place');
  });

  it('are gone for everyone when they are cleared, also from the exported file', async () => {
    const room = await join();
    room.edit('Description', '$', 'As drawn');
    const { model, wall } = await room.late();
    assert.deepEqual(wall().slice(0, 2), ['Wall', '']);
    assert.match(await exported(model), /'Wall',\$,'Type A'/);
  });

  it('stay numbers where the schema has one', async () => {
    const room = await join();
    room.edit('Elevation', '3.5', '0', STOREY);
    assert.equal(attributes(room.doc, STOREY)['bsi::ifc::prop::Elevation'], 3.5);
    room.edit('Name', '12', 'Level 0', STOREY);
    assert.equal(attributes(room.doc, STOREY)['bsi::ifc::prop::Name'], '12');
  });

  it('count in a room where an older viewer sent them, until someone writes a new value', async () => {
    const room = await join();
    // As that viewer sent them. The document has no order between these and the values of the file.
    collab.setAttribute(room.doc, path(WALL), 'Name', 'Older edit');
    collab.setAttribute(room.doc, path(WALL), 'Description', '$');
    // It also sent references, after the undo of a delete: numbers of records in its own file.
    collab.setAttribute(room.doc, path(WALL), 'ObjectPlacement', '#1');
    const { model, wall } = await room.late();
    assert.deepEqual(wall().slice(0, 2), ['Older edit', '']);
    assert.equal(model.getEntity(entityForPath(model, path(WALL))!)!.attributes[5] ?? null, null, 'no record of someone else');
    assert.match(await exported(model), /'Older edit',\$,'Type A'/);
    room.edit('Name', 'Newer edit', 'Older edit');
    assert.deepEqual((await room.late()).wall().slice(0, 2), ['Newer edit', '']);
    assert.equal('Name' in attributes(room.doc), false);
  });

  it('undoing an edit of a file attribute whose value is literal "$" restores "$" in the room doc instead of null (#14996 B2)', async () => {
    const dollarStep = STEP.replace("'As drawn'", () => "'$'");
    const store = await parse(dollarStep), doc: RoomDoc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    registerStoreSlot(store, SLOT);
    await ownerShare(doc, blobs, [{
      modelId: 'owner', name: 'walls.ifc', store, isIfcx: false, meshes: [], idOffset: 0,
      schemaVersion: 'IFC4', fileName: 'walls.ifc', portableStepSource: new TextEncoder().encode(dollarStep),
    }], new Map([['owner', SLOT]]));
    let session!: CollabSession;
    hook.__collabSessionCreated = (created) => {
      session = created;
      roomYjs.applyUpdate(created.doc as RoomDoc, roomYjs.encodeStateAsUpdate(doc));
    };
    await state().startCollab({ roomId: `attributes-${++rooms}`, role: 'editor' });
    useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('owner'), ifcDataStore: store }), collabRoomModels: new Map([['owner', SLOT]]) });
    modelEditTarget(state(), 'owner');
    useViewerStore.setState({ editEnabled: true });
    const wallId = entityForPath(store, path(WALL))!;
    assert.ok(wallId);
    assert.equal(store.getEntity(wallId)?.attributes[3], '$');

    state().setAttribute('owner', wallId, 'Description', 'Text', '$');
    const liveDoc = session.doc as RoomDoc;
    assert.equal(attributes(liveDoc)['bsi::ifc::prop::Description'], 'Text');

    state().undo('owner');
    assert.deepEqual(attributes(liveDoc)['bsi::ifc::prop::Description'], { literal: '$' }, 'room undo restores literal "$", not null');
    const rebuilt = await late({ doc: liveDoc, blobs });
    assert.match(await exported(rebuilt.model), /'Wall','\$','Type A'/);
  });

  it('undo and redo after a local edit replaces a peer positional literal "$" keep { literal: "$" } in both session and room (#14996, #15337)', async () => {
    const room = await join({ owner: true });
    const wallId = room.id(WALL);
    const view = state().getMutationView(room.modelId)!;

    // Peer writes literal '$' under the canonical room key; owner receives it as positional { literal: '$' } on slot 3.
    const peerDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(room.doc));
    collab.setAttribute(peerDoc, path(WALL), 'bsi::ifc::prop::Description', { literal: '$' });
    roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(peerDoc));
    assert.deepEqual(view.getPositionalMutationsForEntity(wallId)?.get(3), { literal: '$' });

    // Owner replaces the peer's literal '$' with 'Text'.
    const edit = room.edit('Description', 'Text', '$');
    assert.ok(edit);
    assert.equal(edit.oldFromFile, undefined);
    assert.deepEqual(edit.displacedAttribute, { index: 3, value: { literal: '$' } });
    assert.equal(attributes(room.doc)['bsi::ifc::prop::Description'], 'Text');

    // Undo restores positional { literal: '$' } locally and publishes { literal: '$' } (not null) to the room.
    state().undo(room.modelId);
    assert.deepEqual(view.getPositionalMutationsForEntity(wallId)?.get(3), { literal: '$' });
    assert.deepEqual(attributes(room.doc)['bsi::ifc::prop::Description'], { literal: '$' });
    assert.match(await exported((await room.late()).model), /'Wall','\$','Type A'/);

    // Redo writes 'Text' back locally and to the room; a second undo restores { literal: '$' } again.
    state().redo(room.modelId);
    assert.deepEqual(view.getAttributeMutationsForEntity(wallId), [{ name: 'Description', value: 'Text' }]);
    assert.equal(attributes(room.doc)['bsi::ifc::prop::Description'], 'Text');
    assert.match(await exported((await room.late()).model), /'Wall','Text','Type A'/);

    state().undo(room.modelId);
    assert.deepEqual(view.getPositionalMutationsForEntity(wallId)?.get(3), { literal: '$' });
    assert.deepEqual(attributes(room.doc)['bsi::ifc::prop::Description'], { literal: '$' });
    assert.match(await exported((await room.late()).model), /'Wall','\$','Type A'/);
  });
});

describe('an element of the file whose delete is undone in a shared room (#14773)', () => {
  it('is for everyone what it was, with the edits made in the room', async () => {
    const room = await join({ owner: true }), before = collab.entityToJSON(collab.getEntity(room.doc, path(WALL))!);
    room.edit('Name', 'Renamed', 'Wall');
    state().setProperty(room.modelId, room.id(WALL), 'Pset_Own', 'Status', 'New', PropertyValueType.Label);
    state().mirrorPlacementEdit(room.modelId, room.id(WALL), [1, 2, 0]);
    const edited = collab.entityToJSON(collab.getEntity(room.doc, path(WALL))!);
    assert.notDeepEqual(edited, before);
    assert.ok(state().removeEntity(room.modelId, room.id(WALL)));
    assert.equal(collab.hasEntity(room.doc, path(WALL)), false);
    assert.equal(entityForPath((await room.late()).model, path(WALL)), null);
    state().undo(room.modelId);
    assert.deepEqual(collab.entityToJSON(collab.getEntity(room.doc, path(WALL))!), edited);
    const { model, wall } = await room.late(), id = entityForPath(model, path(WALL))!;
    assert.equal(wall()[0], 'Renamed');
    assert.equal(model.spatialHierarchy?.elementToStorey.get(id), entityForPath(model, path(STOREY)));
    assert.equal(model.getProperties(id).find(({ name }) => name === 'Pset_Own')?.properties[0]?.value, 'New');
  });

  it('re-uploads stashed geometry on undo only when the deleted room record lacked geometry', async () => {
    const room = await join({ owner: true });
    const wallId = room.id(WALL), wallPath = path(WALL);
    const meshes = [{ expressId: wallId }] as unknown as import('@ifc-lite/geometry').MeshData[];
    const uploads: unknown[][] = [];
    const origGeom = state().mirrorEntityGeometry;
    useViewerStore.setState({ mirrorEntityGeometry: (...args: unknown[]) => { uploads.push(args); } });
    try {
      // Case 1: room record had no geometryRef before delete -> undo must re-upload stashed meshes.
      collab.clearGeometryRef(room.doc, wallPath);
      state().mirrorEntityRemove(room.modelId, wallId);
      assert.equal(state().mirrorEntityRestore(room.modelId, wallId, meshes), true);
      assert.equal(uploads.length, 1);
      // Case 2: room record already had geometryRef before delete -> undo keeps it without re-uploading.
      collab.setGeometryRef(room.doc, wallPath, { geomIds: ['g1'] });
      state().mirrorEntityRemove(room.modelId, wallId);
      assert.equal(state().mirrorEntityRestore(room.modelId, wallId, meshes), true);
      assert.equal(uploads.length, 1);
      assert.deepEqual(collab.getGeometryRef(room.doc, wallPath), { geomIds: ['g1'] });
    } finally {
      useViewerStore.setState({ mirrorEntityGeometry: origGeom });
    }
  });
});

// Reconstruct the room with #7 as the wall. In the portable IFC that same
// number denotes an unseeded geometric context, and the wall is #50.
async function renumberedRoom(contexts?: unknown[]) {
  const file = await parse(STEP);
  const room = await parse(STEP.replace(/#7\b/g, '#777').replace(/#50\b/g, '#7'));
  registerStoreSlot(room, SLOT);
  const ids = new Map<number, number>();
  // @raw-entity-enumeration-ok reproduce the portable source binding of every room record
  for (const id of room.entities.expressId) ids.set(id === 7 ? 50 : id === 777 ? 7 : id, id);
  registerRoomSymbolicSource(room, {
    dataStore: file, source: file.source, ownerIds: ids, seededIds: new Set(ids.keys()),
    placements: new Map(), baselines: new Map(), structuredPsets: new Map(), structuredQuantities: new Map(),
    structuredAttributes: new Map(contexts ? [[1, { 'bsi::ifc::prop::RepresentationContexts': contexts }]] : []),
  });
  const view = createModelMutationView(room, 'renumbered');
  const save = () => {
    const source = roomStepExportSource(room, view, 'renumbered');
    assert.ok(source);
    return new TextDecoder().decode(new StepExporter(source.dataStore, source.mutationView).export({ schema: 'IFC4' }).content);
  };
  return { room, view, save };
}

it('keeps raw file references while resolving room paths in live replay (#15337)', async () => {
  const { room, view, save } = await renumberedRoom();
  assert.equal(entityForPath(room, path(WALL)), 7);
  assert.equal(applyRemoteAttribute(view, room, 1, 'bsi::ifc::prop::RepresentationContexts', ['#7', '#70']), null);
  assert.equal(applyRemoteAttribute(view, room, 40, 'bsi::ifc::prop::RelatedObjects', [{ 'ifc-lite::entityPath': path(WALL) }]), null);
  const step = save();
  assert.match(step, /#1=IFCPROJECT\([^;]*,\(#7,#70\),#9\);/);
  assert.match(step, /#40=IFCRELAGGREGATES\([^;]*,#1,\(#50\)\);/);
});

it('uses the new relationship class for positional reference lists (#15337)', async () => {
  const { view, save } = await renumberedRoom();
  view.setEntityType(40, 'IfcRelAssignsToGroup');
  view.setPositionalAttribute(40, 4, ['#7']);
  assert.match(save(), /#40=IFCRELASSIGNSTOGROUP\([^;]*,\(#50\),\$,\$\);/);
});

it('keeps the unresolved room path in each translated attribute warning (#14777)', async () => {
  const missing = '/m0/missing (north:2)';
  const { room } = await renumberedRoom([{ 'ifc-lite::entityPath': missing }]);
  const result = await exportModelStep({
    modelId: 'renumbered', dataStore: room, scheduleState: null, options: { schema: 'IFC4', applyMutations: true },
  });
  const reason = `unresolved room reference: ${missing}`;
  assert.ok(result.stats.warnings.includes(`entity #1: attribute RepresentationContexts not written - ${reason}`));
  const previous = getLocale();
  try {
    const messages = new Set<string>();
    for (const tag of ['en', 'de', 'fr', 'it', 'ru'] as const) {
      if (tag !== 'en') registerLocale(tag, (await import(`../../i18n/locales/${tag}.ts`)).default);
      setLocale(tag);
      const line = result.shownWarnings.map(w => shownWarning(w)).find(text => text.includes('#1.RepresentationContexts'));
      assert.ok(line && line.includes(reason), tag);
      messages.add(line);
    }
    assert.equal(messages.size, 5);
  } finally {
    setLocale(previous);
  }
});

for (const applyMutations of [true, false]) {
  it(`keeps source contexts after a numeric room list, applyMutations=${applyMutations} (#15337)`, async () => {
    const { room } = await renumberedRoom([42]);
    const modelId = 'renumbered';
    const warning = /entity #1: attribute RepresentationContexts not written - expected IFC references/;
    const check = (content: string | Uint8Array, warnings: readonly string[]) => {
      const step = typeof content === 'string' ? content : new TextDecoder().decode(content);
      assert.match(step, /#1=IFCPROJECT\([^;]*,\(#7\),#9\);/);
      assert.doesNotMatch(step, /IFCPROJECT\([^;]*,\(#?42\),/);
      const refused = warnings.filter(line => line.includes('RepresentationContexts'));
      assert.equal(refused.length, applyMutations ? 1 : 0);
      if (applyMutations) assert.match(refused[0], warning);
    };

    const single = await exportModelStep({
      modelId, dataStore: room, scheduleState: null, options: { schema: 'IFC4', applyMutations },
    });
    check(single.content, single.stats.warnings);
    assert.equal(single.shownWarnings.some(line => warning.test(typeof line === 'string' ? line : line.reason)), applyMutations);

    const { input, portable } = roomMergeInput({ id: modelId, name: 'Room', store: room, applyMutations });
    assert.ok(portable);
    const merged = await new MergedExporter([input]).exportAsync({ schema: 'IFC4' });
    const omissions = mergedOmissions(new Map([[modelId, portable]]));
    check(merged.content, [...merged.stats.warnings, ...omissions]);
    if (applyMutations) assert.ok(omissions.some(line => line.startsWith(modelId + ': entity #1: attribute RepresentationContexts')));
  });
}

it('warns a late joiner when a refused list edit replaced an unseen edit (#15337)', async () => {
  const room = await join({ owner: true });
  const project = '0proj00000000000000000';
  assert.ok(room.edit('RepresentationContexts', '$', undefined, project));
  assert.ok(room.edit('RepresentationContexts', 'x', '$', project));
  assert.deepEqual(attributes(room.doc, project)['bsi::ifc::prop::RepresentationContexts'], {
    'ifc-lite::refusedReferenceList': 'x',
  });
  const { model } = await room.late();
  const source = roomStepExportSource(model, undefined, 'late');
  assert.ok(source);
  const { content, stats } = new StepExporter(source.dataStore, source.mutationView).export({ schema: 'IFC4' });
  assert.match(new TextDecoder().decode(content), /#1=IFCPROJECT\([^;]*,\(#7\),#9\);/);
  const warnings = stats.warnings.filter(line => line.includes('RepresentationContexts not written'));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /earlier (list )?value may be missing/i);
});

it('keeps a named reference list when a later joiner saves (#15337)', async () => {
  const room = await join({ owner: true });
  const project = '0proj00000000000000000';
  assert.ok(room.edit('RepresentationContexts', '(#7,#70)', undefined, project));
  // The room holds the contexts of the file (#14903), so the list names them by their room path.
  assert.deepEqual(attributes(room.doc, project)['bsi::ifc::prop::RepresentationContexts'],
    ['ifc-lite-ref-7', 'ifc-lite-ref-70'].map((record) => ({ 'ifc-lite::entityPath': path(record) })));
  const { model } = await room.late();
  const step = await exported(model);
  assert.match(step, /#1=IFCPROJECT\([^;]*,\(#7,#70\),#9\);/);
  const reopened = await parse(step);
  const projectRecord = reopened.entityIndex.byId.get(1);
  assert.ok(projectRecord);
  const contexts = new EntityExtractor(reopened.source).referencesInList(projectRecord, 7);
  assert.deepEqual(contexts, [7, 70]);
  for (const id of contexts) {
    assert.equal(reopened.getEntity(id)?.type, 'IFCGEOMETRICREPRESENTATIONCONTEXT');
  }
});

it('retains unsent guest edits across a peer change and resends only the chosen field (#15337)', async (t) => {
  const guest = await join();
  const { modelId, doc, blobs } = guest;
  const owner = collab.createCollabDoc();
  roomYjs.applyUpdate(owner, roomYjs.encodeStateAsUpdate(doc));
  // Use the viewer session for live writes and the shared source blobs for each reconstruction.
  state().clearMutationView(modelId);
  const { reconstructor, notices } = joiner(doc, blobs, state().collabRoomId!, { store: { get: state } });
  t.after(() => reconstructor.teardown());
  await reconstructor.reconstruct();
  const target = () => modelEditTarget(state(), modelId)!;
  const pending = () => unsentEdits(target().view, revertedMutationIds(useViewerStore, modelId));
  const description = 'bsi::ifc::prop::Description', latitude = 'bsi::ifc::prop::RefLatitude';
  const shared = [46, 57, 8, 123456], draft = [44, 2, 1];
  const live = target(); // Register the editable view before the first remote update.
  const wall = guest.id(WALL), site = guest.id(SITE);
  assert.ok(Number.isInteger(wall) && wall !== 50);
  assert.ok(Number.isInteger(site) && site !== 60);
  collab.setAttribute(owner, path(WALL), description, 'Peer first');
  collab.setAttribute(owner, path(SITE), latitude, shared);
  collab.setAttribute(owner, path(SITE), 'bsi::ifc::prop::RefLongitude', [9, 10, 11]);
  roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(owner));
  assert.equal(live.view.getPositionalMutationsForEntity(wall)?.get(3), 'Peer first');
  assert.deepEqual(live.view.getPositionalMutationsForEntity(site)?.get(9), shared);
  assert.deepEqual(pending(), []);

  // Refuse one outgoing send. The positional draft was never offered to the room.
  const mirror = state().mirrorAttributeEdit;
  useViewerStore.setState({ mirrorAttributeEdit: () => false });
  try {
    assert.ok(guest.edit('Description', 'Guest retry', 'Peer first'));
  } finally {
    useViewerStore.setState({ mirrorAttributeEdit: mirror });
  }
  target().view.setPositionalAttribute(site, 9, draft);
  assert.deepEqual(pending().map(m => m.newValue), ['Guest retry', draft]);
  assert.equal(attributes(doc)[description], 'Peer first');
  assert.deepEqual(attributes(doc, SITE)[latitude], shared);

  // A different value arrives in the same slot before the guest can retry.
  collab.setAttribute(owner, path(WALL), description, 'Peer second');
  const earlier = roomYjs.encodeStateAsUpdate(owner);
  roomYjs.applyUpdate(doc, earlier);
  assert.equal(attributes(doc)[description], 'Peer second');
  await reconstructor.reconstruct();
  assert.notEqual(target().dataStore, live.dataStore);
  assert.deepEqual(notices, []);
  assert.deepEqual(pending().map(m => m.newValue), ['Guest retry', draft]);

  async function check(model: IfcDataStore, text: string, angle: number[], view?: ReturnType<typeof createModelMutationView>) {
    const { content, stats } = await exportModelStep({
      dataStore: model, modelId: view ? modelId : 'late', mutationView: view, scheduleState: null,
      options: { schema: 'IFC4', applyMutations: true, includeGeometry: true },
    });
    assert.deepEqual(stats.warnings.filter(w => /Description|RefLatitude|RefLongitude|RepresentationContexts/.test(w)), []);
    const saved = await parse(typeof content === 'string' ? content : new TextDecoder().decode(content));
    assert.deepEqual(saved.getEntity(50)?.attributes.slice(2, 5), ['Wall', text, 'Type A']);
    assert.deepEqual(saved.getEntity(60)?.attributes.slice(9, 11), [angle, [9, 10, 11]]);
    const extractor = new EntityExtractor(saved.source);
    const row = saved.entityIndex.byId.get(60)!;
    assert.deepEqual(extractor.referencesInList(row, 9), []);
    assert.deepEqual(extractor.referencesInList(row, 10), []);
    assert.deepEqual(extractor.referencesInList(saved.entityIndex.byId.get(1)!, 7), [7]);
    assert.equal(saved.getEntity(7)?.type, 'IFCGEOMETRICREPRESENTATIONCONTEXT');
  }

  const local = () => check(target().dataStore, 'Guest retry', draft, target().view);
  const remote = async (text: string, angle = shared) => {
    roomYjs.applyUpdate(owner, roomYjs.encodeStateAsUpdate(doc));
    assert.equal(attributes(owner)[description], text);
    assert.deepEqual(attributes(owner, SITE)[latitude], angle);
    const fresh = await late({ doc: owner, blobs });
    assert.equal(fresh.wall()[1], text);
    await check(fresh.model, text, angle);
  };
  await local();
  await remote('Peer second');

  const [retry] = pending();
  assert.ok(retry);
  assert.equal(retry.entityId, guest.id(WALL));
  assert.equal(retry.attributeName, 'Description');
  assert.equal(mirror(modelId, retry.entityId, 'Description', retry.newValue), true);
  assert.deepEqual(pending().map(m => m.newValue), [draft]);
  await remote('Guest retry');

  // Redelivering the older state and the retry must not resurrect the stale text or expose the latitude.
  roomYjs.applyUpdate(doc, earlier);
  await reconstructor.reconstruct();
  assert.deepEqual(notices, []);
  assert.deepEqual(pending().map(m => m.newValue), [draft]);
  await local();
  await remote('Guest retry');

  const [position] = pending();
  assert.ok(position);
  assert.equal(position.entityId, guest.id(SITE));
  assert.equal(position.attributeName, '@9');
  const prior = roomYjs.encodeStateAsUpdate(doc);
  assert.equal(mirror(modelId, position.entityId, latitude, position.newValue), true);
  assert.deepEqual(pending(), []);
  await remote('Guest retry', draft);
  roomYjs.applyUpdate(owner, prior);
  assert.deepEqual(attributes(owner, SITE)[latitude], draft);
});

describe('existing shared rooms seeded before ordinary ObjectType was populated', () => {
  it('keeps the file ObjectType when unedited, while explicit clears still export $', async () => {
    const room = await join();
    // Simulate a room seeded by an older viewer whose entity table left ObjectType empty.
    collab.deleteAttribute(room.doc, path(WALL), 'bsi::ifc::prop::ObjectType');
    room.doc.getMap('meta').delete(`stepObjectType:${SLOT.slotId}`);
    assert.equal('bsi::ifc::prop::ObjectType' in attributes(room.doc), false);

    // Unedited export must keep the STEP file's ObjectType instead of erasing it to $.
    assert.match(await exported((await room.late()).model), /'Wall','As drawn','Type A'/);

    // A real clear from a current viewer writes null under bsi::ifc::prop::ObjectType and exports $.
    room.edit('ObjectType', '$', 'Type A');
    assert.equal(attributes(room.doc)['bsi::ifc::prop::ObjectType'], null);
    assert.match(await exported((await room.late()).model), /'Wall','As drawn',\$/);

    // A real edit in that older room writes the new value.
    room.edit('ObjectType', 'Type B', '$');
    assert.match(await exported((await room.late()).model), /'Wall','As drawn','Type B'/);

    // An older viewer clearing via plain key 'ObjectType' = '$' also resolves to null and exports $.
    collab.deleteAttribute(room.doc, path(WALL), 'bsi::ifc::prop::ObjectType');
    collab.setAttribute(room.doc, path(WALL), 'ObjectType', '$');
    assert.match(await exported((await room.late()).model), /'Wall','As drawn',\$/);
  });

  it('exports $ when a newly seeded room deletes bsi::ifc::prop::ObjectType', async () => {
    const room = await join();
    assert.equal(room.doc.getMap('meta').get(`stepObjectType:${SLOT.slotId}`), true);
    assert.equal(attributes(room.doc)['bsi::ifc::prop::ObjectType'], 'Type A');

    // Direct attribute deletion (e.g. IFCX overlay removal) in a newly seeded room still clears to $.
    assert.equal(collab.deleteAttribute(room.doc, path(WALL), 'bsi::ifc::prop::ObjectType'), true);
    assert.match(await exported((await room.late()).model), /'Wall','As drawn',\$/);
  });

  it('keeps derived * on IFCPROJECT Description/ObjectType from an older room seed without quoting it', async () => {
    const derivedStep = STEP.replace(
      "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
      "#1=IFCPROJECT('0proj00000000000000000',$,'P',*,*,$,$,(#7),#9);",
    );
    const store = await parse(derivedStep), doc: RoomDoc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    registerStoreSlot(store, SLOT);
    await ownerShare(doc, blobs, [{
      modelId: 'owner', name: 'walls.ifc', store, isIfcx: false, meshes: [], idOffset: 0,
      schemaVersion: 'IFC4', fileName: 'walls.ifc', portableStepSource: new TextEncoder().encode(derivedStep),
    }], new Map([['owner', SLOT]]));
    const projectPath = path('0proj00000000000000000');
    // Older parsers seeded derived * as literal '*' for IFCPROJECT Description and ObjectType.
    collab.setAttribute(doc, projectPath, 'bsi::ifc::prop::Description', '*');
    collab.setAttribute(doc, projectPath, 'bsi::ifc::prop::ObjectType', '*');
    doc.getMap('meta').delete(`stepObjectType:${SLOT.slotId}`);

    const unedited = await exported((await late({ doc, blobs })).model);
    assert.match(unedited, /#1=IFCPROJECT\('0proj00000000000000000',\$,'P',\*,\*,\$,\$,\(#7\),#9\);/);

    // Explicit clear via null still clears Description to $.
    collab.setAttribute(doc, projectPath, 'bsi::ifc::prop::Description', null);
    const cleared = await exported((await late({ doc, blobs })).model);
    assert.match(cleared, /#1=IFCPROJECT\('0proj00000000000000000',\$,'P',\$,\*,\$,\$,\(#7\),#9\);/);
  });

  it('exports $ when an older room deletes ObjectType on a group (IfcSystem) through an IFCX overlay', async () => {
    const sysGuid = '0000000000000000000050';
    const stepWithSystem = STEP.replace(
      `#50=IFCWALL('${WALL}',$,'Wall','As drawn','Type A',$,$,$,$);`,
      `#50=IFCSYSTEM('${sysGuid}',$,'Electrical',$,'ELEC');\n#51=IFCWALL('${WALL}',$,'Wall','As drawn','Type A',$,$,$,$);`,
    ).replace('(#50),#30);', '(#51),#30);');
    const store = await parse(stepWithSystem), doc: RoomDoc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    registerStoreSlot(store, SLOT);
    await ownerShare(doc, blobs, [{
      modelId: 'owner', name: 'walls.ifc', store, isIfcx: false, meshes: [], idOffset: 0,
      schemaVersion: 'IFC4', fileName: 'walls.ifc', portableStepSource: new TextEncoder().encode(stepWithSystem),
    }], new Map([['owner', SLOT]]));
    const sysPath = path(sysGuid);
    assert.equal(attributes(doc, sysGuid)['bsi::ifc::prop::ObjectType'], 'ELEC');

    // Simulate an older room: no marker, wall ObjectType was never seeded, while IfcSystem's was seeded and then deleted by an IFCX overlay.
    doc.getMap('meta').delete(`stepObjectType:${SLOT.slotId}`);
    collab.deleteAttribute(doc, path(WALL), 'bsi::ifc::prop::ObjectType');
    const overlay = collab.snapshotToIfcx(doc);
    collab.applyIfcxOverlay(doc, {
      ...overlay,
      data: [{ path: sysPath, attributes: { 'bsi::ifc::prop::ObjectType': null } }],
    });
    assert.equal('bsi::ifc::prop::ObjectType' in attributes(doc, sysGuid), false);

    const step = await exported((await late({ doc, blobs })).model);
    assert.match(step, /#50=IFCSYSTEM\('0000000000000000000050',\$,'Electrical',\$,\$\);/);
    assert.match(step, /#51=IFCWALL\('0wall00000000000000000',\$,'Wall','As drawn','Type A',/);
  });

  it('writes literal "*" quoted when edited over unquoted derived * in a newly seeded room', async () => {
    const derivedStep = STEP
      .replace("#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);", "#1=IFCPROJECT('0proj00000000000000000',$,'P',*,*,$,$,(#7),#9);")
      .replace(`#50=IFCWALL('${WALL}',$,'Wall','As drawn','Type A',$,$,$,$);`, `#50=IFCWALL('${WALL}',$,'Wall',*,*,$,$,$,$);`);
    const store = await parse(derivedStep), doc: RoomDoc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    registerStoreSlot(store, SLOT);
    await ownerShare(doc, blobs, [{
      modelId: 'owner', name: 'walls.ifc', store, isIfcx: false, meshes: [], idOffset: 0,
      schemaVersion: 'IFC4', fileName: 'walls.ifc', portableStepSource: new TextEncoder().encode(derivedStep),
    }], new Map([['owner', SLOT]]));
    const projectPath = path('0proj00000000000000000');
    assert.equal(doc.getMap('meta').get(`stepObjectType:${SLOT.slotId}`), true);
    assert.equal('bsi::ifc::prop::Description' in attributes(doc, '0proj00000000000000000'), false);
    assert.equal('bsi::ifc::prop::ObjectType' in attributes(doc, '0proj00000000000000000'), false);

    // Unedited export preserves unquoted derived *,*.
    const unedited = await exported((await late({ doc, blobs })).model);
    assert.match(unedited, /#1=IFCPROJECT\('0proj00000000000000000',\$,'P',\*,\*,\$,\$,\(#7\),#9\);/);
    assert.match(unedited, /#50=IFCWALL\('0wall00000000000000000',\$,'Wall',\*,\*,\$,\$,\$,\$\);/);

    // Editing to literal '*' in a marked room must write quoted '*' for both Description and ObjectType.
    collab.setAttribute(doc, projectPath, 'bsi::ifc::prop::Description', '*');
    collab.setAttribute(doc, projectPath, 'bsi::ifc::prop::ObjectType', '*');
    collab.setAttribute(doc, path(WALL), 'bsi::ifc::prop::Description', '*');
    collab.setAttribute(doc, path(WALL), 'bsi::ifc::prop::ObjectType', '*');
    const edited = await exported((await late({ doc, blobs })).model);
    assert.match(edited, /#1=IFCPROJECT\('0proj00000000000000000',\$,'P','\*','\*',\$,\$,\(#7\),#9\);/);
    assert.match(edited, /#50=IFCWALL\('0wall00000000000000000',\$,'Wall','\*','\*',\$,\$,\$,\$\);/);
  });
});
