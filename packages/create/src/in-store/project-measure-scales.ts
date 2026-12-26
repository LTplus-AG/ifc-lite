/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { declaredProjectUnits, extractProjectUnits, measureUnitTypes, projectUnitSiScale, type IfcDataStore, type ProjectUnits } from '@ifc-lite/parser';
import { safeLengthUnitScale } from './length-unit-scale.js';

export interface ProjectMeasureScales {
  readonly areaUnitScale: number;
  readonly volumeUnitScale: number;
  readonly planeAngleUnitScale: number;
}
const UNIT_TYPE = { IfcAreaMeasure: 'AREAUNIT', IfcVolumeMeasure: 'VOLUMEUNIT', IfcPlaneAngleMeasure: 'PLANEANGLEUNIT' } as const;
type Measure = keyof typeof UNIT_TYPE;
const unitsInFile = new WeakMap<IfcDataStore, ProjectUnits | 'none'>();

/** Thrown when a model's declared units are unreadable or unknown, so copy callers preserve the unit refusal instead of blaming placement. */
export class ProjectUnitRefusalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectUnitRefusalError';
  }
}

/**
 * The units a shared model was given, `undefined` for a model that reads them from its own records.
 * One that names some units left the others out because its file does not declare them: SI, as in the file.
 * One that names none may be in any unit, and a number written as SI could be wrong for everybody else in the room.
 */
export function knownDeclaredUnits(store: IfcDataStore): ProjectUnits | undefined {
  const stated = declaredProjectUnits(store.entityIndex);
  if (stated && !measureUnitTypes().some((type) => stated.resolvedForUnitType(type))) {
    throw new ProjectUnitRefusalError("This shared model's units are not known, so nothing that needs them can be written to it.");
  }
  return stated;
}

/**
 * Metres per native unit, for writing lengths. A model whose length unit is declared but cannot be read is refused, and
 * so is a shared one of which no unit is known. A file that declares no length unit is in metres, as it is read.
 */
export function writableLengthUnitScale(store: IfcDataStore, context: string): number {
  const stated = knownDeclaredUnits(store);
  if (!stated && store.source.byteLength === 0) return 1;
  // The length reader also knows some units by their name alone, such as a foot without a factor.
  const units = stated ?? (store.lengthUnitSource === 'declared' ? null : extractProjectUnits(store.source, store.entityIndex));
  if (units?.isUnreadable('LENGTHUNIT')) {
    throw new ProjectUnitRefusalError("This file's length unit cannot be read, so nothing that needs it can be written to it.");
  }
  return safeLengthUnitScale(store.source, store.entityIndex, context) ?? 1;
}

/**
 * SI per project unit, or null for a declared unit that cannot be read; missing assignments use the parser's canonical SI defaults.
 * Throws for a shared model whose units are not known at all.
 */
export function readableMeasureScale(store: IfcDataStore, type: Measure): number | null {
  const stated = store.entityIndex && knownDeclaredUnits(store);
  let scale: number | undefined;
  if (stated) {
    // Omitted area/volume units follow the length unit (#14995); an unreadable length or target unit yields NaN -> null.
    scale = projectUnitSiScale(stated, UNIT_TYPE[type]);
  } else {
    let units = unitsInFile.get(store);
    if (!units) unitsInFile.set(store, units = store.source?.length && store.entityIndex ? extractProjectUnits(store.source, store.entityIndex) : 'none');
    scale = units === 'none' ? 1 : units.unitForMeasure(type)?.siScale;
  }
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
