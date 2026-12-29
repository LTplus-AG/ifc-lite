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

/**
 * The Scale that draws the model as large with `to` metres per map unit as it is drawn now with `from`; factors stay as they are.
 * `computed`: the viewer worked the present Scale out, so a 1 is exact and not the 1 of a file whose tool left it unset (#595).
 */
function scaleFor(conversion: ScaleFields, from: number, to: number, project: number, computed = false): number {
  const drawn = computed
    ? ((conversion.scale ?? 1) * from) / project
    : getEffectiveAxisScales(conversion, from, project).x / (conversion.factorX ?? 1);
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
  if (now.projectedCRS?.mapUnitResolved === false || now.projectedCRS?.kind === 'geographic' || was.projectedCRS?.kind === 'geographic') return [];
  const project = was.lengthUnitScale ?? 1;
  const to = resolveMapUnitToMetreScale(now.projectedCRS?.mapUnitScale, project);
  const write = (field: string, value: number): GeorefCompletion[] =>
    Number.isFinite(value) ? [{ entity: 'mapConversion', field, value: tidy(value) }] : [];
  // An unresolved source unit (or siteLocation degrees) has no known linear scale: never scale offsets or rewrite an authored Scale from a fallback guess.
  if (was.projectedCRS?.mapUnitResolved === false || (was.source === 'siteLocation' && !before?.projectedCRS?.mapUnit)) {
    if (conversion.scale !== undefined && !options.scaleFilled) return [];
    const nextScale = scaleFor({ ...conversion, scale: undefined }, to, to, project);
    return differs(conversion.scale ?? 1, nextScale) ? write('scale', nextScale) : [];
  }
  const from = resolveMapUnitToMetreScale(was.projectedCRS?.mapUnitScale, project);
  // By the IFC definition a missing MapUnit is the project unit, so naming one changes what the Scale has to bridge.
  const declared = was.projectedCRS?.mapUnitScale ?? project;
  const needsScale = conversion.scale === undefined && differs(project, to);
  const scale = differs(declared, to) || differs(from, to) || needsScale ? write('scale', scaleFor(conversion, from, to, project, options.scaleFilled)) : [];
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
  if (!now || !conversion || !crs?.name || conversion.operation === 'rigidOperation') return [];
  if (was?.source === 'siteLocation' || crs.kind === 'geographic') return [];
  const creates = !was?.mapConversion;
  const moves = creates || POSITION.some((field) => editedFields.includes(field));
  const project = now.lengthUnitScale ?? 1;
  if (!moves || was?.mapConversion?.operation === 'rigidOperation') return [];
  if (crs.mapUnit !== undefined || crs.mapUnitScale !== undefined) {
    // Moving a native position with a declared unit but no Scale needs the same bridge as a new one.
    const unit = crs.mapUnitScale;
    if (conversion.scale !== undefined || !unit || crs.mapUnitResolved === false || !differs(project, unit)) return [];
    const value = tidy(scaleFor(conversion, unit, unit, project));
    return Number.isFinite(value) && value !== 1 ? [{ entity: 'mapConversion', field: 'scale', value }] : [];
  }
  // Only a newly placed conversion without a declared MapUnit states METRE + Scale.
  // Editing coordinates on an existing file-backed conversion without MapUnit must not inject an unintended CRS edit.
  if (!creates || !differs(project, 1)) return [];
  const scale = tidy(scaleFor(conversion, 1, 1, project));
  return [
    { entity: 'projectedCRS', field: 'mapUnit', value: 'METRE' },
    ...(after.mapConversion?.scale === undefined && Number.isFinite(scale) && scale !== conversion.scale ? [{ entity: 'mapConversion', field: 'scale', value: scale } as const] : []),
  ];
}
