/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** EXPRESS arithmetic, string concatenation and aggregate set operators. */

import { EvaluationError } from './errors.js';
import { eq, same } from './compare.js';
import { copyAggregate, ELEMENT_TYPE, Ref, BinaryValue, EnumValue, StepReal, Typed, isAggregate, isSet, markAggregate, markSet, aggregateKind, num, prim, type Aggregate, type Value } from './values.js';

function realOperand(v: Value): boolean {
  while (v instanceof Typed) v = v.value;
  return v instanceof StepReal || (typeof v === 'number' && !Number.isInteger(v));
}

function numeric(a: Value, b: Value, f: (x: number, y: number) => number, kind: 'promote' | 'real' | 'integer' = 'promote'): Value {
  const x = num(a);
  const y = num(b);
  if (x === undefined || y === undefined) return undefined;
  const result = f(x, y);
  if (!Number.isFinite(result)) return undefined;
  const real = kind === 'real' || (kind === 'promote' && (realOperand(a) || realOperand(b)));
  return real && Number.isInteger(result) ? new StepReal(result) : result;
}

/** Unwrap aggregate operands while preserving the declared type of a scalar member. */
function aggregateOperand(value: Value): Value {
  const payload = prim(value);
  return isAggregate(payload) ? payload : value;
}

function takeOccurrence(items: Aggregate, member: Value): boolean {
  const at = items.findIndex(item => item === member || same(item, member) === true);
  if (at === -1) return false;
  items.splice(at, 1);
  return true;
}

function contains(agg: Aggregate, v: Value): boolean {
  return agg.some((x) => x === v || same(x, v) === true);
}

/** Identity key for SET membership: value for primitives and enumerations, `undefined` for structured values. */
function memberKey(v: Value): string | undefined {
  if (v instanceof Typed) {
    const inner = memberKey(v.value);
    return inner === undefined ? undefined : JSON.stringify([v.type.toUpperCase(), inner]);
  }
  const p = prim(v);
  switch (typeof p) {
    case 'string': return `s${p}`;
    case 'number': return `n${p}`;
    case 'boolean': return `b${p}`;
  }
  if (p instanceof Ref) return `ref:${p.id}`;
  if (p instanceof BinaryValue) return `binary:${p.hex}`;
  return p instanceof EnumValue ? `e${p.name}` : undefined;
}

/** Members of `items` appended to `base` (itself already unique), keeping SET uniqueness. */
export function uniqueMembers(items: Aggregate, base: Aggregate = []): Aggregate {
  const out = copyAggregate(base);
  const keys = new Set<string>();
  const taggedValues = new Set<string>();
  const objects = new Set<Value>();
  const structured: Value[] = [];
  const remember = (x: Value) => {
    const key = memberKey(x);
    if (key !== undefined) {
      keys.add(key);
      if (x instanceof Typed) taggedValues.add(memberKey(prim(x))!);
    }
    else if (isAggregate(x) || x instanceof Typed) structured.push(x);
    else objects.add(x);
  };
  for (const x of out) remember(x);
  for (const x of items) {
    const key = memberKey(x);
    // A bare primitive equals a tagged copy of that value, while two tagged
    // members must agree on their defined type as well.
    const seen = key !== undefined
      ? keys.has(key) || (x instanceof Typed ? keys.has(memberKey(prim(x))!) : taggedValues.has(key))
      : (isAggregate(x) || x instanceof Typed) ? structured.some(y => eq(x, y) === true) : objects.has(x);
    if (seen) continue;
    remember(x);
    out.push(x);
  }
  return markSet(out);
}

/**
 * A SET operand that meets an indeterminate one is an evaluation error, not
 * an indeterminate result: a set cannot hold `?`, and IfcOpenShell (the bSI
 * validation service) fails the rule there too.
 */
function setOperands(a: Value, b: Value): boolean {
  const set = isSet(a) || isSet(b);
  if (set && (a === undefined || b === undefined)) throw new EvaluationError('indeterminate operand in a SET operation');
  return set;
}

/** Recognize a defined aggregate used as one member, including in an empty collection. */
function isAggregateMember(container: Value, member: Value): boolean {
  if (!(member instanceof Typed) || !isAggregate(prim(member)) || !isAggregate(container)) return false;
  const declaration = container[ELEMENT_TYPE];
  if (!declaration) return false;
  const { type, schema } = declaration;
  if (type.k === 'named') {
    const tag = member.type.toUpperCase();
    if (type.name.toUpperCase() === tag) return true;
    const choice = schema?.type(type.name);
    if (choice?.kind === 'select') return choice.items.some(name => name.toUpperCase() === tag);
  }
  // A separately named or anonymous aggregate may have the same underlying type.
  let base = type.k === 'aggregate' ? type : schema?.aggregateType(type);
  let actual = schema?.aggregateType({ k: 'named', name: member.type });
  const seen = new Set<typeof base>();
  while (base && actual && !seen.has(base)) {
    if (base.kind !== actual.kind) return false;
    seen.add(base);
    const next = schema?.aggregateType(base.of);
    const other = schema?.aggregateType(actual.of);
    if (!next && !other) return true;
    base = next;
    actual = other;
  }
  return false;
}

export function add(left: Value, right: Value): Value {
  const rawLeft = aggregateOperand(left), rawRight = aggregateOperand(right);
  const a: Value = isAggregateMember(rawRight, left) ? [left] : rawLeft;
  const b: Value = isAggregateMember(rawLeft, right) ? [right] : rawRight;
  const set = setOperands(a, b);
  if (a === undefined || b === undefined) return undefined;
  if (isAggregate(a)) {
    const members: Aggregate = isAggregate(b) ? b : [b];
    if (isSet(a)) return uniqueMembers(members, a);
    if (set && aggregateKind(a) === undefined) return uniqueMembers([...a, ...members]);
    const out: Aggregate = [...a, ...members];
    return markAggregate(out, aggregateKind(a) ?? aggregateKind(b), a[ELEMENT_TYPE] ?? (isAggregate(b) ? b[ELEMENT_TYPE] : undefined));
  }
  if (isAggregate(b)) {
    const out: Aggregate = [a, ...b];
    return set ? uniqueMembers(out) : markAggregate(out, aggregateKind(b), b[ELEMENT_TYPE]);
  }
  const x = prim(a);
  const y = prim(b);
  if (typeof x === 'string' && typeof y === 'string') return x + y;
  return numeric(a, b, (p, q) => p + q);
}

export function sub(a: Value, b: Value): Value {
  a = aggregateOperand(a);
  b = aggregateOperand(b);
  const set = setOperands(a, b);
  if (a === undefined || b === undefined) return undefined;
  if (isAggregate(a)) {
    // ISO 10303-11 §12.6.4: each right-hand occurrence cancels one instance-equal member.
    const out = a.slice();
    const removals: Aggregate = isAggregate(b) ? b : [b];
    for (const member of removals) takeOccurrence(out, member);
    return markAggregate(out, aggregateKind(a) ?? (set ? 'SET' : 'BAG'));
  }
  return numeric(a, b, (p, q) => p - q);
}

export function mul(a: Value, b: Value): Value {
  a = aggregateOperand(a);
  b = aggregateOperand(b);
  const set = setOperands(a, b);
  if (a === undefined || b === undefined) return undefined;
  if (isAggregate(a) && isAggregate(b)) {
    if (set) {
      const [members, other] = isSet(a) ? [a, b] : [b, a];
      return markSet(members.filter(member => contains(other, member)));
    }
    // ISO 10303-11 §12.6.2: each accepted occurrence consumes one match on the right.
    const remaining = b.slice();
    return markAggregate(a.filter(member => takeOccurrence(remaining, member)), 'BAG');
  }
  return numeric(a, b, (p, q) => p * q);
}

export function div(a: Value, b: Value): Value {
  return numeric(a, b, (p, q) => (q === 0 ? NaN : p / q), 'real');
}

function integerOperation(a: Value, b: Value, op: (p: number, q: number) => number): Value {
  return numeric(a, b, (x, y) => {
    const divisor = Math.trunc(y);
    return divisor === 0 ? NaN : op(Math.trunc(x), divisor);
  }, 'integer');
}

export function intDiv(a: Value, b: Value): Value {
  return integerOperation(a, b, (p, q) => Math.trunc(p / q));
}

export function mod(a: Value, b: Value): Value {
  return integerOperation(a, b, (p, q) => p - q * Math.floor(p / q));
}

export function pow(a: Value, b: Value): Value {
  return numeric(a, b, (p, q) => p ** q);
}

export function abs(a: Value): Value {
  return numeric(a, 0, Math.abs);
}

export function neg(a: Value): Value {
  return numeric(0, a, (zero, x) => zero - x);
}

export function pos(a: Value): Value {
  return numeric(0, a, (zero, x) => zero + x);
}
