/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runtime values of compiled EXPRESS. `undefined` is the indeterminate value
 * `?`; {@link UNKNOWN} is the third LOGICAL value. INTEGER literals read from
 * STEP stay {@link StepInteger} so a REAL slot can reject them, as strict
 * validators do; arithmetic and comparison unwrap them through {@link prim}.
 */

import type { TypeRef } from './schema-meta.js';
import type { SchemaRuntime } from './schema-runtime.js';
import type { EntityInstance } from './instance.js';

export const UNKNOWN: unique symbol = Symbol('UNKNOWN');
export type Unknown = typeof UNKNOWN;

/** STEP `*`: the value is computed by a DERIVE redeclaration. */
export const DERIVED: unique symbol = Symbol('DERIVED');
export type Derived = typeof DERIVED;

export class StepInteger {
  constructor(readonly value: number) {}
}

/** Retains the REAL token kind when its numeric value is integral. */
export class StepReal {
  constructor(readonly value: number) {}
}

export class Ref {
  constructor(readonly id: number) {}
}

export class EnumValue {
  constructor(readonly name: string) {}
}

export class BinaryValue {
  readonly hex: string;
  constructor(hex: string) { this.hex = hex.toUpperCase(); }
}

/** A value qualified by its defined type, `IFCLABEL('x')` in STEP. */
export class Typed {
  constructor(readonly type: string, readonly value: Value) {}
}

export type Logical = boolean | Unknown;

export type Value =
  | undefined
  | boolean
  | Unknown
  | Derived
  | number
  | string
  | StepReal
  | StepInteger
  | Ref
  | EnumValue
  | BinaryValue
  | Typed
  | EntityInstance
  | Aggregate;

export const LOWER_BOUND: unique symbol = Symbol('LOWER_BOUND');
/** Marks an aggregate with SET semantics: union, difference and intersection keep members unique. */
export const IS_SET: unique symbol = Symbol('IS_SET');

export type AggregateKind = 'BAG' | 'SET' | 'LIST' | 'ARRAY' | 'AGGREGATE';
const KIND: unique symbol = Symbol('AGGREGATE_KIND');

export const ELEMENT_TYPE: unique symbol = Symbol('ELEMENT_TYPE');
type AggregateSchema = Pick<SchemaRuntime, 'type' | 'aggregateType'> & Partial<Pick<SchemaRuntime, 'selectMembers'>>;
interface ElementDeclaration { type: TypeRef; schema?: AggregateSchema }

export interface Aggregate extends Array<Value> {
  [LOWER_BOUND]?: number;
  [ELEMENT_TYPE]?: ElementDeclaration;
  [IS_SET]?: true;
  [KIND]?: 'BAG' | 'LIST' | 'ARRAY';
}

export function isSet(v: Value): boolean {
  return Array.isArray(v) && v[IS_SET] === true;
}

/** An AGGREGATE declaration takes its concrete kind from the actual value. */
export function aggregateKind(v: Value, declared?: AggregateKind): AggregateKind | undefined {
  if (!isAggregate(v)) return undefined;
  if (declared && declared !== 'AGGREGATE') return declared;
  return v[IS_SET] ? 'SET' : v[KIND];
}

/** SET and BAG values compare as multisets, including when a generic declaration supplies either kind. */
export function aggregateComparisonKind(value: Value, declared?: AggregateKind) {
  const kind = aggregateKind(value, declared);
  return kind === 'SET' ? 'BAG' : kind;
}

/** Apply the declared ordering without changing member order or multiplicity. */
export function markAggregate(a: Aggregate, kind?: AggregateKind, element?: ElementDeclaration): Aggregate {
  if (element) a[ELEMENT_TYPE] = element;
  if (kind === 'AGGREGATE') return a;
  if (a[IS_SET] && kind !== 'SET') delete a[IS_SET];
  if (kind === 'SET') a[IS_SET] = true;
  if (kind === 'ARRAY' || kind === 'LIST' || kind === 'BAG') a[KIND] = kind;
  else if (a[KIND]) delete a[KIND];
  return a;
}

export function markSet(a: Aggregate): Aggregate {
  return markAggregate(a, 'SET');
}

export function isAggregate(v: Value): v is Aggregate {
  return Array.isArray(v);
}

export function lowerBound(a: Aggregate): number {
  return a[LOWER_BOUND] ?? 1;
}

export function withLowerBound(a: Aggregate, low: number): Aggregate {
  a[LOWER_BOUND] = low;
  return a;
}

/** EXPRESS copies aggregate values through defined-type wrappers, retaining entity identity. */
export function copyValue(v: Value): Value {
  if (v instanceof Typed) {
    const value = copyValue(v.value);
    return value === v.value ? v : new Typed(v.type, value);
  }
  return isAggregate(v) ? copyAggregate(v) : v;
}

/** Copy an aggregate keeping its index base, so EXPRESS value semantics hold on assignment. */
export function copyAggregate(a: Aggregate): Aggregate {
  return copyAggregateMetadata(a, a.map(copyValue));
}

/** Preserve the EXPRESS declaration when a copy replaces any members. */
export function copyAggregateMetadata(a: Aggregate, out: Aggregate): Aggregate {
  const low = a[LOWER_BOUND];
  if (low !== undefined) out[LOWER_BOUND] = low;
  return markAggregate(out, aggregateKind(a), a[ELEMENT_TYPE]);
}

/** Strip STEP integer and defined-type wrappers down to the underlying primitive. */
export function prim(v: Value): Value {
  while (v instanceof Typed) v = v.value;
  return v instanceof StepInteger || v instanceof StepReal ? v.value : v;
}

export function num(v: Value): number | undefined {
  const p = prim(v);
  return typeof p === 'number' ? p : undefined;
}

export function int(v: Value): number | undefined {
  const n = num(v);
  return n === undefined || !Number.isFinite(n) ? undefined : Math.trunc(n);
}
