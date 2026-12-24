/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Rooms: one IfcSpace each, the same plan on every storey, cut back where the storey steps back. */
import { CLEAR, CORE, CORRIDOR, LEVELS } from './grid.ts';
import type { Level } from './grid.ts';
import type { Model, Space } from './model.ts';

interface Room { key: string; use: string; x0: number; x1: number; y0: number; y1: number }

export const PARTITION = 0.125;

function rooms(level: Level): Room[] {
  const { x0, x1, y0, y1 } = level.inner;
  const split = -7.8;
  const w = PARTITION;
  const ground = level.index === 0;
  return [
    { key: '01', use: ground ? 'Café' : 'Corner room', x0: CORE.x1, x1, y0, y1: 0 },
    { key: '02', use: ground ? 'Kitchen' : 'Studio north-east', x0: CORE.x1, x1, y0: w, y1 },
    { key: '03', use: ground ? 'Entrance hall' : 'Studio south', x0: split + w, x1: CORE.x1 - CORE.wall, y0, y1: CORRIDOR.y0 },
    { key: '04', use: 'Corridor', x0: split + w, x1: CORE.x1 - CORE.wall, y0: CORRIDOR.y0 + w, y1: 0 },
    { key: '05', use: ground ? 'Bicycles' : 'Studio south-west', x0, x1: split, y0, y1: 0 },
    { key: '06', use: ground ? 'Plant room' : 'Studio north-west', x0, x1: split, y0: w, y1 },
    { key: '07', use: ground ? 'Store' : 'Studio north', x0: split + w, x1: CORE.x0, y0: w, y1 },
    { key: '08', use: 'Stairs', x0: CORE.x0 + CORE.wall, x1: CORE.stair - CORE.wall, y0: CORE.wall, y1: CORE.y1 - CORE.wall },
    { key: '09', use: 'Lift lobby', x0: CORE.stair, x1: CORE.lift - CORE.wall, y0: CORE.wall, y1: CORE.wall + 1 },
  ];
}

export function spaces(model: Model): Space[] {
  return LEVELS.flatMap((level) => rooms(level).map((room) => {
    const [w, d] = [room.x1 - room.x0, room.y1 - room.y0];
    const area = w * d;
    const space = model.addSpace({
      name: `${level.name}.${room.key}`, longName: room.use, storey: level.name,
      min: [room.x0, room.y0, level.elevation], max: [room.x1, room.y1, level.elevation + CLEAR],
      psets: { Pset_SpaceCommon: {
        Reference: `${level.name}.${room.key}`, IsExternal: false, PubliclyAccessible: level.index === 0 && room.key === '01',
        HandicapAccessible: room.key !== '08', NetPlannedArea: { value: Number(area.toFixed(2)), type: 'IfcAreaMeasure' },
      } },
    });
    model.creator.addIfcElementQuantity(space.id, {
      Name: 'Qto_SpaceBaseQuantities',
      Quantities: [
        { Name: 'Height', Value: CLEAR, Kind: 'IfcQuantityLength' }, { Name: 'NetPerimeter', Value: 2 * (w + d), Kind: 'IfcQuantityLength' },
        { Name: 'NetFloorArea', Value: area, Kind: 'IfcQuantityArea' }, { Name: 'NetVolume', Value: area * CLEAR, Kind: 'IfcQuantityVolume' },
      ],
    });
    return space;
  }));
}
