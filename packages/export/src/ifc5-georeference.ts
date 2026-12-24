/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The georeferencing an IFCX file gets (#14805): that of the source with the edits over it, or the reasons why not. The
 * attribute holds an EPSG code and a map conversion between metres, so offsets and Scale are converted to that. It has no
 * place for the description, the datums, the projection, the zone or the well-known text of the reference system; an
 * export names those only when they were edited, or when the text is what defines the system.
 */

import { checkIfcxGeoreference, type IfcxGeoreference } from '@ifc-lite/ifcx';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  extractGeoreferencingOnDemand, extractLengthUnitScale, georefPsetKey, inferMapUnitScaleFromLabel,
  type GeoreferenceInfo, type IfcDataStore, type MapConversion, type ProjectedCRS,
} from '@ifc-lite/parser';
import type { StepGeoreferencingOptions } from './step-coordinate-options.js';
import { viewerAxisScales, viewerMapUnitScale } from './viewer-georef-scale.js';

/** What of the georeferencing is not in an IFCX file, and why. */
export interface Ifc5GeoreferenceLeftOut {
  /**
   * `notCarried`: the format has no place for these attributes, and the rest is in the file. For any other reason the
   * file has no georeferencing at all.
   * `epsgCode`: the name of the reference system does not hold exactly one EPSG code.
   * `geographic`: its coordinates are degrees.
   * `mapUnit`: the map unit cannot be converted to metres.
   * `incomplete`: these attributes, or the whole record, are missing.
   * `invalid`: IFCX does not allow these values, such as a Scale of 0 or an axis without a direction.
   * `factors`: the factors differ by axis, and the format has one Scale.
   * `recordEdits`: the session edited, deleted or added the IFC records themselves instead of the georeferencing.
   */
  reason: 'notCarried' | 'epsgCode' | 'geographic' | 'mapUnit' | 'incomplete' | 'invalid' | 'factors' | 'recordEdits';
  /** The attributes concerned, by their names in IFC. */
  attributes: string[];
  /** The text that cannot be used. */
  value?: string;
}

/** `value` is absent when there is no georeferencing to write, or when `leftOut` says why there is none. */
export interface Ifc5Georeference { value?: IfcxGeoreference; leftOut: Ifc5GeoreferenceLeftOut[] }

export interface Ifc5GeoreferenceInput {
  dataStore: IfcDataStore;
  /** The session's edits, both absent where they are not to be applied. */
  mutationView?: MutablePropertyView | null;
  georefMutations?: StepGeoreferencingOptions['georefMutations'];
  /** For a file laid over its source: only a georeferencing the edits change, and only what is left out of the edits. */
  changesOnly?: boolean;
}

type Edits = NonNullable<StepGeoreferencingOptions['georefMutations']>;
type Reason = Ifc5GeoreferenceLeftOut['reason'];

const COORDINATES = ['eastings', 'northings', 'orthogonalHeight'] as const;
const NOT_CARRIED = ['description', 'geodeticDatum', 'verticalDatum', 'mapProjection', 'mapZone'] as const;
const CRS_FIELDS = ['name', 'mapUnit', ...NOT_CARRIED] as const;
const CONVERSION_FIELDS = [...COORDINATES, 'xAxisAbscissa', 'xAxisOrdinate', 'scale', 'factorX', 'factorY', 'factorZ'] as const;
const inIfc = (field: string): string => field.charAt(0).toUpperCase() + field.slice(1);

/** The edited values that differ from the source. A host can hand over whole records, or values typed back. */
function differing<T extends object>(fields: readonly (keyof T)[], edits: Partial<T> | undefined, source: T | undefined, unstated: readonly (keyof T)[] = []): Partial<T> {
  const found: Partial<T> = {};
  for (const field of fields) {
    const value = edits?.[field];
    if (value !== undefined && value !== null && (unstated.includes(field) || value !== (source?.[field] ?? (value === '' ? '' : undefined)))) found[field] = value;
  }
  return found;
}

const RECORDS = ['IFCMAPCONVERSION', 'IFCMAPCONVERSIONSCALED', 'IFCRIGIDOPERATION', 'IFCPROJECTEDCRS', 'IFCGEOGRAPHICCRS', 'IFCWELLKNOWNTEXT'];
const UNITS = ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCMEASUREWITHUNIT'];
const READ = new Set([...RECORDS, ...UNITS]);

/** Whether the session changed the records the georeferencing was read from, which the values read do not show. */
function editsRecords(dataStore: IfcDataStore, view: MutablePropertyView | null | undefined, source: GeoreferenceInfo | null): boolean {
  if (typeof view?.getEditedEntityIds !== 'function') return false;
  if (RECORDS.some((type) => !view.getNewEntitiesOfType(type).next().done)) return true;
  // The property sets that hold it in IFC2X3, with the values in them.
  const sets = source?.source === 'ePSetMapConversion' ? [source.mapConversion?.id, source.projectedCRS?.id] : [];
  const read = new Set(sets.flatMap((id) => (id ? [id, ...[dataStore.getEntity(id)?.attributes[4]].flat()] : [])));
  for (const id of view.getEditedEntityIds()) {
    // @raw-entity-enumeration-ok the class a record has in the source, whatever the session did to it
    const type = dataStore.entityIndex?.byId?.get(id)?.type.toUpperCase() ?? '';
    if ((read.has(id) || READ.has(type)) && view.getEffectiveChanges(id).length) return true;
  }
  return sets.length > 0 && view.getEffectiveChanges().some(({ setName }) => georefPsetKey(setName) !== undefined);
}

function lengthUnitScale(dataStore: IfcDataStore): number {
  if (dataStore.lengthUnitScale !== undefined) return dataStore.lengthUnitScale;
  return dataStore.source?.byteLength && dataStore.entityIndex ? extractLengthUnitScale(dataStore.source, dataStore.entityIndex) : 1;
}

/** The one EPSG code a name holds: `EPSG:2056`, or `LV95 (epsg:2056)`. */
function epsgCode(name: string): string | undefined {
  const codes = [...name.matchAll(/EPSG[:\s]*(\d+)/gi)];
  return codes.length === 1 ? `EPSG:${Number(codes[0][1])}` : undefined;
}

/** The map unit in metres. A missing one is a metre, as the viewer reads it, but the project unit in the property sets of IFC2X3. */
function mapUnitScale(source: GeoreferenceInfo | null, edited: string | undefined, projectScale: number): number | undefined {
  if (edited) return inferMapUnitScaleFromLabel(edited);
  const crs = edited === undefined ? source?.projectedCRS : undefined;
  if (crs?.mapUnitResolved === false) return undefined;
  return crs?.mapUnitScale === undefined && source?.source === 'ePSetMapConversion' ? projectScale : viewerMapUnitScale(crs?.mapUnitScale);
}

/** Source and edits as the attribute of the file. */
function convert(dataStore: IfcDataStore, source: GeoreferenceInfo | null, edits: Edits): Ifc5Georeference {
  const { projectedCRS: crsEdits = {}, mapConversion: mapEdits = {} } = edits;
  const crs = source?.projectedCRS || Object.keys(crsEdits).length ? { ...source?.projectedCRS, ...crsEdits } : undefined;
  const map = source?.mapConversion || Object.keys(mapEdits).length ? { ...source?.mapConversion, ...mapEdits } : undefined;
  if (!crs && !map) return { leftOut: [] };
  const leftOut: Ifc5GeoreferenceLeftOut[] = [];
  const refuse = (reason: Reason, attributes: string[], value?: string): void => { leftOut.push({ reason, attributes, ...(value === undefined ? {} : { value }) }); };

  const missing = [...(crs ? [] : ['IfcProjectedCRS']), ...(map ? COORDINATES.filter((field) => map[field] === undefined
    || (mapEdits[field] === undefined && source?.mapConversion?.unstated?.includes(field))).map(inIfc) : ['IfcMapConversion'])];
  if (missing.length) refuse('incomplete', missing);
  const name = crs?.name ?? '';
  const code = epsgCode(name);
  if (crs?.kind === 'geographic' && crsEdits.name === undefined) refuse('geographic', ['Name'], name);
  else if (crs && !code) refuse('epsgCode', ['Name'], name);
  const projectScale = lengthUnitScale(dataStore);
  const unit = mapUnitScale(source, crsEdits.mapUnit, projectScale);
  if (unit === undefined) refuse('mapUnit', ['MapUnit'], crsEdits.mapUnit);
  if (leftOut.length || !crs || !map || !code || unit === undefined) return { leftOut };

  const factors = (['scale', 'factorX', 'factorY', 'factorZ'] as const).filter((field) => map[field] !== undefined && !Number.isFinite(map[field]));
  if (factors.length) return { leftOut: [{ reason: 'invalid', attributes: factors.map(inIfc) }] };
  const [scale, ...others] = viewerAxisScales(map, unit, projectScale);
  if (others.some((other) => Math.abs(other - scale) > Math.abs(scale) * 1e-12)) return { leftOut: [{ reason: 'factors', attributes: ['FactorX', 'FactorY', 'FactorZ'] }] };
  const [Eastings, Northings, OrthogonalHeight] = COORDINATES.map((field) => map[field]! * unit);
  const checked = checkIfcxGeoreference({
    IfcProjectedCRS: { Name: code, MapUnit: 'METRE' },
    IfcMapConversion: { Eastings, Northings, OrthogonalHeight, XAxisAbscissa: map.xAxisAbscissa ?? 1, XAxisOrdinate: map.xAxisOrdinate ?? 0, Scale: scale },
  });
  if ('georeference' in checked) return { value: checked.georeference, leftOut };
  return { leftOut: [{ reason: 'invalid', attributes: checked.invalid === 'XAxisAbscissa' ? ['XAxisAbscissa', 'XAxisOrdinate'] : [checked.invalid] }] };
}

const same = (a: IfcxGeoreference | undefined, b: IfcxGeoreference | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What an IFCX export of the model writes as its georeferencing, and what it leaves out. */
export function resolveIfc5Georeference({ dataStore, mutationView, georefMutations, changesOnly }: Ifc5GeoreferenceInput): Ifc5Georeference {
  const stated = extractGeoreferencingOnDemand(dataStore);
  // The latitude and longitude of the site are no map conversion, and edits do not complete them to one.
  const source = stated?.source === 'siteLocation' ? null : stated;
  const edits = {
    projectedCRS: differing<ProjectedCRS>(CRS_FIELDS, georefMutations?.projectedCRS, source?.projectedCRS),
    mapConversion: differing<MapConversion>(CONVERSION_FIELDS, georefMutations?.mapConversion, source?.mapConversion, source?.mapConversion?.unstated),
  };
  if (editsRecords(dataStore, mutationView, source)) return { leftOut: [{ reason: 'recordEdits', attributes: [] }] };
  const edited = Object.keys({ ...edits.projectedCRS, ...edits.mapConversion }).length > 0;
  if (changesOnly && !edited) return { leftOut: [] };
  const result = convert(dataStore, source, edits);
  if (result.value) {
    const attributes = NOT_CARRIED.filter((field) => edits.projectedCRS[field] !== undefined).map(inIfc);
    if (!changesOnly && edits.projectedCRS.name === undefined && source?.projectedCRS?.wellKnownText) attributes.push('WellKnownText');
    if (attributes.length) result.leftOut.push({ reason: 'notCarried', attributes });
    if (changesOnly && same(result.value, convert(dataStore, source, {}).value)) delete result.value;
  }
  return result;
}
