/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { roundedPropertyValue, type QuantitySet } from '@ifc-lite/data';
import { numberUnlessBlank } from '@ifc-lite/encoding';
import { withAggregateInheritance } from './condition-inherit.js';
import { getAttributeValue } from './entity-attributes.js';
import { getWorldCoordinateValue } from './geometry-column.js';
import { classificationRefsInSystem } from './classification-system.js';
import { compileNameMatcher } from './name-pattern.js';
import { openingDimensionQuantity } from './opening-dimension.js';
import {
  findPropertyEntryMatched,
  findQuantityEntryMatched,
  formatQuantityValue,
  getPropertyValue,
  getQuantityValue,
  getSpatialValue,
  getZoneValue,
  resolvePropertyValue,
} from './column-values.js';
import type { ListDataProvider, ListPropertySet, CellValue, PropertyCondition } from './types.js';

type NamePredicate = (name: string) => boolean;

interface CompiledCondition {
  readonly condition: PropertyCondition;
  readonly psetName: string;
  readonly canNamedSet: boolean;
  readonly targetStr: string;
  readonly targetLower: string;
  readonly targetNum: number;
  readonly targetBoolLike: boolean;
  setMatcher: NamePredicate | null | undefined;
  propMatcher: NamePredicate | null | undefined;
}

/**
 * Compile a batch matcher for `resolveSourceSet`: precomputes condition
 * targets and regex matchers once and caches per-entity property/quantity
 * reads across multiple conditions on the same entity.
 */
export function createConditionsMatcher(
  conditions: PropertyCondition[],
  provider: ListDataProvider,
): (entityId: number) => boolean {
  const compiled: CompiledCondition[] = conditions.map((condition) => {
    const psetName = condition.psetName ?? '';
    const targetStr = String(condition.value);
    return {
      condition,
      psetName,
      canNamedSet: !psetName.startsWith('/'),
      targetStr,
      targetLower: targetStr.toLowerCase(),
      targetNum: (condition.operator === 'gt' || condition.operator === 'lt' || condition.operator === 'gte' || condition.operator === 'lte')
        ? numberUnlessBlank(condition.value) : NaN,
      targetBoolLike: isBooleanLike(condition.value),
      setMatcher: undefined,
      propMatcher: undefined,
    };
  });

  // Per-entity cache reused across all entities in the batch (zero Map/object
  // allocations per entity). Only consulted when `id === cachedEntityId` so
  // aggregate-inheritance ancestor lookups stay completely isolated.
  let cachedEntityId: number | undefined;
  let allPsets: ListPropertySet[] | undefined;
  let typePsets: ListPropertySet[] | undefined;
  let allQsets: QuantitySet[] | undefined;
  let typeQsets: QuantitySet[] | undefined;
  const namedPsets = provider.getPropertySetsByName ? new Map<string, ListPropertySet[] | undefined>() : null;
  const namedQsets = provider.getQuantitySetsByName ? new Map<string, QuantitySet[] | undefined>() : null;

  const getPsets = (id: number, psetName: string, canNamed: boolean): ListPropertySet[] => {
    if (id !== cachedEntityId) {
      return (canNamed && provider.getPropertySetsByName?.(id, psetName)) || provider.getPropertySets(id);
    }
    if (canNamed && namedPsets) {
      let found: ListPropertySet[] | undefined;
      if (namedPsets.has(psetName)) {
        found = namedPsets.get(psetName);
      } else {
        found = provider.getPropertySetsByName!(id, psetName);
        namedPsets.set(psetName, found);
      }
      if (found) return found;
    }
    if (allPsets === undefined) allPsets = provider.getPropertySets(id);
    return allPsets;
  };

  const getTypePsets = (id: number): ListPropertySet[] => {
    if (id !== cachedEntityId) return provider.getTypePropertySets?.(id) ?? [];
    if (typePsets === undefined) typePsets = provider.getTypePropertySets?.(id) ?? [];
    return typePsets;
  };

  const getQsets = (id: number, qsetName: string, canNamed: boolean): QuantitySet[] => {
    if (id !== cachedEntityId) {
      return (canNamed && provider.getQuantitySetsByName?.(id, qsetName)) || provider.getQuantitySets(id);
    }
    if (canNamed && namedQsets) {
      let found: QuantitySet[] | undefined;
      if (namedQsets.has(qsetName)) {
        found = namedQsets.get(qsetName);
      } else {
        found = provider.getQuantitySetsByName!(id, qsetName);
        namedQsets.set(qsetName, found);
      }
      if (found) return found;
    }
    if (allQsets === undefined) allQsets = provider.getQuantitySets(id);
    return allQsets;
  };

  const getTypeQsets = (id: number): QuantitySet[] => {
    if (id !== cachedEntityId) return provider.getTypeQuantitySets?.(id) ?? [];
    if (typeQsets === undefined) typeQsets = provider.getTypeQuantitySets?.(id) ?? [];
    return typeQsets;
  };

  const readProperty = (id: number, entry: CompiledCondition): CellValue => {
    const sets = getPsets(id, entry.psetName, entry.canNamedSet);
    if (entry.setMatcher === undefined) {
      entry.setMatcher = entry.canNamedSet ? null : compileNameMatcher(entry.psetName);
    }
    if (entry.propMatcher === undefined) {
      entry.propMatcher = entry.condition.propertyName.startsWith('/') ? compileNameMatcher(entry.condition.propertyName) : null;
    }
    const prop = findPropertyEntryMatched(sets, entry.psetName, entry.condition.propertyName, entry.setMatcher, entry.propMatcher)
      ?? findPropertyEntryMatched(getTypePsets(id), entry.psetName, entry.condition.propertyName, entry.setMatcher, entry.propMatcher);
    return prop ? resolvePropertyValue(roundedPropertyValue(prop)) : null;
  };

  const readQuantity = (id: number, entry: CompiledCondition): CellValue => {
    const sets = getQsets(id, entry.psetName, entry.canNamedSet);
    if (entry.setMatcher === undefined) {
      entry.setMatcher = entry.canNamedSet ? null : compileNameMatcher(entry.psetName);
    }
    if (entry.propMatcher === undefined) {
      entry.propMatcher = entry.condition.propertyName.startsWith('/') ? compileNameMatcher(entry.condition.propertyName) : null;
    }
    const quant = findQuantityEntryMatched(sets, entry.psetName, entry.condition.propertyName, entry.setMatcher, entry.propMatcher)
      ?? findQuantityEntryMatched(getTypeQsets(id), entry.psetName, entry.condition.propertyName, entry.setMatcher, entry.propMatcher)
      ?? openingDimensionQuantity(id, entry.psetName, entry.condition.propertyName, provider);
    return quant ? formatQuantityValue(quant) : null;
  };

  return (entityId: number): boolean => {
    cachedEntityId = entityId;
    allPsets = undefined;
    typePsets = undefined;
    allQsets = undefined;
    typeQsets = undefined;
    namedPsets?.clear();
    namedQsets?.clear();

    for (let i = 0; i < compiled.length; i++) {
      const entry = compiled[i];
      const { condition } = entry;
      if (condition.source === 'material' || condition.source === 'classification') {
        if (!matchesMultiValuedCondition(entityId, condition, provider, entry.targetLower)) return false;
        continue;
      }

      let actualValue: CellValue;
      switch (condition.source) {
        case 'attribute':
          actualValue = getAttributeValue(entityId, condition.propertyName, provider);
          break;
        case 'property':
          actualValue = condition.inherit === 'aggregation'
            ? withAggregateInheritance(entityId, condition, provider, (id) => readProperty(id, entry))
            : readProperty(entityId, entry);
          break;
        case 'quantity':
          actualValue = condition.inherit === 'aggregation'
            ? withAggregateInheritance(entityId, condition, provider, (id) => readQuantity(id, entry))
            : readQuantity(entityId, entry);
          break;
        case 'spatial':
          actualValue = getSpatialValue(entityId, condition.propertyName, provider);
          break;
        case 'model':
          actualValue = provider.getModelName?.() || null;
          break;
        case 'zone':
          actualValue = getZoneValue(entityId, entry.psetName, condition.propertyName, provider);
          break;
        case 'geometry':
          actualValue = getWorldCoordinateValue(entityId, condition.propertyName, provider);
          break;
        default:
          actualValue = null;
      }

      if (condition.operator === 'exists') {
        if (actualValue === null || actualValue === undefined || actualValue === '') return false;
        continue;
      }
      if (actualValue === null || actualValue === undefined) return false;
      if (condition.source === 'quantity' && typeof actualValue === 'string' && condition.operator !== 'contains') {
        throw new Error(`The condition on ${entry.psetName}.${condition.propertyName} cannot be checked for ${provider.getEntityName(entityId) || `#${entityId}`}: the unit of ${actualValue} in the model cannot be read.`);
      }

      let matched: boolean;
      switch (condition.operator) {
        case 'equals':
          matched = entry.targetBoolLike && isBooleanLike(actualValue)
            ? String(actualValue).toLowerCase() === entry.targetLower
            : String(actualValue) === entry.targetStr;
          break;
        case 'notEquals':
          matched = !(entry.targetBoolLike && isBooleanLike(actualValue)
            ? String(actualValue).toLowerCase() === entry.targetLower
            : String(actualValue) === entry.targetStr);
          break;
        case 'contains':
          matched = String(actualValue).toLowerCase().includes(entry.targetLower);
          break;
        case 'gt': matched = numberUnlessBlank(actualValue) > entry.targetNum; break;
        case 'lt': matched = numberUnlessBlank(actualValue) < entry.targetNum; break;
        case 'gte': matched = numberUnlessBlank(actualValue) >= entry.targetNum; break;
        case 'lte': matched = numberUnlessBlank(actualValue) <= entry.targetNum; break;
        default: matched = false;
      }
      if (!matched) return false;
    }
    return true;
  };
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
  targetLower?: string,
): boolean {
  const candidates = condition.source === 'material'
    ? (provider.getMaterialNames?.(entityId) ?? [])
    : classificationCandidates(classificationRefsInSystem(provider.getClassifications?.(entityId) ?? [], condition.psetName));

  if (condition.operator === 'exists') return candidates.length > 0;
  if (candidates.length === 0) return false;

  const target = targetLower ?? String(condition.value).toLowerCase();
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
