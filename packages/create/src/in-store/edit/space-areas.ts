/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType, type Quantity } from '@ifc-lite/data';
import type { StoreEditor } from '@ifc-lite/mutations';
import { extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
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
 * `created` room has no old ones and gets SI values, as the room builder writes
 * them.
 */
export function setSpaceAreasInStore(store: IfcDataStore, editor: StoreEditor, id: number, areas: SpaceAreas, height: number, created = false): void {
  const view = editor.getMutationView(), qto = 'Qto_SpaceBaseQuantities', common = 'Pset_SpaceCommon';
  // A session without readers of its own does not see the sets of the file.
  const savedQuantities = view.hasQuantityBase() ? undefined : (base: number) => extractQuantitiesOnDemand(store, base);
  const savedProperties = view.hasPropertyBase() ? undefined : (base: number) => extractPropertiesOnDemand(store, base);
  const measured = new Map(view.getQuantitiesForEntity(id, savedQuantities).find(set => set.name === qto)?.quantities.map(quantity => [quantity.name, quantity]));
  const planned = view.getForEntity(id, savedProperties).filter(set => set.name === common).flatMap(set => set.properties);
  const scaleOf = (type: 'IfcAreaMeasure' | 'IfcVolumeMeasure') => readableMeasureScale(store, type) ?? (created ? 1 : null);
  const area = scaleOf('IfcAreaMeasure'), volume = scaleOf('IfcVolumeMeasure'), length = getModelLengthUnitScale(store);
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
  }
  if (volume !== null) write('GrossVolume', areas.grossArea * height / volume, QuantityType.Volume);
  if (areas.grossPerimeter !== undefined) write('GrossPerimeter', areas.grossPerimeter / length, QuantityType.Length);
  if (areas.netPerimeter !== undefined) write('NetPerimeter', areas.netPerimeter / length, QuantityType.Length);
}
