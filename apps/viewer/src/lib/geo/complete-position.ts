/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A map position the file does not already carry as an IfcMapConversion is written by the export as a NEW conversion, and
 * a new conversion needs Eastings, Northings and OrthogonalHeight: the exporter refuses a partial one rather than invent
 * the rest. The viewer shows a missing coordinate as 0 everywhere (`mergeMapConversion`), so the edit that leaves one
 * missing stores that 0 itself, where the user sees it, can undo it and collaborators receive it like any other field.
 */
import { extractGeoreferencingOnDemand, type IfcDataStore, type MapConversion, type ProjectedCRS } from '@ifc-lite/parser';
import { getIfcLengthUnitScale, inferMapUnitScale } from './effective-georef';

export type PositionField = 'eastings' | 'northings' | 'orthogonalHeight';
const POSITION: readonly PositionField[] = ['eastings', 'northings', 'orthogonalHeight'];
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The position fields a pending edit must also carry: a source projected conversion's values, else explicit 0s.
 * IfcSite fallback coordinates are angular and its elevation is in project units, not necessarily the target map unit;
 * none can safely supply projected defaults. An edit needs it when it edits the conversion, or creates a CRS (the file has no
 * IfcProjectedCRS record, so the export writes one and a CRS is written with its position). Nothing when the file holds
 * the conversion as an IfcMapConversion record (the export edits that record in place) or the position is complete.
 */
export type PendingGeoref = { mapConversion?: Partial<MapConversion>; projectedCRS?: Partial<ProjectedCRS> };

export function positionCompletion(
  dataStore: IfcDataStore | null | undefined,
  pending: PendingGeoref | undefined,
  view?: { isDeleted(id: number): boolean },
  options: { inheritSourcePosition?: boolean } = {},
): Array<{ field: PositionField; value: number }> {
  const mc = pending?.mapConversion;
  const editsConversion = !!mc && Object.keys(mc).length > 0;
  const createsCrs = !!pending?.projectedCRS && Object.keys(pending.projectedCRS).length > 0;
  if (!editsConversion && !createsCrs) return [];
  const missing = POSITION.filter((k) => !finite(mc?.[k]));
  if (missing.length === 0) return [];
  const file = dataStore ? extractGeoreferencingOnDemand(dataStore) : null;
  if (options.inheritSourcePosition !== false && file?.source === 'mapConversion' && file.mapConversion && !view?.isDeleted(file.mapConversion.id)) return [];
  // Only a surviving source CRS can be updated by the export's source-record path.
  // @raw-entity-enumeration-ok cached source-class membership for export planning; exclude tombstones so a deleted CRS gets a complete replacement position.
  const hasSourceCrs = dataStore?.entityIndex?.byType.get('IFCPROJECTEDCRS')?.some((id) => !view?.isDeleted(id));
  if (!editsConversion && hasSourceCrs) return [];
  // A rigid operation's coordinates (an ePSet_RigidOperation reports the ePSet source) are no conversion's position.
  const projected = options.inheritSourcePosition !== false && file?.mapConversion?.operation !== 'rigidOperation'
    && (file?.source === 'mapConversion' || file?.source === 'ePSetMapConversion')
    ? file.mapConversion : undefined;
  return missing.map((k) => ({ field: k, value: finite(projected?.[k]) ? projected[k] : 0 }));
}

export type GeorefCompletion = { entity: 'projectedCRS' | 'mapConversion'; field: string; value: string | number };

const CRS_FIELDS = ['name', 'description', 'geodeticDatum', 'verticalDatum', 'mapProjection', 'mapZone', 'mapUnit'] as const;
const CONVERSION_FIELDS = ['xAxisAbscissa', 'xAxisOrdinate', 'scale', 'factorX', 'factorY', 'factorZ'] as const;
/** Names the exporter writes for the length units a project commonly uses, by metres per unit. */
const UNIT_NAMES: ReadonlyArray<readonly [number, string]> = [
  [1, 'METRE'], [0.001, 'MILLIMETRE'], [0.01, 'CENTIMETRE'], [0.1, 'DECIMETRE'], [1000, 'KILOMETRE'], [0.3048, 'FOOT'], [1200 / 3937, 'US SURVEY FOOT'],
];

/**
 * Everything a pending edit must also carry: the position ({@link positionCompletion}) and, when the file holds its
 * georeference in property sets (`ePSet_MapConversion`), the rest of that georeference. The export writes the edit as
 * new IfcProjectedCRS and IfcMapConversion records, which readers prefer over the sets: a field left out there (the
 * CRS name, the rotation, the unit) would be lost on reopening. The sets' offsets are in the project unit unless they
 * name one, so that unit is stated. A new conversion between different units also needs the Scale that bridges them:
 * without it the viewer still sizes the model right, but by the IFC definition a millimetre model is 1000 times too large.
 */
export function georefCompletion(
  dataStore: IfcDataStore | null | undefined,
  pending: PendingGeoref | undefined,
  view?: { isDeleted(id: number): boolean },
): GeorefCompletion[] {
  const position = positionCompletion(dataStore, pending, view)
    .map((done): GeorefCompletion => ({ entity: 'mapConversion', ...done }));
  const edited = Object.keys(pending?.mapConversion ?? {}).length + Object.keys(pending?.projectedCRS ?? {}).length > 0;
  if (!edited || !dataStore) return position;
  const file = extractGeoreferencingOnDemand(dataStore);
  const crs: Partial<ProjectedCRS> = pending?.projectedCRS ?? {};
  const metres = getIfcLengthUnitScale(dataStore);
  if (file?.source !== 'ePSetMapConversion' || file.mapConversion?.operation === 'rigidOperation' || (!crs.name && !file.projectedCRS?.name)) {
    const editsRecord = file?.source === 'rigidOperation' || (file?.source === 'mapConversion' && !!file.mapConversion && !view?.isDeleted(file.mapConversion.id));
    const creates = !editsRecord && (position.length > 0 || Object.keys(pending?.mapConversion ?? {}).length > 0);
    const mapMetres = crs.mapUnit !== undefined ? inferMapUnitScale(crs.mapUnit) : file?.projectedCRS?.mapUnitScale;
    const bridges = creates && pending?.mapConversion?.scale === undefined && mapMetres !== undefined && Math.abs(mapMetres - metres) > 1e-9;
    return bridges ? [...position, { entity: 'mapConversion', field: 'scale', value: metres / mapMetres }] : position;
  }
  const mapUnit = file.projectedCRS?.mapUnit ?? UNIT_NAMES.find(([scale]) => Math.abs(scale - metres) <= 1e-9 * scale)?.[1];
  const source = { ...file.projectedCRS, mapUnit };
  return [
    ...CRS_FIELDS.flatMap((field): GeorefCompletion[] => {
      const value = source[field];
      return crs[field] === undefined && value !== undefined ? [{ entity: 'projectedCRS', field, value }] : [];
    }),
    ...position,
    ...CONVERSION_FIELDS.flatMap((field): GeorefCompletion[] => {
      const value = file.mapConversion?.[field];
      return pending?.mapConversion?.[field] === undefined && value !== undefined ? [{ entity: 'mapConversion', field, value }] : [];
    }),
  ];
}

/** Whether this model's pending edit has no complete position (what taking one change back out of order can leave). */
export function leavesPartialPosition(
  state: { georefMutations: ReadonlyMap<string, PendingGeoref>; models: ReadonlyMap<string, { ifcDataStore?: IfcDataStore | null }>; mutationViews?: ReadonlyMap<string, { isDeleted(id: number): boolean }> },
  modelId: string,
): boolean {
  return positionCompletion(state.models.get(modelId)?.ifcDataStore, state.georefMutations.get(modelId), state.mutationViews?.get(modelId)).length > 0;
}
