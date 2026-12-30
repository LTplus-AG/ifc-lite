/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the expressions of a definition measure. The evaluator knows it but does not return it. It does
 * compare a derived value with its declared type, so a copy of the definition with the expressions as
 * derived values loads only without those of another type, which it names.
 */

import type { Evaluator } from './evaluator.js';
import { plain, shown } from './finding.js';
import { InputError, isObject, own, type JsonObject } from './json-input.js';

/** An expression in canonical form, and the type it may have. */
export interface Typed { type: unknown; expr: unknown }

/** Which of the expressions have another type, by index. Not `complete` when the evaluator does not name them all. */
export type Compare = (expressions: readonly Typed[]) => { others: ReadonlySet<number>; complete: boolean };

/** `canonical` has loaded with `documents`. */
export function comparer(canonical: string, documents: readonly string[], evaluator: Evaluator): Compare {
  const rest = JSON.parse(canonical) as JsonObject;
  delete rest.flex;
  delete rest.properties;
  // No name of the definition starts like this.
  let prefix = 'typed';
  while (canonical.includes(prefix)) prefix += 'x';
  const names = new RegExp(`^#/derived/${prefix}(\\d+)(?:/|$)`);
  return (expressions) => {
    if (expressions.length === 0) return { others: new Set(), complete: true };
    const derived = { ...(isObject(rest.derived) ? rest.derived : {}), ...Object.fromEntries(expressions.map((typed, i) => [`${prefix}${i}`, typed])) };
    const result = evaluator.load(JSON.stringify({ ...rest, derived }), documents);
    if (result.ok) {
      result.document.free();
      return { others: new Set(), complete: true };
    }
    const found = result.diagnostics.map(({ diagnostic }) => names.exec(diagnostic.path ?? '')?.[1]);
    return {
      others: new Set(found.flatMap((i) => (i === undefined ? [] : [Number(i)]))),
      // Another fault of the copy says nothing of the expressions, and a list that was cut does not name them all.
      complete: found.length > 0 && !found.includes(undefined) && result.truncated === undefined,
    };
  };
}

/** Each unit as a canonical literal of one of it. */
function literals(units: readonly string[], evaluator: Evaluator): Map<string, unknown> {
  const key = (i: number) => `dev.ifclite::prop::Unit${i}`;
  const loaded = evaluator.load({
    form: 'source', kind: 'definition', id: 'ifclite.dev/units', version: '1.0.0', language: 'ifcx-param/1.0', class: 'IfcBuildingElementProxy',
    properties: Object.fromEntries(units.map((u, i) => [key(i), { expr: { q: '1', u } }])),
  });
  if (!loaded.ok) throw new InputError(`one of these is not a unit: ${units.slice(0, 20).map(shown).join(', ')}`);
  const { properties } = JSON.parse(loaded.document.canonical) as { properties: Record<string, { expr: unknown }> };
  loaded.document.free();
  return new Map(units.map((unit, i) => [unit, properties[key(i)]!.expr]));
}

/**
 * Refuses a `displayUnit` that does not measure what its input, property or column holds. An integer is a
 * count and has no unit, not even `1`, and nor has anything else that is no quantity. The
 * evaluator of ifcx-param 0.5.0 still loads it; a later one refuses the file that has it. `tables` are
 * the inputs, properties and columns by what a message calls one of them.
 */
export function checkDisplayUnits(tables: Readonly<Record<string, unknown>>, canonical: string, documents: readonly string[], evaluator: Evaluator, name: string): void {
  const places = Object.entries(tables).flatMap(([kind, table]) => Object.entries(isObject(table) ? table : {}).flatMap(([id, value]) => {
    const unit = isObject(value) ? own(value, 'displayUnit') : undefined;
    return isObject(value) && typeof unit === 'string' ? [{ place: `the ${kind} ${plain(id)}`, unit, value }] : [];
  }));
  if (places.length === 0) return;
  const one = literals([...new Set(places.map(({ unit }) => unit))], evaluator);
  const compare = comparer(canonical, documents, evaluator);
  // A property has no type of its own, so it is compared with one unit.
  const units = compare(places.map(({ unit, value }) => (
    'expr' in value ? { type: 'boolean', expr: { op: '==', args: [value.expr, one.get(unit)] } } : { type: value.type, expr: one.get(unit) })));
  // That comparison takes an integer for a number without a dimension, so those are asked for by themselves.
  const plainNumbers = places.flatMap(({ unit, value }, i) => (unit === '1' && 'expr' in value ? [{ i, expr: value.expr }] : []));
  const integers = compare(plainNumbers.map(({ expr }) => ({ type: 'integer', expr })));
  const counts = integers.complete ? plainNumbers.filter((_, k) => !integers.others.has(k)).map(({ i }) => i) : [];
  const others = new Set([...units.others, ...counts]);
  if (others.size > 0) {
    const wrong = [...others].sort((a, b) => a - b).map((i) => `${places[i]!.place} (${shown(places[i]!.unit)})`);
    throw new InputError(`${name} has a displayUnit that does not fit the value: ${wrong.slice(0, 20).join(', ')}${wrong.length > 20 ? ` and ${wrong.length - 20} more` : ''}`);
  }
  if (!units.complete || !integers.complete) throw new InputError(`the displayUnits of ${name} could not be compared with their values`);
}
