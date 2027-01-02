/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

type SnapshotWork =
  | { kind: 'map'; source: Map<unknown, unknown>; target: Map<unknown, unknown> }
  | { kind: 'set'; source: Set<unknown>; target: Set<unknown> }
  | { kind: 'object'; source: object; target: object };

function cloneShell(value: unknown, seen: WeakMap<object, unknown>, stack: SnapshotWork[]): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  if (value instanceof ArrayBuffer) {
    const copy = value.slice(0); seen.set(value, copy); return copy;
  }
  if (ArrayBuffer.isView(value)) {
    const buffer = new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice().buffer;
    const Constructor = value.constructor as new (buffer: ArrayBuffer) => ArrayBufferView;
    const copy = new Constructor(buffer); seen.set(value, copy); return copy;
  }
  if (value instanceof Date) { const copy = new Date(value.getTime()); seen.set(value, copy); return copy; }
  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>(); seen.set(value, copy);
    stack.push({ kind: 'map', source: value, target: copy });
    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set<unknown>(); seen.set(value, copy);
    stack.push({ kind: 'set', source: value, target: copy });
    return copy;
  }
  const copy: object = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value));
  seen.set(value, copy);
  stack.push({ kind: 'object', source: value, target: copy });
  return copy;
}

/** Own composed JSON facts without invoking accessors on uninterpreted values. */
export function snapshotAttribute(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
  const stack: SnapshotWork[] = [];
  const root = cloneShell(value, seen, stack);
  while (stack.length > 0) {
    const work = stack.pop()!;
    if (work.kind === 'map') {
      for (const [key, item] of work.source) {
        work.target.set(cloneShell(key, seen, stack), cloneShell(item, seen, stack));
      }
    } else if (work.kind === 'set') {
      for (const item of work.source) {
        work.target.add(cloneShell(item, seen, stack));
      }
    } else {
      for (const key of Reflect.ownKeys(work.source)) {
        const descriptor = Object.getOwnPropertyDescriptor(work.source, key);
        if (!descriptor) continue;
        if ('value' in descriptor) descriptor.value = cloneShell(descriptor.value, seen, stack);
        Object.defineProperty(work.target, key, descriptor);
      }
    }
  }
  return root;
}
