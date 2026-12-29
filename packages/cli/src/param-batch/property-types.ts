/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Evaluator } from '../param/evaluator.js';
import { comparer } from '../param/expression-types.js';
import { InputError, isObject, own } from '../param/json-input.js';
import { QUANTITIES, stockType } from './schemas.js';

export interface PropertyTypes {
  /** The input type, such as `length`, of each property that has one with a quantity kind. */
  types: ReadonlyMap<string, string>;
  /** Whether a type could not be compared, so that a property of it may be missing. */
  incomplete: boolean;
}

/**
 * What the properties of a definition measure. It gives a property no type, and a `displayUnit` is
 * optional. `canonical` has loaded with `documents`.
 */
export function propertyTypes(canonical: string, documents: readonly string[], evaluator: Evaluator): PropertyTypes {
  const { properties } = JSON.parse(canonical) as Record<string, unknown>;
  const expressions = Object.entries(isObject(properties) ? properties : {})
    .map(([key, property]) => ({ key, expr: isObject(property) ? own(property, 'expr') ?? property : property }));
  const compare = comparer(canonical, documents, evaluator);
  const types = new Map<string, string>();
  let incomplete = false;
  // Compare stock properties separately. A truncated diagnostic list from a
  // different property must never turn a dimensioned value into a plain Real.
  for (const { key, expr } of expressions) {
    const type = stockType(key);
    if (!type) continue;
    const result = compare([{ type, expr }]);
    if (!result.complete) throw new InputError(`Cannot verify the stock IFC property ${key}`);
    if (result.others.size) throw new InputError(`${key} does not match a stock IFC property of this type`);
    types.set(key, type);
  }
  for (const type of [...QUANTITIES, 'integer']) {
    const open = expressions.filter(({ key }) => !types.has(key));
    if (open.length === 0) break;
    const { others, complete } = compare(open.map(({ expr }) => ({ type, expr })));
    if (complete) open.forEach(({ key }, i) => { if (!others.has(i)) types.set(key, type); });
    else incomplete = true;
  }
  return { types, incomplete };
}
