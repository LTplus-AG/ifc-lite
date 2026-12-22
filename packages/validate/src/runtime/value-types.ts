/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Check a value against its EXPRESS declaration. STEP records retain token kinds
 * and reference IDs. Compiled expressions also carry resolved entity instances,
 * native numeric results and the index bounds of declared ARRAY values.
 */

import { EntityInstance } from './instance.js';
import { isDetachedModel } from './model.js';
import type { Model } from './model.js';
import type { TypeRef } from './schema-meta.js';
import { LOWER_BOUND, BinaryValue, EnumValue, Ref, StepInteger, StepReal, Typed, UNKNOWN, type Value } from './values.js';

import { uniqueAggregate } from './unique-aggregate.js';

/** STEP, assignment and generated authoring schemas share the same character and bit units. */
export function conformsText(kind: 'STRING' | 'BINARY', text: string, width?: number, fixed = false): boolean {
  if (kind === 'BINARY' && !/^(?:0|1[0-7]|2[0-3]|3[01])[0-9a-f]*$/i.test(text)) return false;
  if (width === undefined) return true;
  let length = 0;
  if (kind === 'STRING') {
    // A surrogate pair counts once. Lone surrogates each count once, as in the string iterator.
    for (let i = 0; i < text.length; i++) {
      if (++length > width) return false;
      const codePoint = text.codePointAt(i);
      if (codePoint !== undefined && codePoint > 0xffff) i++;
    }
  } else {
    length = (text.length - 1) * 4 - Number(text[0]);
  }
  return fixed ? length === width : length <= width;
}

export function conforms(m: Model | undefined, v: Value, type: TypeRef, express = false): boolean {
  switch (type.k) {
    case 'generic':
      return true;
    case 'simple':
      if (express && v instanceof Typed) v = v.value;
      switch (type.name) {
        case 'REAL': return (express && v instanceof StepInteger) || v instanceof StepReal || typeof v === 'number';
        case 'INTEGER': return v instanceof StepInteger || (express && Number.isInteger(v));
        case 'NUMBER': return v instanceof StepReal || typeof v === 'number' || v instanceof StepInteger;
        case 'BOOLEAN': return typeof v === 'boolean';
        case 'LOGICAL': return typeof v === 'boolean' || v === UNKNOWN;
        case 'STRING': return typeof v === 'string' && conformsText('STRING', v, type.width, type.fixed);
        case 'BINARY': return v instanceof BinaryValue && conformsText('BINARY', v.hex, type.width, type.fixed);
      }
      return false;
    case 'aggregate': {
      if (express && v instanceof Typed) v = v.value;
      if (!Array.isArray(v)) return false;
      if (type.kind === 'ARRAY') {
        if (express && v[LOWER_BOUND] !== undefined && type.low !== undefined && v[LOWER_BOUND] !== type.low) return false;
        if (type.low !== undefined && type.high !== undefined && v.length !== type.high - type.low + 1) return false;
      } else if (v.length < (type.low ?? 0) || (type.high !== undefined && v.length > type.high)) return false;
      if ((type.kind === 'SET' || type.unique) && !uniqueAggregate(v, type.of, m?.schema)) return false;
      for (const item of v) {
        if (item === undefined ? !(type.kind === 'ARRAY' && type.optional) : !conforms(m, item, type.of, express)) return false;
      }
      return true;
    }
    case 'named':
      return !!m && conformsToNamed(m, v, type.name, express);
  }
}

function conformsToNamed(m: Model, v: Value, name: string, express: boolean): boolean {
  const schema = m.schema;
  const entity = schema.entity(name);
  if (entity) {
    if (express && v instanceof EntityInstance) return v.entity.isA(entity.upper);
    if (!(v instanceof Ref)) return false;
    const target = m.entityOf(v.id);
    // An authoring refinement has no population to resolve its references
    // against. Its Zod schema already checked that this value is a reference.
    return target ? target.isA(entity.upper) : isDetachedModel(m);
  }
  const t = schema.type(name);
  if (!t) return false;
  switch (t.kind) {
    case 'enum':
      return v instanceof EnumValue && t.items.includes(v.name);
    case 'defined': {
      const underlying = schema.underlyingType(t.underlying);
      return underlying !== undefined && conforms(m, v, underlying, express);
    }
    case 'select': {
      const members = schema.selectMembers(t.name);
      if (express && v instanceof EntityInstance) return members.has(v.entity.upper);
      if (v instanceof Ref) {
        const target = m.entityOf(v.id);
        return target ? members.has(target.upper) : isDetachedModel(m);
      }
      if (!(v instanceof Typed)) return false;
      const upper = v.type.toUpperCase();
      if (!members.has(upper)) return false;
      const decl = schema.type(v.type);
      if (decl?.kind === 'defined') return !(v.value instanceof Typed) && conforms(m, v.value, decl.underlying, express);
      if (decl?.kind === 'enum') return v.value instanceof EnumValue && decl.items.includes(v.value.name);
      return false;
    }
  }
}
