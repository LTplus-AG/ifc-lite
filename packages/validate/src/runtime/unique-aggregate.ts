/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityInstance } from './instance.js';
import type { TypeRef } from './schema-meta.js';
import type { SchemaRuntime } from './schema-runtime.js';
import { aggregateKind, StepInteger, StepReal, Typed, type Value } from './values.js';

/** Compare nested aggregates using their declaration and entities using instance identity. */
export function uniqueAggregate(items: Value[], type?: TypeRef, schema?: SchemaRuntime): boolean {
  const identities = new Map<EntityInstance, number>();
  function key(value: Value, declared?: TypeRef): unknown {
    if (value instanceof EntityInstance) {
      if (!identities.has(value)) identities.set(value, identities.size);
      return { instance: identities.get(value) };
    }
    if (value instanceof StepInteger || value instanceof StepReal) return value.value;
    if (typeof value === 'symbol') return { logical: String(value) };
    if (value instanceof Typed) {
      if (declared?.k === 'simple') return key(value.value, declared);
      const inner = key(value.value, { k: 'named', name: value.type });
      return inner === undefined ? undefined : { type: value.type.toUpperCase(), value: inner };
    }
    if (!Array.isArray(value)) return value;
    const aggregate = declared?.k === 'aggregate' ? declared : schema?.aggregateType(declared);
    const children = value.map(member => key(member, aggregate?.of));
    // An indeterminate comparison cannot establish that two members are duplicates.
    if (children.includes(undefined)) return undefined;
    const kind = !aggregate || aggregate.kind === 'AGGREGATE' ? aggregateKind(value) : aggregate.kind;
    if (kind === 'SET' || kind === 'BAG') {
      return children.sort((a, b) => {
        const left = JSON.stringify(a), right = JSON.stringify(b);
        return left < right ? -1 : left > right ? 1 : 0;
      });
    }
    return children;
  }
  // Two tagged alternatives retain their type, while a bare member may equal
  // the payload of either. Index bare values separately for that comparison.
  if (items.some(item => item instanceof Typed)) {
    const bare = new Set(items.flatMap(item => {
      const value = item instanceof Typed ? undefined : key(item, type);
      return value === undefined ? [] : [JSON.stringify(value)];
    }));
    if (bare.size && items.some(item => item instanceof Typed && bare.has(JSON.stringify(key(item.value, type))))) return false;
  }
  const seen = new Set<string>();
  for (const item of items) {
    const normalized = key(item, type);
    if (normalized === undefined) continue;
    const member = JSON.stringify(normalized);
    if (seen.has(member)) return false;
    seen.add(member);
  }
  return true;
}
