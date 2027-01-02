/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Attribute facet checker
 */

import type { IDSAttributeFacet, IDSConstraint, IFCDataAccessor } from '../types.js';
import type { FacetCheckResult } from './index.js';
import { matchConstraint, formatConstraint, constraintName, type MatchOptions } from '../constraints/index.js';
import { matchConstraintWithMode, type InternalMatchOptions } from '../constraints/internal-match.js';
import {
  isBooleanXsdBase,
  isNumericXsdBase,
  literalCastsUnderAnyType,
  numericModeFromXsdBase,
  numericModeFromXsdTypes,
} from '../constraints/xsd-cast.js';

/** Attribute name matching is case-insensitive (IFC schema-defined names) */
const ATTR_NAME_OPTS: MatchOptions = { caseInsensitive: true };

/** Standard IFC attributes that can be checked */
const STANDARD_ATTRIBUTES = [
  'Name',
  'Description',
  'ObjectType',
  'Tag',
  'GlobalId',
  'LongName',
] as const;

/**
 * Check if an entity matches an attribute facet
 */
export function checkAttributeFacet(
  facet: IDSAttributeFacet,
  expressId: number,
  accessor: IFCDataAccessor
): FacetCheckResult {
  const attrNameConstraint = facet.name;

  // Resolve which attribute name(s) to check
  let attrNamesToCheck: string[];

  if (attrNameConstraint.type === 'simpleValue') {
    attrNamesToCheck = [attrNameConstraint.value];
  } else {
    // For patterns/enumerations, prefer the entity's own schema-defined
    // attribute list (so e.g. `IfcMaterialLayerSet.LayerSetName` shows
    // up for a `.*Name.*` pattern). Fall back to the small standard
    // list when the accessor doesn't surface one.
    const allNames = accessor.getAttributeNames?.(expressId);
    const candidates = allNames && allNames.length > 0 ? allNames : STANDARD_ATTRIBUTES;
    attrNamesToCheck = candidates.filter((a) =>
      matchConstraint(attrNameConstraint, a, ATTR_NAME_OPTS)
    );

    if (attrNamesToCheck.length === 0) {
      return {
        passed: false,
        expectedValue: facet.value
          ? formatConstraint(facet.value)
          : `attribute matching ${formatConstraint(attrNameConstraint)} to exist`,
        failure: {
          type: 'ATTRIBUTE_MISSING',
          field: constraintName(attrNameConstraint),
          expected: formatConstraint(attrNameConstraint),
        },
      };
    }
  }

  // Check each matching attribute; return on first pass, track most specific failure
  let bestFailure: FacetCheckResult | undefined;

  for (const attrName of attrNamesToCheck) {
    const result = checkSingleAttribute(facet, attrName, expressId, accessor);
    if (result.passed) {
      return result;
    }

    // Prefer value/pattern mismatch over attribute-missing (more specific)
    if (
      !bestFailure ||
      (result.failure?.type !== 'ATTRIBUTE_MISSING' && bestFailure.failure?.type === 'ATTRIBUTE_MISSING')
    ) {
      bestFailure = result;
    }
  }

  // Return the most specific failure we found
  return bestFailure!;
}

/**
 * Check a single attribute by name against the facet's value constraint
 */
function checkSingleAttribute(
  facet: IDSAttributeFacet,
  attrName: string,
  expressId: number,
  accessor: IFCDataAccessor
): FacetCheckResult {
  const attrValue = getAttributeValue(attrName, expressId, accessor);

  // Distinguish "slot truly absent" (undefined/null — IFC `$`) from
  // "slot explicitly empty" (`''`). Per IDS spec the latter is a
  // value mismatch, not a missing attribute, so optional facets won't
  // give it a free pass.
  if (attrValue === undefined || attrValue === null) {
    return {
      passed: false,
      actualValue: undefined,
      expectedValue: facet.value
        ? formatConstraint(facet.value)
        : `attribute "${attrName}" to exist`,
      failure: {
        type: 'ATTRIBUTE_MISSING',
        field: attrName,
        expected: facet.value ? formatConstraint(facet.value) : 'any value',
      },
    };
  }
  if (attrValue === '') {
    return {
      passed: false,
      actualValue: '(empty)',
      expectedValue: facet.value
        ? formatConstraint(facet.value)
        : `attribute "${attrName}" must have a non-empty value`,
      failure: {
        type: 'ATTRIBUTE_VALUE_MISMATCH',
        field: attrName,
        actual: '(empty)',
        expected: facet.value ? formatConstraint(facet.value) : 'a non-empty value',
      },
    };
  }

  // If no value constraint, just check existence
  if (!facet.value) {
    return {
      passed: true,
      actualValue: String(attrValue),
      expectedValue: `attribute "${attrName}" to exist`,
    };
  }

  // Strict XSD-cast check: the IDS literal MUST cast successfully under
  // at least one of the attribute's schema-declared XSD types. This
  // rejects `42.0` against an `xs:integer`-only slot like
  // `IfcStairFlight.NumberOfRisers`, even though the numbers compare
  // equal. The accessor returns `undefined` when type info is missing,
  // in which case we skip the gate and fall back to permissive
  // comparison (back-compat for accessors that don't surface schema).
  const xsdTypes = accessor.getAttributeXsdTypes?.(expressId, attrName);
  if (facet.value.type === 'simpleValue') {
    if (xsdTypes && !literalCastsUnderAnyType(facet.value.value, xsdTypes)) {
      return {
        passed: false,
        actualValue: String(attrValue),
        expectedValue: formatConstraint(facet.value),
        failure: {
          type: 'ATTRIBUTE_VALUE_MISMATCH',
          field: attrName,
          actual: String(attrValue),
          expected: formatConstraint(facet.value),
        },
      };
    }
  }

  // A reference can satisfy an existence check, but its STEP id is just
  // an address in the file and cannot satisfy an IDS value restriction.
  const matchOptions = attributeMatchOptions(facet.value, attrValue, xsdTypes);
  const isReference = accessor.isEntityReferenceAttribute?.(expressId, attrName);
  if (isReference || !matchConstraintWithMode(facet.value, attrValue, matchOptions)) {
    const actual = isReference && typeof attrValue === 'number' ? `#${attrValue}` : String(attrValue);
    return {
      passed: false,
      actualValue: actual,
      expectedValue: formatConstraint(facet.value),
      failure: {
        type:
          facet.value.type === 'pattern'
            ? 'ATTRIBUTE_PATTERN_MISMATCH'
            : 'ATTRIBUTE_VALUE_MISMATCH',
        field: attrName,
        actual,
        expected: formatConstraint(facet.value),
      },
    };
  }

  return {
    passed: true,
    actualValue: String(attrValue),
    expectedValue: formatConstraint(facet.value),
  };
}

function attributeMatchOptions(
  valueConstraint: IDSConstraint,
  attrValue: string | number | boolean,
  xsdTypes: readonly string[] | undefined
): InternalMatchOptions {
  const numericMode =
    ('base' in valueConstraint ? numericModeFromXsdBase(valueConstraint.base) : undefined) ??
    numericModeFromXsdTypes(xsdTypes);
  return {
    stringOnly: isAttributeStringOnly(valueConstraint, attrValue, xsdTypes),
    numericMode,
  };
}

/**
 * String-flavoured attributes (IfcLabel, IfcText, IfcIdentifier, …) compare as
 * exact text unless an explicit numeric/boolean restriction base is specified
 * (e.g. `xs:integer` / `xs:decimal`), preventing `"001"` from matching `"1"`.
 */
function isAttributeStringOnly(
  valueConstraint: IDSConstraint,
  attrValue: string | number | boolean,
  xsdTypes: readonly string[] | undefined
): boolean {
  if (
    'base' in valueConstraint &&
    (isNumericXsdBase(valueConstraint.base) || isBooleanXsdBase(valueConstraint.base))
  ) {
    return false;
  }
  if (xsdTypes && xsdTypes.length > 0) {
    return !xsdTypes.some((t) => isNumericXsdBase(t) || isBooleanXsdBase(t));
  }
  return typeof attrValue === 'string';
}

/**
 * Get an attribute value from an entity
 */
function getAttributeValue(
  attrName: string,
  expressId: number,
  accessor: IFCDataAccessor
): string | number | boolean | undefined {
  const normalizedName = attrName.toLowerCase();

  switch (normalizedName) {
    case 'name':
      return accessor.getEntityName(expressId);
    case 'description':
      return accessor.getDescription(expressId);
    case 'globalid':
      return accessor.getGlobalId(expressId);
    // Deliberately NOT `case 'objecttype'`: `accessor.getObjectType` is the
    // PredefinedType USERDEFINED-fallback helper (its own doc: "entity
    // object type (predefined type)"), not the literal IFC `ObjectType`
    // attribute. For an entity whose raw PredefinedType is a concrete,
    // non-USERDEFINED, non-NOTDEFINED enum token (e.g. `STANDARD`), that
    // helper returns the enum token — never the entity's actual ObjectType
    // text — so an `<attribute><name>ObjectType</name></attribute>`
    // requirement was silently checked against the wrong IFC attribute.
    // Route it through the generic accessor instead, same as any other
    // named attribute.
    default:
      // Try generic attribute access
      return accessor.getAttribute(expressId, attrName);
  }
}

