/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the expressions of a definition measure. The evaluator knows it but does not return it. It does
 * compare a derived value with its declared type, so a copy of the definition with the expressions as
 * derived values loads only without those of another type, which it names.
 */

import type { Evaluator } from './evaluator.js';
import { isObject, type JsonObject } from './json-input.js';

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
