/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Bounded, fail-closed conversion of saved v1 lens criteria (#5896).
 * `FilterGroup[]` is disjunctive normal form: groups are OR'd, rules in each
 * group are AND'd. A conversion refusal retains the source JSON for the UI to
 * explain; it must never become an empty match set without a warning. */
import { IFC_SUBTYPE_TO_BASE } from '@ifc-lite/lens';
import { legacyLensOperatorToFilterRule, type FilterGroup, type FilterRule } from '@ifc-lite/rules';
import { MAX_PERSISTED_V1_COMPOUND_DEPTH } from './persisted-v1-criteria.js';

export type LegacyCriteriaConversion =
  | { status: 'readable'; groups: FilterGroup[] }
  | { status: 'unreadable'; reason: string };

const MAX_DNF_GROUPS = 32;
const MAX_RULES_PER_GROUP = 32;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function optionalString(
  raw: Record<string, unknown>,
  key: string,
): { ok: true; value: string | undefined } | { ok: false } {
  if (!Object.hasOwn(raw, key) || raw[key] === undefined) return { ok: true, value: undefined };
  return typeof raw[key] === 'string' ? { ok: true, value: raw[key] } : { ok: false };
}

function unreadable(reason: string): LegacyCriteriaConversion {
  return { status: 'unreadable', reason };
}

function leaf(rule: FilterRule): LegacyCriteriaConversion {
  return { status: 'readable', groups: [{ rules: [rule], combinator: 'AND' }] };
}

function valueOperator(operator: string | undefined, value: string | undefined): string {
  return operator ?? (value === undefined ? 'exists' : 'equals');
}

function convertLeaf(criteria: Record<string, unknown>, type: string): LegacyCriteriaConversion {
  switch (type) {
    case 'ifcType': {
      const ifcType = optionalString(criteria, 'ifcType');
      if (!ifcType.ok) return unreadable('Malformed lens criterion');
      if (!ifcType.value) return { status: 'readable', groups: [] };
      const subtypes = Object.entries(IFC_SUBTYPE_TO_BASE)
        .filter(([, base]) => base === ifcType.value)
        .map(([subtype]) => subtype);
      return leaf({ kind: 'ifcType', op: 'in', values: [ifcType.value, ...subtypes] });
    }
    case 'property': {
      const propertySet = optionalString(criteria, 'propertySet');
      const propertyName = optionalString(criteria, 'propertyName');
      const operator = optionalString(criteria, 'operator');
      const propertyValue = optionalString(criteria, 'propertyValue');
      if (!propertySet.ok || !propertyName.ok || !operator.ok || !propertyValue.ok) {
        return unreadable('Malformed lens criterion');
      }
      if (!propertySet.value || !propertyName.value) return { status: 'readable', groups: [] };
      if (operator.value && operator.value !== 'exists' && propertyValue.value === undefined) {
        return unreadable('Property comparison is missing its saved value');
      }
      const result = legacyLensOperatorToFilterRule(valueOperator(operator.value, propertyValue.value), {
        kind: 'property', setName: propertySet.value, setNameKind: 'literal',
        propertyName: propertyName.value, propertyNameKind: 'literal',
        op: 'eq', value: propertyValue.value ?? '',
      });
      return result.status === 'readable' ? leaf(result.value) : unreadable(`Unknown lens operator: ${result.operator}`);
    }
    case 'attribute': {
      const attributeName = optionalString(criteria, 'attributeName');
      const operator = optionalString(criteria, 'operator');
      const attributeValue = optionalString(criteria, 'attributeValue');
      if (!attributeName.ok || !operator.ok || !attributeValue.ok) {
        return unreadable('Malformed lens criterion');
      }
      if (!attributeName.value) return { status: 'readable', groups: [] };
      if (operator.value && operator.value !== 'exists' && attributeValue.value === undefined) {
        return unreadable('Attribute comparison is missing its saved value');
      }
      // GlobalId equality is case-sensitive in both engines. Other GlobalId
      // comparisons and Name cannot use the generic attribute reader; its
      // dedicated Name rule folds case, unlike saved Lens equality.
      if (attributeName.value === 'GlobalId') {
        return (operator.value === undefined || operator.value === 'equals') && attributeValue.value
          ? leaf({ kind: 'globalId', op: 'in', values: [attributeValue.value] })
          : unreadable('GlobalId comparison has no equivalent filter chip');
      }
      if (attributeName.value === 'Name') {
        if (operator.value === 'contains' && attributeValue.value) {
          return leaf({ kind: 'name', op: 'contains', value: attributeValue.value });
        }
        return unreadable('Name comparison has no exact equivalent filter chip');
      }
      // The old viewer provider only reads these named attributes. Generic
      // schema extraction can read more (for example IfcDoor.OverallHeight),
      // so converting an unknown name would silently broaden a saved lens.
      // Type is derived from getTypeName, not an IFC attribute; the canonical
      // ifcType chip folds case while saved Lens equality preserves it.
      if (!['Description', 'ObjectType', 'PredefinedType', 'Tag'].includes(attributeName.value)) {
        return unreadable(`Saved Lens attribute ${attributeName.value} has no equivalent filter chip`);
      }
      // The old attribute matcher treats an empty source value as absent for
      // every comparison. Generic attribute chips can compare that empty
      // value, notably `ne`, `contains ''`, and `equals ''`.
      if (operator.value === 'ne' ||
          (operator.value !== 'exists' && attributeValue.value === '')) {
        return unreadable('Empty attribute comparison has no equivalent filter chip');
      }
      const result = legacyLensOperatorToFilterRule(valueOperator(operator.value, attributeValue.value), {
        kind: 'attribute', name: attributeName.value, op: 'eq', value: attributeValue.value ?? '',
      });
      return result.status === 'readable' ? leaf(result.value) : unreadable(`Unknown lens operator: ${result.operator}`);
    }
    case 'quantity': {
      const quantitySet = optionalString(criteria, 'quantitySet');
      const quantityName = optionalString(criteria, 'quantityName');
      const operator = optionalString(criteria, 'operator');
      const quantityValue = optionalString(criteria, 'quantityValue');
      if (!quantitySet.ok || !quantityName.ok || !operator.ok || !quantityValue.ok) {
        return unreadable('Malformed lens criterion');
      }
      if (!quantitySet.value || !quantityName.value) return { status: 'readable', groups: [] };
      const op = operator.value;
      if (op !== 'gt' && op !== 'gte' && op !== 'lt' && op !== 'lte') {
        return unreadable(`Quantity ${op ?? 'equals'} cannot be represented by a numeric chip exactly`);
      }
      const value = Number.parseFloat(quantityValue.value ?? '');
      if (!Number.isFinite(value)) return { status: 'readable', groups: [] };
      // The old provider reads type-only QTO values too; `inherit: 'type'`
      // selects that same shared subject-reader path for numeric chips.
      return leaf({ kind: 'quantity', setName: quantitySet.value, setNameKind: 'literal',
        quantityName: quantityName.value, quantityNameKind: 'literal', op, value, inherit: 'type' });
    }
    case 'group': {
      const groupName = optionalString(criteria, 'groupName');
      if (!groupName.ok) return unreadable('Malformed lens criterion');
      return leaf({ kind: 'group', op: groupName.value ? 'contains' : 'isSet',
        value: groupName.value ?? '' });
    }
    case 'material':
      // Canonical material chips also match Category. A saved lens matched
      // only material names, so a naive conversion could color extra entities.
      return unreadable('Material chips include Category as well as material names');
    case 'classification':
      // Legacy system/code fields are both substrings on the SAME reference;
      // canonical chips scope a system exactly and also match reference Name.
      return unreadable('Classification system/code matching differs from canonical chips');
    case 'model':
      // Saved criteria hold transient runtime ids; model chips require durable
      // source fingerprints. The importer must not guess that identity.
      return unreadable('Model rule has no durable source fingerprint');
    default:
      return unreadable(`Unknown lens criterion: ${type}`);
  }
}

function convert(criteria: unknown, depth: number): LegacyCriteriaConversion {
  if (!isRecord(criteria) || typeof criteria.type !== 'string') return unreadable('Malformed lens criterion');
  if (criteria.type !== 'and' && criteria.type !== 'or') return convertLeaf(criteria, criteria.type);
  if (depth >= MAX_PERSISTED_V1_COMPOUND_DEPTH) return unreadable('Lens criteria exceed the supported nesting depth');
  if (!Array.isArray(criteria.conditions) || criteria.conditions.length === 0) {
    return { status: 'readable', groups: [] };
  }
  let dnf: FilterGroup[] = criteria.type === 'and' ? [{ rules: [], combinator: 'AND' }] : [];
  for (const child of criteria.conditions) {
    const next = convert(child, depth + 1);
    if (next.status === 'unreadable') return next;
    if (criteria.type === 'or') {
      if (dnf.length + next.groups.length > MAX_DNF_GROUPS) return unreadable('Lens rule expands beyond 32 groups');
      dnf = [...dnf, ...next.groups];
      continue;
    }
    if (dnf.length * next.groups.length > MAX_DNF_GROUPS) return unreadable('Lens rule expands beyond 32 groups');
    const joined: FilterGroup[] = [];
    for (const left of dnf) for (const right of next.groups) {
      if (left.rules.length + right.rules.length > MAX_RULES_PER_GROUP) {
        return unreadable('Lens rule expands beyond 32 conditions per group');
      }
      joined.push({ rules: [...left.rules, ...right.rules], combinator: 'AND' });
    }
    dnf = joined;
  }
  return { status: 'readable', groups: dnf };
}

export function legacyCriteriaToFilterGroups(criteria: unknown): LegacyCriteriaConversion {
  return convert(criteria, 0);
}
