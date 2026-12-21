/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Attribute access, indexing, entity constructors and assignment for compiled EXPRESS. */

import { EntityInstance } from './instance.js';
import type { AttributeMeta, InverseMeta, TypeRef } from './schema-meta.js';
import type { SchemaRuntime } from './schema-runtime.js';
import type { Model } from './model.js';
import { conforms } from './value-types.js';
import { uniqueAggregate } from './unique-aggregate.js';
import { EvaluationError } from './errors.js';
import {
  copyAggregateMetadata, copyValue, DERIVED, int, isAggregate, isSet, lowerBound, markAggregate, markSet, aggregateKind, Ref, Typed, withLowerBound, type Aggregate, type AggregateKind, type Value,
} from './values.js';

export { EvaluationError } from './errors.js';

const IN_PROGRESS = Symbol('IN_PROGRESS');
type Memo = WeakMap<EntityInstance, Map<string | InverseMeta | AttributeMeta, Value | typeof IN_PROGRESS>>;
const standaloneMemo: Memo = new WeakMap();
const validating = new WeakMap<Model, Memo>();

// Compiled EXPRESS calls attr() synchronously with the instance's model.
// Restore the outer scope even when nested validation or a rule throws.
export function withValidationMemo<T>(model: Model, run: () => T): T {
  const outer = validating.get(model);
  validating.set(model, new WeakMap());
  try {
    return run();
  } finally {
    if (outer) validating.set(model, outer);
    else validating.delete(model);
  }
}

function memoized(inst: EntityInstance, key: string | InverseMeta | AttributeMeta, compute: () => Value): Value {
  const memo = (inst.model && validating.get(inst.model)) ?? standaloneMemo;
  let cache = memo.get(inst);
  if (!cache) memo.set(inst, (cache = new Map()));
  const hit = cache.get(key);
  if (hit === IN_PROGRESS) {
    const name = typeof key === 'string' ? key : key.name;
    throw new EvaluationError(`Evaluation cycle at ${name} on ${inst}`);
  }
  if (hit !== undefined || cache.has(key)) return hit;
  cache.set(key, IN_PROGRESS);
  try {
    const v = compute();
    if (inst.transient) cache.delete(key); // Assignment may change the next value.
    else cache.set(key, v);
    return v;
  } catch (e) {
    cache.delete(key);
    throw e;
  }
}

/** Resolve references in a stored attribute value against the model. */
export function resolve(model: Model | undefined, v: Value): Value {
  if (v instanceof Ref) return model?.get(v.id);
  if (v instanceof Typed) {
    const value = resolve(model, v.value);
    if (model && isAggregate(value)) applyAggregateType(model.schema, { k: 'named', name: v.type }, value);
    return value === v.value ? v : new Typed(v.type, value);
  }
  if (v === DERIVED) return undefined;
  if (isAggregate(v)) {
    let out: Aggregate | undefined;
    for (let i = 0; i < v.length; i++) {
      const r = resolve(model, v[i]);
      if (r !== v[i] && !out) out = v.slice(0, i);
      if (out) out.push(r);
    }
    return out ? copyAggregateMetadata(v, out) : v;
  }
  return v;
}

function applyAggregateType(schema: SchemaRuntime | undefined, type: TypeRef, value: Value): void {
  if (value instanceof Typed) {
    applyAggregateType(schema, { k: 'named', name: value.type }, value.value);
    return;
  }
  if (!isAggregate(value)) return;
  const aggregate = type.k === 'aggregate' ? type : schema?.aggregateType(type);
  if (!aggregate) return;
  if (aggregate.of.k === 'aggregate' || aggregate.of.k === 'named') {
    for (const item of value) applyAggregateType(schema, aggregate.of, item);
  }
  if (aggregate.kind === 'ARRAY' && aggregate.low !== undefined) withLowerBound(value, aggregate.low);
  markAggregate(value, aggregate.kind, { type: aggregate.of, schema });
}

/** `base.Name`, with `name` upper-cased by the compiler. */
export function attr(base: Value, name: string, group?: string): Value {
  base = unwrapValue(base);
  if (!(base instanceof EntityInstance)) return undefined;
  const slot = base.entity.slot(name, group);
  if (!slot) return undefined;
  switch (slot.k) {
    case 'explicit': {
      const raw = base.attributes[slot.index];
      const read = () => {
        const value = base.transient ? raw : resolve(base.model, raw);
        if (isAggregate(value) && base.model) applyAggregateType(base.model.schema, slot.attribute.type, value);
        return value;
      };
      // Standalone callers can mutate a resolved list. Never share it with a validation.
      if (base.model && !base.transient && isAggregate(unwrapValue(raw)) && validating.has(base.model)) {
        return memoized(base, slot.attribute, read);
      }
      return read();
    }
    case 'derived': {
      const fn = slot.fn;
      const model = base.model;
      if (!model) return undefined;
      const qualified = `${slot.owner}.${name.toUpperCase()}`;
      if (!fn) throw new EvaluationError(`No compiled DERIVE expression for ${qualified}`);
      return memoized(base, qualified, () => fn(base, model));
    }
    case 'inverse': {
      const model = base.model;
      if (!model || base.transient) return slot.inverse.aggregate ? [] : undefined;
      const inv = slot.inverse;
      return memoized(base, inv, () => {
        const found = model.inverse(base, inv);
        if (!inv.aggregate) return found[0];
        return markAggregate(found, inv.aggregate);
      });
    }
  }
}

function unwrapValue(base: Value): Value {
  while (base instanceof Typed) base = base.value;
  return base;
}

/** `base[i]`, honouring the aggregate's lower index bound. */
export function index(base: Value, i: Value): Value {
  const b = unwrapValue(base);
  const k = int(i);
  if (k === undefined) return undefined;
  if (typeof b === 'string') {
    if (k < 1 || k > b.length) return undefined;
    let position = 1;
    for (const character of b) {
      if (position++ === k) return character;
    }
    return undefined;
  }
  if (!isAggregate(b)) return undefined;
  return b[k - lowerBound(b)];
}

/** `base[lo:hi]` on strings and aggregates. */
export function slice(base: Value, lo: Value, hi: Value): Value {
  const b = unwrapValue(base);
  const l = int(lo);
  const h = int(hi);
  if (l === undefined || h === undefined) return undefined;
  if (typeof b === 'string') {
    const chars = Array.from(b);
    return l >= 1 && l <= h && h <= chars.length ? chars.slice(l - 1, h).join('') : undefined;
  }
  if (!isAggregate(b)) return undefined;
  const base0 = lowerBound(b);
  return l >= base0 && l <= h && h - base0 < b.length ? b.slice(l - base0, h - base0 + 1) : undefined;
}

const GENERIC: TypeRef = { k: 'generic' };
const GENERIC_SET: TypeRef = { k: 'aggregate', kind: 'SET', optional: false, unique: true, of: GENERIC };

/** Validate before copying or publishing the value, including nested aggregate declarations. */
function storedValue(model: Model | undefined, type: TypeRef, v: Value, optional: boolean, target: string): Value {
  if (v === undefined ? !optional : !conforms(model, v, type, true)) {
    throw new EvaluationError(`invalid value stored in ${target}`);
  }
  const copy = copyValue(v);
  applyAggregateType(model?.schema, type, copy);
  return copy;
}

function checkStored(model: Model | undefined, entityName: string, attribute: AttributeMeta, v: Value): Value {
  return storedValue(model, attribute.type, v, attribute.optional, `${entityName}.${attribute.name}`);
}

/** An EXPRESS entity constructor `Entity(args)`: a transient instance with the entity's own attributes set. */
export function construct(m: Model, entityName: string, args: Value[]): Value {
  const entity = m.schema.entity(entityName);
  if (!entity) throw new EvaluationError(`unknown entity ${entityName}`);
  const values: Value[] = new Array(entity.attributes.length).fill(undefined);
  let k = 0;
  for (let i = 0; i < entity.attributes.length; i++) {
    const a = entity.attributes[i];
    if (a.declaredBy !== entity.name) continue;
    values[i] = checkStored(m, entity.name, a, args[k++]);
  }
  return new EntityInstance(m, -1, entity, values, true);
}

/** `a || b || ...`: merge partial entity values into one complex instance of the most specific type. */
export function complex(m: Model, parts: Value[]): Value {
  const instances = parts.filter((p): p is EntityInstance => p instanceof EntityInstance);
  if (instances.length !== parts.length || instances.length === 0) return undefined;
  const leaf = instances.find((p) => instances.every((q) => p.entity.isA(q.entity.upper)));
  if (!leaf) throw new EvaluationError(`no common leaf type among ${instances.map((p) => p.entity.name).join(', ')}`);
  const values = [...leaf.attributes];
  for (const part of instances) {
    if (part === leaf) continue;
    // Each declaration contributes a contiguous block in declaration order.
    // Its offset in a multiple-parent leaf can differ from its offset in the part.
    let target = leaf.entity.attributes.findIndex(a => a.declaredBy === part.entity.name);
    part.entity.attributes.forEach((a, i) => {
      if (a.declaredBy !== part.entity.name) return;
      const attribute = leaf.entity.attributes[target];
      values[target++] = checkStored(m, leaf.entity.name, attribute, part.attributes[i]);
    });
  }
  return new EntityInstance(m, -1, leaf.entity, values, true);
}

/** A defined-type constructor `IfcLabel(v)`. */
export function typed(m: Model | undefined, typeName: string, v: Value): Value {
  if (v === undefined) return undefined;
  const inner = v instanceof Typed ? v.value : v;
  const type: TypeRef = { k: 'named', name: typeName };
  const value = m?.schema.aggregateType(type) ? storedValue(m, type, inner, false, typeName) : inner;
  return new Typed(m?.schema.canonicalName(typeName) ?? typeName, value);
}

/** Aggregates are values in EXPRESS: assignment copies them. */
export function assign(v: Value, type?: TypeRef, model?: Model): Value {
  return storedValue(model, type ?? GENERIC, v, true, 'local variable');
}

/** Assign to a SET only when its members satisfy the declared uniqueness constraint. */
export function assignSet(v: Value, type: TypeRef = GENERIC_SET, model?: Model): Value {
  const raw = unwrapValue(v);
  const copy = storedValue(model, type, raw, true, 'SET variable');
  return isAggregate(copy) ? markSet(copy) : copy;
}

/** Apply a DERIVE or FUNCTION declaration to a fresh value, including nested aggregates. */
export function aggregateResult(value: Value, kinds: readonly AggregateKind[]): Value {
  function annotate(v: Value, level: number): Value {
    if (level === kinds.length || !isAggregate(v)) return v;
    const out = copyAggregateMetadata(v, v.map(item => annotate(item, level + 1)));
    const kind = aggregateKind(v, kinds[level]);
    if (kind === 'SET' && !uniqueAggregate(out)) throw new EvaluationError('duplicate member in SET initializer');
    return markAggregate(out, kind);
  }
  return annotate(value, 0);
}

/** CASE on an indeterminate selector cannot pick a branch; IfcOpenShell fails the rule there. */
export function caseSelector(v: Value): Value {
  if (v === undefined) throw new EvaluationError('CASE selector is indeterminate');
  return v;
}

/** Assign to a variable declared `ARRAY [low:...]`, so later indexing uses that base. */
export function assignArray(v: Value, low: Value, high?: Value): Value {
  const l = int(low);
  const type: TypeRef = { k: 'aggregate', kind: 'ARRAY', low: l, high: int(high), optional: false, unique: false, of: GENERIC };
  const copy = storedValue(undefined, type, v, true, 'ARRAY variable');
  return isAggregate(copy) && l !== undefined ? withLowerBound(copy, l) : copy;
}

export function setAttr(base: Value, name: string, v: Value, group?: string): void {
  base = unwrapValue(base);
  if (!(base instanceof EntityInstance)) throw new EvaluationError(`assignment to attribute ${name} of a non-entity`);
  if (!base.transient) throw new EvaluationError(`assignment to attribute ${name} of model instance ${base}`);
  const slot = base.entity.slot(name, group);
  if (slot?.k !== 'explicit') throw new EvaluationError(`assignment to non-explicit attribute ${name}`);
  base.attributes[slot.index] = checkStored(base.model, base.entity.name, slot.attribute, v);
}

function indexOffset(base: Value, i: Value): number {
  const k = int(i);
  if (!isAggregate(base) || k === undefined) throw new EvaluationError('indexed assignment outside an aggregate');
  const low = lowerBound(base);
  const offset = k - low;
  if (offset < 0 || offset >= base.length) throw new EvaluationError(`index ${k} outside aggregate bounds [${low}:${low + base.length - 1}]`);
  return offset;
}

/** Build the candidate for a nested write before its owner checks the entire declaration. */
export function withIndex(base: Value, indices: Value[], value: Value): Value {
  function copyPath(current: Value, level: number): Value {
    if (current instanceof Typed) return new Typed(current.type, copyPath(current.value, level));
    if (!isAggregate(current)) throw new EvaluationError('indexed assignment outside an aggregate');
    const offset = indexOffset(current, indices[level]);
    const copy = copyAggregateMetadata(current, current.slice());
    copy[offset] = level + 1 === indices.length ? value : copyPath(current[offset], level + 1);
    return copy;
  }
  return copyPath(base, 0);
}

export function setIndex(base: Value, i: Value, v: Value, optionalElement = false, elementType: TypeRef = GENERIC, model?: Model, unique = false): void {
  base = unwrapValue(base);
  if (!isAggregate(base)) throw new EvaluationError('indexed assignment outside an aggregate');
  const offset = indexOffset(base, i);
  const value = storedValue(model, elementType, v, optionalElement, 'aggregate element');
  if (unique || isSet(base)) {
    const candidate = base.slice();
    candidate[offset] = value;
    if (!uniqueAggregate(candidate, elementType, model?.schema)) throw new EvaluationError('duplicate value stored in a unique aggregate');
  }
  base[offset] = value;
}
