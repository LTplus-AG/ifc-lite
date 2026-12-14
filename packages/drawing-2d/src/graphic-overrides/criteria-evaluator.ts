/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Graphic Overrides Criteria Evaluator
 *
 * Evaluates override criteria and comparison operators against element data.
 */

import type {
  OverrideCriteria,
  OverrideCriterion,
  CriteriaOperator,
  ElementData,
} from './types.js';
import { getIfcSubtypes } from './ifc-type-hierarchy.js';

/**
 * Evaluate a comparison operator
 */
function evaluateOperator(
  actual: unknown,
  operator: CriteriaOperator,
  expected: unknown
): boolean {
  switch (operator) {
    case 'equals':
      return actual === expected;

    case 'notEquals':
      return actual !== expected;

    case 'contains':
      if (typeof actual === 'string' && typeof expected === 'string') {
        return actual.toLowerCase().includes(expected.toLowerCase());
      }
      return false;

    case 'notContains':
      if (typeof actual === 'string' && typeof expected === 'string') {
        return !actual.toLowerCase().includes(expected.toLowerCase());
      }
      return true;

    case 'startsWith':
      if (typeof actual === 'string' && typeof expected === 'string') {
        return actual.toLowerCase().startsWith(expected.toLowerCase());
      }
      return false;

    case 'endsWith':
      if (typeof actual === 'string' && typeof expected === 'string') {
        return actual.toLowerCase().endsWith(expected.toLowerCase());
      }
      return false;

    case 'greaterThan':
      if (typeof actual === 'number' && typeof expected === 'number') {
        return actual > expected;
      }
      return false;

    case 'lessThan':
      if (typeof actual === 'number' && typeof expected === 'number') {
        return actual < expected;
      }
      return false;

    case 'greaterOrEqual':
      if (typeof actual === 'number' && typeof expected === 'number') {
        return actual >= expected;
      }
      return false;

    case 'lessOrEqual':
      if (typeof actual === 'number' && typeof expected === 'number') {
        return actual <= expected;
      }
      return false;

    case 'exists':
      return actual !== undefined && actual !== null;

    case 'notExists':
      return actual === undefined || actual === null;

    case 'in':
      if (Array.isArray(expected)) {
        return expected.includes(actual);
      }
      return false;

    case 'notIn':
      if (Array.isArray(expected)) {
        return !expected.includes(actual);
      }
      return true;

    default:
      return false;
  }
}

/**
 * Evaluate a single criterion against element data
 */
function evaluateCriterion(criterion: OverrideCriterion, element: ElementData): boolean {
  switch (criterion.type) {
    case 'all':
      return true;

    case 'ifcType': {
      if (!criterion.ifcTypes || criterion.ifcTypes.length === 0) {
        return true;
      }

      const typesToMatch = criterion.includeSubtypes
        ? criterion.ifcTypes.flatMap((t) => [t, ...getIfcSubtypes(t)])
        : criterion.ifcTypes;

      return typesToMatch.some(
        (t) => t.toLowerCase() === element.ifcType.toLowerCase()
      );
    }

    case 'property': {
      if (!criterion.propertyName) return false;

      const operator = criterion.operator || 'equals';
      let actualValue: unknown;

      if (criterion.propertySet && element.properties) {
        const pset = element.properties[criterion.propertySet];
        actualValue = pset?.[criterion.propertyName];
      } else if (element.properties) {
        // Search all property sets
        for (const pset of Object.values(element.properties)) {
          if (criterion.propertyName in pset) {
            actualValue = pset[criterion.propertyName];
            break;
          }
        }
      }

      return evaluateOperator(actualValue, operator, criterion.value);
    }

    case 'propertySet': {
      if (!criterion.propertySet || !element.properties) {
        return criterion.operator === 'notExists';
      }

      const exists = criterion.propertySet in element.properties;
      const operator = criterion.operator || 'exists';

      if (operator === 'exists') return exists;
      if (operator === 'notExists') return !exists;

      return exists;
    }

    case 'expressId': {
      if (!criterion.expressIds) return false;
      return criterion.expressIds.includes(element.expressId);
    }

    case 'modelId': {
      if (!criterion.modelIds || !element.modelId) return false;
      return criterion.modelIds.includes(element.modelId);
    }

    default:
      return false;
  }
}

/**
 * Check if an object is compound criteria
 */
export function isCompoundCriteria(
  criteria: OverrideCriteria | OverrideCriterion
): criteria is OverrideCriteria {
  return 'logic' in criteria && 'conditions' in criteria;
}

/**
 * Evaluate criteria (simple or compound) against element data
 */
export function evaluateCriteria(
  criteria: OverrideCriteria | OverrideCriterion,
  element: ElementData
): boolean {
  if (isCompoundCriteria(criteria)) {
    const results = criteria.conditions.map((c) => evaluateCriteria(c, element));

    if (criteria.logic === 'and') {
      return results.every(Boolean);
    } else {
      return results.some(Boolean);
    }
  }

  return evaluateCriterion(criteria, element);
}
