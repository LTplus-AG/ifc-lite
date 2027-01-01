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
  extractGeoreferencingOnDemand, extractLengthUnitScale, georeferenceLengthUnitScale, inferMapUnitScaleFromLabel, mapAxisPair,
  type GeoreferenceInfo, type IfcDataStore, type MapConversion, type ProjectedCRS,
} from '@ifc-lite/parser';
import { editsGeoreferenceRecords } from './ifc5-georeference-records.js';
import type { StepGeoreferencingOptions } from './step-coordinate-options.js';
import { viewerAxisScales, viewerMapUnitScale } from './viewer-georef-scale.js';

/** What of the georeferencing is not in an IFCX file, and why. */
export interface Ifc5GeoreferenceLeftOut {
  /**
   * `notCarried`: the format has no place for these attributes, and the rest is in the file. For any other reason the
   * file has no georeferencing at all.
   * `epsgCode`: the name of the reference system does not hold exactly one EPSG code.
   * `geographic`: its coordinates are degrees, until the name, Eastings, Northings and a height other than 0 were all edited.
   * `mapUnit`: the map unit cannot be converted to metres.
   * `incomplete`: these attributes, or the whole record, are missing, or the unit of the project it belongs to cannot be read.
   * `invalid`: IFCX does not allow these values, such as a Scale or a factor of 0, or an axis without a direction.
   * `factors`: the factors differ by axis, and the format has one Scale.
   * `recordEdits`: the session edited, deleted or added the IFC records themselves instead of the georeferencing.
   */
  reason: 'notCarried' | 'epsgCode' | 'geographic' | 'mapUnit' | 'incomplete' | 'invalid' | 'factors' | 'recordEdits';
  /** The attributes concerned, by their names in IFC. */
  attributes: string[];
  /** The text that cannot be used. */
  value?: string;
}

/**
 * `value` is absent when there is no georeferencing to write, or when `leftOut` says why there is none. `cleared`: a
 * shared room took away the one the file states, and there is no new one.
 */
export interface Ifc5Georeference { value?: IfcxGeoreference; cleared?: boolean; leftOut: Ifc5GeoreferenceLeftOut[] }

export interface Ifc5GeoreferenceInput {
  dataStore: IfcDataStore;
  /** The session's edits, both absent where they are not to be applied. */
  mutationView?: MutablePropertyView | null;
  georefMutations?: StepGeoreferencingOptions['georefMutations'];
  /** False for what the file itself states, whatever a shared room made of it. */
  applyMutations?: boolean;
  /** For a file laid over its source: only a georeferencing the edits change, and only what is left out of the edits. */
  changesOnly?: boolean;
  /** For element-only IFCX review, report each omitted STEP coordinate operation, CRS or
   * well-known text ID once, including unused alternatives. Unit and property edits can
   * still affect exported values even when `leftOut` reports `recordEdits`. */
  onOmittedRecord?: (entityId: number) => void;
}

type Edits = NonNullable<StepGeoreferencingOptions['georefMutations']>;
type Reason = Ifc5GeoreferenceLeftOut['reason'];

const COORDINATES = ['eastings', 'northings', 'orthogonalHeight'] as const;
const FACTORS = ['factorX', 'factorY', 'factorZ'] as const;
const NOT_CARRIED = ['description', 'geodeticDatum', 'verticalDatum', 'mapProjection', 'mapZone'] as const;
const CRS_FIELDS = ['name', 'mapUnit', ...NOT_CARRIED] as const;
const CONVERSION_FIELDS = [...COORDINATES, 'xAxisAbscissa', 'xAxisOrdinate', 'scale', ...FACTORS] as const;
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

function lengthUnitScale(dataStore: IfcDataStore): number {
  if (dataStore.lengthUnitScale !== undefined) return dataStore.lengthUnitScale;
  return dataStore.source?.byteLength && dataStore.entityIndex ? extractLengthUnitScale(dataStore.source, dataStore.entityIndex) : 1;
}

/** The one EPSG code a name holds: `EPSG:2056`, or `LV95 (epsg:2056)`. Not `EPSG:2056+5728`, nor the version in a URN. */
function epsgCode(name: string): string | undefined {
  const codes = [...name.matchAll(/EPSG[:\s]*(\d+)/gi)];
  if (codes.length !== 1) return undefined;
  const rest = name.slice(codes[0].index + codes[0][0].length);
  return /^(?:[.:]\d|\s*\+|[\s,;/&-]+\d{4})/.test(rest) ? undefined : `EPSG:${Number(codes[0][1])}`;
}

/** The map unit in metres. A missing one is a metre, as the viewer reads it, but the project unit in the property sets of IFC2X3. */
function mapUnitScale(source: GeoreferenceInfo | null, edited: string | undefined, projectScale: number): number | undefined {
  if (edited) return inferMapUnitScaleFromLabel(edited);
  const crs = edited === undefined ? source?.projectedCRS : undefined;
  if (crs?.mapUnitResolved === false) return undefined;
  return crs?.mapUnitScale === undefined && source?.source === 'ePSetMapConversion' ? projectScale : viewerMapUnitScale(crs?.mapUnitScale);
}

/** Source and edits as the attribute of the file. */
function convert(
  dataStore: IfcDataStore, source: GeoreferenceInfo | null, edits: Edits,
  geographicCoordinates = source?.projectedCRS?.kind === 'geographic',
): Ifc5Georeference {
  const { projectedCRS: crsEdits = {}, mapConversion: mapEdits = {} } = edits;
  const crs = source?.projectedCRS || Object.keys(crsEdits).length ? { ...source?.projectedCRS, ...crsEdits } : undefined;
  // Edits of a project whose units cannot be read are in no unit that could be converted (#14634).
  const unreadable = source?.projectLengthUnitScale === null && source.source !== 'siteLocation';
  const map = unreadable ? undefined : source?.mapConversion || Object.keys(mapEdits).length ? { ...source?.mapConversion, ...mapEdits } : undefined;
  if (!crs && !map) return { leftOut: [] };
  const leftOut: Ifc5GeoreferenceLeftOut[] = [];
  const refuse = (reason: Reason, attributes: string[], value?: string): void => { leftOut.push({ reason, attributes, ...(value === undefined ? {} : { value }) }); };

  const missing = [...(crs ? [] : ['IfcProjectedCRS']), ...(map ? COORDINATES.filter((field) => map[field] === undefined
    || (mapEdits[field] === undefined && source?.mapConversion?.unstated?.includes(field))).map(inIfc) : ['IfcMapConversion'])];
  if (missing.length) refuse('incomplete', missing);
  const name = crs?.name ?? '';
  const code = epsgCode(name);
  const isGeographic = crs?.kind === 'geographic';
  const hasGeographicCoordinates = Boolean(source?.mapConversion) && geographicCoordinates;
  if (isGeographic && crsEdits.name === undefined) refuse('geographic', ['Name'], name);
  else if (crs && !code) refuse('epsgCode', ['Name'], name);
  else if (crs && hasGeographicCoordinates && map) {
    // A new name does not move the point: the degrees of the source would be read as metres, and so would its height,
    // which is in the HeightUnit of the old system. 0 is the same height in any unit.
    const old = COORDINATES.filter((field) => mapEdits[field] === undefined && (field !== 'orthogonalHeight' || map[field] !== 0));
    if (old.length) refuse('geographic', old.map(inIfc));
  }
  // The unit of the project the georeference belongs to (#14634).
  const projectScale = georeferenceLengthUnitScale(source, lengthUnitScale(dataStore));
  const unit = mapUnitScale(source, crsEdits.mapUnit, projectScale);
  if (unit === undefined) refuse('mapUnit', ['MapUnit'], crsEdits.mapUnit);
  if (leftOut.length || !crs || !map || !code || unit === undefined) return { leftOut };

  const isZero = (field: typeof FACTORS[number]): boolean => map[field] === 0
    || (mapEdits[field] === undefined && source?.mapConversion?.zeroFactors?.includes(field) === true);
  const unusable = [...(['scale', ...FACTORS] as const).filter((field) => map[field] !== undefined && !Number.isFinite(map[field])), ...FACTORS.filter(isZero)];
  if (unusable.length) return { leftOut: [{ reason: 'invalid', attributes: unusable.map(inIfc) }] };
  const [scale, ...others] = viewerAxisScales(map, unit, projectScale);
  if (others.some((other) => Math.abs(other - scale) > Math.abs(scale) * 1e-12)) return { leftOut: [{ reason: 'factors', attributes: ['FactorX', 'FactorY', 'FactorZ'] }] };
  const [Eastings, Northings, OrthogonalHeight] = COORDINATES.map((field) => map[field]! * unit);
  const [XAxisAbscissa, XAxisOrdinate] = mapAxisPair(map.xAxisAbscissa, map.xAxisOrdinate);
  const checked = checkIfcxGeoreference({
    IfcProjectedCRS: { Name: code, MapUnit: 'METRE' },
    IfcMapConversion: { Eastings, Northings, OrthogonalHeight, XAxisAbscissa, XAxisOrdinate, Scale: scale },
  });
  if ('georeference' in checked) return { value: checked.georeference, leftOut };
  return { leftOut: [{ reason: 'invalid', attributes: checked.invalid === 'XAxisAbscissa' ? ['XAxisAbscissa', 'XAxisOrdinate'] : [checked.invalid] }] };
}

const same = (a: IfcxGeoreference | undefined, b: IfcxGeoreference | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The georeferencing the file states, also where a shared room replaced it. */
export function statedGeoreferencing(dataStore: IfcDataStore): GeoreferenceInfo | null {
  return dataStore.sourceGeoreferencing !== undefined ? dataStore.sourceGeoreferencing : extractGeoreferencingOnDemand(dataStore);
}

/** What an IFCX export of the model writes as its georeferencing, and what it leaves out. */
export function resolveIfc5Georeference(input: Ifc5GeoreferenceInput): Ifc5Georeference {
  const stated = statedGeoreferencing(input.dataStore);
  // The latitude and longitude of the site are no map conversion, and edits do not complete them to one. Under another
  // name than the one the reader gives them, they are what the members of a shared room made of them.
  const source = stated?.source === 'siteLocation' && stated.projectedCRS?.name === 'EPSG:4326' ? null : stated;
  const { georeferencing, sourceGeoreferencing } = input.dataStore;
  if (input.applyMutations === false || sourceGeoreferencing === undefined) return resolve(input, source, source, false);
  // A shared room can clear the georeferencing or omit either component: what the room removed must not come back from
  // the file, and edits after that start without the dropped component.
  const droppedCrs = Boolean(source?.projectedCRS) && !georeferencing?.projectedCRS;
  const droppedMap = Boolean(source?.mapConversion) && !georeferencing?.mapConversion;
  const dropped = droppedCrs || droppedMap;
  const base = !georeferencing || (!georeferencing.projectedCRS && !georeferencing.mapConversion)
    ? null
    : source && dropped
      ? { ...source, ...(droppedCrs ? { projectedCRS: undefined } : {}), ...(droppedMap ? { mapConversion: undefined } : {}) }
      : source;
  return resolve(input, base, source, dropped);
}

function resolve(
  { dataStore, mutationView, georefMutations, changesOnly, onOmittedRecord }: Ifc5GeoreferenceInput,
  base: GeoreferenceInfo | null,
  source: GeoreferenceInfo | null,
  dropped: boolean,
): Ifc5Georeference {
  const conversion = base?.mapConversion;
  const edits = {
    projectedCRS: differing<ProjectedCRS>(CRS_FIELDS, georefMutations?.projectedCRS, base?.projectedCRS),
    mapConversion: differing<MapConversion>(CONVERSION_FIELDS, georefMutations?.mapConversion, conversion, [
      ...(conversion?.unstated ?? []),
      ...(conversion?.zeroFactors ?? []),
      ...(georefMutations?.explicitMapConversion ?? []),
    ]),
  };
  const edited = Object.keys({ ...edits.projectedCRS, ...edits.mapConversion }).length > 0;
  const inUse = edited || dropped || Boolean(source?.mapConversion || source?.projectedCRS);
  if (editsGeoreferenceRecords(dataStore, mutationView, source, inUse, onOmittedRecord)) {
    return { leftOut: [{ reason: 'recordEdits', attributes: [] }] };
  }
  if (changesOnly && !edited && !dropped) return { leftOut: [] };
  const result = convert(dataStore, base, edits, source?.projectedCRS?.kind === 'geographic');
  if (result.value) {
    const attributes = NOT_CARRIED.filter((field) => edits.projectedCRS[field] !== undefined).map(inIfc);
    if (!changesOnly && edits.projectedCRS.name === undefined && base?.projectedCRS?.wellKnownText) attributes.push('WellKnownText');
    if (attributes.length) result.leftOut.push({ reason: 'notCarried', attributes });
    if (changesOnly && same(result.value, convert(dataStore, source, {}).value)) delete result.value;
    return result;
  }
  return dropped ? { ...result, cleared: true } : result;
}
