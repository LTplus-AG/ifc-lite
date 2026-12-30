/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The type of an expression in an embedded definition, found from its operators and the declared types of the names
 * in it (spec/types-numerics.md, spec/builtins.md). Nothing is evaluated.
 */

import { paramRecord } from './inputs-hash.js';
import { combine, type Dimension, isQuantity, QUANTITIES, type QuantityKind, sameDimension } from './value-types.js';

export type ValueKind = QuantityKind | 'integer' | 'boolean' | 'string' | 'enum';

/** `undefined` where the type cannot be told: a list, a name without a type, or an operator of a later release. */
type Type = Exclude<ValueKind, QuantityKind> | Dimension | undefined;

export interface TypeNames {
  /** Declared type of an input or a derived value. */
  declared(name: string): unknown;
  /** Declared type of a table column. */
  column(table: string, column: string): unknown;
}

const isDimension = (type: Type): type is Dimension => typeof type === 'object';
/** An integer stands where a number without a dimension may. */
const dimensionOf = (type: Type): Dimension | undefined => (type === 'integer' ? {} : isDimension(type) ? type : undefined);

function common(types: readonly Type[]): Type {
  const [first, ...others] = types;
  if (others.every(type => type === first)) return first;
  const dimension = dimensionOf(first);
  if (!dimension) return undefined;
  return others.every(type => { const other = dimensionOf(type); return other && sameDimension(dimension, other); }) ? dimension : undefined;
}

export function declaredType(type: unknown): Type {
  if (isQuantity(type)) return QUANTITIES[type];
  if (type === 'integer' || type === 'boolean' || type === 'string') return type;
  return Object.hasOwn(paramRecord(type) ?? {}, 'enum') ? 'enum' : undefined;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const argumentsOf = (expression: unknown): unknown[] => {
  const args = paramRecord(expression)?.args;
  return Array.isArray(args) ? args : [];
};

const MAX_EXPR_DEPTH = 512;

function typeOf(expression: unknown, names: TypeNames, depth = 0): Type {
  if (depth > MAX_EXPR_DEPTH) return undefined;
  const args = argumentsOf(expression);
  const type = (index: number): Type => typeOf(args[index], names, depth + 1);
  const scale = (factor: number): Type => {
    if (!Number.isFinite(factor)) return undefined;
    const dimension = dimensionOf(type(0));
    return dimension && Object.fromEntries(Object.entries(dimension).map(([base, e]) => [base, e * factor] as const).filter(([, e]) => e));
  };
  switch (paramRecord(expression)?.op) {
    case 'lit': {
      const [value, dimension] = args;
      if (dimension !== undefined) return paramRecord(dimension) as Dimension | undefined;
      if (typeof value === 'number') return 'integer';
      if (typeof value === 'boolean' || typeof value === 'string') return typeof value as 'boolean' | 'string';
      return declaredType(value);
    }
    case 'ref': return args.length === 1 ? declaredType(names.declared(text(args[0]))) : undefined;
    case 'lookup': return declaredType(names.column(text(argumentsOf(args[0])[0]), text(argumentsOf(args[2])[0])));
    case 'neg': case 'abs': return type(0);
    case '+': case '-': case 'min': case 'max': case 'roundTo': return common(args.map((_, i) => type(i)));
    case 'if': return common([type(1), type(2)]);
    case '*': case '/': {
      const sign = paramRecord(expression)?.op === '*' ? 1 : -1;
      const left = type(0);
      const right = type(1);
      if (sign > 0 && left === 'integer' && right === 'integer') return 'integer';
      const [a, b] = [dimensionOf(left), dimensionOf(right)];
      return a && b && combine(a, b, sign);
    }
    case 'floor': case 'ceil': case 'round': {
      const dimension = dimensionOf(type(0));
      return dimension && sameDimension(dimension, {}) ? 'integer' : dimension;
    }
    case 'sqrt': return scale(0.5);
    case 'pow': return scale(Number(argumentsOf(args[1])[0]));
    case 'div': case 'mod': return 'integer';
    case 'sin': case 'cos': case 'tan': return {};
    case 'atan2': return QUANTITIES.angle;
    case '!': case '&&': case '||': case '==': case '!=': case '<': case '<=': case '>': case '>=':
    case 'approx': case 'isSet': case 'isBound': return 'boolean';
    case 'concat': case 'format': return 'string';
    default: return undefined;
  }
}

/** The kind of value an expression gives, a dimension that no value type has, or `undefined` when it cannot be told. */
export function kindOfExpression(expression: unknown, names: TypeNames): ValueKind | { dimension: Dimension } | undefined {
  const type = typeOf(expression, names);
  if (!isDimension(type)) return type;
  const kinds = Object.keys(QUANTITIES) as QuantityKind[];
  return kinds.find(kind => sameDimension(QUANTITIES[kind], type)) ?? { dimension: type };
}
