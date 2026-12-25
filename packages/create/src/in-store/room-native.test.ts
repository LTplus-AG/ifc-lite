/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { readFaces, flattenRoomRects, applyLayoutOp, type RoomPlate, type Pt } from './room-layout-core.js';
import { roomCandidatesFromFaces, occupancyTest } from './room-candidates.js';
import { existingSpaceFootprintEntriesByStorey } from './space-footprints.js';
import { planRoomCreation } from './room-creation-plan.js';
import { storeyFootprintFaceInStore } from './room-footprint-native.js';
import { createRoomsInStore, syncRoomLayoutInStore, updateRoomOutlineInStore, roomChainInStore } from './room-store.js';

// #6232 D5 invariant: a native DCEL rectangle split partitions its original
// room area; writing it into a real Bonsai storey preserves root identity.
const wasm = new URL('../../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const available = existsSync(wasm);
const sample = new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url);
let fromRects: (rects: Float64Array, weld: number, min: number) => RoomPlate;
beforeAll(async () => {
  if (!available) { console.warn('Room native controls require pnpm build:wasm'); return; }
  const runtime = await import('@ifc-lite/wasm');
  runtime.initSync({ module: readFileSync(wasm) });
  fromRects = (rects, weld, min) => runtime.SpacePlateHandle.fromWallRects(rects, weld, min);
});
const rects: Pt[][] = [
  [[20,19.9],[24,19.9],[24,20.1],[20,20.1]], [[23.9,20],[24.1,20],[24.1,23],[23.9,23]],
  [[20,22.9],[24,22.9],[24,23.1],[20,23.1]], [[19.9,20],[20.1,20],[20.1,23],[19.9,23]],
];
async function session(bytes: Uint8Array = readFileSync(sample)) {
  const store = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  return { store, view, editor };
}
function candidates(store: Awaited<ReturnType<typeof session>>['store'], editor: StoreEditor, plate: RoomPlate) {
  const view = editor.getMutationView();
  const spaces = existingSpaceFootprintEntriesByStorey(store, view).get(42) ?? [];
  return roomCandidatesFromFaces(readFaces(plate), occupancyTest(spaces.map(space => space.footprint), []), spaces);
}

it.skipIf(!available)('native split/merge rewrites real IFC rooms with stable larger identity and exact occupied rereads', async () => {
  const { store, view, editor } = await session();
  const plate = fromRects(flattenRoomRects(rects), .05, Number.MIN_VALUE);
  try {
    const [face] = candidates(store, editor, plate);
    expect(face).toBeDefined();
    expect(face.grossArea).toBeCloseTo(12, 1);
    const [id] = createRoomsInStore(store, editor, 42, [{ outline: face.inner, height: 3, z: 0, Name: 'Native room', grossArea: face.grossArea, netArea: face.netArea, derived: true }]);
    editor.addPropertySet(id, 'Pset_Control', [{ name: 'Evidence', value: 'preserved', type: 'LABEL' }]);
    const guid = editor.getNewEntity(id)!.attributes[0];
    const before = candidates(store, editor, plate);
    expect(before[0].taken).toBe(true);
    expect(before[0].room?.expressId).toBe(id);
    expect(applyLayoutOp(plate, { kind: 'split', a: [21, 20], b: [21, 23] }, .01)).toBe(true);
    const sync = syncRoomLayoutInStore(store, editor, before, readFaces(plate));
    expect(sync.created).toHaveLength(1);
    expect(sync.remesh).toContain(id);
    expect(editor.getNewEntity(id)!.attributes[0]).toBe(guid);
    const splitCandidates = candidates(store, editor, plate);
    expect(splitCandidates).toHaveLength(2);
    expect(splitCandidates.every(room => room.taken)).toBe(true);
    const kept = roomChainInStore(store, editor, id);
    expect(kept.ok).toBe(true);
    if (kept.ok) expect(kept.chain.footprint.some(([x]) => x > 23)).toBe(true);
    expect(applyLayoutOp(plate, { kind: 'remove', at: [21, 21.5] }, .01)).toBe(true);
    const merged = syncRoomLayoutInStore(store, editor, splitCandidates, readFaces(plate));
    expect(merged.deleted).toEqual(sync.created);
    expect(merged.remesh).toEqual([id]);
    expect(editor.getNewEntity(id)!.attributes[0]).toBe(guid);
    const exported = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
    const parsed = await new IfcParser().parseColumnar(exported.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
    expect(parsed.entityIndex.byId.has(id)).toBe(true);
    expect(parsed.entityIndex.byId.has(sync.created[0])).toBe(false);
    expect(new TextDecoder().decode(exported)).toContain('preserved');
    expect(candidates(store, editor, plate)).toHaveLength(1);
    expect(candidates(store, editor, plate)[0].taken).toBe(true);
  } finally { plate.free(); }
});

it.skipIf(!available)('a split room takes every GlobalId it authors, its aggregation included, from the supplied source', async () => {
  /** The first string attribute (the GlobalId, for rooted records) of every record a seeded split authors, by entity type. */
  const splitOnce = async (seed: number) => {
    const { store, editor } = await session();
    const plate = fromRects(flattenRoomRects(rects), .05, Number.MIN_VALUE);
    try {
      const source = (start: number) => {
        let state = start >>> 0;
        return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
      };
      const [face] = candidates(store, editor, plate);
      // The split room's GlobalId derives from this room's, so this room gets one fixed seed for every run.
      createRoomsInStore(store, editor, 42, [{ outline: face.inner, height: 3, z: 0, Name: 'Room', grossArea: face.grossArea, netArea: face.netArea, derived: true }], { guidRandom: source(1) });
      const guidRandom = source(seed);
      const before = candidates(store, editor, plate);
      expect(applyLayoutOp(plate, { kind: 'split', a: [21, 20], b: [21, 23] }, .01)).toBe(true);
      const existing = new Set(editor.getNewEntities().map((e) => e.expressId));
      const sync = syncRoomLayoutInStore(store, editor, before, readFaces(plate), [], undefined, { guidRandom });
      expect(sync.created).toHaveLength(1);
      return editor.getNewEntities()
        .filter((e) => !existing.has(e.expressId) && typeof e.attributes[0] === 'string' && !e.attributes[0].startsWith('#'))
        .map((e) => `${e.type.toUpperCase()} ${String(e.attributes[0])}`)
        .sort();
    } finally { plate.free(); }
  };
  const aggregation = (ids: string[]) => ids.filter((id) => id.startsWith('IFCRELAGGREGATES '));
  const first = await splitOnce(42);
  expect(aggregation(first)).toHaveLength(1);
  expect(await splitOnce(42)).toEqual(first);
  expect(aggregation(await splitOnce(7))).not.toEqual(aggregation(first));
});

it.skipIf(!available)('update/no-room refusal preserves graph and creation late refusal preserves allocator', async () => {
  const { store, view, editor } = await session();
  const plate = fromRects(flattenRoomRects(rects), .05, Number.MIN_VALUE);
  try {
    const [face] = candidates(store, editor, plate);
    const params = { outline: face.inner, height: 3, z: 0, Name: 'Room', grossArea: face.grossArea, netArea: face.netArea, derived: true };
    const [id] = createRoomsInStore(store, editor, 42, [params]);
    const snapshot = () => structuredClone({ records: editor.getNewEntities(), journal: view.getMutations() });
    const before = snapshot(), next = view.peekNextExpressId();
    expect(updateRoomOutlineInStore(store, editor, id, 'inner', () => [])).toEqual({ ok: false, reason: 'noRoom' });
    expect(snapshot()).toEqual(before);
    expect(() => createRoomsInStore(store, editor, 42, [params, { ...params, height: -1 }])).toThrow();
    expect(snapshot()).toEqual(before);
    expect(view.peekNextExpressId()).toBe(next);
    const updated = updateRoomOutlineInStore(store, editor, id, 'center', () => candidates(store, editor, plate));
    expect(updated.ok).toBe(true);
    const chain = roomChainInStore(store, editor, id);
    expect(chain.ok).toBe(true);
    if (chain.ok) expect(chain.chain.footprint.some(([x]) => x < 20.05)).toBe(true);
  } finally { plate.free(); }
});


it.skipIf(!available)('shared source geometry refuses updates without changing either occurrence or allocation', async () => {
  const { store, view, editor } = await session();
  const plate = fromRects(flattenRoomRects(rects), .05, Number.MIN_VALUE);
  try {
    const [face] = candidates(store, editor, plate);
    const params = { outline: face.inner, height: 3, z: 0, Name: 'Shared control', grossArea: face.grossArea, netArea: face.netArea, derived: true };
    const [id, peer] = createRoomsInStore(store, editor, 42, [params, params]);
    editor.setPositionalAttribute(peer, 6, editor.getNewEntity(id)!.attributes[6]);
    // Export/reparse makes the alias a file-supplied shared solid, not merely
    // two authored references the source inverse walk never sees.
    const bytes = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content;
    const parsed = await new IfcParser().parseColumnar(bytes.slice().buffer as ArrayBuffer, { disableWorkerScan: true });
    const sourceView = new MutablePropertyView(null, 'source'), sourceEditor = new StoreEditor(parsed, sourceView);
    const before = structuredClone({ records: sourceEditor.getNewEntities(), journal: sourceView.getMutations() }), next = sourceView.peekNextExpressId();
    expect(() => updateRoomOutlineInStore(parsed, sourceEditor, id, 'center', () => candidates(parsed, sourceEditor, plate))).toThrow(/shares placement or geometry/);
    expect({ records: sourceEditor.getNewEntities(), journal: sourceView.getMutations() }).toEqual(before);
    expect(sourceView.peekNextExpressId()).toBe(next);
    expect(sourceView.isDeleted(id)).toBe(false);
    expect(sourceView.isDeleted(peer)).toBe(false);
  } finally { plate.free(); }
});

it.skipIf(!available)('native Auto/Pick/footprint policy preserves occupancy, naming and boundary measures', async () => {
  const { store, editor } = await session();
  const plate = fromRects(flattenRoomRects(rects), .05, Number.MIN_VALUE);
  try {
    const rooms = candidates(store, editor, plate);
    const options = { action: 'auto' as const, boundary: 'inner' as const, height: 3, z: 0, existingCount: 0, namePattern: 'Room {n}' };
    const plan = planRoomCreation(rooms, options);
    expect(plan).toHaveLength(1);
    expect(plan[0].Name).toBe('Room 1');
    expect(plan[0].grossArea).toBeGreaterThan(plan[0].netArea);
    const picked = planRoomCreation(rooms, { ...options, action: 'pick', point: [22, 21] });
    expect(picked).toEqual(plan);
    createRoomsInStore(store, editor, 42, plan);
    const occupied = candidates(store, editor, plate);
    expect(planRoomCreation(occupied, options)).toEqual([]);
    expect(() => planRoomCreation(occupied, { ...options, action: 'pick', point: [22, 21] })).toThrow(/already/);
    const footprint = storeyFootprintFaceInStore({ fromWallRects: fromRects }, rects.map(corners => ({ corners, centreline: [corners[0], corners[1]], thickness: .2 })), .05);
    expect(footprint?.centre).toEqual(rooms[0].centre);
  } finally { plate.free(); }
});

function spaceIdentity(store: Awaited<ReturnType<typeof session>>['store'], id: number) {
  const entity = store.getEntity(id);
  if (!entity) return undefined;
  const out: Record<string, string> = {};
  for (const [name, index] of [['Name', 2], ['Description', 3], ['ObjectType', 4], ['LongName', 7]] as const) {
    if (typeof entity.attributes[index] === 'string') out[name] = entity.attributes[index];
  }
  return out;
}

it.skipIf(!available)('a split room carries its edited name, description, type and long name to the new room (#14568)', async () => {
  const { store, view, editor } = await session();
  const plate = fromRects(flattenRoomRects(rects), .05, Number.MIN_VALUE);
  try {
    const [face] = candidates(store, editor, plate);
    const [id] = createRoomsInStore(store, editor, 42, [{ outline: face.inner, height: 3, z: 0, Name: 'Native room', grossArea: face.grossArea, netArea: face.netArea, derived: true }]);
    const now = { Name: 'Edited room', Description: 'Edited text', ObjectType: 'Edited type', LongName: 'Edited long name' };
    for (const [name, value] of Object.entries(now)) view.setAttribute(id, name, value);
    const before = candidates(store, editor, plate);
    expect(applyLayoutOp(plate, { kind: 'split', a: [21, 20], b: [21, 23] }, .01)).toBe(true);
    const { created: [added] } = syncRoomLayoutInStore(store, editor, before, readFaces(plate));
    const saved = await session(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content);
    for (const room of [id, added]) expect(spaceIdentity(saved.store, room)).toEqual(now);
  } finally { plate.free(); }
});

it.skipIf(!available).each(['#12', '.A.', '*', '$'].flatMap(text => (['file', 'session'] as const).filter(from => from === 'file' || text !== '$').map(from => ({ text, from }))))(
  'a room split in the layout keeps the text $text from the $from as text, also in a second split (#14568)', async ({ text, from }) => {
    const texts = { Name: text, Description: text, ObjectType: text, LongName: text };
    const exported = (s: Awaited<ReturnType<typeof session>>) => new StepExporter(s.store, s.view).export({ schema: 'IFC4', applyMutations: true }).content;
    const plate = fromRects(flattenRoomRects(rects), .05, Number.MIN_VALUE);
    try {
      const first = await session();
      const [face] = candidates(first.store, first.editor, plate);
      const [id] = createRoomsInStore(first.store, first.editor, 42, [{ outline: face.inner, height: 3, z: 0, Name: 'Native room', grossArea: face.grossArea, netArea: face.netArea, derived: true }]);
      if (from === 'file') for (const slot of [2, 3, 4, 7]) first.editor.setPositionalAttribute(id, slot, { literal: text });
      const open = await session(exported(first));
      if (from === 'session') for (const [name, value] of Object.entries(texts)) open.view.setAttribute(id, name, value);
      const rooms = [id];
      for (const x of [21, 20.5]) {
        const before = candidates(open.store, open.editor, plate);
        expect(applyLayoutOp(plate, { kind: 'split', a: [x, 20], b: [x, 23] }, .01)).toBe(true);
        rooms.push(...syncRoomLayoutInStore(open.store, open.editor, before, readFaces(plate)).created);
      }
      expect(rooms).toHaveLength(3);
      const file = exported(open), saved = await session(file), lines = new TextDecoder().decode(file).split('\n');
      for (const room of rooms) expect(spaceIdentity(saved.store, room)).toEqual(texts);
      for (const room of rooms.slice(1)) expect(lines.find(line => line.startsWith(`#${room}=`))).toContain(`,'${text}','${text}','${text}',#`);
    } finally { plate.free(); }
  });
