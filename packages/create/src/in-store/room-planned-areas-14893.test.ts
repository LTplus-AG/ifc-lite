/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14893: the room builder fills the planned areas with the measured ones. They
 * follow when a split, a merge or a new boundary changes the measured areas, but
 * a planned area that differed before was entered by someone and stays.
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, recordCompoundMutation, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { STOREY, candidate, face, open, type Session } from './__test__/room-relations.oracle.js';
import { configureAuthoredQuantityReader } from './configure-authored-quantities.js';
import { splitElementInStore } from './element-split.js';
import type { RoomCandidate } from './room-candidates.js';
import type { LayoutFace, Pt } from './room-layout-core.js';
import { createRoomsInStore, syncRoomLayoutInStore, updateRoomOutlineInStore } from './room-store.js';

const COMMON = 'Pset_SpaceCommon', DESIGN = 20;
type Planned = 'GrossPlannedArea' | 'NetPlannedArea';

async function openRooms(text?: string): Promise<Session> {
  const s = await open(text);
  configureAuthoredQuantityReader(s.store, s.view);
  return s;
}

/** Areas as the saved file holds them: [gross planned, net planned, gross measured, net measured]. */
async function savedAreas(s: Session, id: number): Promise<unknown[]> {
  const { view } = await openRooms(s.save());
  const properties = view.getForEntity(id).filter(set => set.name === COMMON).flatMap(set => set.properties);
  const quantities = view.getQuantitiesForEntity(id).filter(set => set.name === 'Qto_SpaceBaseQuantities').flatMap(set => set.quantities);
  const read = (from: readonly { name: string; value: unknown }[], name: string) => {
    const found = from.filter(entry => entry.name === name);
    expect(found, `${name} of #${id}`).toHaveLength(1);
    return Number(Number(found[0].value).toFixed(6));
  };
  return [read(properties, 'GrossPlannedArea'), read(properties, 'NetPlannedArea'), read(quantities, 'GrossFloorArea'), read(quantities, 'NetFloorArea')];
}

/** Two rooms side by side, 12 and 6 m², with the planned areas in `entered` typed in for the first. */
async function start(origin: 'session' | 'file', entered: readonly Planned[] = []) {
  const s = await openRooms();
  const [west, east] = createRoomsInStore(s.store, s.editor, STOREY, [[20, 24], [24, 26]].map(([x0, x1]) => (
    { outline: face(0, x0, x1).inner, height: 3, z: 0, Name: 'Room', grossArea: 3 * (x1 - x0), netArea: 3 * (x1 - x0), derived: false })));
  for (const name of entered) s.view.setProperty(west, COMMON, name, DESIGN, PropertyValueType.Real);
  return { s: origin === 'session' ? s : await openRooms(s.save()), west, east };
}
const split = ({ store, view }: Session, west: number, draft = view) => {
  const { created } = syncRoomLayoutInStore(store, new StoreEditor(store, draft), [candidate(1, 20, 24, west)], [face(1, 20, 22.5), face(3, 22.5, 24)]);
  expect(created).toHaveLength(1);
  return created[0];
};
/** The same cut with the split tool, which knows the room's body but not the layout around it. */
const cutRoom = ({ store, view }: Session, west: number, draft = view) =>
  splitElementInStore(store, new StoreEditor(store, draft), west, { kind: 'slab', a: [22.5, 19], b: [22.5, 24] }).addedId;
const merge = ({ store, view }: Session, west: number, east: number) => {
  const { deleted } = syncRoomLayoutInStore(store, new StoreEditor(store, view), [candidate(1, 20, 24, west), candidate(2, 24, 26, east)], [face(1, 20, 26)]);
  expect(deleted).toEqual([east]);
};

describe.each(['session', 'file'] as const)('#14893 a room from the %s', origin => {
  it('split: the planned areas follow the measured ones', async () => {
    const { s, west } = await start(origin), added = split(s, west);
    expect(await savedAreas(s, west)).toEqual([7.5, 7.5, 7.5, 7.5]);
    expect(await savedAreas(s, added)).toEqual([4.5, 4.5, 4.5, 4.5]);
  });

  it('merge: the planned areas follow the measured ones', async () => {
    const { s, west, east } = await start(origin);
    merge(s, west, east);
    expect(await savedAreas(s, west)).toEqual([18, 18, 18, 18]);
  });

  it('split: planned areas that someone entered stay, and the new room gets its own', async () => {
    const { s, west } = await start(origin, ['GrossPlannedArea', 'NetPlannedArea']), added = split(s, west);
    expect(await savedAreas(s, west)).toEqual([DESIGN, DESIGN, 7.5, 7.5]);
    expect(await savedAreas(s, added)).toEqual([4.5, 4.5, 4.5, 4.5]);
  });

  it('merge: planned areas that someone entered stay', async () => {
    const { s, west, east } = await start(origin, ['GrossPlannedArea', 'NetPlannedArea']);
    merge(s, west, east);
    expect(await savedAreas(s, west)).toEqual([DESIGN, DESIGN, 18, 18]);
  });

  it('split tool: the measured areas are those of the two pieces, and the planned areas follow', async () => {
    const { s, west } = await start(origin), added = cutRoom(s, west);
    expect(await savedAreas(s, west)).toEqual([7.5, 7.5, 7.5, 7.5]);
    expect(await savedAreas(s, added)).toEqual([4.5, 4.5, 4.5, 4.5]);
    for (const [id, volume, perimeter] of [[west, 22.5, 11], [added, 13.5, 9]]) {
      const measured = Object.fromEntries((await openRooms(s.save())).view.getQuantitiesForEntity(id)[0].quantities.map(({ name, value }) => [name, value]));
      expect(measured.GrossVolume).toBeCloseTo(volume, 6);
      expect(measured.GrossPerimeter).toBeCloseTo(perimeter, 6);
      expect(measured.NetPerimeter).toBeCloseTo(perimeter, 6);
    }
  });

  it('split tool: planned areas that someone entered stay, and the new room gets its own', async () => {
    const { s, west } = await start(origin, ['GrossPlannedArea', 'NetPlannedArea']), added = cutRoom(s, west);
    expect(await savedAreas(s, west)).toEqual([DESIGN, DESIGN, 7.5, 7.5]);
    expect(await savedAreas(s, added)).toEqual([4.5, 4.5, 4.5, 4.5]);
  });

  it('split tool: one undo puts all areas back', async () => {
    const { s, west } = await start(origin);
    recordCompoundMutation(s.view, draft => cutRoom(s, west, draft));
    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('The split must record one compound'); });
    expect(await savedAreas(s, west)).toEqual([12, 12, 12, 12]);
  });

  it('decides for the gross and the net area on their own', async () => {
    const { s, west } = await start(origin, ['GrossPlannedArea']);
    split(s, west);
    expect(await savedAreas(s, west)).toEqual([DESIGN, 7.5, 7.5, 7.5]);
  });

  it('new boundary: the planned areas follow the measured ones', async () => {
    const { s, west } = await start(origin);
    const wide: RoomCandidate = { ...candidate(1, 20, 24, west), grossArea: 15, netArea: 13 };
    expect(updateRoomOutlineInStore(s.store, s.editor, west, 'inner', () => [wide]).ok).toBe(true);
    expect(await savedAreas(s, west)).toEqual([15, 13, 15, 13]);
  });

  it('one undo puts the planned areas back', async () => {
    const { s, west } = await start(origin);
    recordCompoundMutation(s.view, draft => split(s, west, draft));
    undoRecordedMutationOperations(s.view, 1, () => { throw new Error('The split must record one compound'); });
    expect(await savedAreas(s, west)).toEqual([12, 12, 12, 12]);
  });
});

describe('#14893 planned areas', () => {
  it('of a new room are its own gross and net area when walls take part of the room', async () => {
    const { s, west } = await start('session');
    // Walls 0.2 thick: the room is drawn at their inner faces, and its gross area reaches their middle.
    const inset = (id: number, x0: number, x1: number): LayoutFace => {
      const inner: Pt[] = [[x0 + .1, 20.1], [x1 - .1, 20.1], [x1 - .1, 22.9], [x0 + .1, 22.9]];
      return { ...face(id, x0, x1), inner };
    };
    const { created } = syncRoomLayoutInStore(s.store, s.editor, [candidate(1, 20, 24, west)], [inset(1, 20, 22.5), inset(3, 22.5, 24)]);
    expect(await savedAreas(s, west)).toEqual([7.5, 6.44, 7.5, 6.44]);
    expect(await savedAreas(s, created[0])).toEqual([4.5, 3.64, 4.5, 3.64]);
  });

  it('keep the measure type they have in the file', async () => {
    const { s, west } = await start('session');
    const text = s.save().replace(/(PlannedArea',\$,)IFCREAL/g, '$1IFCAREAMEASURE');
    expect(text.match(/PlannedArea',\$,IFCAREAMEASURE/g)).toHaveLength(4);
    const opened = await openRooms(text);
    split(opened, west);
    for (const name of ['GrossPlannedArea', 'NetPlannedArea']) expect(opened.save()).toContain(`'${name}',$,IFCAREAMEASURE(7.5),$)`);
  });

  /** The room of 12 m² with one more quantity set of the same name in the file. */
  const withSet = async (quantities: string, rewrite: (text: string) => string = text => text) => {
    const { s, west } = await start('session');
    return { west, s: await openRooms(rewrite(s.save()).replace('ENDSEC;\nEND-ISO', `${quantities}
#9001=IFCELEMENTQUANTITY('0000000000000000000J01',$,'Qto_SpaceBaseQuantities',$,$,(#9000));
#9002=IFCRELDEFINESBYPROPERTIES('0000000000000000000J02',$,$,$,(#${west}),#9001);
ENDSEC;\nEND-ISO`)) };
  };

  it.each(Object.entries({ 'the room layout': split, 'the split tool': cutRoom }))('a net volume in the file follows with %s', async (_, cut) => {
    const { s, west } = await withSet("#9000=IFCQUANTITYVOLUME('NetVolume',$,$,36.,$);"), added = cut(s, west);
    const reopened = await openRooms(s.save());
    const volumes = (id: number) => reopened.view.getQuantitiesForEntity(id).flatMap(set => set.quantities)
      .filter(({ name }) => name.endsWith('Volume')).map(({ name, value }) => [name, Number(value.toFixed(6))]).sort();
    expect(volumes(west)).toEqual([['GrossVolume', 22.5], ['NetVolume', 22.5]]);
    // The new room keeps the set it is made with, which has no net volume.
    expect(volumes(added)).toEqual([['GrossVolume', 13.5]]);
  });

  it('without a property reader, the planned areas stay and the set keeps its other properties', async () => {
    const { s, west } = await start('session'), text = s.save();
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'm');
    syncRoomLayoutInStore(store, new StoreEditor(store, view), [candidate(1, 20, 24, west)], [face(1, 20, 22.5), face(3, 22.5, 24)]);
    const saved = await openRooms(new TextDecoder().decode(new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true }).content));
    const common = (session: Session) => session.view.getForEntity(west).filter(set => set.name === COMMON).flatMap(set => set.properties).map(({ name, value }) => [name, value]);
    expect(common(saved)).toEqual(common(await openRooms(text)));
    expect(saved.view.getQuantitiesForEntity(west).flatMap(set => set.quantities).find(({ name }) => name === 'NetFloorArea')?.value).toBeCloseTo(7.5, 6);
  });

  it('a room without a net volume gets none', async () => {
    const { s, west } = await start('session');
    split(s, west);
    expect(s.save()).not.toContain("'NetVolume'");
  });

  it('follow a measured area that is in the second set of that name', async () => {
    // The gross area moves from the builder's set, which comes first, to the added one.
    const { s, west } = await withSet("#9000=IFCQUANTITYAREA('GrossFloorArea',$,$,12.,$);", text => text.replace(/IFCQUANTITYAREA\('GrossFloorArea'/, "IFCQUANTITYAREA('Other'"));
    split(s, west);
    expect((await savedAreas(s, west)).slice(0, 3)).toEqual([7.5, 7.5, 7.5]);
  });
});
