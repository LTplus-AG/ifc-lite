/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** EXPRESS value (`=`), instance (`:=:`) and ordering comparisons. */

import { EntityInstance } from './instance.js';
import type { SchemaRuntime } from './schema-runtime.js';
import type { TypeRef } from './schema-meta.js';
import { not } from './logic.js';
import { BinaryValue, EnumValue, isAggregate, markAggregate, aggregateComparisonKind, aggregateKind, prim, Ref, Typed, UNKNOWN, type Logical, type Value } from './values.js';

type Pair = [Value, Value, EntityInstance?, EntityInstance?];
type Comparison = Generator<Pair, Logical, Logical>;
type ActivePairs = Map<EntityInstance, Set<EntityInstance>>;

function rank(v: Value): number {
  return v === false ? 0 : v === UNKNOWN ? 1 : 2;
}

/** Interpret stored aggregates using the same declarations for equality and uniqueness. */
export function comparisonValue(value: Value, type?: TypeRef, schema?: SchemaRuntime): Value {
  if (!type) return value;
  if (value instanceof Typed) {
    if (type.k === 'simple') return prim(value);
    const member = comparisonValue(value.value, { k: 'named', name: value.type }, schema);
    return member === value.value ? value : new Typed(value.type, member);
  }
  if (!isAggregate(value)) return value;
  const aggregate = type.k === 'aggregate' ? type : schema?.aggregateType(type);
  if (!aggregate) return value;
  const items = value.map(item => comparisonValue(item, aggregate.of, schema));
  return markAggregate(items, aggregateKind(value, aggregate.kind));
}

/** Find a one-to-one pairing, reassigning an earlier match along an augmenting path. */
function* unorderedEqual(a: Value[], b: Value[], ownerA?: EntityInstance, ownerB?: EntityInstance): Comparison {
  let uncertain = false;
  for (const allowUnknown of [false, true]) {
    if (allowUnknown && !uncertain) return false;
    const matched = new Int32Array(b.length).fill(-1);
    const rightOf = new Int32Array(a.length).fill(-1);
    const visited = new Int32Array(b.length);
    const parent = new Int32Array(b.length);
    let complete = true;
    for (let root = 0; root < a.length; root++) {
      const queue = [root];
      let free = -1;
      for (let q = 0; q < queue.length && free < 0; q++) {
        const left = queue[q];
        for (let k = 0; k < b.length; k++) {
          const right = (left + k) % b.length;
          if (visited[right] === root + 1) continue;
          const result = yield [a[left], b[right], ownerA, ownerB];
          if (result === UNKNOWN) uncertain = true;
          if (result === false || (!allowUnknown && result === UNKNOWN)) continue;
          visited[right] = root + 1;
          parent[right] = left;
          if (matched[right] === -1) { free = right; break; }
          queue.push(matched[right]);
        }
      }
      if (free < 0) { complete = false; break; }
      while (free >= 0) {
        const left = parent[free];
        matched[free] = left;
        const prior = rightOf[left];
        rightOf[left] = free;
        free = prior;
      }
    }
    if (complete) return allowUnknown ? UNKNOWN : true;
  }
  return false;
}

/** Decide common scalar and identity comparisons without allocating a comparison stack. */
function atomicEqual(a: Value, b: Value, identity: boolean): Logical | undefined {
  if (a === undefined || b === undefined) return UNKNOWN;
  if (typeof a !== 'object' && typeof b !== 'object') return a === b;
  if (a instanceof Ref && b instanceof Ref) {
    // Distinct unresolved references can still target entities with equal attribute values.
    return a.id === b.id || (identity ? false : UNKNOWN);
  }
  if (a instanceof EntityInstance && b instanceof EntityInstance && (identity || a === b)) return a === b;
  return undefined;
}

function* pairResult([a, b, ownerA, ownerB]: Pair, identity: boolean, active: ActivePairs): Comparison {
  if (a instanceof Typed && b instanceof Typed) {
    if (a.type.toUpperCase() !== b.type.toUpperCase()) return false;
    return yield [a.value, b.value, ownerA, ownerB];
  }
  const rawA = prim(a), rawB = prim(b);
  const x = rawA instanceof Ref && ownerA?.model ? ownerA.model.get(rawA.id) : rawA;
  const y = rawB instanceof Ref && ownerB?.model ? ownerB.model.get(rawB.id) : rawB;
  const atomic = atomicEqual(x, y, identity);
  if (atomic !== undefined) return atomic;
  if (x instanceof EntityInstance && y instanceof EntityInstance) {
    if (x.entity !== y.entity) return false;
    let peers = active.get(x);
    if (peers?.has(y)) return true;
    if (!peers) active.set(x, peers = new Set());
    peers.add(y);
    let result: Logical = true;
    for (const [i, attr] of x.entity.attributes.entries()) {
      const member = yield [comparisonValue(x.attributes[i], attr.type, x.model?.schema), comparisonValue(y.attributes[i], attr.type, y.model?.schema), x, y];
      if (member === false) { result = false; break; }
      if (member === UNKNOWN) result = UNKNOWN;
    }
    peers.delete(y);
    if (!peers.size) active.delete(x);
    return result;
  }
  if (isAggregate(x) && isAggregate(y)) {
    if (x.length !== y.length) return false;
    // An initializer has a generic aggregate type (§12.9) and takes its ordering from its peer.
    const left = aggregateComparisonKind(x);
    const right = aggregateComparisonKind(y);
    if (left && right && left !== right) return false;
    if ((left ?? right) === 'BAG') {
      return yield* unorderedEqual(x, y, ownerA, ownerB);
    }
    let result: Logical = true;
    for (let i = 0; i < x.length; i++) {
      const member = yield [x[i], y[i], ownerA, ownerB];
      if (member === false) return false;
      if (member === UNKNOWN) result = UNKNOWN;
    }
    return result;
  }
  if (x instanceof EnumValue) return y instanceof EnumValue && x.name === y.name;
  if (x instanceof BinaryValue) return y instanceof BinaryValue && x.hex === y.hex;
  return x === y;
}

/** Length framing keeps adjacent scalar or nested member keys unambiguous. */
function frame(parts: string[]): string {
  return parts.map(part => `${part.length}:${part}`).join('');
}

/** Candidate buckets for instance equality. A bare value can equal a typed peer and an
 * initializer can take its peer's ordering, so ignore wrappers and order at every level.
 * Preserve multiplicity. Only the comparator decides whether a bucket collision is a duplicate. */
function memberBucket(value: Value): string {
  const member = prim(value);
  if (isAggregate(member)) return 'a' + frame(member.map(memberBucket).sort());
  if (member instanceof EntityInstance || member instanceof Ref) return '#' + member.id;
  if (member instanceof EnumValue) return 'e' + member.name;
  if (member instanceof BinaryValue) return 'b' + member.hex;
  return typeof member + ':' + String(member);
}

export function uniqueTupleBucket(tuple: Value[]): string {
  return tuple.length === 1 ? memberBucket(tuple[0]) : frame(tuple.map(memberBucket));
}

/** Evaluate nested comparisons on an explicit stack, including cyclic entity attributes. */
function compare(a: Value, b: Value, identity: boolean): Logical {
  const atomic = atomicEqual(a, b, identity);
  if (atomic !== undefined) return atomic;
  const active: ActivePairs = new Map();
  const pending = [pairResult([a, b], identity, active)];
  let result: Logical = true;
  while (pending.length) {
    const next = pending[pending.length - 1].next(result);
    if (next.done) {
      result = next.value;
      pending.pop();
    } else pending.push(pairResult(next.value, identity, active));
  }
  return result;
}

export function eq(a: Value, b: Value): Logical {
  return compare(a, b, false);
}

export function ne(a: Value, b: Value): Logical {
  return not(eq(a, b));
}

/** `:=:` compares entity instances by identity and everything else by value. */
export function same(a: Value, b: Value): Logical {
  return compare(a, b, true);
}

export function notSame(a: Value, b: Value): Logical {
  return not(same(a, b));
}

function order(a: Value, b: Value): number | undefined {
  const x = prim(a);
  const y = prim(b);
  if (typeof x === 'number' && typeof y === 'number') return x - y;
  if (typeof x === 'string' && typeof y === 'string') {
    const right = y[Symbol.iterator]();
    for (const left of x) {
      const next = right.next();
      if (next.done) return 1;
      if (left !== next.value) return left.codePointAt(0)! - next.value.codePointAt(0)!;
    }
    return right.next().done ? 0 : -1;
  }
  if ((x === true || x === false || x === UNKNOWN) && (y === true || y === false || y === UNKNOWN)) return rank(x) - rank(y);
  return undefined;
}

export function lt(a: Value, b: Value): Logical {
  const o = order(a, b);
  return o === undefined ? UNKNOWN : o < 0;
}

export function gt(a: Value, b: Value): Logical {
  const o = order(a, b);
  return o === undefined ? UNKNOWN : o > 0;
}

export function le(a: Value, b: Value): Logical {
  const o = order(a, b);
  return o === undefined ? UNKNOWN : o <= 0;
}

export function ge(a: Value, b: Value): Logical {
  const o = order(a, b);
  return o === undefined ? UNKNOWN : o >= 0;
}

/** EXPRESS §12.2.3: an instance-equal match takes precedence over an indeterminate member. */
export function isIn(e: Value, agg: Value): Logical {
  if (e === undefined || !isAggregate(agg)) return UNKNOWN;
  let result: Logical = false;
  for (const item of agg) {
    const match = same(e, item);
    if (match === true) return true;
    if (match === UNKNOWN) result = UNKNOWN;
  }
  return result;
}

export function interval(low: Value, op1: '<' | '<=', item: Value, op2: '<' | '<=', high: Value): Logical {
  const a = op1 === '<' ? lt(low, item) : le(low, item);
  const b = op2 === '<' ? lt(item, high) : le(item, high);
  if (a === false || b === false) return false;
  return a === true && b === true ? true : UNKNOWN;
}
