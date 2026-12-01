/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The IFC2x3 property-set georeferencing path.
 *
 * IFC2x3 has no `IfcMapConversion`, so buildingSMART's geo-referencing guide
 * puts the same six numbers in a property set named `ePSet_MapConversion`,
 * paired with an `ePSet_ProjectedCRS` for the CRS metadata. This file reads
 * that pair; `georef-map-conversion.ts` reads the IFC4 entity. The two are
 * twins and must stay in step — most of all in what they REFUSE, which is why
 * the property list below is written against that file's slot list.
 *
 * Split out of `georef-extractor.ts` for the same reason the entity reader
 * was: that file is at its module-size budget, and this is the half of it a
 * schema revision keeps touching.
 */

import type { IfcEntity } from './entity-extractor.js';
import type { GeoreferenceInfo, MapConversion, ProjectedCRS } from './georef-extractor.js';
import { computeTransformMatrix } from './georef-transform.js';
import { extractRigidOperation, projectPlaneAngleUnitToDegrees } from './georef-coordinate-operation.js';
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
 * Read an `IfcPropertySet`'s `IfcPropertySingleValue` children into a
 * name → `NominalValue` map, the value exactly as the extractor delivered it
 * (a `[TYPENAME, value]` tuple or a raw scalar).
 */
function readPsetNominalValues(
  entities: Map<number, IfcEntity>,
  pset: IfcEntity,
): Map<string, IfcEntity['attributes'][number]> {
  const values = new Map<string, IfcEntity['attributes'][number]>();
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
      if (propName) values.set(propName, prop.attributes[2]);
    }
  }
  return values;
}

/**
 * The unwrapped scalar of each nominal value, keeping it as-is (string or
 * number) so both numeric (Eastings) and string (TargetCRS, EPSG Name)
 * properties survive.
 */
function readPsetSingleValues(
  entities: Map<number, IfcEntity>,
  pset: IfcEntity,
): Record<string, string | number> {
  const values: Record<string, string | number> = {};
  for (const [name, nominal] of readPsetNominalValues(entities, pset)) {
    const raw = unwrapNominalValue(nominal);
    // Keep a string verbatim. Coordinate fields are coerced on read via
    // `asNumber` (some writers store Eastings/Scale as strings), while CRS
    // metadata that merely looks numeric — `Name: "7415"`, `MapZone: "31N"`
    // — must stay a string so `asString` doesn't discard it.
    if (typeof raw === 'number' || typeof raw === 'string') values[name] = raw;
  }
  return values;
}

/**
 * Find the first `IfcPropertySet` whose Name matches `targetName`
 * case-insensitively. buildingSMART's geo-referencing guide spells the
 * IFC2x3 property sets `ePSet_…` (capital S), but real authoring tools (e.g.
 * the `ifc-georeferencer` post-processor) write `ePset_…` (lowercase) — an
 * exact match silently dropped those models to the legacy IfcSite/EPSG:4326
 * fallback, so they displayed the wrong CRS.
 */
function findPsetByName(
  entities: Map<number, IfcEntity>,
  entitiesByType: Map<string, number[]>,
  targetName: string,
): IfcEntity | null {
  const target = targetName.toLowerCase();
  const psetIds = entitiesByType.get('IfcPropertySet') || [];
  for (const psetId of psetIds) {
    const pset = entities.get(psetId);
    if (!pset) continue;
    const name = getString(pset.attributes[2]);
    if (name && name.toLowerCase() === target) return pset;
  }
  return null;
}

function asString(value: string | number | undefined): string | undefined {
  if (typeof value === 'string') return value.length > 0 ? value : undefined;
  if (typeof value === 'number') return String(value);
  return undefined;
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
 * The ePSet placement components, mirroring `TRANSFORM_NUMERIC_SLOTS` in
 * `georef-map-conversion.ts` — the property-set spelling of the same
 * `IfcMapConversion(Scaled)` attributes, read by name instead of by slot.
 */
const EPSET_TRANSFORM_PROPERTIES: readonly string[] = [
  'Eastings',
  'Northings',
  'OrthogonalHeight',
  'XAxisAbscissa',
  'XAxisOrdinate',
  'Scale',
  'FactorX',
  'FactorY',
  'FactorZ',
];

/** Degrees per unit of an `ePSet_GeographicCRS.AngleUnit` label, folded to its letters. */
const PLANE_ANGLE_LABEL_DEGREES: ReadonlyMap<string, number> = new Map([
  ['DEGREE', 1],
  ['DEGREES', 1],
  ['RADIAN', 180 / Math.PI],
  ['RADIANS', 180 / Math.PI],
  ['GRAD', 0.9],
  ['GRADS', 0.9],
  ['GON', 0.9],
]);

interface CrsPset {
  pset: IfcEntity;
  values: Record<string, string | number>;
  geographic: boolean;
}

/** `ePSet_ProjectedCRS`, else `ePSet_GeographicCRS` (the entity path's CRS preference). */
function findCrsPset(
  entities: Map<number, IfcEntity>,
  entitiesByType: Map<string, number[]>,
): CrsPset | null {
  for (const [name, geographic] of [
    [GEOREF_PSET_NAMES.projectedCRS, false],
    [GEOREF_PSET_NAMES.geographicCRS, true],
  ] as const) {
    const pset = findPsetByName(entities, entitiesByType, name);
    if (pset) return { pset, values: readPsetSingleValues(entities, pset), geographic };
  }
  return null;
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
  const mapUnit = asString(values['MapUnit']);
  return {
    ...common,
    verticalDatum: asString(values['VerticalDatum']),
    mapProjection: asString(values['MapProjection']),
    mapZone: asString(values['MapZone']),
    mapUnit,
    // An explicit ePSet MapUnit carries its own scale (parity with the native
    // IfcProjectedCRS path). When absent, leave it undefined so consumers fall
    // back to the project length unit per the buildingSMART convention.
    mapUnitScale: inferMapUnitScaleFromLabel(mapUnit),
    ...(mapUnit === undefined ? {} : { mapUnitResolved: inferMapUnitScaleFromLabel(mapUnit) !== undefined }),
  };
}

/**
 * Property-set georeferencing: `ePSet_MapConversion` and/or
 * `ePSet_MapConversionScaled` (any casing), else `ePSet_RigidOperation`,
 * with the CRS from `ePSet_ProjectedCRS` or `ePSet_GeographicCRS` (falling
 * back to the operation's `TargetCRS` label). Mirrors
 * `GeoRefExtractor::extract_from_pset` in rust/core/src/georef_pset.rs.
 */
export function extractEPSetMapConversion(
  entities: Map<number, IfcEntity>,
  entitiesByType: Map<string, number[]>,
): GeoreferenceInfo | null {
  const conversionPset = findPsetByName(entities, entitiesByType, GEOREF_PSET_NAMES.mapConversion);
  const scaledPset = findPsetByName(entities, entitiesByType, GEOREF_PSET_NAMES.mapConversionScaled);
  const rigidPset = conversionPset || scaledPset
    ? null
    : findPsetByName(entities, entitiesByType, GEOREF_PSET_NAMES.rigidOperation);
  const primaryPset = conversionPset ?? rigidPset;
  const pset = primaryPset ?? scaledPset;
  if (!pset) return null;

  // A scaled set may carry all of IfcMapConversionScaled's attributes or only
  // the FactorX/Y/Z beside an ePSet_MapConversion; where both name a
  // property, ePSet_MapConversion wins, so a file that read before reads the same.
  const values = {
    ...(scaledPset ? readPsetSingleValues(entities, scaledPset) : {}),
    ...(primaryPset ? readPsetSingleValues(entities, primaryPset) : {}),
  };
  const psetName = getString(pset.attributes[2]);

  // Resolve the CRS name from the CRS set's Name, falling back to the
  // operation's TargetCRS (the ifc-georeferencer tool writes both as the
  // same EPSG label). Without this the EPSG code in the file was never
  // surfaced on the property-set path.
  const crs = findCrsPset(entities, entitiesByType);
  const crsName = asString(crs?.values['Name']) ?? asString(values['TargetCRS']);
  const projectedCRS = crsFromPset(crs, crsName, pset.expressId);

  // The IFC2x3 twin of the refusal in `georef-map-conversion.ts`, and it has
  // to be here rather than there because this path never builds an
  // `IfcMapConversion` entity to hand over. The two are the same fix: a
  // placement component the double range cannot hold refuses the placement
  // instead of substituting a plausible number for it.
  //
  // Without this the `?? 0` below put a `0` easting into a `MapConversion`
  // that still claimed `hasGeoreference: true`, with no diagnostic — the
  // model silently placed at the projection origin.
  const refusedProperty = EPSET_TRANSFORM_PROPERTIES.find((name) =>
    isUnrepresentableNumericValue(values[name]),
  );
  if (refusedProperty !== undefined) {
    console.warn(
      `[georef-extractor] ${psetName} #${pset.expressId} ${refusedProperty} is ` +
      `outside the IEEE-754 double range (${String(values[refusedProperty])}); refusing the ` +
      `map conversion rather than placing the model at a substituted origin.`,
    );
  }

  const mapConversion: MapConversion | null = refusedProperty !== undefined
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
    // Parity with the native path, where a refused conversion leaves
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
 * by `extractRigidOperation`, so it is refused exactly where an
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
  const nominal = readPsetNominalValues(entities, pset);
  const geographic = crs?.geographic ?? false;
  let angleUnitToDegrees: number | undefined;
  if (geographic) {
    const label = asString(crs?.values['AngleUnit']);
    angleUnitToDegrees = label === undefined
      ? projectPlaneAngleUnitToDegrees(entitiesByType.get('IfcProject') ?? [], (id) => entities.get(id))
      : PLANE_ANGLE_LABEL_DEGREES.get(label.toUpperCase().replace(/[^A-Z]/g, ''));
  }
  const height = unwrapNominalValue(nominal.get('Height'));
  return extractRigidOperation(
    {
      expressId: pset.expressId,
      type: 'IfcPropertySet',
      attributes: [null, null, nominal.get('FirstCoordinate') ?? null, nominal.get('SecondCoordinate') ?? null,
        typeof height === 'number' || typeof height === 'string' ? height : null],
    },
    { geographic, angleUnitToDegrees },
    `${getString(pset.attributes[2])} #${pset.expressId}`,
  );
}
