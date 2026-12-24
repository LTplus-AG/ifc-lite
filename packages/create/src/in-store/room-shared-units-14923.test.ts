/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14893, #14921, #14923: a room of a shared model is cut in the units the model
 * was given, because the rebuilt model's own records do not name them. A kind of
 * unit that cannot be read keeps its old values. A model whose units nobody knows
 * is not changed at all.
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { declareProjectUnits, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { STOREY, candidate, face, open, type Session } from './__test__/room-relations.oracle.js';
import { configureAuthoredQuantityReader } from './configure-authored-quantities.js';
import { splitElementInStore } from './element-split.js';
import { createRoomsInStore, syncRoomLayoutInStore, updateRoomOutlineInStore } from './room-store.js';

type Units = Parameters<typeof declareProjectUnits>[1];
const FT2 = 0.09290304, FT3 = 0.028316846592, DESIGN = 200;
const metre = { symbol: 'm', siScale: 1 }, squareFoot = { symbol: 'ft²', siScale: FT2 }, cubicFoot = { symbol: 'ft³', siScale: FT3 };
const sqft = (metres: number) => Number((metres / FT2).toFixed(5)), cuft = (metres: number) => Number((metres / FT3).toFixed(5));
const PLANNED = ['GrossPlannedArea', 'NetPlannedArea'];

/** A room of 12 m² and 36 m³ with its values in feet, in a model whose own records name no unit for them. */
async function sharedRoom(known: Units, entered?: number) {
  const s = await open();
  const [room] = createRoomsInStore(s.store, s.editor, STOREY, [{ outline: face(0, 20, 24).inner, height: 3, z: 0, Name: 'Room', grossArea: 12, netArea: 12, derived: false }]);
  const text = s.save()
    .replace(/(IFCQUANTITYAREA\('\w+',\$,\$,)[^,)]+/g, `$1${12 / FT2}`)
    .replace(/(IFCQUANTITYVOLUME\('\w+',\$,\$,)[^,)]+/g, `$1${36 / FT3}`)
    .replace(/(PlannedArea',\$,IFCREAL\()[^)]+/g, `$1${12 / FT2}`);
  const shared = await open(text);
  configureAuthoredQuantityReader(shared.store, shared.view);
  declareProjectUnits(shared.store.entityIndex, known);
  if (entered !== undefined) shared.view.setProperty(room, 'Pset_SpaceCommon', 'GrossPlannedArea', entered, PropertyValueType.Real);
  return { s: shared, room };
}

/** The numbers in the saved file: [gross planned, net planned, gross measured, net measured, volume]. */
async function saved(s: Session, id: number): Promise<Array<number | undefined>> {
  const { store, view } = await open(s.save());
  const values = new Map<string, number>([
    ...view.getForEntity(id).filter(set => set.name === 'Pset_SpaceCommon').flatMap(set => set.properties),
    ...extractQuantitiesOnDemand(store, id).filter(set => set.name === 'Qto_SpaceBaseQuantities').flatMap(set => set.quantities),
  ].map(({ name, value }) => [name, Number(Number(value).toFixed(5))]));
  return [...PLANNED, 'GrossFloorArea', 'NetFloorArea', 'GrossVolume'].map(name => values.get(name));
}

/** Cut the room into 7.5 and 4.5 m²; returns the new room. */
const ways = {
  'split tool': ({ store, editor }: Session, room: number) => splitElementInStore(store, editor, room, { kind: 'slab', a: [22.5, 19], b: [22.5, 24] }).addedId,
  'room layout': ({ store, editor }: Session, room: number) => syncRoomLayoutInStore(store, editor, [candidate(1, 20, 24, room)], [face(1, 20, 22.5), face(3, 22.5, 24)]).created[0],
};

describe.each(Object.entries(ways))('a room of a shared model, cut with the %s', (_, cut) => {
  it('gets its areas and volumes in the stated units, and planned areas follow', async () => {
    const { s, room } = await sharedRoom(new Map([['LENGTHUNIT', metre], ['AREAUNIT', squareFoot], ['VOLUMEUNIT', cubicFoot]]));
    const added = cut(s, room);
    expect(await saved(s, room)).toEqual([sqft(7.5), sqft(7.5), sqft(7.5), sqft(7.5), cuft(22.5)]);
    expect(await saved(s, added)).toEqual([sqft(4.5), sqft(4.5), sqft(4.5), sqft(4.5), cuft(13.5)]);
  });

  it('keeps a planned area that someone entered', async () => {
    const { s, room } = await sharedRoom(new Map([['LENGTHUNIT', metre], ['AREAUNIT', squareFoot], ['VOLUMEUNIT', cubicFoot]]), DESIGN);
    cut(s, room);
    expect(await saved(s, room)).toEqual([DESIGN, sqft(7.5), sqft(7.5), sqft(7.5), cuft(22.5)]);
  });

  it('takes SI for a kind that the shared file does not declare', async () => {
    const { s, room } = await sharedRoom(new Map([['LENGTHUNIT', metre], ['AREAUNIT', squareFoot]]));
    const added = cut(s, room);
    expect(await saved(s, room)).toEqual([sqft(7.5), sqft(7.5), sqft(7.5), sqft(7.5), 22.5]);
    expect(await saved(s, added)).toEqual([sqft(4.5), sqft(4.5), sqft(4.5), sqft(4.5), 13.5]);
  });

  it('keeps the areas when their unit cannot be read, planned ones too, and the new room gets none', async () => {
    const { s, room } = await sharedRoom(new Map([['LENGTHUNIT', metre], ['AREAUNIT', null], ['VOLUMEUNIT', cubicFoot]]));
    const added = cut(s, room);
    expect(await saved(s, room)).toEqual([sqft(12), sqft(12), sqft(12), sqft(12), cuft(22.5)]);
    expect(await saved(s, added)).toEqual([undefined, undefined, undefined, undefined, cuft(13.5)]);
  });
});

const outline = ({ store, editor }: Session, room: number) => updateRoomOutlineInStore(store, editor, room, 'inner', () => [candidate(1, 20, 22.5, room)]);
describe.each(Object.entries({ ...ways, 'new outline': outline }))('a shared model whose units are not known: %s', (_, edit) => {
  it.each([['none stated', new Map()], ['none readable', new Map([['LENGTHUNIT', null], ['AREAUNIT', null], ['VOLUMEUNIT', null]])]] as Array<[string, Units]>)('%s: refuses, and changes nothing', async (_case, known) => {
    const { s, room } = await sharedRoom(known);
    expect(() => edit(s, room)).toThrow(/units are not known/);
    expect(s.view.getMutations()).toEqual([]);
    expect(s.view.getNewEntities()).toEqual([]);
  });
});
