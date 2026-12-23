/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The map unit names the viewer states in an edit. Each is a name `inferMapUnitScaleFromLabel` resolves to its exact
 * ratio and the export writes as an IfcNamedUnit; `epsg-map-unit.test.ts` holds the whole EPSG index to that (#14603).
 */
import { inferMapUnitScaleFromLabel } from '@ifc-lite/parser';

/** The bundled EPSG index's unit abbreviations (`EpsgIndexEntry.unit`), beside the spelled-out names of the fallback list. */
const EPSG_UNITS: ReadonlyMap<string, string> = new Map([
  ['m', 'METRE'], ['km', 'KILOMETRE'], ['ft', 'FOOT'], ['ftUS', 'US SURVEY FOOT'],
  ['ftCla', "CLARKE'S FOOT"], ['ydCl', "CLARKE'S YARD"], ['lkCla', "CLARKE'S LINK"], ['ydInd', 'INDIAN YARD'],
  ['ftSe', 'BRITISH FOOT (SEARS 1922)'], ['ydSe', 'BRITISH YARD (SEARS 1922)'], ['chSe', 'BRITISH CHAIN (SEARS 1922)'],
  ['chSe(T)', 'BRITISH CHAIN (SEARS 1922 TRUNCATED)'], ['ftGC', 'GOLD COAST FOOT'], ['lk', 'LINK'], ['GLM', 'GERMAN LEGAL METRE'],
]);

/** The map unit of an EPSG entry by the name the export writes; a unit it does not know is passed on as it is, and the export warns. */
export function epsgMapUnit(unit: string): string {
  const known = EPSG_UNITS.get(unit);
  if (known) return known;
  const metres = inferMapUnitScaleFromLabel(unit);
  return metres === undefined ? unit : mapUnitName(metres) ?? unit;
}

const NAMES = ['METRE', 'MILLIMETRE', 'CENTIMETRE', 'DECIMETRE', 'DECAMETRE', 'HECTOMETRE', 'KILOMETRE', 'INCH', 'YARD', 'MILE', ...EPSG_UNITS.values()]
  .map((name) => [name, inferMapUnitScaleFromLabel(name)] as const);

/** The name of the length unit that makes `metres`, or undefined when no unit the export can write does. */
export function mapUnitName(metres: number): string | undefined {
  return NAMES.find(([, scale]) => scale !== undefined && Math.abs(scale - metres) <= 1e-9 * scale)?.[0];
}
