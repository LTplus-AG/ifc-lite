/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType, type Quantity } from '@ifc-lite/data';
import type { StoreEditor } from '@ifc-lite/mutations';
import { extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { readableMeasureScale } from '../project-measure-scales.js';
import { getModelLengthUnitScale } from './length-unit-scale.js';

/** Areas in m² and perimeters in metres. */
export interface SpaceAreas { grossArea: number; netArea: number; grossPerimeter?: number; netPerimeter?: number }
const sameArea = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
const namesOwnUnit = (quantity: Quantity | undefined) => quantity?.explicitUnitSiScale !== undefined || quantity?.explicitUnitUnresolved === true;

/**
 * Write a room's measured areas, in the project's units. The room builder fills
 * the planned areas in `Pset_SpaceCommon` with the measured ones, so a planned
 * area that still equals its measured one follows it. A different value was
 * entered by someone and stays (#14893), except on a room `created` by this
 * edit, whose planned areas nobody can have entered.
 *
 * A planned area with a unit of its own is written in that unit, and stays when
 * the unit cannot be read. Where the project's own unit cannot be read, a room
 * keeps its values: a number in another unit would be worse than an old one. A
 * `created` room has no old ones and gets none: the SI values the room builder
 * wrote for it would be read in the unit the file names.
 */
export function setSpaceAreasInStore(store: IfcDataStore, editor: StoreEditor, id: number, areas: SpaceAreas, height: number, created = false): void {
  const view = editor.getMutationView(), qto = 'Qto_SpaceBaseQuantities', common = 'Pset_SpaceCommon';
  // A session without a quantity reader does not see the sets of the file. One without a property
  // reader keeps the planned areas: the export would write their set with nothing but them in it.
  const savedQuantities = view.hasQuantityBase() ? undefined : (base: number) => extractQuantitiesOnDemand(store, base);
  // A room can have several sets of that name; the first one with a quantity counts.
  const measured = new Map(view.getQuantitiesForEntity(id, savedQuantities).filter(set => set.name === qto).flatMap(set => set.quantities).reverse().map(quantity => [quantity.name, quantity]));
  const planned = view.getForEntity(id).filter(set => set.name === common).flatMap(set => set.properties);
  const area = readableMeasureScale(store, 'IfcAreaMeasure'), volume = readableMeasureScale(store, 'IfcVolumeMeasure'), length = getModelLengthUnitScale(store);
  /** The value is in the project's unit now, so a unit of the quantity's own no longer describes it. */
  const write = (name: string, value: number, type: QuantityType) =>
    view.setQuantity(id, qto, name, value, type, namesOwnUnit(measured.get(name)) ? null : undefined);
  if (area !== null) for (const [name, quantity, si] of [['GrossPlannedArea', 'GrossFloorArea', areas.grossArea], ['NetPlannedArea', 'NetFloorArea', areas.netArea]] as const) {
    const property = planned.find(entry => entry.name === name), old = measured.get(quantity);
    // A planned area may name a unit of its own, and so may a measured one: compare them in m².
    const scale = property?.unit === undefined ? area : property.unitSiScale;
    const before = old && !old.explicitUnitUnresolved ? old.value * (old.explicitUnitSiScale ?? area) : undefined;
    if (typeof property?.value === 'number' && scale !== undefined) {
      const now = property.value * scale;
      // Naming no unit keeps the one the property has in the file.
      if (!sameArea(now, si) && (created || (before !== undefined && sameArea(now, before)))) view.setProperty(id, common, name, si / scale, property.type, undefined, false, property.dataType);
    }
    write(quantity, si / area, QuantityType.Area);
  } else if (created) {
    for (const name of ['GrossFloorArea', 'NetFloorArea']) view.deleteQuantity(id, qto, name);
    for (const name of ['GrossPlannedArea', 'NetPlannedArea']) if (planned.some(entry => entry.name === name)) view.deleteProperty(id, common, name);
  }
  if (volume !== null) {
    write('GrossVolume', areas.grossArea * height / volume, QuantityType.Volume);
    // Imported rooms can have a net volume, which must not stay larger than the new gross one.
    if (measured.has('NetVolume')) write('NetVolume', areas.netArea * height / volume, QuantityType.Volume);
  } else if (created) {
    for (const name of ['GrossVolume', 'NetVolume']) view.deleteQuantity(id, qto, name);
  }
  if (areas.grossPerimeter !== undefined) write('GrossPerimeter', areas.grossPerimeter / length, QuantityType.Length);
  if (areas.netPerimeter !== undefined) write('NetPerimeter', areas.netPerimeter / length, QuantityType.Length);
}
