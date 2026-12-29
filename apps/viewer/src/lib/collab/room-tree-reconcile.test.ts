/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Elements that several people in a room move at once end up in one place, in the tree and in every file (#14789). */

import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as collab from '@ifc-lite/collab';
import { reassignElementsToStoreyInStore } from '@ifc-lite/create';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter.js';
import { recordModellingCommit } from '@/store/slices/mutation-modelling-records.js';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { download, joiner, ownerShare, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, roomPath, stepFile } from '@/test/room-viewer-harness.js';
import { entityForPath, registerEntityPath, registerStoreSlot } from './entity-paths.js';
import { roomSlotPath, roomSlotRef } from './model-slot-ref.js';
import { canExportRoomAsStep } from './room-step-export.js';

const SLOT = roomSlotRef(0);
const LOWER = 30, UPPER = 31, TOP = 32, FOURTH = 33;
const STOREYS: Record<string, string> = {
  'Level 0': '0storey000000000000000', 'Level 1': '1storey000000000000000',
  'Level 2': '2storey000000000000000', 'Level 3': '3storey000000000000000',
};
const WALLS: Record<string, string> = { A: '0wall00000000000000000', B: '1wall00000000000000000', C: '2wall00000000000000000' };
const IDS = { A: 50, B: 51, C: 52 };
const RECORD = roomPath('ifc-lite-ref-41');

const HEADER_RECORDS = [
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  "#16=IFCORGANIZATION($,'O',$,$,$);", "#17=IFCPERSON($,'P',$,$,$,$,$,$);", '#4=IFCPERSONANDORGANIZATION(#17,#16,$);',
  "#3=IFCAPPLICATION(#16,'1','App','app');", '#2=IFCOWNERHISTORY(#4,#3,$,.ADDED.,$,$,$,0);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));',
  ...Object.entries(STOREYS).flatMap(([name, guid], i) => [
    `#${70 + i}=IFCCARTESIANPOINT((0.,0.,${3 * i}.));`, `#${i ? 10 + i : 6}=IFCAXIS2PLACEMENT3D(#${70 + i},$,$);`,
    `#${20 + i}=IFCLOCALPLACEMENT($,#${i ? 10 + i : 6});`, `#${30 + i}=IFCBUILDINGSTOREY('${guid}',$,'${name}',$,$,#${20 + i},$,$,.ELEMENT.,${3 * i}.);`,
  ]),
  '#60=IFCLOCALPLACEMENT(#20,#6);', '#61=IFCLOCALPLACEMENT(#20,#6);', '#62=IFCLOCALPLACEMENT(#20,#6);',
  ...Object.entries(WALLS).map(([name, guid], i) => `#${50 + i}=IFCWALL('${guid}',$,'${name}',$,$,#${60 + i},$,$,$);`),
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30,#31,#32,#33));",
];
const STEP_MULTI = stepFile([...HEADER_RECORDS, "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51,#52),#30);"]);
const STEP_SINGLE_A = stepFile([...HEADER_RECORDS, "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',#2,$,$,(#50),#30);"]);
/** B is on two storeys in the file itself. */
const STEP_SHARED = stepFile([...HEADER_RECORDS, "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51,#52),#30);",
  "#42=IFCRELCONTAINEDINSPATIALSTRUCTURE('1relcon000000000000000',$,$,$,(#51),#32);"]);
const CONTAINED = 'IFCRELCONTAINEDINSPATIALSTRUCTURE';

const state = () => useViewerStore.getState();
const parseStep = (text: string | Uint8Array) => new IfcParser().parseColumnar(
  (typeof text === 'string' ? new TextEncoder().encode(text) : Uint8Array.from(text)).buffer,
  { disableWorkerScan: true },
);

async function seedBase(file: string): Promise<{ update: Uint8Array; blobs: collab.MemoryBlobStore }> {
  const store = await parseStep(file), doc: RoomDoc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
  registerStoreSlot(store, SLOT);
  await ownerShare(doc, blobs, [{
    modelId: 'owner', name: 'walls.ifc', store, isIfcx: false, meshes: [], idOffset: 0, schemaVersion: 'IFC4', fileName: 'walls.ifc',
    portableStepSource: new TextEncoder().encode(file),
  }], new Map([['owner', SLOT]]));
  return { update: roomYjs.encodeStateAsUpdate(doc), blobs };
}

function storeyOf(model: IfcDataStore, name: keyof typeof WALLS): string {
  const file = download(model), id = entityForPath(model, roomPath(WALLS[name]));
  assert.ok(id !== null && file.has(name), `${name} is present`);
  const storeyId = model.spatialHierarchy?.elementToStorey.get(id);
  const shown = storeyId === undefined ? undefined : model.entities.getName(storeyId);
  assert.equal(file.get(name), shown, `IFCX download agrees with tree for ${name}`);
  return shown?.at(-1) ?? '-';
}

/** What holds a wall for a viewer that reads the edges of `file` only; by default, of the document as it is. */
function olderViewerHolders(doc: RoomDoc, wallPath: string, file = collab.snapshotToIfcx(doc)): string[] {
  const edges = new Map<string, Record<string, string | null>>(), gone = new Set<string>();
  for (const { path, children, attributes } of file.data) {
    if (children) edges.set(path, { ...edges.get(path), ...children });
    if (attributes?.['ifclite::deleted'] === true) gone.add(path);
  }
  return [...edges].filter(([h, held]) => !gone.has(h) && Object.values(held).includes(wallPath)).map(([h]) => h).sort();
}

interface RoomRecord { path: string; parent?: string; children: string[]; attributes: Record<string, unknown> }
const ref = (path: string) => ({ 'ifc-lite::entityPath': path }), HISTORY = 'bsi::ifc::prop::OwnerHistory';
const refersTo = (value: unknown): string | undefined => (value as Record<string, string> | undefined)?.['ifc-lite::entityPath'];

/** The containment records of the document that name a wall. */
function recordsOf(doc: RoomDoc, wallPath: string): RoomRecord[] {
  return [...collab.iterEntities(doc)].flatMap(([path, entity]) => {
    const attributes = collab.entityToJSON(entity).attributes ?? {}, listed = attributes['bsi::ifc::prop::RelatedElements'];
    if ((attributes['bsi::ifc::class'] as { code?: string } | undefined)?.code?.toUpperCase() !== CONTAINED || !Array.isArray(listed)) return [];
    const children = listed.flatMap((item) => refersTo(item) ?? []);
    return children.includes(wallPath) ? [{ path, parent: refersTo(attributes['bsi::ifc::prop::RelatingStructure']), children, attributes }] : [];
  });
}
/** What someone who reads `doc` finds there. */
function asRead(doc: RoomDoc): RoomDoc {
  const read: RoomDoc = collab.createCollabDoc();
  collab.seedFromIfcx(read, collab.readableSnapshot(collab.snapshotToIfcx(doc), doc));
  return read;
}
const containmentAttributes = (parent: string, children: string[], history?: string) => ({
  'bsi::ifc::class': { code: 'IfcRelContainedInSpatialStructure' }, 'bsi::ifc::prop::RelatingStructure': ref(parent),
  'bsi::ifc::prop::RelatedElements': children.map(ref), ...(history ? { [HISTORY]: ref(history) } : {}),
});
const containmentRecordParents = (doc: RoomDoc, wallPath: string) => recordsOf(doc, wallPath).map(({ parent }) => parent).sort();

/** The storeys that the relationship records of someone's model give a wall. */
function recordedStoreys(model: IfcDataStore, name: keyof typeof WALLS): string[] {
  const idOf = (value: unknown) => Number(String(value).replace('#', '')), wall = entityForPath(model, roomPath(WALLS[name]));
  return model.getEntitiesByType(CONTAINED).filter(({ attributes }) => Array.isArray(attributes[4]) && attributes[4].some((item) => idOf(item) === wall))
    .map(({ attributes }) => model.entities.getName(idOf(attributes[5]))).sort();
}

async function stepContainmentStoreys(
  modelId: string, wallName: string,
  dataStore = state().models.get(modelId)?.ifcDataStore,
  mutationView = dataStore === state().models.get(modelId)?.ifcDataStore ? state().mutationViews.get(modelId) : undefined,
): Promise<string[]> {
  assert.ok(dataStore, 'owner dataStore is loaded');
  const exported = await exportModelStep({
    dataStore, modelId, mutationView,
    options: { schema: 'IFC4', applyMutations: true }, scheduleState: null,
  });
  const parsed = await parseStep(exported.content);
  const wallId = (parsed.entityIndex.byType.get('IFCWALL') ?? []).find((id) => parsed.entities.getName(id) === wallName);
  assert.ok(wallId !== undefined, `wall ${wallName} is present in STEP export`);
  const storeys: string[] = [];
  for (const relId of parsed.entityIndex.byType.get('IFCRELCONTAINEDINSPATIALSTRUCTURE') ?? []) {
    const attrs = parsed.getEntity(relId)?.attributes;
    if (Array.isArray(attrs?.[4]) && attrs[4].includes(wallId) && typeof attrs[5] === 'number') {
      storeys.push(parsed.entities.getName(attrs[5]));
    }
  }
  return storeys.sort();
}

async function recordEditorMove(
  file: string, seededRoom: { update: Uint8Array; blobs: collab.MemoryBlobStore }, from: number, to: number, clientID?: number,
): Promise<Uint8Array> {
  const room = await joinRoom(file, { owner: true, seededRoom });
  if (clientID !== undefined) room.doc.clientID = clientID;
  recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], from, to));
  const update = roomYjs.encodeStateAsUpdate(room.doc);
  leaveRoom();
  return update;
}

/** Someone moves A to Level 1 while someone else lists B in the relationship that A is in: whose copy of it wins. */
const SCRIPT_CASES = [
  { label: 'the mover wins', mover: 200, script: 100, inRoom: false, expected: ['Level 1', WALLS.A] },
  { label: 'the script wins', mover: 100, script: 200, inRoom: false, expected: ['Level 0', WALLS.B] },
  { label: 'the room had it before', mover: 200, script: 100, inRoom: true, expected: ['Level 1', WALLS.A] },
];

/** The room of a case before both edits, and what each of the two sends. */
async function scriptCase(base: Awaited<ReturnType<typeof seedBase>>, { mover, script, inRoom }: (typeof SCRIPT_CASES)[number]) {
  const edit = createStoreAdapter(useViewerStore);
  let seeded = base;
  if (inRoom) {
    const pre = await joinRoom(STEP_SINGLE_A, { owner: true, seededRoom: base });
    edit.setPositionalAttribute({ modelId: pre.modelId, expressId: 41 }, 4, ['#50']);
    seeded = { update: roomYjs.encodeStateAsUpdate(pre.doc), blobs: base.blobs };
    leaveRoom();
  }
  /** Join as one of the two and make their edit, which gives the same update each time. */
  const joinAs = async (who: 'mover' | 'script') => {
    const clientID = who === 'mover' ? mover : script;
    const room = await joinRoom(STEP_SINGLE_A, { owner: true, seededRoom: seeded, beforeJoin: (doc) => {
      // Another model of the room has a record with an OwnerHistory of its own.
      const there = (guid: string) => roomSlotPath(roomSlotRef(1), guid);
      collab.createEntity(doc, there('0other0000000000000000'), { attributes: containmentAttributes(there(STOREYS['Level 0']), [there(WALLS.A)], there('ifc-lite-ref-2')) });
    } });
    room.doc.clientID = clientID;
    if (inRoom) registerEntityPath(state().models.get(room.modelId)!.ifcDataStore!, 41, RECORD);
    if (who === 'script') edit.setPositionalAttribute({ modelId: room.modelId, expressId: 41 }, 4, ['#50', '#51']);
    else recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    return room;
  };
  const updateOf = async (who: 'mover' | 'script') => {
    const update = roomYjs.encodeStateAsUpdate((await joinAs(who)).doc);
    leaveRoom();
    return update;
  };
  return { seeded, joinAs, moved: await updateOf('mover'), scripted: await updateOf('script') };
}

afterEach(leaveRoom);

describe('concurrent storey moves and scripted containment reconciliation (#14789)', () => {
  it('converges 2 and 3 concurrent movers across every delivery order with record and tree parity', async () => {
    const base = await seedBase(STEP_MULTI);
    const u1 = await recordEditorMove(STEP_MULTI, base, LOWER, UPPER);
    const u2 = await recordEditorMove(STEP_MULTI, base, LOWER, TOP);
    const u3 = await recordEditorMove(STEP_MULTI, base, LOWER, FOURTH);
    const wallA = roomPath(WALLS.A), expected = roomPath(STOREYS['Level 1']);

    for (const [label, updates] of [
      ['1-2-3', [u1, u2, u3]], ['1-3-2', [u1, u3, u2]], ['2-1-3', [u2, u1, u3]],
      ['2-3-1', [u2, u3, u1]], ['3-1-2', [u3, u1, u2]], ['3-2-1', [u3, u2, u1]],
    ] as const) {
      const room = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
      for (const update of updates) roomYjs.applyUpdate(room.doc, update);
      assert.deepEqual(olderViewerHolders(room.doc, wallA), [expected], `${label}: older viewer`);
      assert.deepEqual(containmentRecordParents(room.doc, wallA), [expected], `${label}: record/tree parity`);
      assert.equal(storeyOf(await room.late(), 'A'), '1', `${label}: late joiner tree + IFCX`);
      assert.deepEqual(await stepContainmentStoreys(room.modelId, 'A'), ['Level 1'], `${label}: STEP export`);
      leaveRoom();
    }
  });

  it('keeps one split membership when two editors move A to the same storey, so A can move again', async () => {
    const base = await seedBase(STEP_MULTI), wall = roomPath(WALLS.A);
    const u100 = await recordEditorMove(STEP_MULTI, base, LOWER, UPPER, 100);
    const u200 = await recordEditorMove(STEP_MULTI, base, LOWER, UPPER, 200);
    const raw: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(raw, u100);
    roomYjs.applyUpdate(raw, u200);
    const paths = recordsOf(raw, wall).map(({ path }) => path).sort();
    assert.equal(paths.length, 2, 'the concurrent splits created distinct relationships');
    assert.deepEqual(recordsOf(asRead(raw), wall).map(({ path }) => path), [paths[0]]);

    for (const order of [[u100, u200], [u200, u100]]) {
      const room = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
      for (const update of order) roomYjs.applyUpdate(room.doc, update);
      assert.deepEqual(olderViewerHolders(room.doc, wall), [roomPath(STOREYS['Level 1'])]);
      assert.deepEqual(recordsOf(room.doc, wall).map(({ path }) => path), [paths[0]]);
      assert.deepEqual(await stepContainmentStoreys(room.modelId, 'A'), ['Level 1']);
      recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], UPPER, TOP));
      assert.deepEqual(olderViewerHolders(room.doc, wall), [roomPath(STOREYS['Level 2'])]);
      assert.deepEqual(containmentRecordParents(room.doc, wall), [roomPath(STOREYS['Level 2'])]);
      assert.deepEqual(await stepContainmentStoreys(room.modelId, 'A'), ['Level 2']);
      assert.deepEqual(recordsOf(room.doc, roomPath(WALLS.B)).map(({ children }) => children), [[roomPath(WALLS.B), roomPath(WALLS.C)]]);
      leaveRoom();
    }
  });

  it('prefers the unique holder named by a reused relationship record over path order', async () => {
    const base = await seedBase(STEP_SINGLE_A);
    const u1 = await recordEditorMove(STEP_SINGLE_A, base, LOWER, UPPER, 100);
    const u2 = await recordEditorMove(STEP_SINGLE_A, base, LOWER, TOP, 200);
    const wallA = roomPath(WALLS.A), expected = roomPath(STOREYS['Level 2']);

    for (const [label, updates] of [['1 then 2', [u1, u2]], ['2 then 1', [u2, u1]]] as const) {
      const room = await joinRoom(STEP_SINGLE_A, { owner: true, seededRoom: base });
      for (const update of updates) roomYjs.applyUpdate(room.doc, update);
      assert.deepEqual(olderViewerHolders(room.doc, wallA), [expected], `${label}: older viewer`);
      assert.deepEqual(containmentRecordParents(room.doc, wallA), [expected], `${label}: record/tree parity`);
      assert.equal(storeyOf(await room.late(), 'A'), '2', `${label}: late joiner`);
      assert.deepEqual(await stepContainmentStoreys(room.modelId, 'A'), ['Level 2'], `${label}: STEP export`);
      leaveRoom();
    }
  });

  it('never orphans an element under concurrent cleanup and move (1 -> 2 while cleanup drops 2)', async () => {
    const base = await seedBase(STEP_MULTI);
    const u1 = await recordEditorMove(STEP_MULTI, base, LOWER, UPPER);
    const u2 = await recordEditorMove(STEP_MULTI, base, LOWER, TOP);
    const wallA = roomPath(WALLS.A);

    const cleanerRoom = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
    roomYjs.applyUpdate(cleanerRoom.doc, u1);
    roomYjs.applyUpdate(cleanerRoom.doc, u2);
    assert.deepEqual(olderViewerHolders(cleanerRoom.doc, wallA), [roomPath(STOREYS['Level 1'])]);
    const cleanUpdate = roomYjs.encodeStateAsUpdate(cleanerRoom.doc);
    leaveRoom();

    const moverRoom = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
    recordModellingCommit(useViewerStore, moverRoom.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    collab.setChild(moverRoom.doc, roomPath(STOREYS['Level 2']), wallA, wallA);
    recordModellingCommit(useViewerStore, moverRoom.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], UPPER, TOP));
    const moveUpdate = roomYjs.encodeStateAsUpdate(moverRoom.doc);
    leaveRoom();

    const places: string[][] = [];
    for (const [label, updates] of [['clean then move', [cleanUpdate, moveUpdate]], ['move then clean', [moveUpdate, cleanUpdate]]] as const) {
      const merged = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
      for (const update of updates) roomYjs.applyUpdate(merged.doc, update);
      const holders = olderViewerHolders(merged.doc, wallA);
      // Which edges are left of the four that were written and removed depends on the client ids, down to none.
      assert.equal(holders.length, 1, `${label}: one place`);
      assert.deepEqual(containmentRecordParents(merged.doc, wallA), holders, `${label}: and a record of it`);
      places.push(holders);
      leaveRoom();
    }
    assert.deepEqual(places[0], places[1], 'the same in both orders');
  });

  it('performs zero writes during initial load/catch-up and never alters original-file multi-parent elements', async () => {
    const base = await seedBase(STEP_MULTI);
    const u1 = await recordEditorMove(STEP_MULTI, base, LOWER, UPPER);
    const u2 = await recordEditorMove(STEP_MULTI, base, LOWER, TOP);
    const wallB = roomPath(WALLS.B), s0 = roomPath(STOREYS['Level 0']), s2 = roomPath(STOREYS['Level 2']);

    const preloaded: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(preloaded, base.update);
    preloaded.transact(() => { collab.setChild(preloaded, s2, wallB, wallB); }, collab.SEED_ORIGIN);
    roomYjs.applyUpdate(preloaded, u1);
    roomYjs.applyUpdate(preloaded, u2);
    const preUpdate = roomYjs.encodeStateAsUpdate(preloaded);

    const room = await joinRoom(STEP_MULTI, { owner: true, seededRoom: { update: preUpdate, blobs: base.blobs } });
    assert.equal(olderViewerHolders(room.doc, roomPath(WALLS.A)).length, 2, 'zero cleanup writes during initial load');
    assert.deepEqual(olderViewerHolders(room.doc, wallB), [s0, s2], 'original-file multi-parent intact on join');

    const unrelated: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(unrelated, preUpdate);
    unrelated.transact(() => { collab.setAttribute(unrelated, roomPath(WALLS.C), 'bsi::ifc::prop::Name', 'C-renamed'); });
    roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(unrelated));
    assert.deepEqual(olderViewerHolders(room.doc, wallB), [s0, s2], 'original-file multi-parent stays untouched');
  });

  it('leaves a wall that the file has on two storeys there when its neighbours leave the relationship', async () => {
    const base = await seedBase(STEP_SHARED), wallA = roomPath(WALLS.A), wallB = roomPath(WALLS.B);
    const both = [roomPath(STOREYS['Level 0']), roomPath(STOREYS['Level 2'])];
    const u1 = await recordEditorMove(STEP_SHARED, base, LOWER, UPPER), u2 = await recordEditorMove(STEP_SHARED, base, LOWER, TOP);
    const room = await joinRoom(STEP_SHARED, { owner: true, seededRoom: base });
    assert.deepEqual(olderViewerHolders(room.doc, wallB), both, 'the file has B on both');
    for (const [label, update] of [['one move', u1], ['a second at the same time', u2]] as const) {
      roomYjs.applyUpdate(room.doc, update);
      assert.deepEqual(containmentRecordParents(room.doc, wallB), [both[0]], `${label}: the room has the relationship that A left`);
      assert.deepEqual(olderViewerHolders(room.doc, wallB), both, `${label}: B in the room`);
      assert.deepEqual(olderViewerHolders(room.doc, wallB, collab.readableSnapshot(collab.snapshotToIfcx(room.doc), room.doc)), both, `${label}: B for a reader`);
      assert.deepEqual(await stepContainmentStoreys(room.modelId, 'B'), ['Level 0', 'Level 2'], `${label}: B in STEP`);
      assert.deepEqual(olderViewerHolders(room.doc, wallA), [roomPath(STOREYS['Level 1'])], `${label}: A`);
      assert.deepEqual(await stepContainmentStoreys(room.modelId, 'A'), ['Level 1'], `${label}: A in STEP`);
    }
    leaveRoom();
    const mover = await joinRoom(STEP_SHARED, { owner: true, seededRoom: base });
    recordModellingCommit(useViewerStore, mover.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
    roomYjs.applyUpdate(mover.doc, u2);
    assert.deepEqual(olderViewerHolders(mover.doc, wallB), both, 'for who moved A');
    assert.deepEqual(await stepContainmentStoreys(mover.modelId, 'B'), ['Level 0', 'Level 2'], 'and in their file');
  });

  it('leaves a wall on both storeys when the relationship is one of an IFCX file, with a GlobalId for a path', async () => {
    const base = await seedBase(STEP_SHARED), [a, b, s0, s1, s2] = [WALLS.A, WALLS.B, STOREYS['Level 0'], STOREYS['Level 1'], STOREYS['Level 2']].map(roomPath);
    const relation = roomPath('7relcon000000000000000'), peer: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peer, base.update);
    collab.seedFromIfcx(peer, { ...collab.snapshotToIfcx(peer), data: [{ path: relation, attributes: containmentAttributes(s0, [a, b]) }] });
    const room = await joinRoom(STEP_SHARED, { owner: true, seededRoom: { update: roomYjs.encodeStateAsUpdate(peer), blobs: base.blobs } });
    peer.transact(() => {
      collab.setChild(peer, s1, a, a);
      collab.removeChild(peer, s0, a);
      collab.setAttribute(peer, relation, 'bsi::ifc::prop::RelatedElements', [ref(b)]);
      collab.createEntity(peer, roomPath('8relcon000000000000000'), { attributes: containmentAttributes(s1, [a]) });
    });
    roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(peer));
    for (const doc of [room.doc, asRead(room.doc)]) {
      assert.deepEqual([olderViewerHolders(doc, a), olderViewerHolders(doc, b)], [[s1], [s0, s2]]);
      assert.deepEqual(recordsOf(doc, b).map(({ path }) => path), [relation]);
    }
  });

  it('gives a wall that lost its only edge one back beside the others, and no history of another model', async () => {
    const base = await seedBase(STEP_MULTI), [a, b, s0, s1, s2] = [WALLS.A, WALLS.B, STOREYS['Level 0'], STOREYS['Level 1'], STOREYS['Level 2']].map(roomPath);
    const room = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base }), peer: RoomDoc = collab.createCollabDoc();
    const relation = roomPath('7relcon000000000000000'), foreign = roomSlotPath(roomSlotRef(1), 'ifc-lite-ref-2');
    const held = () => collab.entityToJSON(collab.getEntity(room.doc, s2)!).children;
    const send = (edit: () => void) => {
      roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(room.doc));
      peer.transact(edit);
      roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(peer));
    };
    send(() => {
      // The edge of B has the name that A would get.
      for (const [name, wall] of [[a, b], ['other', a]]) { collab.setChild(peer, s2, name, wall); collab.removeChild(peer, s0, wall); }
      collab.createEntity(peer, relation, { attributes: containmentAttributes(s2, [a, b], foreign) });
    });
    assert.deepEqual(held(), { [a]: b, other: a });
    send(() => { collab.removeChild(peer, s2, 'other'); });
    assert.deepEqual(held(), { [a]: b, [`${a}#2`]: a });
    assert.deepEqual(recordsOf(room.doc, a).map(({ path }) => path), [relation]);
    send(() => {
      collab.setChild(peer, s1, a, a);
      collab.removeChild(peer, s2, `${a}#2`);
      collab.setAttribute(peer, relation, 'bsi::ifc::prop::RelatedElements', [ref(b), ref(a)]);
    });
    const [made, ...more] = recordsOf(room.doc, a);
    assert.deepEqual([made.parent, made.attributes[HISTORY], more.length], [s1, undefined, 0]);
    assert.deepEqual(recordsOf(room.doc, b).map(({ path, attributes }) => [path, attributes[HISTORY]]), [[relation, ref(foreign)]]);
  });

  it('keeps the move that stays in the history of who made it, and takes the other out of theirs', async () => {
    const base = await seedBase(STEP_MULTI), wallA = roomPath(WALLS.A);
    const everywhere = async (room: Awaited<ReturnType<typeof joinRoom>>, level: string, when: string) => {
      assert.deepEqual(olderViewerHolders(room.doc, wallA), [roomPath(STOREYS[level])], `${when}: tree`);
      assert.deepEqual(containmentRecordParents(room.doc, wallA), [roomPath(STOREYS[level])], `${when}: one record`);
      assert.deepEqual(await stepContainmentStoreys(room.modelId, 'A'), [level], `${when}: STEP`);
    };
    const steps = (modelId: string) => (state().undoStacks.get(modelId) ?? []).length;
    for (const [own, other, stays] of [[UPPER, TOP, true], [TOP, UPPER, false]] as const) {
      const theirs = await recordEditorMove(STEP_MULTI, base, LOWER, other, 300);
      const room = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
      room.doc.clientID = 200;
      recordModellingCommit(useViewerStore, room.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, own));
      const before = steps(room.modelId), shared = state().collabSession!.undoController.manager.undoStack.length;
      assert.ok(before > 0);
      roomYjs.applyUpdate(room.doc, theirs);
      await everywhere(room, 'Level 1', 'both moves');
      assert.equal(steps(room.modelId), stays ? before : 0, 'steps to undo');
      assert.equal(state().collabSession!.undoController.manager.undoStack.length, shared, 'putting it right is no step of its own');
      state().undo(room.modelId);
      await everywhere(room, stays ? 'Level 0' : 'Level 1', 'undo');
      state().redo(room.modelId);
      await everywhere(room, 'Level 1', 'redo');
      leaveRoom();
    }
  });

  it('lets read-only participants see and export the exact same single storey with zero writes', async () => {
    const base = await seedBase(STEP_MULTI);
    const u1 = await recordEditorMove(STEP_MULTI, base, LOWER, UPPER);
    const u2 = await recordEditorMove(STEP_MULTI, base, LOWER, TOP);

    for (const [label, updates] of [['1 then 2', [u1, u2]], ['2 then 1', [u2, u1]]] as const) {
      const room = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
      useViewerStore.setState({ collabRole: 'viewer', editEnabled: false });
      let localWrites = 0;
      room.doc.on('update', (_u, _o, _d, txn) => { if (txn.local) localWrites += 1; });
      for (const update of updates) roomYjs.applyUpdate(room.doc, update);
      assert.equal(localWrites, 0, `${label}: zero writes`);
      assert.equal(storeyOf(await room.late(), 'A'), '1', `${label}: read-only tree + IFCX`);
      assert.deepEqual(await stepContainmentStoreys(room.modelId, 'A'), ['Level 1'], `${label}: read-only STEP`);
      leaveRoom();
    }
  });

  it('is idempotent with zero ping-pong across re-delivery and three concurrent cleaners', async () => {
    const base = await seedBase(STEP_MULTI);
    const u1 = await recordEditorMove(STEP_MULTI, base, LOWER, UPPER);
    const u2 = await recordEditorMove(STEP_MULTI, base, LOWER, TOP);

    const cleanUpdates: Uint8Array[] = [];
    for (let i = 0; i < 3; i++) {
      const cleaner = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
      let writes = 0;
      cleaner.doc.on('update', (_u, _o, _d, txn) => { if (txn.local) writes += 1; });
      roomYjs.applyUpdate(cleaner.doc, u1);
      roomYjs.applyUpdate(cleaner.doc, u2);
      assert.equal(writes, 1, `cleaner ${i + 1} reconciled once`);
      cleanUpdates.push(roomYjs.encodeStateAsUpdate(cleaner.doc));
      leaveRoom();
    }

    const room = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
    roomYjs.applyUpdate(room.doc, u1);
    roomYjs.applyUpdate(room.doc, u2);
    let followUpWrites = 0;
    room.doc.on('update', (_u, _o, _d, txn) => { if (txn.local) followUpWrites += 1; });
    for (const clean of [...cleanUpdates, ...cleanUpdates, u1, u2]) roomYjs.applyUpdate(room.doc, clean);
    assert.equal(followUpWrites, 0, 'zero further writes after convergence');
  });

  it('detaches on room leave and handles a 50,000-element room without scanning all entities', async () => {
    const base = await seedBase(STEP_MULTI);
    const u1 = await recordEditorMove(STEP_MULTI, base, LOWER, UPPER);
    const u2 = await recordEditorMove(STEP_MULTI, base, LOWER, TOP);

    const room = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
    const s0 = roomPath(STOREYS['Level 0']);
    room.doc.transact(() => {
      const s0Children = collab.getEntity(room.doc, s0)!.get('children') as { set(k: string, v: string): void };
      for (let i = 0; i < 50_000; i++) {
        const path = roomPath(`bulk-wall-${i}`);
        collab.createEntity(room.doc, path, { ifcClass: 'IfcWall', stampCreatedAt: false });
        s0Children.set(path, path);
      }
    }, collab.SEED_ORIGIN);

    const entities = room.doc.getMap('entities');
    assert.ok(entities.size > 50_000);
    const origForEach = entities.forEach.bind(entities);
    const origEntries = entities.entries.bind(entities);
    const origKeys = entities.keys.bind(entities);
    const origValues = entities.values.bind(entities);
    const origIterator = entities[Symbol.iterator].bind(entities);
    let scans = 0;
    entities.forEach = (visit) => { scans += 1; origForEach(visit); };
    entities.entries = () => { scans += 1; return origEntries(); };
    entities.keys = () => { scans += 1; return origKeys(); };
    entities.values = () => { scans += 1; return origValues(); };
    entities[Symbol.iterator] = () => { scans += 1; return origIterator(); };
    try {
      roomYjs.applyUpdate(room.doc, u1);
      roomYjs.applyUpdate(room.doc, u2);
      assert.equal(scans, 0, 'zero whole-room scans');
    } finally {
      entities.forEach = origForEach;
      entities.entries = origEntries;
      entities.keys = origKeys;
      entities.values = origValues;
      entities[Symbol.iterator] = origIterator;
    }
    assert.deepEqual(olderViewerHolders(room.doc, roomPath(WALLS.A)), [roomPath(STOREYS['Level 1'])]);

    const oldDoc = room.doc;
    leaveRoom();
    let writesAfterLeave = 0;
    oldDoc.on('update', (_u, _o, _d, txn) => { if (txn.local) writesAfterLeave += 1; });
    const peer: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(oldDoc));
    peer.transact(() => { collab.setChild(peer, roomPath(STOREYS['Level 2']), roomPath(WALLS.A), roomPath(WALLS.A)); });
    roomYjs.applyUpdate(oldDoc, roomYjs.encodeStateAsUpdate(peer));
    assert.equal(writesAfterLeave, 0, 'observer detached on room leave');
  });

  it('has the tree and the records say the same when a script lists another wall in the relationship that one leaves', async () => {
    const base = await seedBase(STEP_SINGLE_A), wallA = roomPath(WALLS.A), wallB = roomPath(WALLS.B);
    for (const each of SCRIPT_CASES) {
      const { joinAs, moved, scripted } = await scriptCase(base, each), [storey, listed] = each.expected;
      const check = async (room: Awaited<ReturnType<typeof joinRoom>>, when: string) => {
        const label = `${each.label}, ${when}`, model = await room.late();
        assert.deepEqual([storeyOf(model, 'A'), storeyOf(model, 'B')], ['1', '0'], `${label}: tree and IFCX`);
        assert.deepEqual(await stepContainmentStoreys(room.modelId, 'A'), ['Level 1'], `${label}: A in STEP`);
        assert.deepEqual(await stepContainmentStoreys(room.modelId, 'B'), ['Level 0'], `${label}: B in STEP`);
        const [a, ...moreA] = recordsOf(room.doc, wallA), [b, ...moreB] = recordsOf(room.doc, wallB);
        assert.deepEqual([a.parent, b.parent, moreA.length + moreB.length], [roomPath(STOREYS['Level 1']), roomPath(STOREYS['Level 0']), 0], `${label}: records`);
        const kept = [a, b].find(({ path }) => path === RECORD), made = [a, b].find(({ path }) => path !== RECORD);
        assert.deepEqual([kept?.parent, kept?.children], [roomPath(STOREYS[storey]), [roomPath(listed)]], `${label}: whose copy won`);
        assert.deepEqual(made?.attributes[HISTORY], ref(roomPath('ifc-lite-ref-2')), `${label}: the history of the file`);
        assert.equal(collab.entityToJSON(collab.getEntity(room.doc, made!.path)!).meta['ifc-lite::stepRecord'], 1, `${label}: can go into an IFC download`);
        return made?.path;
      };
      // Each of the two right after the other's edit, before anyone's repair arrives.
      const script = await joinAs('script');
      roomYjs.applyUpdate(script.doc, moved);
      const path = await check(script, 'who ran the script'), repaired = roomYjs.encodeStateAsUpdate(script.doc);
      leaveRoom();
      const mover = await joinAs('mover');
      roomYjs.applyUpdate(mover.doc, scripted);
      assert.equal(await check(mover, 'who moved'), path, `${each.label}: the same new record`);
      roomYjs.applyUpdate(mover.doc, repaired);
      assert.equal(await check(mover, 'after the repair of the other'), path);
      leaveRoom();
    }
  });

  it('gives someone who joins later, and may only read, the same tree and records without a write', async () => {
    const base = await seedBase(STEP_SINGLE_A);
    for (const each of SCRIPT_CASES) {
      const { seeded, joinAs, moved, scripted } = await scriptCase(base, each), doc: RoomDoc = collab.createCollabDoc();
      for (const update of [seeded.update, moved, scripted]) roomYjs.applyUpdate(doc, update);
      const before = roomYjs.encodeStateAsUpdate(doc), { reconstructor, store, notices } = joiner(doc, seeded.blobs, 'reader');
      await reconstructor.reconstruct();
      const model = [...store.get().models.values()][0]?.ifcDataStore;
      assert.ok(model);
      assert.deepEqual([storeyOf(model, 'A'), storeyOf(model, 'B')], ['1', '0'], `${each.label}: tree and IFCX`);
      assert.deepEqual(recordedStoreys(model, 'A'), ['Level 1'], `${each.label}: A in the records`);
      assert.deepEqual(recordedStoreys(model, 'B'), ['Level 0'], `${each.label}: B in the records`);
      assert.deepEqual(notices, []);
      assert.deepEqual(roomYjs.encodeStateAsUpdate(doc), before, `${each.label}: nothing written`);
      const editor = await joinAs('mover'), read = asRead(doc);
      roomYjs.applyUpdate(editor.doc, scripted);
      for (const name of ['A', 'B']) {
        const [found, settled] = [read, editor.doc].map((of) => recordsOf(of, roomPath(WALLS[name]))
          .map(({ path, parent, children, attributes }) => ({ path, parent, children, history: attributes[HISTORY] })));
        assert.equal(settled.length, 1);
        assert.deepEqual(found, settled, `${each.label}: the record of ${name} that an editor writes`);
        assert.deepEqual(olderViewerHolders(read, roomPath(WALLS[name])), olderViewerHolders(editor.doc, roomPath(WALLS[name])));
      }
      leaveRoom();
    }
  });

  it('refuses portable STEP export for a read-only late joiner when settled containment diverges from shared file records', async () => {
    const fileContainmentAttributes = (
      globalId: string, parent: string, children: readonly string[],
    ): Record<string, unknown> => ({
      'bsi::ifc::class': { code: 'IfcRelContainedInSpatialStructure' },
      'bsi::ifc::prop::GlobalId': globalId,
      'bsi::ifc::prop::OwnerHistory': ref(roomPath('ifc-lite-ref-2')),
      'bsi::ifc::prop::Name': null,
      'bsi::ifc::prop::Description': null,
      'bsi::ifc::prop::RelatedElements': children.map(ref),
      'bsi::ifc::prop::RelatingStructure': ref(parent),
    });

    const stepThreeRels = stepFile([
      ...HEADER_RECORDS,
      '#63=IFCLOCALPLACEMENT(#20,#6);',
      "#53=IFCWALL('3wall00000000000000000',$,'D',$,$,#63,$,$,$);",
      "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',#2,$,$,(#50,#51),#30);",
      "#42=IFCRELCONTAINEDINSPATIALSTRUCTURE('1relcon000000000000000',#2,$,$,(#52),#31);",
      "#43=IFCRELCONTAINEDINSPATIALSTRUCTURE('2relcon000000000000000',#2,$,$,(#53),#32);",
    ]);
    const base = await seedBase(stepThreeRels);
    const u1 = await recordEditorMove(stepThreeRels, base, LOWER, UPPER);
    const u2 = await recordEditorMove(stepThreeRels, base, LOWER, TOP);
    const doc: RoomDoc = collab.createCollabDoc();
    for (const update of [base.update, u1, u2]) roomYjs.applyUpdate(doc, update);
    const before = roomYjs.encodeStateAsUpdate(doc);
    const { reconstructor, store, notices } = joiner(doc, base.blobs, 'reader');
    try {
      await reconstructor.reconstruct();
      const entry = [...store.get().models.values()][0];
      assert.ok(entry?.ifcDataStore);
      assert.equal(storeyOf(entry.ifcDataStore, 'A'), '1', 'tree and IFCX settle A to Level 1');
      assert.deepEqual(recordedStoreys(entry.ifcDataStore, 'A'), ['Level 1'], 'A settles on Level 1 in hydrated records');
      assert.deepEqual(recordedStoreys(entry.ifcDataStore, 'B'), ['Level 0'], 'B stays on Level 0');
      assert.equal(storeyOf(entry.ifcDataStore, 'C'), '1', 'C stays on Level 1');
      assert.equal(canExportRoomAsStep(entry.ifcDataStore), false, 'STEP export refuses changed shared containment records');
      await assert.rejects(stepContainmentStoreys(entry.id, 'A', entry.ifcDataStore), /no longer matches the IFC file/);
      assert.deepEqual(notices, []);
      assert.deepEqual(roomYjs.encodeStateAsUpdate(doc), before, 'read-only late joiner writes nothing');
    } finally {
      reconstructor.teardown();
    }

    // When a shared containment record is unchanged in the raw doc but settled differently by conflict resolution.
    const stepDualContainment = stepFile([
      ...HEADER_RECORDS,
      "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',#2,$,$,(#50,#51),#30);",
      "#42=IFCRELCONTAINEDINSPATIALSTRUCTURE('1relcon000000000000000',#2,$,$,(#50,#52),#31);",
    ]);
    const baseDual = await seedBase(stepDualContainment);
    const dualDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(dualDoc, baseDual.update);
    dualDoc.transact(() => {
      collab.createEntity(dualDoc, RECORD, {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        attributes: fileContainmentAttributes('0relcon000000000000000', roomPath(STOREYS['Level 0']), [roomPath(WALLS.A), roomPath(WALLS.B)]),
        meta: { 'ifc-lite::sourceExpressId': 41 },
        stampCreatedAt: false,
      });
      collab.createEntity(dualDoc, roomPath('ifc-lite-ref-42'), {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        attributes: fileContainmentAttributes('1relcon000000000000000', roomPath(STOREYS['Level 1']), [roomPath(WALLS.A), roomPath(WALLS.C)]),
        meta: { 'ifc-lite::sourceExpressId': 42 },
        stampCreatedAt: false,
      });
    });
    const dualJoiner = joiner(dualDoc, baseDual.blobs, 'reader-unchanged');
    try {
      await dualJoiner.reconstructor.reconstruct();
      const baseline = [...dualJoiner.store.get().models.values()][0];
      assert.ok(baseline?.ifcDataStore);
      assert.equal(canExportRoomAsStep(baseline.ifcDataStore), true, 'baseline unchanged shared records stay STEP-exportable');
      assert.deepEqual(await stepContainmentStoreys(baseline.id, 'A', baseline.ifcDataStore), ['Level 0', 'Level 1']);

      // Remove only the Level 0 tree edge; #41 in the raw doc still holds the original file list.
      dualDoc.transact(() => { collab.removeChild(dualDoc, roomPath(STOREYS['Level 0']), roomPath(WALLS.A)); });
      await dualJoiner.reconstructor.reconstruct();
      const settled = [...dualJoiner.store.get().models.values()][0];
      assert.ok(settled?.ifcDataStore);
      assert.equal(storeyOf(settled.ifcDataStore, 'A'), '1', 'tree and IFCX settle A to Level 1');
      assert.deepEqual(recordedStoreys(settled.ifcDataStore, 'A'), ['Level 1'], 'settled record drops A from Level 0');
      assert.deepEqual(recordedStoreys(settled.ifcDataStore, 'B'), ['Level 0'], 'B stays on Level 0');
      assert.equal(canExportRoomAsStep(settled.ifcDataStore), false, 'STEP export refuses unchanged-in-doc record settled by snapshot');
      await assert.rejects(stepContainmentStoreys(settled.id, 'A', settled.ifcDataStore), /no longer matches the IFC file/);
      assert.deepEqual(dualJoiner.notices, []);
    } finally {
      dualJoiner.reconstructor.teardown();
    }

    // When conflict resolution drops an unchanged-in-doc shared record completely (no remaining members, no new record).
    const stepSoloDual = stepFile([
      ...HEADER_RECORDS,
      "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',#2,$,$,(#50),#30);",
      "#42=IFCRELCONTAINEDINSPATIALSTRUCTURE('1relcon000000000000000',#2,$,$,(#50,#51,#52),#31);",
    ]);
    const baseSolo = await seedBase(stepSoloDual);
    const soloDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(soloDoc, baseSolo.update);
    soloDoc.transact(() => {
      collab.createEntity(soloDoc, RECORD, {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        attributes: fileContainmentAttributes('0relcon000000000000000', roomPath(STOREYS['Level 0']), [roomPath(WALLS.A)]),
        meta: { 'ifc-lite::sourceExpressId': 41 },
        stampCreatedAt: false,
      });
      collab.createEntity(soloDoc, roomPath('ifc-lite-ref-42'), {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        attributes: fileContainmentAttributes('1relcon000000000000000', roomPath(STOREYS['Level 1']), [roomPath(WALLS.A), roomPath(WALLS.B), roomPath(WALLS.C)]),
        meta: { 'ifc-lite::sourceExpressId': 42 },
        stampCreatedAt: false,
      });
    });
    const soloJoiner = joiner(soloDoc, baseSolo.blobs, 'reader-dropped');
    try {
      await soloJoiner.reconstructor.reconstruct();
      const baseline = [...soloJoiner.store.get().models.values()][0];
      assert.ok(baseline?.ifcDataStore);
      assert.equal(canExportRoomAsStep(baseline.ifcDataStore), true, 'baseline solo-dual shared records stay STEP-exportable');

      soloDoc.transact(() => { collab.removeChild(soloDoc, roomPath(STOREYS['Level 0']), roomPath(WALLS.A)); });
      await soloJoiner.reconstructor.reconstruct();
      const settled = [...soloJoiner.store.get().models.values()][0];
      assert.ok(settled?.ifcDataStore);
      assert.equal(entityForPath(settled.ifcDataStore, RECORD), null, 'emptied containment record is dropped from reconstructed model');
      assert.equal(storeyOf(settled.ifcDataStore, 'A'), '1', 'tree and IFCX settle A to Level 1');
      assert.deepEqual(recordedStoreys(settled.ifcDataStore, 'A'), ['Level 1'], 'A remains on Level 1');
      assert.equal(canExportRoomAsStep(settled.ifcDataStore), false, 'STEP export refuses when conflict resolution drops a shared record');
      await assert.rejects(stepContainmentStoreys(settled.id, 'A', settled.ifcDataStore), /no longer matches the IFC file/);
      assert.deepEqual(soloJoiner.notices, []);
    } finally {
      soloJoiner.reconstructor.teardown();
    }
  });

  it('checks a multi-child record-only move once per record rather than once per child during live reconciliation', async () => {
    const bulkWalls = Array.from({ length: 50 }, (_, i) => ({
      id: 100 + i,
      guid: `bulk${String(i).padStart(18, '0')}`,
    }));
    const bulkStep = stepFile([
      ...HEADER_RECORDS,
      ...bulkWalls.flatMap(({ id, guid }) => [
        `#${id + 100}=IFCLOCALPLACEMENT(#20,#6);`,
        `#${id}=IFCWALL('${guid}',$,'W${id}',$,$,#${id + 100},$,$,$);`,
      ]),
      `#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',#2,$,$,(${bulkWalls.map(({ id }) => `#${id}`).join(',')}),#30);`,
    ]);
    const base = await seedBase(bulkStep);
    const room = await joinRoom(bulkStep, { owner: true, seededRoom: base });
    if (room.doc.clientID === 100 || room.doc.clientID === 200) room.doc.clientID = 300;
    const [s0, s1, s2] = ['Level 0', 'Level 1', 'Level 2'].map((name) => roomPath(STOREYS[name]));
    const wallPaths = bulkWalls.map(({ guid }) => roomPath(guid));

    const moverDoc: RoomDoc = collab.createCollabDoc();
    moverDoc.clientID = 100;
    roomYjs.applyUpdate(moverDoc, roomYjs.encodeStateAsUpdate(room.doc));
    moverDoc.transact(() => {
      collab.createEntity(moverDoc, RECORD, {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        attributes: containmentAttributes(s1, wallPaths, roomPath('ifc-lite-ref-2')),
        meta: { 'ifc-lite::sourceExpressId': 41 },
        stampCreatedAt: false,
      });
      for (const wall of wallPaths) {
        collab.setChild(moverDoc, s1, wall, wall);
        collab.removeChild(moverDoc, s0, wall);
      }
      collab.setChild(moverDoc, s2, roomPath(WALLS.B), roomPath(WALLS.B));
    });
    roomYjs.applyUpdate(room.doc, roomYjs.encodeStateAsUpdate(moverDoc));

    const recordOnlyPeer: RoomDoc = collab.createCollabDoc();
    recordOnlyPeer.clientID = 200;
    roomYjs.applyUpdate(recordOnlyPeer, roomYjs.encodeStateAsUpdate(room.doc));
    recordOnlyPeer.transact(() => {
      collab.setAttribute(recordOnlyPeer, RECORD, 'bsi::ifc::prop::RelatingStructure', ref(s2));
    });
    const recordOnlyUpdate = roomYjs.encodeStateAsUpdate(recordOnlyPeer);

    const s2Children = collab.getEntity(room.doc, s2)?.get('children');
    const s2Map = s2Children && typeof s2Children === 'object' && '_map' in s2Children && s2Children._map instanceof Map
      ? s2Children._map : null;
    assert.ok(s2Map, 'S2 children map exists');
    const origValues = s2Map.values.bind(s2Map);
    let parentScans = 0;
    s2Map.values = () => { parentScans += 1; return origValues(); };
    try {
      roomYjs.applyUpdate(room.doc, recordOnlyUpdate);
    } finally {
      s2Map.values = origValues;
    }
    assert.equal(parentScans, 1, 'isRecordOnly scans S2 children once per record instead of once per child');
    assert.deepEqual(olderViewerHolders(room.doc, wallPaths[0]), [s2]);
    assert.deepEqual(olderViewerHolders(room.doc, wallPaths[49]), [s2]);
  });

  it('reconciles concurrent moves of an edge-free session-added element live without writing a tree edge', async () => {
    const base = await seedBase(STEP_MULTI);
    const [s0, s1, s2] = ['Level 0', 'Level 1', 'Level 2'].map((name) => roomPath(STOREYS[name]));
    const added = roomPath('5wall00000000000000000');
    const rel0 = roomPath('5relcon000000000000000'), rel1 = roomPath('6relcon000000000000000'), rel2 = roomPath('7relcon000000000000000');

    // Seed an edge-free session-added wall initially contained on Level 0.
    const addedDoc: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(addedDoc, base.update);
    addedDoc.transact(() => {
      collab.createEntity(addedDoc, added, {
        ifcClass: 'IfcWall',
        attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': 'Added' },
        stampCreatedAt: false,
      });
      collab.createEntity(addedDoc, rel0, {
        ifcClass: 'IfcRelContainedInSpatialStructure',
        meta: { 'ifc-lite::stepRecord': 1 },
        attributes: containmentAttributes(s0, [added]),
        stampCreatedAt: false,
      });
    });
    const addedUpdate = roomYjs.encodeStateAsUpdate(addedDoc);

    // Two peers concurrently move the session-added wall to Level 1 and Level 2 (records only, no tree edges).
    const moveTo = (clientID: number, relPath: string, target: string) => {
      const peer: RoomDoc = collab.createCollabDoc();
      peer.clientID = clientID;
      roomYjs.applyUpdate(peer, addedUpdate);
      peer.transact(() => {
        collab.deleteEntity(peer, rel0);
        collab.createEntity(peer, relPath, {
          ifcClass: 'IfcRelContainedInSpatialStructure',
          meta: { 'ifc-lite::stepRecord': 1 },
          attributes: containmentAttributes(target, [added]),
          stampCreatedAt: false,
        });
      });
      return roomYjs.encodeStateAsUpdate(peer);
    };
    const u1 = moveTo(100, rel1, s1);
    const u2 = moveTo(200, rel2, s2);

    for (const [label, updates] of [['1 then 2', [u1, u2]], ['2 then 1', [u2, u1]]] as const) {
      const room = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
      roomYjs.applyUpdate(room.doc, addedUpdate);
      assert.deepEqual(olderViewerHolders(room.doc, added), [], `${label}: session-added wall starts edge-free`);
      assert.deepEqual(containmentRecordParents(room.doc, added), [s0], `${label}: starts on Level 0`);
      for (const update of updates) roomYjs.applyUpdate(room.doc, update);
      assert.deepEqual(olderViewerHolders(room.doc, added), [], `${label}: live reconciliation writes no tree edge`);
      assert.deepEqual(containmentRecordParents(room.doc, added), [s1], `${label}: winning containment record stays`);
      assert.equal(collab.getEntity(room.doc, rel2), undefined, `${label}: emptied losing containment record deleted`);
      assert.deepEqual(
        olderViewerHolders(room.doc, added, collab.readableSnapshot(collab.snapshotToIfcx(room.doc), room.doc)),
        [s1],
        `${label}: readable snapshot agrees`,
      );
      assert.deepEqual(await stepContainmentStoreys(room.modelId, 'Added'), ['Level 1'], `${label}: live STEP export`);
      leaveRoom();
    }

    // Original IFCX record-only multi-placement (no session-added record, no edges) stays untouched on live updates.
    const ifcxWall = roomPath('6wall00000000000000000');
    const ifcxRel0 = roomPath('8relcon000000000000000'), ifcxRel2 = roomPath('9relcon000000000000000');
    const ifcxSeed: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(ifcxSeed, base.update);
    collab.seedFromIfcx(ifcxSeed, {
      ...collab.snapshotToIfcx(ifcxSeed),
      data: [
        { path: ifcxWall, attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': 'IfcxDual' } },
        { path: ifcxRel0, attributes: containmentAttributes(s0, [ifcxWall, roomPath(WALLS.A)]) },
        { path: ifcxRel2, attributes: containmentAttributes(s2, [ifcxWall]) },
      ],
    });
    const ifcxRoom = await joinRoom(STEP_MULTI, {
      owner: true,
      seededRoom: { update: roomYjs.encodeStateAsUpdate(ifcxSeed), blobs: base.blobs },
    });
    const peer: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(ifcxRoom.doc));
    peer.transact(() => {
      collab.setAttribute(peer, ifcxRel0, 'bsi::ifc::prop::RelatedElements', [ref(ifcxWall)]);
    });
    roomYjs.applyUpdate(ifcxRoom.doc, roomYjs.encodeStateAsUpdate(peer));
    assert.deepEqual(olderViewerHolders(ifcxRoom.doc, ifcxWall), [], 'IFCX record-only wall stays edge-free');
    assert.deepEqual(containmentRecordParents(ifcxRoom.doc, ifcxWall), [s0, s2], 'IFCX original multi-placement preserved');
    assert.deepEqual(containmentRecordParents(asRead(ifcxRoom.doc), ifcxWall), [s0, s2], 'IFCX readable snapshot preserves both');
  });

  it('follows a subsequent older-viewer record-only move after another peer reconciles a concurrent move', async () => {
    const base = await seedBase(STEP_MULTI);
    const wallA = roomPath(WALLS.A);
    const [s1, s3] = ['Level 1', 'Level 3'].map((name) => roomPath(STOREYS[name]));
    const u1 = await recordEditorMove(STEP_MULTI, base, LOWER, UPPER, 100);
    const u2 = await recordEditorMove(STEP_MULTI, base, LOWER, TOP, 200);

    // A third peer (distinct clientID from both movers) reconciles the concurrent moves onto Level 1.
    const room = await joinRoom(STEP_MULTI, { owner: true, seededRoom: base });
    room.doc.clientID = 300;
    roomYjs.applyUpdate(room.doc, u1);
    roomYjs.applyUpdate(room.doc, u2);
    assert.deepEqual(olderViewerHolders(room.doc, wallA), [s1], 'reconciled tree puts A on Level 1');
    const [winningRecord, ...extra] = recordsOf(room.doc, wallA);
    assert.ok(winningRecord, 'winning containment record exists');
    assert.equal(extra.length, 0, 'one containment record remains after reconciliation');
    assert.equal(winningRecord.parent, s1, 'winning containment record points to Level 1');

    // An older viewer (writes no tree edges) syncs the reconciled room, then moves A to Level 3 via RelatingStructure only.
    const olderPeer: RoomDoc = collab.createCollabDoc();
    olderPeer.clientID = 400;
    roomYjs.applyUpdate(olderPeer, roomYjs.encodeStateAsUpdate(room.doc));
    olderPeer.transact(() => {
      collab.setAttribute(olderPeer, winningRecord.path, 'bsi::ifc::prop::RelatingStructure', ref(s3));
    });
    const olderMove = roomYjs.encodeStateAsUpdate(olderPeer);

    // Both a read-only snapshot reader before live cleanup and the live editor follow the older viewer to Level 3.
    const unread: RoomDoc = collab.createCollabDoc();
    roomYjs.applyUpdate(unread, roomYjs.encodeStateAsUpdate(room.doc));
    roomYjs.applyUpdate(unread, olderMove);
    assert.deepEqual(olderViewerHolders(asRead(unread), wallA), [s3], 'readableSnapshot follows older-viewer move');
    assert.deepEqual(containmentRecordParents(asRead(unread), wallA), [s3], 'readableSnapshot keeps Level 3 record');

    roomYjs.applyUpdate(room.doc, olderMove);
    assert.deepEqual(olderViewerHolders(room.doc, wallA), [s3], 'live reconciliation moves tree edge to Level 3');
    assert.deepEqual(containmentRecordParents(room.doc, wallA), [s3], 'live reconciliation keeps Level 3 record');
    assert.equal(storeyOf(await room.late(), 'A'), '3', 'late joiner tree + IFCX agree on Level 3');
    assert.deepEqual(await stepContainmentStoreys(room.modelId, 'A'), ['Level 3'], 'live STEP export agrees on Level 3');
  });

  it('preserves a concurrent record-only move that causally follows the winning edge when a higher-ID client reconciles', async () => {
    const wallA = roomPath(WALLS.A);
    const [s1, s2, s3] = ['Level 1', 'Level 2', 'Level 3'].map((name) => roomPath(STOREYS[name]));

    for (const [label, file] of [['reused record', STEP_SINGLE_A], ['new record', STEP_MULTI]] as const) {
      const base = await seedBase(file);
      const u200 = await recordEditorMove(file, base, LOWER, TOP, 200);

      // Client 500 moves A to Level 1 while Client 200 concurrently moved A to Level 2.
      const room500 = await joinRoom(file, { owner: true, seededRoom: base });
      room500.doc.clientID = 500;
      recordModellingCommit(useViewerStore, room500.modelId, (editor, store) => reassignElementsToStoreyInStore(store, editor, [IDS.A], LOWER, UPPER));
      const u500 = roomYjs.encodeStateAsUpdate(room500.doc);
      const [winningRecord, ...extra] = recordsOf(room500.doc, wallA);
      assert.ok(winningRecord, `${label}: winning containment record exists`);
      assert.equal(extra.length, 0, `${label}: single winning containment record`);
      assert.equal(winningRecord.parent, s1, `${label}: winning record starts on Level 1`);

      // Client 400 receives only Client 500's move and updates RelatingStructure to Level 3 without writing an edge.
      const peer400: RoomDoc = collab.createCollabDoc();
      peer400.clientID = 400;
      roomYjs.applyUpdate(peer400, u500);
      peer400.transact(() => {
        collab.setAttribute(peer400, winningRecord.path, 'bsi::ifc::prop::RelatingStructure', ref(s3));
      });
      const u400 = roomYjs.encodeStateAsUpdate(peer400);

      // Client 500 receives Client 200's concurrent move and reconciles onto Level 1 before seeing Client 400.
      roomYjs.applyUpdate(room500.doc, u200);
      assert.deepEqual(olderViewerHolders(room500.doc, wallA), [s1], `${label}: client 500 reconciles concurrent move to Level 1`);
      const reconciledBy500 = roomYjs.encodeStateAsUpdate(room500.doc);

      // Before live cleanup of Client 400's move, readableSnapshot must still keep Level 3 (not overwritten by Client 500).
      const unread: RoomDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(unread, reconciledBy500);
      roomYjs.applyUpdate(unread, u400);
      assert.deepEqual(olderViewerHolders(asRead(unread), wallA), [s3], `${label}: readableSnapshot keeps Level 3`);
      assert.deepEqual(containmentRecordParents(asRead(unread), wallA), [s3], `${label}: readableSnapshot record keeps Level 3`);

      // When Client 400's update arrives at Client 500, Level 3 survives and the tree follows everywhere.
      roomYjs.applyUpdate(room500.doc, u400);
      assert.deepEqual(olderViewerHolders(room500.doc, wallA), [s3], `${label}: client 500 tree follows to Level 3`);
      assert.deepEqual(containmentRecordParents(room500.doc, wallA), [s3], `${label}: client 500 record stays on Level 3`);
      assert.equal(storeyOf(await room500.late(), 'A'), '3', `${label}: late joiner agrees on Level 3`);
      assert.deepEqual(await stepContainmentStoreys(room500.modelId, 'A'), ['Level 3'], `${label}: live STEP export agrees on Level 3`);
      leaveRoom();

      // No intermediate repair. A reader and an editor receiving one coalesced state must follow
      // Client 400 even when Client 200 still has its own matching Level 2 record.
      const batch: RoomDoc = collab.createCollabDoc();
      for (const update of [u500, u200, u400]) roomYjs.applyUpdate(batch, update);
      assert.deepEqual(olderViewerHolders(batch, wallA), [s1, s2], `${label}: both edges still compete`);
      const read = asRead(batch);
      assert.deepEqual(olderViewerHolders(read, wallA), [s3], `${label}: coalesced snapshot tree`);
      assert.deepEqual(containmentRecordParents(read, wallA), [s3], `${label}: coalesced snapshot record`);
      const receiver = await joinRoom(file, { owner: true, seededRoom: base });
      roomYjs.applyUpdate(receiver.doc, roomYjs.encodeStateAsUpdate(batch));
      assert.deepEqual(olderViewerHolders(receiver.doc, wallA), [s3], `${label}: coalesced live tree`);
      assert.deepEqual(containmentRecordParents(receiver.doc, wallA), [s3], `${label}: coalesced live record`);
      assert.deepEqual(await stepContainmentStoreys(receiver.modelId, 'A'), ['Level 3'], `${label}: coalesced STEP`);
      leaveRoom();

      // A higher-ID third-peer reconciler (600 > 500 > 400) must also preserve Client 400's Level 3 move,
      // and a lower-ID record-only follow-up (350 < 600) concurrent with its later-move reconciliation must survive too.
      const peer350: RoomDoc = collab.createCollabDoc();
      peer350.clientID = 350;
      roomYjs.applyUpdate(peer350, u400);
      peer350.transact(() => {
        collab.setAttribute(peer350, winningRecord.path, 'bsi::ifc::prop::RelatingStructure', ref(s2));
      });
      const u350 = roomYjs.encodeStateAsUpdate(peer350);

      const room600 = await joinRoom(file, { owner: true, seededRoom: base });
      room600.doc.clientID = 600;
      roomYjs.applyUpdate(room600.doc, u500);
      roomYjs.applyUpdate(room600.doc, u200);
      assert.deepEqual(olderViewerHolders(room600.doc, wallA), [s1], `${label}: client 600 reconciles concurrent move to Level 1`);
      roomYjs.applyUpdate(room600.doc, u400);
      assert.deepEqual(olderViewerHolders(room600.doc, wallA), [s3], `${label}: client 600 tree follows to Level 3`);
      assert.deepEqual(containmentRecordParents(room600.doc, wallA), [s3], `${label}: client 600 record stays on Level 3`);
      roomYjs.applyUpdate(room600.doc, u350);
      assert.deepEqual(olderViewerHolders(room600.doc, wallA), [s2], `${label}: client 600 tree follows concurrent Level 2 move`);
      assert.deepEqual(containmentRecordParents(room600.doc, wallA), [s2], `${label}: client 600 record stays on Level 2`);
      assert.equal(storeyOf(await room600.late(), 'A'), '2', `${label}: late joiner after client 600 agrees on Level 2`);
      assert.deepEqual(await stepContainmentStoreys(room600.modelId, 'A'), ['Level 2'], `${label}: live STEP export after client 600 agrees on Level 2`);
      leaveRoom();
    }
  });
});
