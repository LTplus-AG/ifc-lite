/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The property-set georeferencing path.
 *
 * IFC2x3 has no `IfcMapConversion`, so buildingSMART's geo-referencing guide
 * puts the same numbers in a property set named `ePSet_MapConversion`,
 * paired with an `ePSet_ProjectedCRS` for the CRS metadata. The IFC4X3
 * `IfcMapConversionScaled`, `IfcRigidOperation` and `IfcGeographicCRS` are
 * carried the same way (`GEOREF_PSET_NAMES`). This file reads those sets;
 * `georef-map-conversion.ts` and `georef-coordinate-operation.ts` read the
 * entities. They are twins and must stay in step — most of all in what they
 * REFUSE, which is why the property list below is derived from the entity
 * reader's slot list.
 *
 * Split out of `georef-extractor.ts` for the same reason the entity reader
 * was: that file is at its module-size budget, and this is the half of it a
 * schema revision keeps touching.
 */

import type { IfcEntity } from './entity-extractor.js';
import type { GeoreferenceInfo, MapConversion, ProjectedCRS } from './georef-extractor.js';
import { computeTransformMatrix } from './georef-transform.js';
import {
  planeAngleLabelToDegrees,
  projectPlaneAngleUnitToDegrees,
  readRigidTranslation,
} from './georef-coordinate-operation.js';
import { TRANSFORM_NUMERIC_SLOTS } from './georef-map-conversion.js';
import {
  getString,
  getNumber,
  getReference,
  isUnrepresentableNumericValue,
} from './attribute-helpers.js';
import { inferMapUnitScaleFromLabel } from './map-unit-label.js';


/**
 * Unwrap an IfcValue `NominalValue`. The columnar/on-demand extractor delivers
 * typed values as a `[TYPENAME, value]` tuple (e.g.
 * `["IFCLENGTHMEASURE", 160073528]`, `["IFCLABEL", "EPSG:7415"]`), which
 * `getNumber`/`getString` don't see through; raw scalars (used by the
 * entity-map callers) pass through untouched.
 */
function unwrapNominalValue(value: unknown): unknown {
  if (Array.isArray(value) && value.length >= 2 && typeof value[0] === 'string') {
    return value[1];
  }
  return value;
}

/**
 * The property-set names this reader matches, case-insensitively.
 * `ePSet_MapConversion` / `ePSet_ProjectedCRS` are the buildingSMART IFC2x3
 * guide's pair. The other three carry IFC4X3's `IfcMapConversionScaled`,
 * `IfcRigidOperation` and `IfcGeographicCRS` into IFC2x3/IFC4 files the same
 * way (Jaud, Max), with the entity attribute names as property names.
 */
export const GEOREF_PSET_NAMES = {
  mapConversion: 'ePSet_MapConversion',
  mapConversionScaled: 'ePSet_MapConversionScaled',
  rigidOperation: 'ePSet_RigidOperation',
  projectedCRS: 'ePSet_ProjectedCRS',
  geographicCRS: 'ePSet_GeographicCRS',
} as const;

/**
 * An `IfcPropertySet`'s `IfcPropertySingleValue` children as name →
 * `NominalValue` pairs in list order, duplicates kept, the value exactly as
 * the extractor delivered it (a `[TYPENAME, value]` tuple or a raw scalar).
 */
function readPsetNominalValues(
  entities: Map<number, IfcEntity>,
  pset: IfcEntity,
): Array<[string, IfcEntity['attributes'][number]]> {
  const values: Array<[string, IfcEntity['attributes'][number]]> = [];
  // IfcPropertySet: GlobalId (0), OwnerHistory (1), Name (2), Description (3), HasProperties (4)
  const props = pset.attributes[4];
  if (Array.isArray(props)) {
    for (const propRef of props) {
      const propId = getReference(propRef);
      if (!propId) continue;
      const prop = entities.get(propId);
      if (!prop) continue;
      // IfcPropertySingleValue: Name (0), Description (1), NominalValue (2)
      const propName = getString(prop.attributes[0]);
      if (propName) values.push([propName, prop.attributes[2]]);
    }
  }
  return values;
}

/**
 * Whether a property copy has a value that counts, so it hides an earlier copy
 * of the same name: a number or a non-empty label. An empty label is no value.
 * The Rust twin's `pset_value_present`.
 */
export function isCountedValue(raw: unknown): raw is string | number {
  return typeof raw === 'number' || (typeof raw === 'string' && raw !== '');
}

/**
 * The unwrapped scalar of each nominal value, the last copy of a name
 * winning, keeping it as-is (string or number) so both numeric (Eastings)
 * and string (TargetCRS, EPSG Name) properties survive.
 */
function scalarValues(
  nominals: Iterable<readonly [string, IfcEntity['attributes'][number]]>,
): Record<string, string | number> {
  const values: Record<string, string | number> = {};
  for (const [name, nominal] of nominals) {
    const raw = unwrapNominalValue(nominal);
    // Keep a string verbatim. Coordinate fields are coerced on read via
    // `asNumber` (some writers store Eastings/Scale as strings), while CRS
    // metadata that merely looks numeric — `Name: "7415"`, `MapZone: "31N"`
    // — must stay a string so `asString` doesn't discard it.
    if (isCountedValue(raw)) values[name] = raw;
  }
  return values;
}

function readPsetSingleValues(entities: Map<number, IfcEntity>, pset: IfcEntity): Record<string, string | number> {
  return scalarValues(readPsetNominalValues(entities, pset));
}

export type GeorefPsetKey = keyof typeof GEOREF_PSET_NAMES;

/**
 * Which of the present georeferencing property sets the reader takes: the
 * operation sets (`mapConversionScaled` then `mapConversion`, else
 * `rigidOperation`), and the CRS set: `projectedCRS`, with or without an
 * operation (#12665), else `geographicCRS` for a rigid operation. The one statement of that rule.
 */
export function georefPsetsInUse(present: Partial<Record<GeorefPsetKey, unknown>>): {
  operation: GeorefPsetKey[];
  crs: GeorefPsetKey | undefined;
} {
  const has = (key: GeorefPsetKey) => present[key] !== undefined;
  const operation: GeorefPsetKey[] = has('mapConversion') || has('mapConversionScaled')
    ? (['mapConversionScaled', 'mapConversion'] as const).filter(has)
    : has('rigidOperation') ? ['rigidOperation'] : [];
  // A geographic CRS set is lon/lat: it places only a rigid operation (in plane angles), never a conversion set.
  const crs = has('projectedCRS') ? 'projectedCRS'
    : has('geographicCRS') && operation[0] === 'rigidOperation' ? 'geographicCRS' : undefined;
  return { operation, crs };
}

const PSET_KEY_BY_LOWER_NAME: ReadonlyMap<string, GeorefPsetKey> = new Map(
  (Object.entries(GEOREF_PSET_NAMES) as [GeorefPsetKey, string][]).map(([key, name]) => [name.toLowerCase(), key]),
);

/** The `GEOREF_PSET_NAMES` key a property-set name reads as (any casing), or `undefined` for any other set. */
export function georefPsetKey(name: string | undefined): GeorefPsetKey | undefined {
  return name === undefined ? undefined : PSET_KEY_BY_LOWER_NAME.get(name.toLowerCase());
}

/**
 * The first `IfcPropertySet` of each `GEOREF_PSET_NAMES` name, matched
 * case-insensitively, in one pass. buildingSMART's geo-referencing guide
 * spells the IFC2x3 property sets `ePSet_…` (capital S), but real authoring
 * tools (e.g. the `ifc-georeferencer` post-processor) write `ePset_…`
 * (lowercase) — an exact match silently dropped those models to the legacy
 * IfcSite/EPSG:4326 fallback, so they displayed the wrong CRS.
 */
function findGeorefPsets(
  entities: Map<number, IfcEntity>,
  entitiesByType: Map<string, number[]>,
): Partial<Record<GeorefPsetKey, IfcEntity>> {
  const found: Partial<Record<GeorefPsetKey, IfcEntity>> = {};
  for (const psetId of entitiesByType.get('IfcPropertySet') || []) {
    const pset = entities.get(psetId);
    const key = georefPsetKey(getString(pset?.attributes[2]));
    if (pset && key && !found[key]) found[key] = pset;
  }
  return found;
}

function asString(value: string | number | undefined): string | undefined {
  if (typeof value === 'string') return value.length > 0 ? value : undefined;
  if (typeof value === 'number') return String(value);
  return undefined;
}

/** {@link asString}, with a blank name as no name, as in Rust (#12665). */
function nonBlank(value: string | number | undefined): string | undefined {
  const s = asString(value);
  return s?.trim() ? s : undefined;
}

/**
 * Delegates outright rather than short-circuiting an already-`number` value.
 *
 * It used to read `typeof value === 'number' ? value : getNumber(value)`,
 * which is the same hole `getNumber` itself was just closed for: `Infinity`
 * and `NaN` are `typeof 'number'`, so the short circuit handed them straight
 * back and this helper's contract read "finite, unless the pset already held
 * a number". `getNumber`'s number branch now returns the value when finite and
 * `undefined` otherwise, which is what the short circuit was approximating —
 * so there is nothing left for it to save, and one guard is easier to keep
 * true than two.
 */
function asNumber(value: string | number | undefined): number | undefined {
  return getNumber(value);
}

/**
 * The ePSet placement components: the property-set spelling of the
 * `IfcMapConversion(Scaled)` attributes, read by name instead of by slot.
 */
const EPSET_TRANSFORM_PROPERTIES: readonly string[] = TRANSFORM_NUMERIC_SLOTS.map(([, name]) => name);

interface CrsPset {
  pset: IfcEntity;
  values: Record<string, string | number>;
  geographic: boolean;
}

/**
 * The CRS the property sets declare. A geographic one takes the shape
 * `extractGeographicCRS` gives `IfcGeographicCRS` (lon/lat degrees).
 */
function crsFromPset(crs: CrsPset | null, crsName: string | undefined, fallbackId: number): ProjectedCRS | undefined {
  if (!crsName && !crs) return undefined;
  const values = crs?.values ?? {};
  const common = {
    id: crs?.pset.expressId ?? fallbackId,
    name: crsName ?? '',
    description: asString(values['Description']),
    geodeticDatum: asString(values['GeodeticDatum']),
  };
  if (crs?.geographic) return { ...common, kind: 'geographic', mapUnit: 'DEGREE' };
  // The projected CRS set's own Name opts in, independently of TargetCRS.
  const wellKnownText = asString(values['Name'])?.trim() === 'WKT' ? common.description?.trim() : undefined;
  const mapUnit = asString(values['MapUnit']);
  // An explicit ePSet MapUnit carries its own scale (parity with the native
  // IfcProjectedCRS path). When absent, leave it undefined so consumers fall
  // back to the project length unit per the buildingSMART convention.
  const mapUnitScale = inferMapUnitScaleFromLabel(mapUnit);
  return {
    ...common,
    ...(wellKnownText ? { wellKnownText } : {}),
    verticalDatum: asString(values['VerticalDatum']),
    mapProjection: asString(values['MapProjection']),
    mapZone: asString(values['MapZone']),
    mapUnit,
    mapUnitScale,
    ...(mapUnit === undefined ? {} : { mapUnitResolved: mapUnitScale !== undefined }),
  };
}

/**
 * Property-set georeferencing: `ePSet_MapConversion` and/or
 * `ePSet_MapConversionScaled` (any casing), else `ePSet_RigidOperation`,
 * with the CRS from `ePSet_ProjectedCRS`, else `ePSet_GeographicCRS`
 * (falling back to the operation's `TargetCRS` label). Mirrors
 * `GeoRefExtractor::extract_from_pset` in rust/core/src/georef_pset.rs.
 */
export function extractEPSetMapConversion(
  entities: Map<number, IfcEntity>,
  entitiesByType: Map<string, number[]>,
): GeoreferenceInfo | null {
  const found = findGeorefPsets(entities, entitiesByType);
  // A scaled set may carry all of IfcMapConversionScaled's attributes or only
  // the FactorX/Y/Z beside an ePSet_MapConversion. It is read first, so
  // ePSet_MapConversion wins where both name a property.
  const used = georefPsetsInUse(found);
  const operationPsets = used.operation.flatMap((key) => found[key] ?? []);
  const rigidPset = used.operation[0] === 'rigidOperation' ? found.rigidOperation : undefined;
  const pset = operationPsets.at(-1);
  const crsPset = used.crs && found[used.crs];
  // With no operation set, an ePSet_ProjectedCRS still declares its CRS,
  // placing nothing, as an IfcProjectedCRS without an IfcMapConversion does (#12665).
  const idOwner = pset ?? crsPset;
  if (!idOwner) return null;
  const copies = operationPsets.flatMap((p) => readPsetNominalValues(entities, p).map(([name, nominal]) => ({ p, name, nominal })));
  const values = scalarValues(copies.map(({ name, nominal }) => [name, nominal] as const));

  // Resolve the CRS name from the CRS set's Name, falling back to the
  // operation's TargetCRS (the ifc-georeferencer tool writes both as the
  // same EPSG label). Without this the EPSG code in the file was never
  // surfaced on the property-set path.
  const crs: CrsPset | null = crsPset
    ? { pset: crsPset, values: readPsetSingleValues(entities, crsPset), geographic: used.crs === 'geographicCRS' }
    : null;
  const crsName = nonBlank(crs?.values['Name']) ?? nonBlank(values['TargetCRS']);
  const projectedCRS = crsFromPset(crs, crsName, idOwner.expressId);

  // The twin of the refusal in `georef-map-conversion.ts`: a placement
  // component the double range cannot hold refuses the placement instead of
  // substituting a plausible number for it. Every copy counts, so a set
  // naming a member twice, or a scaled set beside an ePSet_MapConversion, is
  // refused when either copy overflows (the Rust twin's rule).
  let refused: { p: IfcEntity; name: string; value: unknown } | undefined;
  for (const { p, name, nominal } of copies) {
    const value = unwrapNominalValue(nominal);
    if (EPSET_TRANSFORM_PROPERTIES.includes(name) && isUnrepresentableNumericValue(value)) {
      refused = { p, name, value };
      break;
    }
  }
  if (refused) {
    console.warn(
      `[georef-extractor] ${getString(refused.p.attributes[2])} #${refused.p.expressId} ${refused.name} is ` +
      `outside the IEEE-754 double range (${String(refused.value)}); refusing the ` +
      `map conversion rather than placing the model at a substituted origin.`,
    );
  }

  const mapConversion: MapConversion | null = refused || !pset
    ? null
    : rigidPset
      ? readRigidOperation(entities, entitiesByType, rigidPset, crs)
      : {
        id: pset.expressId,
        sourceCRS: 0,
        targetCRS: 0,
        // Some writers store the offsets as strings, so coerce on read.
        eastings: asNumber(values['Eastings']) ?? 0,
        northings: asNumber(values['Northings']) ?? 0,
        orthogonalHeight: asNumber(values['OrthogonalHeight']) ?? 0,
        xAxisAbscissa: asNumber(values['XAxisAbscissa']),
        xAxisOrdinate: asNumber(values['XAxisOrdinate']),
        scale: asNumber(values['Scale']),
        factorX: asNumber(values['FactorX']) || undefined,
        factorY: asNumber(values['FactorY']) || undefined,
        factorZ: asNumber(values['FactorZ']) || undefined,
      };

  // Reject only when there is nothing to georeference by: no CRS name AND no
  // placement off the local origin. Mirrors `has_georef()` in rust/core (a
  // CRS name OR any non-zero offset is sufficient) so a valid zero-origin
  // placement at a real projected CRS is kept rather than dropping to the
  // legacy IfcSite/EPSG:4326 fallback.
  //
  // A refused placement takes this branch too when the file names no CRS —
  // there is genuinely nothing left to report — and the caller then falls
  // through to the legacy IfcSite/EPSG:4326 path. That fallback is no longer
  // silent: the refusal has already said why the ePSet was discarded.
  if (!crsName && (!mapConversion
    || (mapConversion.eastings === 0 && mapConversion.northings === 0 && mapConversion.orthogonalHeight === 0))) {
    return null;
  }

  if (!mapConversion) {
    // A CRS-only file (#12665), or parity with the native path, where a refused conversion leaves
    // `mapConversion` and `transformMatrix` absent while an `IfcProjectedCRS`
    // still claims `hasGeoreference` — the file does declare a CRS, it just
    // carries no usable placement. `source` stays absent for the same reason
    // it does there: it names where the *placement* came from, and there is
    // none.
    return { hasGeoreference: true, projectedCRS };
  }

  return {
    hasGeoreference: true,
    // Every property-set placement reports this source: consumers read its
    // offsets in the project length unit, which holds for all of them.
    // `mapConversion.operation` tells a rigid operation apart.
    source: 'ePSetMapConversion',
    mapConversion,
    projectedCRS,
    transformMatrix: computeTransformMatrix(mapConversion),
  };
}

/**
 * `ePSet_RigidOperation` — FirstCoordinate, SecondCoordinate, Height — read
 * by `readRigidTranslation`, so it is refused exactly where an
 * `IfcRigidOperation` is: mixed or untyped coordinates, plane angles without
 * a geographic CRS, lengths against one, or an angle unit it cannot resolve.
 * The angle unit is `ePSet_GeographicCRS.AngleUnit`, else the project's
 * plane-angle unit (the entity path's rule for an absent AngleUnit).
 */
function readRigidOperation(
  entities: Map<number, IfcEntity>,
  entitiesByType: Map<string, number[]>,
  pset: IfcEntity,
  crs: CrsPset | null,
): MapConversion | null {
  // Only a copy that counts hides an earlier one, as in `scalarValues`.
  const nominal = new Map(readPsetNominalValues(entities, pset).filter(([, value]) => isCountedValue(unwrapNominalValue(value))));
  const geographic = crs?.geographic ?? false;
  // A number there reads as its text, an unknown label: refused, as in the Rust twin.
  const angleUnit = asString(crs?.values['AngleUnit']);
  const angleUnitToDegrees = !geographic
    ? undefined
    : angleUnit === undefined
      ? projectPlaneAngleUnitToDegrees(entitiesByType.get('IfcProject') ?? [], (id) => entities.get(id))
      : planeAngleLabelToDegrees(angleUnit);
  return readRigidTranslation(
    nominal.get('FirstCoordinate'),
    nominal.get('SecondCoordinate'),
    unwrapNominalValue(nominal.get('Height')),
    { geographic, angleUnitToDegrees },
    { id: pset.expressId, sourceCRS: 0, targetCRS: 0 },
    `${getString(pset.attributes[2])} #${pset.expressId}`,
  );
}
