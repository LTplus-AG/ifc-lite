/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14892: a room that is merged away or deleted may hold other rooms and
 * elements. In the saved file each of them still has exactly one place.
 */

import { describe, expect, it } from 'vitest';
import { StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { STOREY, candidate, containersOf, face, missingRefs, open, wholesOf, type Session } from './__test__/room-relations.oracle.js';
import { removeProductRecorded } from './product-removal.js';
import { createRoomsInStore, syncRoomLayoutInStore } from './room-store.js';

/** West to east: the middle and the outer room are smaller than the large one, so a merge of all three keeps the large one. */
const BOUNDS = { inner: [20, 24], outer: [19, 35], middle: [35, 50], large: [50, 90] } as const;
type Room = keyof typeof BOUNDS;
interface Model { rooms: Record<Room, number>; group: number; chair: number; desk: number }

/** Four rooms on the storey, a group and two pieces of furniture; `parents` says which space each room is a part of, if any. */
async function start(origin: 'session' | 'file', parents: Partial<Record<Room, Room | 'group'>>): Promise<{ s: Session } & Model> {
  const s = await open(), { editor } = s;
  const names = Object.keys(BOUNDS) as Room[];
  const created = createRoomsInStore(s.store, editor, STOREY, names.map(name => {
    const [x0, x1] = BOUNDS[name], area = 3 * (x1 - x0);
    return { outline: face(0, x0, x1).inner, height: 3, z: 0, Name: name, grossArea: area, netArea: area, derived: false };
  }));
  const rooms = Object.fromEntries(names.map((name, i) => [name, created[i]])) as Record<Room, number>;
  const group = editor.addEntity('IfcSpace', ['0000000000000000000C01', null, 'Group', null, null, null, null, null, '.COMPLEX.', null, null]).expressId;
  editor.addEntity('IfcRelAggregates', ['0000000000000000000C02', null, null, null, `#${STOREY}`, [`#${group}`]]);
  for (const [room, parent] of Object.entries(parents) as [Room, Room | 'group'][]) {
    const relation = s.view.getNewEntities().find(({ type, attributes }) => type === 'IfcRelAggregates' && Array.isArray(attributes[5]) && attributes[5].includes(`#${rooms[room]}`))!;
    editor.setPositionalAttribute(relation.expressId, 4, `#${parent === 'group' ? group : rooms[parent]}`);
  }
  const [chair, desk] = (['outer', 'middle'] as const).map((room, i) => {
    const id = editor.addEntity('IfcFurnishingElement', [`0000000000000000000F0${i}`, null, `In ${room}`, null, null, null, null, null]).expressId;
    editor.addEntity('IfcRelContainedInSpatialStructure', [`0000000000000000000F1${i}`, null, null, null, [`#${id}`], `#${rooms[room]}`]);
    return id;
  });
  const model = { rooms, group, chair, desk };
  if (origin === 'session') return { s, ...model };
  const opened = await open(s.save());
  // An untouched file does not resolve the storey of a room below another space (#14643); any pending edit makes it do so.
  opened.editor.setAttribute(STOREY, 'Name', 'Renamed');
  return { s: opened, ...model };
}

const relationIds = (text: string) => [...text.matchAll(/=(?:IFCRELAGGREGATES|IFCRELCONTAINEDINSPATIALSTRUCTURE)\('([^']*)'/g)].map(([, id]) => id).sort();

describe.each(['session', 'file'] as const)('#14892 with a model from the %s', origin => {
  /** Merge the outer and the middle room into the large one; the inner room keeps its own face. */
  const merge = ({ store, view }: Session, { inner, outer, middle, large }: Record<Room, number>, draft = view) => syncRoomLayoutInStore(store, new StoreEditor(store, draft),
    [candidate(1, 20, 24, inner), candidate(2, 19, 35, outer), candidate(3, 35, 50, middle), candidate(4, 50, 90, large)], [face(1, 20, 24), face(4, 19, 90)]);

  it.each([
    { name: 'the storey, when the merged room was on it', parents: { inner: 'outer' }, place: 'storey' },
    { name: 'the space around the merged room', parents: { inner: 'outer', outer: 'group' }, place: 'group' },
    { name: 'the storey, when the space around the merged room is merged away too', parents: { inner: 'outer', outer: 'middle' }, place: 'storey' },
    { name: 'the space that stays, two merged rooms up', parents: { inner: 'outer', outer: 'middle', middle: 'group' }, place: 'group' },
  ] as const)('a merge moves the room inside to $name', async ({ parents, place }) => {
    const { s, rooms, group } = await start(origin, parents), before = relationIds(s.save());
    const { created, deleted } = merge(s, rooms);
    expect(created).toEqual([]);
    expect(new Set(deleted)).toEqual(new Set([rooms.outer, rooms.middle]));
    const text = s.save();
    expect(wholesOf(text, rooms.inner)).toEqual([place === 'group' ? group : STOREY]);
    for (const id of [rooms.large, group]) expect(wholesOf(text, id), `#${id}`).toEqual([STOREY]);
    expect(missingRefs(text)).toEqual([]);
    // No relation is new: the existing ones are pointed at another place.
    expect(before).toEqual(expect.arrayContaining(relationIds(text)));
  });

  it('a merge moves the furniture into the room that takes over the area', async () => {
    const { s, rooms, chair, desk } = await start(origin, {});
    merge(s, rooms);
    const text = s.save();
    for (const id of [chair, desk]) expect(containersOf(text, id), `#${id}`).toEqual([rooms.large]);
    expect(missingRefs(text)).toEqual([]);
  });

  it('follows a place that was edited by attribute name', async () => {
    const { s, rooms, chair, desk } = await start(origin, {});
    const relationOf = (id: number) => Number([...s.save().matchAll(/#(\d+)=IFCREL(?:AGGREGATES|CONTAINEDINSPATIALSTRUCTURE)\(.*\);/g)].find(([line]) => line.includes(`(#${id})`))![1]);
    s.editor.setAttribute(relationOf(rooms.inner), 'RelatingObject', `#${rooms.outer}`);
    s.editor.setAttribute(relationOf(desk), 'RelatingStructure', `#${rooms.outer}`);
    const moved = s.save();
    expect([wholesOf(moved, rooms.inner), containersOf(moved, desk)]).toEqual([[rooms.outer], [rooms.outer]]);
    expect(removeProductRecorded(s.store, s.editor, rooms.outer)).toBe(true);
    const text = s.save();
    expect(wholesOf(text, rooms.inner)).toEqual([STOREY]);
    for (const id of [chair, desk]) expect(containersOf(text, id), `#${id}`).toEqual([STOREY]);
    expect(missingRefs(text)).toEqual([]);
  });

  it('one undo puts everything back', async () => {
    const { s, rooms, chair } = await start(origin, { inner: 'outer' });
    recordCompoundMutation(s.view, draft => merge(s, rooms, draft));
    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('The merge must record one compound'); });
    const text = s.save();
    expect(wholesOf(text, rooms.inner)).toEqual([rooms.outer]);
    expect(containersOf(text, chair)).toEqual([rooms.outer]);
  });

  it.each([
    { name: 'the storey', parents: { inner: 'outer' }, place: 'storey' },
    { name: 'the space around it', parents: { inner: 'outer', outer: 'group' }, place: 'group' },
  ] as const)('deleting a room moves what is in it to $name, and undo puts it back', async ({ parents, place }) => {
    const { s, rooms, group, chair, desk } = await start(origin, parents), home = place === 'group' ? group : STOREY;
    expect(removeProductRecorded(s.store, s.editor, rooms.outer)).toBe(true);
    const text = s.save();
    expect(wholesOf(text, rooms.inner)).toEqual([home]);
    expect(containersOf(text, chair)).toEqual([home]);
    expect(containersOf(text, desk)).toEqual([rooms.middle]);
    expect(missingRefs(text)).toEqual([]);
    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('The deletion must record one compound'); });
    const undone = s.save();
    expect(wholesOf(undone, rooms.inner)).toEqual([rooms.outer]);
    expect(containersOf(undone, chair)).toEqual([rooms.outer]);
  });

  it.each([
    { name: 'contained in the storey', relate: ({ editor }: Session, _rooms: Record<Room, number>, chair: number) => {
      editor.addEntity('IfcRelContainedInSpatialStructure', ['0000000000000000000G00', null, null, null, [`#${chair}`], `#${STOREY}`]);
      return { wholes: [], containers: [STOREY] };
    } },
    { name: 'contained in another room', relate: ({ editor }: Session, { large }: Record<Room, number>, chair: number) => {
      editor.addEntity('IfcRelContainedInSpatialStructure', ['0000000000000000000G00', null, null, null, [`#${chair}`], `#${large}`]);
      return { wholes: [], containers: [large] };
    } },
    { name: 'part of an assembly on the storey', relate: ({ editor }: Session, _rooms: Record<Room, number>, chair: number) => {
      const assembly = editor.addEntity('IfcElementAssembly', ['0000000000000000000G01', null, 'Set', null, null, null, null, null, null, null]).expressId;
      editor.addEntity('IfcRelContainedInSpatialStructure', ['0000000000000000000G02', null, null, null, [`#${assembly}`], `#${STOREY}`]);
      editor.addEntity('IfcRelAggregates', ['0000000000000000000G03', null, null, null, `#${assembly}`, [`#${chair}`]]);
      return { wholes: [assembly], containers: [] };
    } },
  ])('an element in the room that is also $name keeps only that place, and undo restores both', async ({ relate }) => {
    const { s: first, rooms, chair } = await start('session', {});
    // A lamp shares the chair's relation: it has no other place, so it still moves.
    const lamp = first.editor.addEntity('IfcFurnishingElement', ['0000000000000000000F20', null, 'Lamp', null, null, null, null, null]).expressId;
    const inRoom = first.view.getNewEntities().find(({ type, attributes }) => type === 'IfcRelContainedInSpatialStructure' && attributes[5] === `#${rooms.outer}`)!;
    first.editor.setPositionalAttribute(inRoom.expressId, 4, [`#${chair}`, `#${lamp}`]);
    const { wholes, containers } = relate(first, rooms, chair);
    const s = origin === 'session' ? first : await open(first.save()), before = s.save();
    const places = (text: string, id: number) => ({ wholes: wholesOf(text, id), containers: containersOf(text, id).sort((a, b) => a - b) });
    expect(places(before, chair)).toEqual({ wholes, containers: [...containers, rooms.outer].sort((a, b) => a - b) });

    expect(removeProductRecorded(s.store, s.editor, rooms.outer)).toBe(true);
    const text = s.save();
    expect(places(text, chair)).toEqual({ wholes, containers });
    expect(places(text, lamp)).toEqual({ wholes: [], containers: [STOREY] });
    expect(missingRefs(text)).toEqual([]);

    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('The deletion must record one compound'); });
    for (const id of [chair, lamp]) expect(places(s.save(), id)).toEqual(places(before, id));
  });

  it('an element in two rooms that are merged away gets one place', async () => {
    const { s, rooms, chair } = await start(origin, {});
    s.editor.addEntity('IfcRelContainedInSpatialStructure', ['0000000000000000000G04', null, null, null, [`#${chair}`], `#${rooms.middle}`]);
    merge(s, rooms);
    expect(containersOf(s.save(), chair)).toEqual([rooms.large]);
  });

  /** The large room is in the outer one through containment, alone or in one relation with the chair. */
  const contain = async (shared: boolean) => {
    const { s: first, ...model } = await start('session', {}), { rooms, chair } = model;
    const relations = first.view.getNewEntities();
    first.editor.removeEntity(relations.find(({ type, attributes }) => type === 'IfcRelAggregates' && Array.isArray(attributes[5]) && attributes[5].includes(`#${rooms.large}`))!.expressId);
    if (shared) {
      const inRoom = relations.find(({ type, attributes }) => type === 'IfcRelContainedInSpatialStructure' && attributes[5] === `#${rooms.outer}`)!;
      first.editor.setPositionalAttribute(inRoom.expressId, 4, [`#${chair}`, `#${rooms.large}`]);
    } else first.editor.addEntity('IfcRelContainedInSpatialStructure', ['0000000000000000000G05', null, null, null, [`#${rooms.large}`], `#${rooms.outer}`]);
    return { s: origin === 'session' ? first : await open(first.save()), ...model };
  };

  it.each([{ shared: false }, { shared: true }])('a room that the merged one contains takes over and stays on the storey (one relation: $shared)', async ({ shared }) => {
    const { s, rooms, chair } = await contain(shared);
    expect(containersOf(s.save(), rooms.large)).toEqual([rooms.outer]);
    merge(s, rooms);
    const text = s.save();
    expect([...wholesOf(text, rooms.large), ...containersOf(text, rooms.large)]).toEqual([STOREY]);
    expect([...wholesOf(text, chair), ...containersOf(text, chair)]).toEqual([rooms.large]);
    expect(wholesOf(text, rooms.inner)).toEqual([STOREY]);
    expect(missingRefs(text)).toEqual([]);
  });

  it('two rooms that hold each other: the one that stays goes to the storey, not into itself', async () => {
    const { s: first, rooms } = await start('session', {});
    for (const room of [rooms.inner, rooms.outer]) {
      first.editor.removeEntity(first.view.getNewEntities().find(({ type, attributes }) => type === 'IfcRelAggregates' && Array.isArray(attributes[5]) && attributes[5].includes(`#${room}`))!.expressId);
    }
    for (const [i, [whole, part]] of [[rooms.inner, rooms.outer], [STOREY, rooms.outer], [rooms.outer, rooms.inner]].entries()) {
      first.editor.addEntity('IfcRelAggregates', [`0000000000000000000H0${i}`, null, null, null, `#${whole}`, [`#${part}`]]);
    }
    const s = origin === 'session' ? first : await open(first.save());
    expect(removeProductRecorded(s.store, s.editor, rooms.outer)).toBe(true);
    const text = s.save();
    expect(wholesOf(text, rooms.inner)).toEqual([STOREY]);
    expect(missingRefs(text)).toEqual([]);
  });

  /** The same model with the place of `room` held by an IfcRelNests. */
  const nest = async (parents: Partial<Record<Room, Room | 'group'>>, room: Room) => {
    const { s: first, ...model } = await start('session', parents);
    const relation = first.view.getNewEntities().find(({ type, attributes }) => type === 'IfcRelAggregates' && Array.isArray(attributes[5]) && attributes[5].includes(`#${model.rooms[room]}`))!;
    const whole = first.view.getPositionalMutationsForEntity(relation.expressId)?.get(4) ?? relation.attributes[4];
    first.editor.removeEntity(relation.expressId);
    first.editor.addEntity('IfcRelNests', ['0000000000000000000J00', null, null, null, whole, [`#${model.rooms[room]}`]]);
    return { s: origin === 'session' ? first : await open(first.save()), ...model };
  };
  const allWholes = (text: string, id: number) => [...wholesOf(text, id), ...wholesOf(text, id, 'IFCRELNESTS')];

  it.each(['merging', 'deleting'] as const)('%s a room moves a room nested in it', async how => {
    const { s, rooms } = await nest({ inner: 'outer' }, 'inner');
    expect(allWholes(s.save(), rooms.inner)).toEqual([rooms.outer]);
    if (how === 'merging') merge(s, rooms); else removeProductRecorded(s.store, s.editor, rooms.outer);
    const text = s.save();
    expect(allWholes(text, rooms.inner)).toEqual([STOREY]);
    expect(missingRefs(text)).toEqual([]);
  });

  it('what is in a deleted room moves to the space the room was nested in', async () => {
    const { s, rooms, group, chair } = await nest({ inner: 'outer', outer: 'group' }, 'outer');
    removeProductRecorded(s.store, s.editor, rooms.outer);
    const text = s.save();
    expect(allWholes(text, rooms.inner)).toEqual([group]);
    expect(containersOf(text, chair)).toEqual([group]);
  });

  it('an element in the room that is nested in something else keeps only that place', async () => {
    const { s: first, rooms, chair } = await start('session', {});
    const assembly = first.editor.addEntity('IfcElementAssembly', ['0000000000000000000G01', null, 'Set', null, null, null, null, null, null, null]).expressId;
    first.editor.addEntity('IfcRelContainedInSpatialStructure', ['0000000000000000000G02', null, null, null, [`#${assembly}`], `#${STOREY}`]);
    first.editor.addEntity('IfcRelNests', ['0000000000000000000G03', null, null, null, `#${assembly}`, [`#${chair}`]]);
    const s = origin === 'session' ? first : await open(first.save());
    removeProductRecorded(s.store, s.editor, rooms.outer);
    const text = s.save();
    expect(allWholes(text, chair)).toEqual([assembly]);
    expect(containersOf(text, chair)).toEqual([]);
  });
});
