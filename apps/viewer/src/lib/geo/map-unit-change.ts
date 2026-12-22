/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a change of map unit does to the map conversion beside it. Eastings, Northings and OrthogonalHeight are numbers
 * in the map unit, and Scale converts project units to it, so a new unit alone moves and resizes the model.
 */
import type { IfcDataStore } from '@ifc-lite/parser';
import type { GeorefCompletion, PendingGeoref } from './complete-position';
import { getEffectiveGeoreference } from './effective-georef';
import { getEffectiveAxisScales, resolveMapUnitToMetreScale, type ScaleFields } from './geo-scale';

const POSITION = ['eastings', 'northings', 'orthogonalHeight'] as const;
const differs = (a: number, b: number) => Math.abs(a - b) > 1e-9 * Math.max(a, b);
/** 15 significant digits: drops the last-bit noise of the division, far below a micrometre. */
const tidy = (value: number) => Number(value.toPrecision(15));

/** The Scale that draws the model as large with `to` metres per map unit as it is drawn now with `from`; factors stay as they are. */
function scaleFor(conversion: ScaleFields, from: number, to: number, project: number): number {
  const drawn = getEffectiveAxisScales(conversion, from, project).x / (conversion.factorX ?? 1);
  // Drawn at its own size, up to rounding: the Scale is the exact unit ratio, also after converting there and back.
  return (Math.abs(drawn - 1) < 1e-12 ? 1 : drawn) * (project / to);
}

/**
 * The conversion fields to write with an edit that takes the pending georeference from `before` to `after`.
 *
 * - `keepPlace` (a CRS picked by EPSG code): the model stays where the viewer shows it. The offsets are converted to the
 *   new unit, and the Scale is stated when the file's own unit differs. A file without MapUnit keeps its numbers for a
 *   metre CRS, because the viewer reads those offsets as metres (`resolveMapUnitToMetreScale`).
 * - otherwise (a unit chosen by hand, which says what the numbers mean): only a Scale the viewer filled in (`scaleFilled`) follows.
 */
export function followMapUnit(
  dataStore: IfcDataStore | null | undefined,
  before: PendingGeoref | undefined,
  after: PendingGeoref,
  options: { keepPlace: boolean; scaleFilled: boolean },
): GeorefCompletion[] {
  if (!options.keepPlace && !options.scaleFilled) return [];
  const was = getEffectiveGeoreference(dataStore, undefined, before);
  const now = getEffectiveGeoreference(dataStore, undefined, after);
  const conversion = was?.mapConversion;
  // IfcSite coordinates are degrees and a rigid operation is read-only; neither is a position in a map unit.
  const placed = was?.source === 'mapConversion' || was?.source === 'ePSetMapConversion'
    || POSITION.some((field) => before?.mapConversion?.[field] !== undefined);
  if (!was || !now || !conversion || !placed || conversion.operation === 'rigidOperation') return [];
  const project = was.lengthUnitScale ?? 1;
  const from = resolveMapUnitToMetreScale(was.projectedCRS?.mapUnitScale, project);
  const to = resolveMapUnitToMetreScale(now.projectedCRS?.mapUnitScale, project);
  const write = (field: string, value: number): GeorefCompletion[] =>
    Number.isFinite(value) ? [{ entity: 'mapConversion', field, value: tidy(value) }] : [];
  // By the IFC definition a missing MapUnit is the project unit, so naming one changes what the Scale has to bridge.
  const declared = was.projectedCRS?.mapUnitScale ?? project;
  const scale = differs(declared, to) ? write('scale', scaleFor(conversion, from, to, project)) : [];
  if (!options.keepPlace || !differs(from, to)) return scale;
  return [...POSITION.flatMap((field) => write(field, (conversion[field] * from) / to)), ...scale];
}

/**
 * The map unit and Scale an edit that creates or moves the position must state when the file's CRS names no MapUnit.
 * The viewer reads and writes those offsets as metres; by the IFC definition they are in the project unit, so other
 * software would put a millimetre model 1000 times too near the origin. Stating METRE keeps every number, and the
 * Scale is the one that draws the model as large as now. Nothing in a metre project, where both readings agree.
 */
export function stateMapUnit(
  dataStore: IfcDataStore | null | undefined,
  before: PendingGeoref | undefined,
  after: PendingGeoref,
  editedFields: readonly string[],
): GeorefCompletion[] {
  const was = getEffectiveGeoreference(dataStore, undefined, before);
  const now = getEffectiveGeoreference(dataStore, undefined, after);
  const crs = now?.projectedCRS;
  const conversion = now?.mapConversion;
  // A CRS record or a name to attach the unit to; a unit the file states (or property sets imply) stays the file's.
  if (!now || !conversion || !crs?.name || crs.mapUnit !== undefined || crs.mapUnitScale !== undefined) return [];
  const moves = !was?.mapConversion || POSITION.some((field) => editedFields.includes(field));
  const project = now.lengthUnitScale ?? 1;
  if (!moves || !differs(project, 1)) return [];
  const scale = tidy(scaleFor(conversion, 1, 1, project));
  return [
    { entity: 'projectedCRS', field: 'mapUnit', value: 'METRE' },
    ...(Number.isFinite(scale) && scale !== conversion.scale ? [{ entity: 'mapConversion', field: 'scale', value: scale } as const] : []),
  ];
}
