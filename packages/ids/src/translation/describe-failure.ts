/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Human-readable failure descriptions for IDS validation reports.
 */

import type { IDSRequirementResult, PartOfRelation } from '../types.js';
import { interpolate } from './describe-constraint.js';
import type { en } from './locales/index.js';
import { failedName } from '../validation/format-failure-reason.js';

type Translations = typeof en;

/** Describe a failure in human-readable form */
export function describeFailure(
  result: IDSRequirementResult,
  translations: Translations,
  getRelationDescription: (relation: PartOfRelation) => string
): string {
  const t = translations.failures;

  if (!result.failure) {
    if (result.actualValue && result.expectedValue) {
      return `${result.actualValue} ≠ ${result.expectedValue}`;
    }
    return t.unknown.replace('{reason}', 'no details');
  }

  const { type, field, actual, expected, context } = result.failure;

  switch (type) {
    // Entity failures
    case 'ENTITY_TYPE_MISMATCH':
      return interpolate(t.entityTypeMismatch, {
        actual: actual || '?',
        expected: expected || '?',
      });

    case 'PREDEFINED_TYPE_MISMATCH':
      return interpolate(t.predefinedTypeMismatch, {
        actual: actual || '?',
        expected: expected || '?',
      });

    case 'PREDEFINED_TYPE_MISSING':
      return interpolate(t.predefinedTypeMissing, {
        expected: expected || '?',
      });

    // Attribute failures
    case 'ATTRIBUTE_MISSING':
      return interpolate(t.attributeMissing, { name: failedName(result.failure) });

    case 'ATTRIBUTE_VALUE_MISMATCH':
      return interpolate(t.attributeValueMismatch, {
        name: field || '?',
        actual: actual || '?',
        expected: expected || '?',
      });

    case 'ATTRIBUTE_PATTERN_MISMATCH':
      return interpolate(t.attributePatternMismatch, {
        name: field || '?',
        actual: actual || '?',
        expected: expected || '?',
      });

    // Property failures
    case 'PSET_MISSING':
      if (context?.availablePsets) {
        return interpolate(t.psetMissingAvailable, {
          pset: failedName(result.failure),
          available: context.availablePsets,
        });
      }
      return interpolate(t.psetMissing, { pset: failedName(result.failure) });

    case 'PROPERTY_MISSING':
      if (context?.availableProperties) {
        return interpolate(t.propertyMissingAvailable, {
          property: failedName(result.failure),
          pset: context.propertySet || '?',
          available: context.availableProperties,
        });
      }
      return interpolate(t.propertyMissing, {
        property: failedName(result.failure),
        pset: context?.propertySet || '?',
      });

    case 'PROPERTY_EMPTY':
      return interpolate(t.propertyEmpty, {
        pset: extractPsetFromField(field),
        property: extractPropertyFromField(field),
      });
    case 'PROPERTY_VALUE_MISMATCH':
      return interpolate(t.propertyValueMismatch, {
        pset: extractPsetFromField(field),
        property: extractPropertyFromField(field),
        actual: actual || '?',
        expected: expected || '?',
      });

    case 'PROPERTY_DATATYPE_UNKNOWN':
      return interpolate(t.propertyDatatypeUnknown, {
        pset: extractPsetFromField(field),
        property: extractPropertyFromField(field),
        expected: expected || '?',
      });
    case 'PROPERTY_DATATYPE_MISMATCH':
      return interpolate(t.propertyDatatypeMismatch, {
        pset: extractPsetFromField(field),
        property: extractPropertyFromField(field),
        actual: actual || '?',
        expected: expected || '?',
      });

    case 'PROPERTY_OUT_OF_BOUNDS':
      return interpolate(t.propertyOutOfBounds, {
        pset: extractPsetFromField(field),
        property: extractPropertyFromField(field),
        actual: actual || '?',
        expected: expected || '?',
      });

    // Classification failures
    case 'CLASSIFICATION_MISSING':
      return t.classificationMissing;

    case 'CLASSIFICATION_SYSTEM_MISMATCH':
      if (context?.availableSystems) {
        return interpolate(t.classificationSystemMissingAvailable, {
          expected: expected || '?',
          available: context.availableSystems,
        });
      }
      return interpolate(t.classificationSystemMismatch, {
        actual: actual || '?',
        expected: expected || '?',
      });

    case 'CLASSIFICATION_VALUE_MISMATCH':
      if (context?.availableValues) {
        return interpolate(t.classificationValueMissingAvailable, {
          expected: expected || '?',
          available: context.availableValues,
        });
      }
      return interpolate(t.classificationValueMismatch, {
        actual: actual || '?',
        expected: expected || '?',
      });

    case 'CLASSIFICATION_UNRESOLVED':
      return field === 'presence' ? t.classificationPresenceUnresolved : t.classificationUnresolved;

    // Material failures
    case 'MATERIAL_MISSING':
      return t.materialMissing;
    case 'MATERIAL_UNRESOLVED':
      return t.materialUnresolved;

    case 'MATERIAL_VALUE_MISMATCH':
      if (context?.availableMaterials) {
        return interpolate(t.materialValueMissingAvailable, {
          expected: expected || '?',
          available: context.availableMaterials,
        });
      }
      return interpolate(t.materialValueMismatch, {
        actual: actual || '?',
        expected: expected || '?',
      });

    // PartOf failures
    case 'PARTOF_RELATION_MISSING': {
      // 'part of' is the facet's key for no relation: any relation counts (#7401).
      const relation = field === 'part of'
        ? translations.anyRelation
        : getRelationDescription((field as PartOfRelation) || 'IfcRelContainedInSpatialStructure');
      return context?.entity
        ? interpolate(t.partOfMissing, { relation, entity: context.entity })
        : interpolate(t.partOfMissingSimple, { relation });
    }

    case 'PARTOF_ENTITY_MISMATCH':
      return interpolate(t.partOfEntityMismatch, {
        actual: actual || '?',
        expected: expected || '?',
      });

    // Prohibited failures
    case 'PROHIBITED_ATTRIBUTE_EXISTS':
    case 'PROHIBITED_PROPERTY_EXISTS':
    case 'PROHIBITED_CLASSIFICATION_EXISTS':
    case 'PROHIBITED_MATERIAL_EXISTS':
      return interpolate(t.prohibited, {
        field: field || 'value',
        actual: actual || '?',
      });

    default:
      return interpolate(t.unknown, { reason: type });
  }
}

function extractPsetFromField(field?: string): string {
  if (!field) return '?';
  const parts = field.split('.');
  return parts.length > 1 ? parts[0] : '?';
}

function extractPropertyFromField(field?: string): string {
  if (!field) return '?';
  const parts = field.split('.');
  return parts.length > 1 ? parts.slice(1).join('.') : field;
}
