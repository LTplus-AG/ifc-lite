/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { extractProjectUnits, type IfcDataStore, type ProjectUnits } from '@ifc-lite/parser';

export interface ProjectMeasureScales {
  readonly areaUnitScale: number;
  readonly volumeUnitScale: number;
  readonly planeAngleUnitScale: number;
}
type Measure = 'IfcAreaMeasure' | 'IfcVolumeMeasure' | 'IfcPlaneAngleMeasure';
const unitsOf = new WeakMap<IfcDataStore, ProjectUnits | 'none'>();

/** SI per project unit, or null for a declared unit that cannot be read; missing assignments use the parser's canonical SI defaults. */
export function readableMeasureScale(store: IfcDataStore, type: Measure): number | null {
  let units = unitsOf.get(store);
  if (!units) unitsOf.set(store, units = store.source?.length && store.entityIndex ? extractProjectUnits(store.source, store.entityIndex) : 'none');
  const scale = units === 'none' ? 1 : units.unitForMeasure(type)?.siScale;
  return scale !== undefined && Number.isFinite(scale) && scale > 0 ? scale : null;
}

/** The same scales for writers that must refuse a unit that cannot be read. */
export function projectMeasureScales(store: IfcDataStore): ProjectMeasureScales {
  const scale = (type: Measure): number => {
    const value = readableMeasureScale(store, type);
    if (value === null) throw new Error(`Cannot resolve the project's ${type} unit`);
    return value;
  };
  return { areaUnitScale: scale('IfcAreaMeasure'), volumeUnitScale: scale('IfcVolumeMeasure'), planeAngleUnitScale: scale('IfcPlaneAngleMeasure') };
}
