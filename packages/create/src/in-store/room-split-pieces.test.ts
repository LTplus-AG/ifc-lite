/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14642: one layout change may cut a room into any number of faces, and may
 * merge rooms as well. Every face must end up with exactly one room. The faces
 * are written by hand, so these run without the native plate.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { readAttributes } from './edit/placement-core.js';
import { deriveSplitGlobalId } from './edit/split-guid.js';
import { roomCandidatesFromFaces } from './room-candidates.js';
import type { LayoutFace, Pt } from './room-layout-core.js';
import { createRoomsInStore, roomChainInStore, syncRoomLayoutInStore } from './room-store.js';
import { existingSpaceFootprintEntriesByStorey } from './space-footprints.js';

const STOREY = 42, HEIGHT = 2.7, DEPTH = 3, INSET = .1;
const strip = (x0: number, x1: number, inset: number): Pt[] => [[x0 + inset, 20 + inset], [x1 - inset, 20 + inset], [x1 - inset, 20 + DEPTH - inset], [x0 + inset, 20 + DEPTH - inset]];
/** A face `DEPTH` deep from x0 to x1, inside walls 0.2 thick. */
const face = (id: number, x0: number, x1: number): LayoutFace => ({ face: id, centre: strip(x0, x1, 0), inner: strip(x0, x1, INSET), outer: strip(x0, x1, -INSET) });
const netArea = (x0: number, x1: number) => (x1 - x0 - 2 * INSET) * (DEPTH - 2 * INSET);

/** The sample model with a room, its property set and its classification on each of `faces`. */
async function session(faces: readonly LayoutFace[]) {
  const bytes = readFileSync(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
  const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { disableWorkerScan: true });
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  const rooms = createRoomsInStore(store, editor, STOREY, roomCandidatesFromFaces(faces).map((candidate, i) => ({
    outline: candidate.inner, height: HEIGHT, z: 0, Name: `Room ${i}`, PredefinedType: 'SPACE', ObjectType: 'Office',
    grossArea: candidate.grossArea, netArea: candidate.netArea, derived: false,
  })));
  rooms.forEach((id, i) => editor.addPropertySet(id, 'Pset_Control', [{ name: 'Evidence', value: `kept ${i}`, type: 'LABEL' }]));
  const reference = editor.addEntity('IfcClassificationReference', [null, 'R-1', 'Office', null, null, null]).expressId;
  const classified = editor.addEntity('IfcRelAssociatesClassification', ['0000000000000000000C00', null, null, null, rooms.map(id => `#${id}`), `#${reference}`]).expressId;
  const before = roomCandidatesFromFaces(faces, undefined, existingSpaceFootprintEntriesByStorey(store, view).get(STOREY) ?? []);
  expect(before.map(candidate => candidate.room?.expressId)).toEqual(rooms);

  const attributes = (id: number) => readAttributes(store, view, editor, id)!;
  const quantity = (id: number, name: string) => Number(view.getQuantitiesForEntity(id).find(set => set.name === 'Qto_SpaceBaseQuantities')?.quantities.find(q => q.name === name)?.value);
  /** Every live room as [from x, to x] of its outline, west to east. */
  const outlines = () => view.getNewEntities().filter(entity => entity.type.toUpperCase() === 'IFCSPACE').map(({ expressId: id }) => {
    const target = roomChainInStore(store, editor, id);
    if (!target.ok) throw new Error(`#${id} has no readable outline`);
    const xs = target.chain.footprint.map(([x]) => x);
    return { id, from: Math.min(...xs), to: Math.max(...xs), height: target.chain.thickness };
  }).sort((a, b) => a.from - b.from);
  const expectRoomPerFace = (after: readonly LayoutFace[]) => {
    const wanted = after.map(({ inner }) => [inner[0][0], inner[1][0]]).sort((a, b) => a[0] - b[0]);
    const found = outlines();
    expect(found).toHaveLength(wanted.length);
    found.forEach((room, i) => {
      expect(room.from).toBeCloseTo(wanted[i][0], 6);
      expect(room.to).toBeCloseTo(wanted[i][1], 6);
      expect(room.height).toBeCloseTo(HEIGHT, 6);
      expect(quantity(room.id, 'NetFloorArea')).toBeCloseTo(netArea(wanted[i][0] - INSET, wanted[i][1] + INSET), 6);
    });
    return found.map(room => room.id);
  };
  const expectMetadata = (id: number, source: number) => {
    expect(attributes(id)[2]).toBe(`Room ${source}`);
    expect(attributes(id)[4]).toBe('Office');
    expect(attributes(id)[9]).toBe('.SPACE.');
    expect(view.getForEntity(id).find(set => set.name === 'Pset_Control')?.properties.map(({ name, value }) => [name, value])).toEqual([['Evidence', `kept ${source}`]]);
    expect(attributes(classified)[4]).toContain(`#${id}`);
  };
  /** The layout change as the hosts run it: one recorded operation. */
  const sync = (after: readonly LayoutFace[]) => recordCompoundMutation(view, draft => syncRoomLayoutInStore(store, new StoreEditor(store, draft), before, after, [{ dataStore: store, view }], STOREY));
  const undo = () => undoRecordedMutationOperations(view, 1, () => { throw new Error('The layout change must undo as one step'); });
  const snapshot = () => structuredClone({ entities: [...view.getNewEntities()].sort((a, b) => a.expressId - b.expressId), mutations: view.getMutations(), changes: view.getEffectiveChanges() });
  return { editor, rooms, attributes, quantity, expectRoomPerFace, expectMetadata, sync, undo, snapshot };
}

/** The GlobalIds the next `count` pieces of `source` get in a model that has none yet. */
function pieceIds(source: string, count: number): string[] {
  const ids: string[] = [];
  while (ids.length < count) ids.push(deriveSplitGlobalId(source, id => ids.includes(id)));
  return ids;
}

describe('#14642 one room cut into several faces in one call', () => {
  it.each([
    // The second face beats the first and the third beats both: only all three together name the largest.
    { name: 'three pieces', after: [face(1, 20, 20.8), face(2, 20.8, 22.2), face(3, 22.2, 24)], largest: 3 },
    { name: 'four pieces', after: [face(1, 20, 20.5), face(2, 20.5, 22.1), face(3, 22.1, 22.8), face(4, 22.8, 24)], largest: 2 },
    { name: 'three pieces, the first the largest', after: [face(1, 20, 22), face(2, 22, 23), face(3, 23, 24)], largest: 1 },
    { name: 'three pieces with the original face gone', after: [face(5, 20, 20.8), face(6, 20.8, 22.2), face(7, 22.2, 24)], largest: 7 },
  ])('$name: every face gets its room', async ({ after, largest }) => {
    const s = await session([face(1, 20, 24)]);
    const [id] = s.rooms, guid = String(s.attributes(id)[0]), gross = s.quantity(id, 'GrossFloorArea'), start = s.snapshot();
    const result = s.sync(after);

    expect(result.created).toHaveLength(after.length - 1);
    expect(result.remesh).toEqual([id, ...result.created]);
    expect(result.deleted).toEqual([]);
    const pieces = s.expectRoomPerFace(after);
    expect(new Set(pieces)).toEqual(new Set(result.remesh));
    expect(pieces[after.findIndex(f => f.face === largest)], 'the original room keeps the largest piece').toBe(id);
    expect(pieces.reduce((sum, piece) => sum + s.quantity(piece, 'GrossFloorArea'), 0)).toBeCloseTo(gross, 6);

    expect(s.attributes(id)[0]).toBe(guid);
    expect(result.created.map(piece => s.attributes(piece)[0])).toEqual(pieceIds(guid, after.length - 1));
    for (const piece of pieces) s.expectMetadata(piece, 0);

    s.undo();
    expect(s.snapshot()).toEqual(start);
  });

  it('gives a part that lies inside another its own room, and the original keeps the outer one', async () => {
    const s = await session([face(1, 20, 24)]);
    const after = [face(1, 20, 24), face(2, 21, 22), face(3, 22.5, 23.5)];
    const result = s.sync(after);
    expect(result.created).toHaveLength(2);
    expect(s.expectRoomPerFace(after)).toEqual([s.rooms[0], ...result.created]);
  });

  it('splits two rooms in the same call, each with pieces of its own', async () => {
    const s = await session([face(1, 20, 24), face(2, 24, 30)]);
    const guids = s.rooms.map(id => String(s.attributes(id)[0])), start = s.snapshot();
    const after = [face(1, 20, 22), face(2, 24, 25), face(3, 22, 23), face(4, 25, 28), face(5, 23, 24), face(6, 28, 30)];
    const result = s.sync(after);
    expect(result.created).toHaveLength(4);
    expect(result.deleted).toEqual([]);
    expect(new Set(result.remesh)).toEqual(new Set([...s.rooms, ...result.created]));
    expect(result.remesh).toHaveLength(6);
    const pieces = s.expectRoomPerFace(after);
    pieces.forEach((piece, i) => s.expectMetadata(piece, i < 3 ? 0 : 1));
    expect(pieces[0]).toBe(s.rooms[0]);
    expect(pieces[4]).toBe(s.rooms[1]);
    expect(new Set(result.created.map(piece => s.attributes(piece)[0]))).toEqual(new Set(guids.flatMap(guid => pieceIds(guid, 2))));
    s.undo();
    expect(s.snapshot()).toEqual(start);
  });
});

describe('#14642 a layout change that cannot finish', () => {
  it('leaves nothing behind when the second of two rooms is refused after the first was split', async () => {
    const s = await session([face(1, 20, 24), face(2, 24, 30)]);
    // USERDEFINED needs an ObjectType, which only the room builder checks: too late for the first room.
    s.editor.setPositionalAttribute(s.rooms[1], 9, '.USERDEFINED.');
    s.editor.setPositionalAttribute(s.rooms[1], 4, null);
    const start = s.snapshot();
    expect(() => s.sync([face(1, 20, 22), face(3, 22, 24), face(2, 24, 27), face(4, 27, 30)])).toThrow('ObjectType is required');
    expect(s.snapshot()).toEqual(start);
  });
});

describe('#14642 a split and a merge in one call', () => {
  it('removes the smaller room merged into the piece the split room keeps', async () => {
    const s = await session([face(1, 20, 24), face(2, 24, 26)]);
    const [id, small] = s.rooms, start = s.snapshot();
    const after = [face(1, 20, 21), face(3, 21, 25.8)];
    const result = s.sync(after);
    expect(result.created).toHaveLength(1);
    expect(result.deleted).toEqual([small]);
    expect(result.remesh).toEqual([id, ...result.created]);
    expect(s.expectRoomPerFace(after)).toEqual([...result.created, id]);
    for (const piece of result.remesh) s.expectMetadata(piece, 0);
    s.undo();
    expect(s.snapshot()).toEqual(start);
  });

  it('lets a room merged into a piece the split room does not keep hold that piece', async () => {
    const s = await session([face(1, 20, 26), face(2, 26, 27)]);
    const after = [face(1, 20, 24), face(3, 24, 27)];
    const result = s.sync(after);
    expect(result).toEqual({ created: [], deleted: [], remesh: s.rooms });
    expect(s.expectRoomPerFace(after)).toEqual(s.rooms);
    s.rooms.forEach((id, i) => s.expectMetadata(id, i));
  });
});
