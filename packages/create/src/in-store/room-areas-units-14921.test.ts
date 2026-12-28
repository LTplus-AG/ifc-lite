/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14893, #14921: the areas and volumes of a split room are written in the
 * project's units, here square and cubic feet over metres, with the split tool
 * and with the room layout.
 */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { MODEL, STOREY, candidate, face, open, type Session } from './__test__/room-relations.oracle.js';
import { configureAuthoredQuantityReader } from './configure-authored-quantities.js';
import { splitElementInStore } from './element-split.js';
import { createRoomsInStore, syncRoomLayoutInStore } from './room-store.js';

const FT2 = 0.09290304, FT3 = 0.028316846592, DESIGN = 200;
const FEET = MODEL.replace('((#3,#4))', '((#3,#4,#60,#70))').replace('ENDSEC;\nEND-ISO', `#60=IFCCONVERSIONBASEDUNIT(#61,.AREAUNIT.,'SQUARE FOOT',#62);
#61=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#62=IFCMEASUREWITHUNIT(IFCAREAMEASURE(${FT2}),#63);
#63=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#70=IFCCONVERSIONBASEDUNIT(#71,.VOLUMEUNIT.,'CUBIC FOOT',#72);
#71=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);
#72=IFCMEASUREWITHUNIT(IFCVOLUMEMEASURE(${FT3}),#73);
#73=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
ENDSEC;\nEND-ISO`);
const sqft = (metres: number) => Number((metres / FT2).toFixed(5)), cuft = (metres: number) => Number((metres / FT3).toFixed(5));

async function openRooms(text: string): Promise<Session> {
  const s = await open(text);
  configureAuthoredQuantityReader(s.store, s.view);
  return s;
}

/** A file in feet with a room of 12 m² (129.17 ft²) and 36 m³, as another tool would write it. */
async function roomInFeet(rewrite: (text: string) => string = text => text) {
  const s = await openRooms(FEET);
  const [room] = createRoomsInStore(s.store, s.editor, STOREY, [{ outline: face(0, 20, 24).inner, height: 3, z: 0, Name: 'Room', grossArea: 12, netArea: 12, derived: false }]);
  const text = s.save()
    .replace(/(IFCQUANTITYAREA\('\w+',\$,\$,)[^,)]+/g, `$1${12 / FT2}`)
    .replace(/(IFCQUANTITYVOLUME\('\w+',\$,\$,)[^,)]+/g, `$1${36 / FT3}`)
    .replace(/(PlannedArea',\$,IFCREAL\()[^)]+/g, `$1${12 / FT2}`);
  const opened = await openRooms(rewrite(text));
  return { s: opened, room };
}

/** What the saved file says: [gross planned, net planned, gross measured, net measured, volume, perimeter]. */
async function saved(s: Session, id: number): Promise<Array<number | undefined>> {
  const { store, view } = await openRooms(s.save());
  const values = new Map<string, number>([
    ...view.getForEntity(id).filter(set => set.name === 'Pset_SpaceCommon').flatMap(set => set.properties),
    ...extractQuantitiesOnDemand(store, id).filter(set => set.name === 'Qto_SpaceBaseQuantities').flatMap(set => set.quantities),
  ].map(({ name, value }) => [name, Number(Number(value).toFixed(5))]));
  return ['GrossPlannedArea', 'NetPlannedArea', 'GrossFloorArea', 'NetFloorArea', 'GrossVolume', 'GrossPerimeter'].map(name => values.get(name));
}

/** A room drawn in this session, in a file whose text is changed by `rewrite`; its saved values. */
async function drawnRoom(rewrite: (text: string) => string = text => text): Promise<Array<number | undefined>> {
  const s = await openRooms(rewrite(FEET));
  const [room] = createRoomsInStore(s.store, s.editor, STOREY, [{ outline: face(0, 20, 24).inner, height: 3, z: 0, Name: 'Room', grossArea: 12, netArea: 12, derived: false }]);
  return saved(s, room);
}

describe('a new room in square feet (#14947)', () => {
  const areas = [sqft(12), sqft(12), sqft(12), sqft(12)], none = [undefined, undefined, undefined, undefined];
  it('gets its areas and volume in feet', async () => {
    expect(await drawnRoom()).toEqual([...areas, cuft(36), 14]);
  });
  it('gets every value whose own unit can be read', async () => {
    expect(await drawnRoom(text => text.replace("'SQUARE FOOT',#62)", "'SQUARE FOOT',#999)"))).toEqual([...none, cuft(36), 14]);
    expect(await drawnRoom(text => text.replace("'CUBIC FOOT',#72)", "'CUBIC FOOT',#999)"))).toEqual([...areas, undefined, 14]);
  });
  it('gets its areas and volume when only the angle unit cannot be read', async () => {
    const angle = (text: string) => text.replace('#60,#70))', '#60,#70,#80))').replace('ENDSEC;\nEND-ISO',
      "#80=IFCCONVERSIONBASEDUNIT(#81,.PLANEANGLEUNIT.,'ODD',#999);\n#81=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\nENDSEC;\nEND-ISO");
    expect(await drawnRoom(angle)).toEqual([...areas, cuft(36), 14]);
  });
});

/** Cut the room into 7.5 and 4.5 m²; returns the new room. */
const ways = {
  'split tool': ({ store, editor }: Session, room: number) => splitElementInStore(store, editor, room, { kind: 'slab', a: [22.5, 19], b: [22.5, 24] }).addedId,
  'room layout': ({ store, editor }: Session, room: number) => syncRoomLayoutInStore(store, editor, [candidate(1, 20, 24, room)], [face(1, 20, 22.5), face(3, 22.5, 24)]).created[0],
};

describe.each(Object.entries(ways))('a room in square feet, cut with the %s', (_, cut) => {
  it('writes areas and volumes in feet, and planned areas follow', async () => {
    const { s, room } = await roomInFeet();
    expect(await saved(s, room)).toEqual([sqft(12), sqft(12), sqft(12), sqft(12), cuft(36), 14]);
    const added = cut(s, room);
    expect(await saved(s, room)).toEqual([sqft(7.5), sqft(7.5), sqft(7.5), sqft(7.5), cuft(22.5), 11]);
    expect(await saved(s, added)).toEqual([sqft(4.5), sqft(4.5), sqft(4.5), sqft(4.5), cuft(13.5), 9]);
  });

  it('keeps a planned area that someone entered, and gives the new room its own', async () => {
    const { s, room } = await roomInFeet();
    s.view.setProperty(room, 'Pset_SpaceCommon', 'GrossPlannedArea', DESIGN, PropertyValueType.Real);
    const added = cut(s, room);
    expect((await saved(s, room)).slice(0, 4)).toEqual([DESIGN, sqft(7.5), sqft(7.5), sqft(7.5)]);
    expect((await saved(s, added)).slice(0, 4)).toEqual([sqft(4.5), sqft(4.5), sqft(4.5), sqft(4.5)]);
  });

  it('still cuts when the area unit cannot be read: the room keeps its areas, and the new one gets none', async () => {
    const { s, room } = await roomInFeet(text => text.replace("'SQUARE FOOT',#62)", "'SQUARE FOOT',#999)"));
    const added = cut(s, room);
    expect(await saved(s, room)).toEqual([sqft(12), sqft(12), sqft(12), sqft(12), cuft(22.5), 11]);
    // The new room has no old values, and its own would be in an unknown unit (#14947).
    expect(await saved(s, added)).toEqual([undefined, undefined, undefined, undefined, cuft(13.5), 9]);
  });

  it('writes the areas but no volume when only the volume unit cannot be read', async () => {
    const { s, room } = await roomInFeet(text => text.replace("'CUBIC FOOT',#72)", "'CUBIC FOOT',#999)"));
    const added = cut(s, room);
    expect(await saved(s, room)).toEqual([sqft(7.5), sqft(7.5), sqft(7.5), sqft(7.5), cuft(36), 11]);
    expect(await saved(s, added)).toEqual([sqft(4.5), sqft(4.5), sqft(4.5), sqft(4.5), undefined, 9]);
  });

  it('does not hand a planned area someone entered to the new room when the area unit cannot be read', async () => {
    const { s, room } = await roomInFeet(text => text.replace("'SQUARE FOOT',#62)", "'SQUARE FOOT',#999)"));
    s.view.setProperty(room, 'Pset_SpaceCommon', 'GrossPlannedArea', DESIGN, PropertyValueType.Real);
    const added = cut(s, room);
    expect((await saved(s, room))[0]).toBe(DESIGN);
    expect((await saved(s, added)).slice(0, 4)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('replaces an area with a unit of its own by one in the project unit', async () => {
    const { s, room } = await roomInFeet(text => text.replace(/(IFCQUANTITYAREA\('GrossFloorArea',\$,)\$,[^,)]+/, '$1#63,12.'));
    const gross = () => s.view.getQuantitiesForEntity(room).flatMap(set => set.quantities).find(({ name }) => name === 'GrossFloorArea')!;
    expect(gross()).toMatchObject({ value: 12, explicitUnitSiScale: 1 });
    cut(s, room);
    expect(gross().value).toBeCloseTo(7.5 / FT2, 6);
    expect(gross().explicitUnitSiScale).toBeUndefined();
    expect((await saved(s, room)).slice(0, 4)).toEqual([sqft(7.5), sqft(7.5), sqft(7.5), sqft(7.5)]);
  });

  it('leaves the unit of every other quantity as it is', async () => {
    // Areas in m² in a file in feet: one the cut writes, and one it does not.
    const { s, room } = await roomInFeet(text => text.replace(/(IFCQUANTITYAREA\('GrossFloorArea',\$,)\$,[^,)]+/, '$1#63,12.')
      .replace(/(=IFCELEMENTQUANTITY\('[^']+',[^,]*,'Qto_SpaceBaseQuantities',[^(]*\()/, '$1#901,')
      .replace('ENDSEC;\nEND-ISO', "#901=IFCQUANTITYAREA('GrossWallArea',$,#63,42.,$);\nENDSEC;\nEND-ISO"));
    const wall = (session: Session) => session.view.getQuantitiesForEntity(room).flatMap(set => set.quantities).find(({ name }) => name === 'GrossWallArea');
    expect(wall(s)).toMatchObject({ value: 42, explicitUnitSiScale: 1 });
    cut(s, room);
    expect(wall(s)).toMatchObject({ value: 42, explicitUnitSiScale: 1 });
    expect(wall(await openRooms(s.save()))).toMatchObject({ value: 42, explicitUnitSiScale: 1 });
  });

  /** The planned areas of a room in the saved file, each with its unit as written: `$` or a reference. */
  const plannedIn = (text: string, value: string) => [...text.matchAll(/PlannedArea',\$,IFCREAL\(([^)]*)\),([^)]*)\)/g)]
    .filter(([, , unit]) => unit === value).map(([, area]) => Number(Number(area).toFixed(5)));

  it('writes a planned area with a unit of its own in that unit, and the new room gets its own in the project unit', async () => {
    const { s, room } = await roomInFeet(text => text.replace(/(PlannedArea',\$,)IFCREAL\([^)]+\),\$/g, '$1IFCREAL(12.),#63'));
    const added = cut(s, room), text = s.save();
    expect(plannedIn(text, '#63')).toEqual([7.5, 7.5]);
    expect(plannedIn(text, '$')).toEqual([sqft(4.5), sqft(4.5)]);
    expect((await saved(s, room)).slice(0, 4)).toEqual([7.5, 7.5, sqft(7.5), sqft(7.5)]);
    expect((await saved(s, added)).slice(0, 4)).toEqual([sqft(4.5), sqft(4.5), sqft(4.5), sqft(4.5)]);
  });

  it('leaves a planned area in a unit that cannot be read, and the new room does not get it', async () => {
    const { s, room } = await roomInFeet(text => text.replace(/(PlannedArea',\$,IFCREAL\([^)]+\),)\$/g, '$1#900')
      .replace('ENDSEC;\nEND-ISO', "#900=IFCCONVERSIONBASEDUNIT(#61,.AREAUNIT.,'ODD',#999);\nENDSEC;\nEND-ISO"));
    cut(s, room);
    const text = s.save();
    expect(plannedIn(text, '#900')).toEqual([sqft(12), sqft(12)]);
    expect(plannedIn(text, '$')).toEqual([sqft(4.5), sqft(4.5)]);
  });
});
