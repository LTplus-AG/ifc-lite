/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A map position the file does not already carry as an IfcMapConversion is written by the export as a NEW conversion, and
 * a new conversion needs Eastings, Northings and OrthogonalHeight: the exporter refuses a partial one rather than invent
 * the rest. The viewer shows a missing coordinate as 0 everywhere (`mergeMapConversion`), so the edit that leaves one
 * missing stores that 0 itself, where the user sees it, can undo it and collaborators receive it like any other field.
 */
import {
  extractGeoreferencingOnDemand, inferMapUnitScaleFromLabel, SI_PREFIX_MULTIPLIERS,
  type GeoreferenceInfo, type IfcDataStore, type MapConversion, type ProjectedCRS,
} from '@ifc-lite/parser';
import { getGeoreferenceLengthUnitScale, hasUnreadableProjectUnit } from './effective-georef';
import { factorsBridgeUnits } from './geo-scale';
import { getModelForRef } from '@/sdk/adapters/model-compat';
import type { ViewerState } from '@/store';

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

export type GeorefCompletion = { entity: 'projectedCRS' | 'mapConversion'; field: string; value: string | number; fromFile?: true };

// An ePSet with no MapUnit uses project units. State a name for units the STEP writer can reproduce.
const PROJECT_UNITS = ['METRE', ...Object.keys(SI_PREFIX_MULTIPLIERS).map(prefix => prefix + 'METRE'), 'INCH', 'FOOT', 'YARD', 'MILE', 'US SURVEY FOOT'];
function mapUnitName(metres: number): string | undefined {
  return PROJECT_UNITS.find(name => {
    const scale = inferMapUnitScaleFromLabel(name);
    return scale !== undefined && Math.abs(metres - scale) <= 1e-9 * scale;
  });
}

const CRS_FIELDS = ['name', 'description', 'geodeticDatum', 'verticalDatum', 'mapProjection', 'mapZone', 'mapUnit'] as const;
const CONVERSION_FIELDS = ['xAxisAbscissa', 'xAxisOrdinate', 'scale', 'factorX', 'factorY', 'factorZ'] as const;

/**
 * Whether the file names its CRS in an `ePSet_ProjectedCRS` alone: no position, and no IfcProjectedCRS record an edit
 * could change in place. The reader gives such a file no `source`, since that names where a position came from.
 */
export function declaresOnlyCrsInSets(dataStore: IfcDataStore | null | undefined, file: GeoreferenceInfo | null | undefined): file is GeoreferenceInfo & { projectedCRS: ProjectedCRS } {
  // @raw-entity-enumeration-ok whether the source declares the class at all; a deleted record is still no property set
  return !!file?.projectedCRS && file.projectedCRS.kind !== 'geographic' && !file.source && !file.mapConversion && !dataStore?.entityIndex?.byType.get('IFCPROJECTEDCRS')?.length;
}

/**
 * Everything a pending edit must also carry: the position ({@link positionCompletion}) and, when the file holds its
 * georeference in property sets (`ePSet_MapConversion`), the rest of that georeference. The export writes the edit as
 * new IfcProjectedCRS and IfcMapConversion records, which readers prefer over the sets: a field left out there (the
 * CRS name, the rotation, the unit) would be lost on reopening. The sets' offsets are in the project unit unless they
 * name one, so that unit is stated. A new conversion between different units also needs the Scale that bridges them:
 * without it the viewer still sizes the model right, but by the IFC definition a millimetre model is 1000 times too large.
 * A file that names only its CRS in a set ({@link declaresOnlyCrsInSets}) needs that CRS and that Scale.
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
  // There is no unit to state: the edit is refused, not completed in the file's unit (#14634).
  if (hasUnreadableProjectUnit(file)) return [];
  const crs: Partial<ProjectedCRS> = pending?.projectedCRS ?? {};
  const metres = getGeoreferenceLengthUnitScale(dataStore);
  const carried = (source: Partial<ProjectedCRS>) => CRS_FIELDS.flatMap((field): GeorefCompletion[] => {
    const value = source[field];
    return crs[field] === undefined && value !== undefined ? [{ entity: 'projectedCRS', field, value }] : [];
  });
  if (file?.source !== 'ePSetMapConversion' || file.mapConversion?.operation === 'rigidOperation' || (!crs.name && !file.projectedCRS?.name)) {
    const editsRecord = file?.source === 'rigidOperation' || (file?.source === 'mapConversion' && !!file.mapConversion && !view?.isDeleted(file.mapConversion.id));
    const creates = !editsRecord && (position.length > 0 || Object.keys(pending?.mapConversion ?? {}).length > 0);
    // The viewer reads the coordinates beside a unit label it does not know as metres, so that is the unit to state.
    const declared = declaresOnlyCrsInSets(dataStore, file) ? file.projectedCRS : undefined;
    const added = declared ? carried({ ...declared, mapUnit: declared.mapUnit !== undefined && declared.mapUnitScale === undefined ? 'METRE' : declared.mapUnit }) : [];
    const unit = crs.mapUnit ?? added.find(({ field }) => field === 'mapUnit')?.value;
    const fileMapMetres = file?.projectedCRS?.mapUnitResolved === false ? undefined : file?.projectedCRS?.mapUnitScale;
    const mapMetres = unit !== undefined ? inferMapUnitScaleFromLabel(String(unit)) : fileMapMetres;
    const bridges = creates && pending?.mapConversion?.scale === undefined && mapMetres !== undefined && mapMetres > 0
      && Math.abs(mapMetres - metres) > 1e-9 * Math.max(mapMetres, metres)
      && !factorsBridgeUnits(pending?.mapConversion ?? {}, mapMetres, metres);
    return [...added, ...position, ...(bridges ? [{ entity: 'mapConversion', field: 'scale', value: metres / mapMetres } as const] : [])];
  }
  // A MapUnit label nobody can read leaves the offsets in the project unit, so that is the unit to state.
  const mapUnit = file.projectedCRS?.mapUnitScale !== undefined ? file.projectedCRS.mapUnit : mapUnitName(metres);
  const source = { ...file.projectedCRS, mapUnit };
  const scale = file.mapConversion?.scale;
  const fileMapMetres = file.projectedCRS?.mapUnitResolved === false ? undefined : file.projectedCRS?.mapUnitScale;
  const mapMetres = crs.mapUnit !== undefined ? inferMapUnitScaleFromLabel(crs.mapUnit) : fileMapMetres;
  const factors = {
    factorX: pending?.mapConversion?.factorX ?? file.mapConversion?.factorX,
    factorY: pending?.mapConversion?.factorY ?? file.mapConversion?.factorY,
    factorZ: pending?.mapConversion?.factorZ ?? file.mapConversion?.factorZ,
  };
  const bridge = scale === undefined && pending?.mapConversion?.scale === undefined
    && mapMetres !== undefined && mapMetres > 0 && Math.abs(mapMetres - metres) > 1e-9 * Math.max(mapMetres, metres)
    && !factorsBridgeUnits(factors, mapMetres, metres);
  return [
    ...carried(source),
    ...(bridge ? [{ entity: 'mapConversion', field: 'scale', value: metres / mapMetres } as const] : []),
    ...position,
    ...CONVERSION_FIELDS.flatMap((field): GeorefCompletion[] => {
      const value = file.mapConversion?.[field];
      return pending?.mapConversion?.[field] === undefined && value !== undefined
        ? [{ entity: 'mapConversion', field, value, fromFile: true }]
        : [];
    }),
  ];
}

/** Whether this model's pending edit has no complete position (what taking one change back out of order can leave). */
export function leavesPartialPosition(
  state: Pick<ViewerState, 'models' | 'ifcDataStore' | 'getMutationView'> & { georefMutations: ReadonlyMap<string, PendingGeoref> },
  modelId: string,
): boolean {
  return positionCompletion(getModelForRef(state, modelId)?.ifcDataStore, state.georefMutations.get(modelId), state.getMutationView(modelId) ?? undefined).length > 0;
}
