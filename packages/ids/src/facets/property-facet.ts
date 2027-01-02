/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property facet checker
 */

import type {
  IDSPropertyFacet,
  IFCDataAccessor,
  PropertySetInfo,
} from '../types.js';
import type { FacetCheckResult } from './index.js';
import { matchConstraint, formatConstraint, constraintName, formatPropertyPath } from '../constraints/index.js';
import { matchConstraintWithMode } from '../constraints/internal-match.js';
import { dataTypeFailure, dataTypePasses } from './property-datatype.js';
import {
  availablePsetNames,
  availablePropertyNames,
  qualifiedPropertyNames,
  passesCastGate,
  isAbsentPropertyValue,
  propertyValueMatchOptions,
} from './property-facet-helpers.js';

export { propertyFacetPasses } from './property-facet-helpers.js';

// Shared shape for the two "absent value" failures in `checkSingleProperty`.
function emptyValueFailure(pset: PropertySetInfo, prop: PropertySetInfo['properties'][number], expectedValue: string): FacetCheckResult {
  return {
    passed: false,
    actualValue: '(empty)',
    expectedValue,
    failure: { type: 'PROPERTY_EMPTY', field: `${pset.name}.${prop.name}`, actual: '(empty)', expected: expectedValue },
  };
}

/**
 * Check if an entity matches a property facet
 */
export function checkPropertyFacet(
  facet: IDSPropertyFacet,
  expressId: number,
  accessor: IFCDataAccessor
): FacetCheckResult {
  // Get all property sets for the entity
  const propertySets = accessor.getPropertySets(expressId);

  if (propertySets.length === 0) {
    return {
      passed: false,
      expectedValue: `property ${formatConstraint(facet.baseName)} in ${formatConstraint(facet.propertySet)}`,
      failure: {
        type: 'PSET_MISSING',
        field: constraintName(facet.propertySet),
        expected: formatConstraint(facet.propertySet),
      },
    };
  }

  // Find matching property sets
  const matchingPsets = propertySets.filter((pset) =>
    matchConstraint(facet.propertySet, pset.name)
  );

  if (matchingPsets.length === 0) {
    const availablePsets = availablePsetNames(propertySets);
    return {
      passed: false,
      actualValue: availablePsets || '(none)',
      expectedValue: formatConstraint(facet.propertySet),
      failure: {
        type: 'PSET_MISSING',
        // The required set, not the facet key (#8306).
        field: constraintName(facet.propertySet),
        actual: availablePsets,
        expected: formatConstraint(facet.propertySet),
        context: { availablePsets },
      },
    };
  }

  // Per IDS spec, when the property-set baseName matches multiple sets
  // (pattern / enumeration cases), ALL of them must satisfy the
  // requirement. A single-set match collapses to the same iteration
  // with one element, so the semantics are uniform.
  let lastPass: FacetCheckResult | undefined;
  let firstFailure: FacetCheckResult | undefined;

  for (const pset of matchingPsets) {
    const result = checkPropertyInPset(facet, pset, accessor.getSchemaVersion?.());
    if (result.passed) {
      lastPass = result;
      continue;
    }
    if (!firstFailure) {
      firstFailure = result;
    } else if (
      firstFailure.failure?.type === 'PROPERTY_MISSING' &&
      result.failure?.type !== 'PROPERTY_MISSING'
    ) {
      // Prefer the more specific failure for reporting.
      firstFailure = result;
    }
  }

  if (firstFailure) {
    if (firstFailure.failure?.type !== 'PROPERTY_MISSING') {
      return firstFailure;
    }
    // Only PROPERTY_MISSING failures with no passing pset → fall
    // through to the generic missing-property error below so the
    // available-property list reflects every pset we checked.
    if (!lastPass) {
      // proceed to PROPERTY_MISSING fallthrough below
    } else {
      // Some psets passed and some are missing the property —
      // iteration must report the missing-pset failure.
      return firstFailure;
    }
  } else if (lastPass) {
    return lastPass;
  }

  // Property not found in any matching pset
  const psetNames = matchingPsets.map((p) => p.name).join(', ');
  const availableProps = matchingPsets
    .map((pset) => qualifiedPropertyNames(pset))
    .join(', ');

  return {
    passed: false,
    actualValue: availableProps || '(none)',
    expectedValue: formatPropertyPath(facet.propertySet, facet.baseName),
    failure: {
      type: 'PROPERTY_MISSING',
      field: constraintName(facet.baseName),
      expected: formatConstraint(facet.baseName),
      context: {
        propertySet: psetNames,
        availableProperties: availableProps,
      },
    },
  };
}

/**
 * Check a property within a specific property set.
 * Tries ALL matching properties and returns on first pass.
 * If none pass, returns the most specific failure.
 */
function checkPropertyInPset(
  facet: IDSPropertyFacet,
  pset: PropertySetInfo,
  schemaVersion: string | undefined
): FacetCheckResult {
  // Find matching properties
  const matchingProps = pset.properties.filter((prop) =>
    matchConstraint(facet.baseName, prop.name)
  );

  if (matchingProps.length === 0) {
    return {
      passed: false,
      failure: {
        type: 'PROPERTY_MISSING',
        field: constraintName(facet.baseName),
        expected: formatConstraint(facet.baseName),
        context: {
          propertySet: pset.name,
          availableProperties: availablePropertyNames(pset),
        },
      },
    };
  }

  // Per IDS spec: when the baseName constraint matches multiple
  // properties (pattern / enumeration cases), ALL of them must satisfy
  // the value constraint — not just one. Iterate every matching
  // property and only report `pass` if every check passes.
  let lastPass: FacetCheckResult | undefined;
  let firstFailure: FacetCheckResult | undefined;

  for (const prop of matchingProps) {
    const result = checkSingleProperty(facet, pset, prop, schemaVersion);
    if (result.passed) {
      lastPass = result;
      continue;
    }
    if (!firstFailure) {
      firstFailure = result;
    } else if (
      firstFailure.failure?.type === 'PROPERTY_MISSING' &&
      result.failure?.type !== 'PROPERTY_MISSING'
    ) {
      // Prefer the more specific failure when reporting back.
      firstFailure = result;
    }
  }

  if (firstFailure) return firstFailure;
  return lastPass!;
}

/**
 * Check a single property against the facet's dataType and value constraints.
 */
function checkSingleProperty(
  facet: IDSPropertyFacet,
  pset: PropertySetInfo,
  prop: PropertySetInfo['properties'][number],
  schemaVersion: string | undefined
): FacetCheckResult {
  // `PROPERTY_EMPTY` still fails REQUIRED, but `checkRequirement` reads
  // it as "missing" under `optional` (#6117).
  if (isAbsentPropertyValue(prop.value, prop.dataType)) {
    const expected = facet.value ? formatConstraint(facet.value) : `property "${pset.name}.${prop.name}" must have a value`;
    return emptyValueFailure(pset, prop, expected);
  }
  // Check data type if specified; an unknown type fails (#5224).
  if (facet.dataType && !dataTypePasses(facet.dataType, prop)) {
    return dataTypeFailure(facet.dataType, pset.name, prop);
  }

  // Check value if specified
  if (facet.value) {
    const propValue = prop.value;

    // Same `PROPERTY_EMPTY` reasoning as above.
    if (isAbsentPropertyValue(propValue, prop.dataType)) {
      return emptyValueFailure(pset, prop, formatConstraint(facet.value));
    }

    // Strict XSD-cast gate, mirroring the attribute facet. Shared with
    // `singlePropertyPasses` rather than repeated: the two must return the
    // same verdict, and a second copy is what lets them drift.
    if (
      facet.value.type === 'simpleValue' &&
      !passesCastGate(facet.value, prop.dataType, schemaVersion)
    ) {
      return {
        passed: false,
        actualValue: String(propValue),
        expectedValue: formatConstraint(facet.value),
        failure: {
          type: 'PROPERTY_VALUE_MISMATCH',
          field: `${pset.name}.${prop.name}`,
          actual: String(propValue),
          expected: formatConstraint(facet.value),
        },
      };
    }

    // Multi-valued IFC properties (IfcPropertyEnumeratedValue,
    // IfcPropertyListValue) pass if ANY individual value satisfies the
    // constraint, per upstream ifctester semantics.
    const matchOptions = propertyValueMatchOptions(facet, prop, schemaVersion);
    const candidateValues = prop.values && prop.values.length > 0 ? prop.values : [propValue];
    const anyMatch = candidateValues.some((v) => matchConstraintWithMode(facet.value!, v, matchOptions));

    if (!anyMatch) {
      const failureType =
        facet.value.type === 'bounds'
          ? 'PROPERTY_OUT_OF_BOUNDS'
          : 'PROPERTY_VALUE_MISMATCH';

      const actualDisplay =
        prop.values && prop.values.length > 0
          ? prop.values.join(', ')
          : String(propValue);

      return {
        passed: false,
        actualValue: actualDisplay,
        expectedValue: formatConstraint(facet.value),
        failure: {
          type: failureType,
          field: `${pset.name}.${prop.name}`,
          actual: actualDisplay,
          expected: formatConstraint(facet.value),
        },
      };
    }
  }

  // Property passed all checks
  return {
    passed: true,
    actualValue: `${pset.name}.${prop.name} = ${prop.value}`,
    expectedValue: facet.value
      ? formatConstraint(facet.value)
      : 'property exists',
  };
}
