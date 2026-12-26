/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { numberUnlessBlank } from '@ifc-lite/encoding';
import { withAggregateInheritance } from './condition-inherit.js';
import { getAttributeValue } from './entity-attributes.js';
import { getWorldCoordinateValue } from './geometry-column.js';
import { classificationRefsInSystem } from './classification-system.js';
import { getPropertyValue, getQuantityValue, getSpatialValue, getZoneValue } from './column-values.js';
import type { ListDataProvider, CellValue, PropertyCondition } from './types.js';

export function matchesAllConditions(
  entityId: number,
  conditions: PropertyCondition[],
  provider: ListDataProvider,
): boolean {
  for (const condition of conditions) {
    if (!matchesCondition(entityId, condition, provider)) {
      return false;
    }
  }
  return true;
}

export function matchesCondition(
  entityId: number,
  condition: PropertyCondition,
  provider: ListDataProvider,
): boolean {
  // Material and classification are multi-valued (an element can have many
  // material layers or classification refs) so they use any/none semantics
  // rather than the scalar comparison below.
  if (condition.source === 'material' || condition.source === 'classification') {
    return matchesMultiValuedCondition(entityId, condition, provider);
  }

  const actualValue = getConditionValue(entityId, condition, provider);

  if (condition.operator === 'exists') {
    return actualValue !== null && actualValue !== undefined && actualValue !== '';
  }

  if (actualValue === null || actualValue === undefined) {
    return false;
  }

  // A quantity reads as text only where its unit is not known. Whether it is above 3 has no answer then, and a list
  // that leaves the element out would look complete (#14926).
  if (condition.source === 'quantity' && typeof actualValue === 'string' && condition.operator !== 'contains') {
    throw new Error(`The condition on ${condition.psetName ?? ''}.${condition.propertyName} cannot be checked for ${provider.getEntityName(entityId) || `#${entityId}`}: the unit of ${actualValue} in the model cannot be read.`);
  }

  switch (condition.operator) {
    case 'equals':
      return equalsIgnoringBooleanCase(actualValue, condition.value);
    case 'notEquals':
      return !equalsIgnoringBooleanCase(actualValue, condition.value);
    case 'contains':
      return String(actualValue).toLowerCase().includes(String(condition.value).toLowerCase());
    case 'gt': return numberUnlessBlank(actualValue) > numberUnlessBlank(condition.value);
    case 'lt': return numberUnlessBlank(actualValue) < numberUnlessBlank(condition.value);
    case 'gte': return numberUnlessBlank(actualValue) >= numberUnlessBlank(condition.value);
    case 'lte': return numberUnlessBlank(actualValue) <= numberUnlessBlank(condition.value);
    default:
      return false;
  }
}

/** `true` for a JS boolean, or a string that stringifies an IFC boolean/
 *  logical ("true" / "false" / "unknown", any case) — the only cases the
 *  compared values can genuinely differ by CASE ALONE while meaning the same
 *  thing (IfcBoolean displays as "True"/"False" via resolvePropertyValue,
 *  IfcLogical adds "Unknown"; a raw JS boolean like `zone`'s Straddles flag
 *  stringifies lowercase). Deliberately narrow: an arbitrary string field
 *  (Name, GlobalId, classification code, …) is NOT boolean-like, so it falls
 *  through to the exact, case-sensitive comparison below — a GlobalId that
 *  differs only by case IS a different entity and must not match. */
function isBooleanLike(value: CellValue): boolean {
  if (typeof value === 'boolean') return true;
  if (typeof value !== 'string') return false;
  const lower = value.toLowerCase();
  return lower === 'true' || lower === 'false' || lower === 'unknown';
}

/**
 * `equals` comparison used by both `equals` and `notEquals` (case #: sibling
 * asymmetry — `contains` was already case-insensitive, `equals`/`notEquals`
 * were not, so `IsExternal = True` never matched a stored "true"). Only
 * boolean-like values (see {@link isBooleanLike}) compare case-insensitively;
 * everything else — including GlobalId, where two distinct GUIDs can differ
 * only by case — keeps the original exact-match semantics.
 */
function equalsIgnoringBooleanCase(actualValue: CellValue, conditionValue: string | number | boolean): boolean {
  if (isBooleanLike(actualValue) && isBooleanLike(conditionValue)) {
    return String(actualValue).toLowerCase() === String(conditionValue).toLowerCase();
  }
  return String(actualValue) === String(conditionValue);
}

function getConditionValue(
  entityId: number,
  condition: PropertyCondition,
  provider: ListDataProvider,
): CellValue {
  switch (condition.source) {
    case 'attribute':
      return getAttributeValue(entityId, condition.propertyName, provider);
    case 'property': case 'quantity':
      return withAggregateInheritance(entityId, condition, provider, (id) => condition.source === 'property'
        ? getPropertyValue(id, condition.psetName ?? '', condition.propertyName, provider)
        : getQuantityValue(id, condition.psetName ?? '', condition.propertyName, provider));
    case 'spatial': return getSpatialValue(entityId, condition.propertyName, provider);
    case 'model': return provider.getModelName?.() || null;
    case 'zone':
      return getZoneValue(entityId, condition.psetName ?? '', condition.propertyName, provider);
    case 'geometry':
      return getWorldCoordinateValue(entityId, condition.propertyName, provider);
    default:
      return null;
  }
}

/**
 * Match a multi-valued condition (material / classification). Positive
 * operators match if ANY candidate value satisfies them; `notEquals`
 * matches only if NO candidate equals the value. An element with no
 * materials / classifications never matches (including `notEquals`),
 * except `exists` which is a pure presence check.
 */
function matchesMultiValuedCondition(
  entityId: number,
  condition: PropertyCondition,
  provider: ListDataProvider,
): boolean {
  const candidates = condition.source === 'material'
    ? (provider.getMaterialNames?.(entityId) ?? [])
    : classificationCandidates(classificationRefsInSystem(provider.getClassifications?.(entityId) ?? [], condition.psetName));

  if (condition.operator === 'exists') return candidates.length > 0;
  if (candidates.length === 0) return false;

  const target = String(condition.value).toLowerCase();
  switch (condition.operator) {
    case 'equals':
      return candidates.some(c => c.toLowerCase() === target);
    case 'contains':
      return candidates.some(c => c.toLowerCase().includes(target));
    case 'notEquals':
      return candidates.every(c => c.toLowerCase() !== target);
    default:
      // gt/lt/gte/lte have no meaning for material/classification strings.
      return false;
  }
}

/** Flatten classification refs into a candidate string list (code + name). */
function classificationCandidates(
  refs: ReadonlyArray<{ code?: string; name?: string }>,
): string[] {
  const out: string[] = [];
  for (const ref of refs) {
    if (ref.code) out.push(ref.code);
    if (ref.name) out.push(ref.name);
  }
  return out;
}
