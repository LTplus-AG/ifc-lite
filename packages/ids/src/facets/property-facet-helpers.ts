/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Caching, value/datatype normalisation, and diagnostics-free applicability helpers
 * shared by `checkPropertyFacet` and `propertyFacetPasses` (`facets/property-facet.ts`).
 */

import type {
  IDSPropertyFacet,
  IFCDataAccessor,
  PropertySetInfo,
} from '../types.js';
import { matchConstraint } from '../constraints/index.js';
import { matchConstraintWithMode, type InternalMatchOptions } from '../constraints/internal-match.js';
import type { NumericCompareMode } from '../constraints/comparators.js';
import {
  ifcMeasureToXsdTypes,
  isNumericXsdBase,
  literalCastsUnderAnyType,
  numericModeFromXsdBase,
  numericModeFromXsdTypes,
} from '../constraints/xsd-cast.js';
import { expressPrimitiveBase, isExpressStringOnlyMeasure } from '../constraints/express-base.js';
import { dataTypePasses } from './property-datatype.js';

/**
 * Failure-detail string caches. During applicability filtering every
 * non-matching entity takes a failure path, and these name lists were
 * re-joined per specification — millions of identical joins per run.
 * The validator's cached accessor returns stable array instances per
 * entity, so a WeakMap keyed on them holds exactly one string each.
 */
const PSET_NAMES_CACHE = new WeakMap<PropertySetInfo[], string>();
const PROP_NAMES_CACHE = new WeakMap<PropertySetInfo, string>();
const QUALIFIED_PROP_NAMES_CACHE = new WeakMap<PropertySetInfo, string>();

export function availablePsetNames(propertySets: PropertySetInfo[]): string {
  let names = PSET_NAMES_CACHE.get(propertySets);
  if (names === undefined) {
    names = propertySets.map((p) => p.name).join(', ');
    PSET_NAMES_CACHE.set(propertySets, names);
  }
  return names;
}

export function availablePropertyNames(pset: PropertySetInfo): string {
  let names = PROP_NAMES_CACHE.get(pset);
  if (names === undefined) {
    names = pset.properties.map((p) => p.name).join(', ');
    PROP_NAMES_CACHE.set(pset, names);
  }
  return names;
}

export function qualifiedPropertyNames(pset: PropertySetInfo): string {
  let names = QUALIFIED_PROP_NAMES_CACHE.get(pset);
  if (names === undefined) {
    names = pset.properties.map((p) => `${pset.name}.${p.name}`).join(', ');
    QUALIFIED_PROP_NAMES_CACHE.set(pset, names);
  }
  return names;
}

/**
 * Per-literal XSD-cast gate cache. `literalCastsUnderAnyType` parses the
 * IDS literal against the XSD types of the stored measure on every
 * check; the outcome depends only on (literal, measure name).
 */
const CAST_GATE_CACHE = new WeakMap<object, Map<string, boolean>>();

export function passesCastGate(
  value: { value: string },
  dataType: string | undefined,
  schemaVersion: string | undefined
): boolean {
  let byType = CAST_GATE_CACHE.get(value);
  if (!byType) {
    byType = new Map();
    CAST_GATE_CACHE.set(value, byType);
  }
  // `IFCTIMESTAMP` casts differently under IFC2X3, so the version is in the key.
  const key = `${dataType ?? ''}|${schemaVersion ?? ''}`;
  let passes = byType.get(key);
  if (passes === undefined) {
    const xsdTypes = ifcMeasureToXsdTypes(dataType, schemaVersion);
    passes = xsdTypes.length === 0 || literalCastsUnderAnyType(value.value, xsdTypes);
    byType.set(key, passes);
  }
  return passes;
}

// #6117: an unknown IfcLogical is absent, but IFCLABEL('UNKNOWN') is a
// present string. `optional`/`prohibited` interpret absence in checkRequirement.
export function isAbsentPropertyValue(
  value: string | number | boolean | null | undefined,
  dataType: string | undefined
): boolean {
  return value === null || value === undefined || value === '' ||
    (value === 'UNKNOWN' && dataType?.toUpperCase() === 'IFCLOGICAL');
}

// An explicit numeric restriction base (xs:integer, xs:decimal, xs:double,
// xs:float) takes precedence so e.g. IFCLABEL('001') matches xs:integer "1"
// (matching attribute-facet.ts and material-facet.ts). Otherwise the property's
// dataType decides `stringOnly` when known, else the requirement's `dataType`
// facet, else — conservatively — exact string.
// `isExpressStringOnlyMeasure` classifies by EXPRESS base, not the XSD
// backing type: IfcDate/IfcDateTime/IfcDuration are EXPRESS STRING under
// an xs:date/xs:dateTime/xs:duration backing type (#6153 review).
export function isStringOnlyValue(
  facet: IDSPropertyFacet,
  prop: PropertySetInfo['properties'][number],
  schemaVersion: string | undefined
): boolean {
  if (facet.value && 'base' in facet.value && isNumericXsdBase(facet.value.base)) return false;
  if (prop.dataType !== undefined) return isExpressStringOnlyMeasure(prop.dataType, schemaVersion);
  if (facet.dataType?.type === 'simpleValue') return isExpressStringOnlyMeasure(facet.dataType.value, schemaVersion);
  return true;
}

function propertyNumericMode(
  facet: IDSPropertyFacet,
  prop: PropertySetInfo['properties'][number],
  schemaVersion: string | undefined
): NumericCompareMode | undefined {
  if (facet.value && 'base' in facet.value) {
    const fromBase = numericModeFromXsdBase(facet.value.base);
    if (fromBase !== undefined) return fromBase;
  }
  const measure =
    prop.dataType ??
    (facet.dataType?.type === 'simpleValue' ? facet.dataType.value : undefined);
  if (measure === undefined) return undefined;
  const fromXsd = numericModeFromXsdTypes(ifcMeasureToXsdTypes(measure, schemaVersion));
  if (fromXsd !== undefined) return fromXsd;
  const base = expressPrimitiveBase(measure, schemaVersion);
  if (base === 'INTEGER') return 'integer';
  if (base === 'REAL' || base === 'NUMBER') return 'float';
  return undefined;
}

/** Shared match options for `singlePropertyPasses` and `checkSingleProperty`. */
export function propertyValueMatchOptions(
  facet: IDSPropertyFacet,
  prop: PropertySetInfo['properties'][number],
  schemaVersion: string | undefined
): InternalMatchOptions {
  return {
    stringOnly: isStringOnlyValue(facet, prop, schemaVersion),
    numericMode: propertyNumericMode(facet, prop, schemaVersion),
  };
}

/**
 * Diagnostics-free verdict for a single property — the exact `passed`
 * boolean `checkSingleProperty` would compute.
 */
function singlePropertyPasses(
  facet: IDSPropertyFacet,
  prop: PropertySetInfo['properties'][number],
  schemaVersion: string | undefined
): boolean {
  // "No value" fails any check, including existence-only ones (#6117).
  if (isAbsentPropertyValue(prop.value, prop.dataType)) return false;

  if (facet.dataType && !dataTypePasses(facet.dataType, prop)) return false;

  if (facet.value) {
    if (facet.value.type === 'simpleValue') {
      if (!passesCastGate(facet.value, prop.dataType, schemaVersion)) return false;
    }
    const candidateValues = prop.values && prop.values.length > 0 ? prop.values : [prop.value];
    const matchOptions = propertyValueMatchOptions(facet, prop, schemaVersion);
    return candidateValues.some((v) => matchConstraintWithMode(facet.value!, v, matchOptions));
  }

  return true;
}

/**
 * Diagnostics-free verdict for a property facet — the exact `passed`
 * boolean `checkPropertyFacet` would compute, with zero failure-object
 * or display-string allocation. Used by applicability filtering, which
 * evaluates this for every candidate entity per specification and
 * consumes ONLY the boolean.
 *
 * Pass/fail semantics mirrored from `checkPropertyFacet`: at least one
 * pset must match the propertySet constraint, and EVERY matching pset
 * must contain at least one baseName-matching property with ALL
 * matching properties satisfying the value/dataType constraints. Any
 * semantic change there MUST be mirrored here; the differential test in
 * validation-scale.test.ts pins the equivalence.
 */
export function propertyFacetPasses(
  facet: IDSPropertyFacet,
  expressId: number,
  accessor: IFCDataAccessor
): boolean {
  const propertySets = accessor.getPropertySets(expressId);
  if (propertySets.length === 0) return false;

  const schemaVersion = accessor.getSchemaVersion?.();
  let anyMatchingPset = false;

  for (const pset of propertySets) {
    if (!matchConstraint(facet.propertySet, pset.name)) continue;
    anyMatchingPset = true;

    let anyMatchingProp = false;
    for (const prop of pset.properties) {
      if (!matchConstraint(facet.baseName, prop.name)) continue;
      anyMatchingProp = true;
      if (!singlePropertyPasses(facet, prop, schemaVersion)) return false;
    }
    if (!anyMatchingProp) return false;
  }

  return anyMatchingPset;
}
