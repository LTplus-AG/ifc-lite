/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SchemaIndex } from './schema-index.js';
import type { Scope } from './translate-context.js';

const BUILTINS: Record<string, { fn: string; arity: number; model?: boolean }> = {
  SIZEOF: { fn: 'sizeof', arity: 1 },
  HIINDEX: { fn: 'hiindex', arity: 1 },
  LOINDEX: { fn: 'loindex', arity: 1 },
  EXISTS: { fn: 'exists', arity: 1 },
  NVL: { fn: 'nvl', arity: 2 },
  TYPEOF: { fn: 'typeOf', arity: 1, model: true },
  USEDIN: { fn: 'usedIn', arity: 2, model: true },
  ABS: { fn: 'abs', arity: 1 },
  SQRT: { fn: 'sqrt', arity: 1 },
  SIN: { fn: 'sin', arity: 1 },
  COS: { fn: 'cos', arity: 1 },
  TAN: { fn: 'tan', arity: 1 },
  ASIN: { fn: 'asin', arity: 1 },
  ACOS: { fn: 'acos', arity: 1 },
  ATAN: { fn: 'atan', arity: 2 },
  EXP: { fn: 'exp', arity: 1 },
  LOG: { fn: 'log', arity: 1 },
  LOG2: { fn: 'log2', arity: 1 },
  LOG10: { fn: 'log10', arity: 1 },
  ODD: { fn: 'odd', arity: 1 },
  BLENGTH: { fn: 'blength', arity: 1 },
  LENGTH: { fn: 'length', arity: 1 },
};

// HIBOUND/LOBOUND are the declared bounds, not HIINDEX/LOINDEX; no bundled schema calls them.
const UNSUPPORTED_BUILTINS = new Set(['HIBOUND', 'LOBOUND', 'VALUE', 'VALUE_IN', 'VALUE_UNIQUE', 'ROLESOF', 'FORMAT', 'INSERT', 'REMOVE']);

export function resolveIdentifier(index: SchemaIndex, name: string, scope: Scope) {
  const upper = name.toUpperCase();
  const variable = scope.lookup(upper);
  if (variable) return { kind: 'variable', variable } as const;
  const role = scope.entity && index.attribute(scope.entity, upper);
  if (role) return { kind: 'attribute', role } as const;
  const constant = index.constant(upper);
  if (constant !== undefined) return { kind: 'constant', constant } as const;
  if (index.enumItems.has(upper)) return { kind: 'enum' } as const;
  return undefined;
}

export function resolveCall(index: SchemaIndex, name: string) {
  const upper = name.toUpperCase();
  if (Object.hasOwn(BUILTINS, upper)) return { kind: 'builtin', builtin: BUILTINS[upper], arity: BUILTINS[upper].arity } as const;
  if (UNSUPPORTED_BUILTINS.has(upper)) return { kind: 'unsupported' } as const;
  const fn = index.function(name);
  if (fn) return { kind: 'function', fn, arity: fn.params.length } as const;
  const entity = index.entity(name);
  if (entity) return { kind: 'entity', entity } as const;
  const type = index.type(name);
  if (type) return { kind: 'type', type, arity: 1 } as const;
  return undefined;
}

/** A name bound to a value shadows an enumeration type of the same spelling. */
export function enumQualifier(index: SchemaIndex, name: string, scope: Scope) {
  if (resolveIdentifier(index, name, scope)) return undefined;
  const type = index.type(name);
  return type?.spec.k === 'enumeration' ? type.spec.items : undefined;
}
