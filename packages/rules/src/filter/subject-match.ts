/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `property` / `quantity` rules that set a {@link SubjectReadOptions} field
 * are read through `readSubject`, the reader validation already uses, so
 * the option means one thing in search, applicability and validation.
 *
 * Search passes the model's live `mutationView`, so an in-session edit
 * reaches these rules through the same overlay plain property rules read
 * (`filter-evaluate-mutations.ts`), with the edited value's unit kept for
 * `valueUnit: 'si'`. Validation passes none and reads the model as loaded
 * (see `read-subject.ts`).
 */

import type { extractPropertiesOnDemand, IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { PropertyRule, QuantityRule } from './filter-rules.js';
import { numericOpMatches, valueOpMatches } from './filter-ops.js';
import { offsetToSi } from './measure-units.js';
import { readSubject, type SubjectValue } from './read-subject.js';
import { NEGATED_VALUE_OP } from './filter-match.js';

type PropertySetCache = Map<string, ReturnType<typeof extractPropertiesOnDemand>>;

/**
 * `rule`'s subject with every value that has a unit converted to SI base units.
 * A value with no SI factor (a label, a count) is left as it is.
 *
 * A number whose unit cannot be read has no SI value, so a rule that compares
 * it has no answer: it throws, as every rule that cannot be answered does,
 * rather than pass or fail on the bare number (#14926). A rule that only asks
 * whether the value is there still has one.
 */
export function toSiValues(subject: SubjectValue, rule: PropertyRule | QuantityRule): SubjectValue {
  const scales = subject.valueSiScales;
  if (!scales) return subject;
  let converted = false;
  const values = subject.values.map((value, i) => {
    const offsetUnit = subject.valueOffsetUnits?.[i];
    const scale = offsetUnit?.scale ?? scales[i];
    if (scale === undefined) return value;
    const n = typeof value === 'number' ? value : Number(value);
    if (typeof value === 'string' && value.trim() === '') return value;
    if (!Number.isFinite(n)) return value;
    if (Number.isNaN(scale)) {
      if (rule.op === 'isSet' || rule.op === 'isNotSet') return value;
      const name = rule.kind === 'quantity' ? rule.quantityName : rule.propertyName;
      throw new Error(`${rule.setName}.${name} cannot be compared: its unit in the model cannot be read.`);
    }
    converted = true;
    const si = offsetUnit ? offsetToSi(n, offsetUnit) : n * scale;
    return typeof value === 'number' ? si : String(si);
  });
  // The stored unit label no longer describes the values; say they are SI.
  return converted ? { ...subject, values, unit: 'SI' } : subject;
}

/** The subject's values as the rule compares them. */
function readRuleSubject(
  rule: PropertyRule | QuantityRule,
  store: IfcDataStore,
  expressId: number,
  mutationView?: MutablePropertyView,
  propertySetCache?: PropertySetCache,
): SubjectValue {
  const subject = readSubject(rule, { store, expressId, mutationView, propertySetCache });
  return rule.valueUnit === 'si' ? toSiValues(subject, rule) : subject;
}

/**
 * Search semantics (`matchPropertyRule` / `matchQuantityRule`), read through
 * `readSubject`: presence ops ask whether any value exists, every other op
 * passes when ANY value satisfies it.
 */
export function matchRuleThroughSubject(
  rule: PropertyRule | QuantityRule,
  store: IfcDataStore,
  expressId: number,
  mutationView?: MutablePropertyView,
  propertySetCache?: PropertySetCache,
): boolean {
  const subject = readRuleSubject(rule, store, expressId, mutationView, propertySetCache);
  if (rule.kind === 'quantity') {
    return subject.values.some((v) => numericOpMatches(rule.op, Number(v), rule.value));
  }
  if (rule.op === 'isSet') return subject.present;
  if (rule.op === 'isNotSet') return !subject.present;
  // Same NONE rule as `matchPropertyRule` for a list / table read member by member (#5475).
  const positive = NEGATED_VALUE_OP[rule.op];
  if (positive) {
    return subject.values.length > 0
      && !subject.values.some((v) => valueOpMatches(positive, String(v), rule.value, rule.valueKind));
  }
  return subject.values.some((v) => valueOpMatches(rule.op, String(v), rule.value, rule.valueKind));
}
