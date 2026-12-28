/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** In the saved file, the piece cut from a room or an element is in the zones, systems and groups of the original. */

import { describe, expect, it } from 'vitest';
import type { IfcAttributeValue } from '@ifc-lite/data';
import { StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { BUILDING, STOREY, candidate, face, missingRefs, modelIn, open, type Schema, type Session } from './__test__/room-relations.oracle.js';
import { splitElementInStore, type ElementSplitCut } from './element-split.js';
import { addOrdinaryElementInStore, type OrdinaryInStoreElement } from './ordinary-element.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { createRoomsInStore, syncRoomLayoutInStore } from './room-store.js';

type Relate = (type: string, attributes: IfcAttributeValue[]) => number;
const LIST = { IFCRELASSIGNSTOGROUP: 4, IFCRELASSIGNSTOGROUPBYFACTOR: 4, IFCRELSERVICESBUILDINGS: 5 } as const;

/** The list of every group and service relation of the file, by the id of the relation. */
function memberships(text: string): Map<number, number[]> {
  expect(missingRefs(text)).toEqual([]);
  return new Map([...text.matchAll(/^#(\d+)=(IFCRELASSIGNSTOGROUP|IFCRELASSIGNSTOGROUPBYFACTOR|IFCRELSERVICESBUILDINGS)\((.*)\);/gm)].map(([, id, type, args]) => {
    const slot = LIST[type as keyof typeof LIST], lists = [...args.matchAll(/\(([^)]*)\)/g)];
    expect(lists).toHaveLength(1);
    expect(args.slice(0, lists[0].index).split(',')).toHaveLength(slot + 1);
    return [Number(id), lists[0][1].split(',').map(ref => Number(ref.slice(1)))];
  }));
}
/** [structure, elements] of every spatial reference in the file. */
function references(text: string): [number, number[]][] {
  expect(missingRefs(text)).toEqual([]);
  return [...text.matchAll(/^#\d+=IFCRELREFERENCEDINSPATIALSTRUCTURE\([^(]*\(([^)]*)\),#(\d+)\);/gm)]
    .map(([, elements, structure]): [number, number[]] => [Number(structure), elements.split(',').map(ref => Number(ref.slice(1)))]).sort(([a], [b]) => a - b);
}
const relate = ({ editor }: Session): Relate => {
  let guid = 0;
  return (type, attributes) => editor.addEntity(type, [`0000000000000000S${String(guid++).padStart(5, '0')}`, null, null, null, ...attributes]).expressId;
};

/** Rooms of 4 and 2 m; `arrange` puts them in groups first. */
async function rooms(origin: 'session' | 'file', arrange: (add: Relate, large: number, small: number) => void, schema: Schema = 'IFC4') {
  const s = await open(modelIn(schema));
  const [large, small] = createRoomsInStore(s.store, s.editor, STOREY, [[20, 24], [24, 26]].map(([x0, x1]) => (
    { outline: face(0, x0, x1).inner, height: 3, z: 0, Name: 'Room', grossArea: 3 * (x1 - x0), netArea: 3 * (x1 - x0), derived: false })));
  arrange(relate(s), large, small);
  return { s: origin === 'session' ? s : await open(s.save(schema)), large, small, schema };
}
const layoutCut = ({ store, view }: Session, large: number, draft = view) => {
  const { created } = syncRoomLayoutInStore(store, new StoreEditor(store, draft), [candidate(1, 20, 24, large)], [face(1, 20, 21.5), face(2, 21.5, 22.5), face(3, 22.5, 24)]);
  expect(created).toHaveLength(2);
  return created;
};
const toolCut = ({ store, editor }: Session, large: number) => [splitElementInStore(store, editor, large, { kind: 'slab', a: [22.5, 10], b: [22.5, 30] }).addedId];

describe.each(['session', 'file'] as const)('splitting a room from the %s', origin => {
  describe.each([['room layout', layoutCut], ['split tool', toolCut]] as const)('with the %s', (_, cut) => {
    it.each(['IFC2X3', 'IFC4', 'IFC4X3'] as const)('puts the new rooms in its zones and systems in an %s file', async schema => {
      const ids: Record<string, number> = {};
      const { s, large, small } = await rooms(origin, (add, room, next) => {
        const system = add('IfcSystem', [null]), zone = () => add('IfcZone', schema === 'IFC2X3' ? [null] : [null, null]);
        ids.zone = add('IfcRelAssignsToGroup', [[`#${room}`, `#${next}`], null, `#${zone()}`]);
        ids.second = add('IfcRelAssignsToGroup', [[`#${room}`], null, `#${zone()}`]);
        ids.other = add('IfcRelAssignsToGroup', [[`#${next}`], null, `#${zone()}`]);
        ids.served = add('IfcRelServicesBuildings', [`#${system}`, [`#${STOREY}`, `#${room}`]]);
        if (schema !== 'IFC2X3') ids.factor = add('IfcRelAssignsToGroupByFactor', [[`#${room}`], null, `#${zone()}`, 0.5]);
      }, schema);
      const added = cut(s, large);
      const expected = new Map([[ids.zone, [large, small, ...added]], [ids.second, [large, ...added]], [ids.other, [small]], [ids.served, [STOREY, large, ...added]]]);
      if (ids.factor) expected.set(ids.factor, [large, ...added]);
      expect(memberships(s.save(schema))).toEqual(expected);
    });
  });

  it.each([['room layout', layoutCut], ['split tool', toolCut]] as const)('puts the new rooms in its spatial zone, with the %s', async (_, cut) => {
    let zone = 0;
    const { s, large, small } = await rooms(origin, (add, room, next) => {
      zone = add('IfcSpatialZone', Array<null>(5).fill(null));
      add('IfcRelReferencedInSpatialStructure', [[`#${next}`, `#${room}`], `#${zone}`]);
    });
    const added = cut(s, large);
    expect(references(s.save())).toEqual([[zone, [small, large, ...added]]]);
  });

  it('goes by what a relation says after an edit by attribute name', async () => {
    const { s, large } = await rooms(origin, (add, room) => {
      add('IfcSpatialZone', Array<null>(5).fill(null));
      add('IfcRelReferencedInSpatialStructure', [[`#${room}`], `#${BUILDING}`]);
    });
    const idOf = (type: string) => Number(new RegExp(`^#(\\d+)=${type}\\(`, 'm').exec(s.save())![1]);
    const zone = idOf('IFCSPATIALZONE');
    s.editor.setAttribute(idOf('IFCRELREFERENCEDINSPATIALSTRUCTURE'), 'RelatingStructure', `#${zone}`);
    expect(references(s.save())).toEqual([[zone, [large]]]);
    const added = layoutCut(s, large);
    expect(references(s.save())).toEqual([[zone, [large, ...added]]]);
  });

  it('lets a system that serves the room by reference, as in IFC4X3, serve each new room', async () => {
    let system = 0, duct = 0;
    const { s, large } = await rooms(origin, (add, room) => {
      system = add('IfcDistributionSystem', [null, null, null]);
      duct = add('IfcDuctSegment', Array<null>(5).fill(null));
      add('IfcRelReferencedInSpatialStructure', [[`#${duct}`, `#${system}`], `#${room}`]);
    }, 'IFC4X3');
    const [first, second] = layoutCut(s, large);
    // The duct reaches into one of the rooms, and the file does not say which.
    expect(references(s.save('IFC4X3'))).toEqual([[large, [duct, system]], [first, [system]], [second, [system]]]);
  });

  it('does so again for a piece that is split', async () => {
    let zone = 0;
    const { s, large } = await rooms(origin, (add, room) => { zone = add('IfcRelAssignsToGroup', [[`#${room}`], null, `#${add('IfcZone', [null, null])}`]); });
    const [second] = toolCut(s, large);
    const { addedId } = splitElementInStore(s.store, s.editor, second, { kind: 'slab', a: [23.5, 10], b: [23.5, 30] });
    expect(memberships(s.save()).get(zone)).toEqual([large, second, addedId]);
  });

  it('does not give the new room the zone of a room that the same edit merges into the original', async () => {
    const ids: Record<string, number> = {};
    const { s, large, small } = await rooms(origin, (add, room, next) => {
      ids.own = add('IfcRelAssignsToGroup', [[`#${room}`], null, `#${add('IfcZone', [null, null])}`]);
      ids.merged = add('IfcRelAssignsToGroup', [[`#${next}`], null, `#${add('IfcZone', [null, null])}`]);
    });
    const sync = syncRoomLayoutInStore(s.store, s.editor, [candidate(1, 20, 24, large), candidate(2, 24, 26, small)], [face(2, 21.5, 26), face(3, 20, 21.5)]);
    expect([sync.created.length, sync.deleted]).toEqual([1, [small]]);
    expect(memberships(s.save())).toEqual(new Map([[ids.own, [large, sync.created[0]]], [ids.merged, [large]]]));
  });

  it('one undo puts the groups back', async () => {
    const { s, large } = await rooms(origin, (add, room) => { add('IfcRelAssignsToGroup', [[`#${room}`], null, `#${add('IfcZone', [null, null])}`]); });
    const before = memberships(s.save());
    recordCompoundMutation(s.view, draft => layoutCut(s, large, draft));
    expect(memberships(s.save())).not.toEqual(before);
    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('The split must record one compound'); });
    expect(memberships(s.save())).toEqual(before);
  });
});

const ELEMENTS: readonly [OrdinaryInStoreElement, ElementSplitCut][] = [
  [{ kind: 'wall', params: { Start: [0, 0, 0], End: [6, 0, 0], Thickness: 0.2, Height: 3 } }, { kind: 'wall', distance: 4 }],
  [{ kind: 'beam', params: { Start: [0, 0, 3], End: [6, 0, 3], Width: 0.2, Height: 0.3 } }, { kind: 'linear', distance: 4 }],
  [{ kind: 'slab', params: { Position: [0, 0, 0], Width: 6, Depth: 3, Thickness: 0.2 } }, { kind: 'slab', a: [4, -1], b: [4, 9] }],
];
it.each(ELEMENTS.map(([element, cut]) => [element.kind, element, cut] as const))('puts the new piece of a split %s in the system of the original', async (_, element, cut) => {
  const s = await open(), add = relate(s);
  const id = addOrdinaryElementInStore(s.editor, resolveSpatialAnchor(s.store, STOREY, s.view), element);
  const relation = add('IfcRelAssignsToGroup', [[`#${id}`], null, `#${add('IfcBuildingSystem', [null, null, null])}`]);
  const opened = await open(s.save());
  const { addedId } = splitElementInStore(opened.store, opened.editor, id, cut);
  expect(memberships(opened.save()).get(relation)).toEqual([id, addedId]);
});

const REACHING: readonly [OrdinaryInStoreElement, ElementSplitCut, boolean][] = [
  [{ kind: 'column', params: { Position: [0, 0, 0], Width: 0.3, Depth: 0.3, Height: 6 } }, { kind: 'linear', distance: 4 }, false],
  [...ELEMENTS[0], true],
];
it.each(REACHING.map(([element, cut, storeyToo]) => [element.kind, element, cut, storeyToo] as const))('refers to the new piece of a %s in the spatial zone of the original, not in a room it may not reach', async (_, element, cut, storeyToo) => {
  const s = await open(), add = relate(s);
  const id = addOrdinaryElementInStore(s.editor, resolveSpatialAnchor(s.store, STOREY, s.view), element);
  const [room] = createRoomsInStore(s.store, s.editor, STOREY, [{ outline: face(0, 20, 24).inner, height: 3, z: 0, Name: 'Room', grossArea: 12, netArea: 12, derived: false }]);
  const zone = add('IfcSpatialZone', Array<null>(5).fill(null)), upper = add('IfcBuildingStorey', [null, null, null, null, '.ELEMENT.', 4]);
  for (const structure of [room, zone, upper]) add('IfcRelReferencedInSpatialStructure', [[`#${id}`], `#${structure}`]);
  const opened = await open(s.save());
  const { addedId } = splitElementInStore(opened.store, opened.editor, id, cut);
  // A piece of the wall is as high as the wall was; a piece of the column is not.
  expect(references(opened.save())).toEqual([[room, [id]], [zone, [id, addedId]], [upper, storeyToo ? [id, addedId] : [id]]]);
});
