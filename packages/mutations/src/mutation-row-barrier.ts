/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight observation barrier for stored `Mutation` journal rows (#15403).
 *
 * Preserves live-row mutability required by existing journal consumers (such as
 * additive snapshot metadata and configurable property spies) while advancing
 * `journalRewriteCount` whenever a caller edits any index-relevant field
 * (`type`, `entityId`, `attributeName`, `oldValue`, `newValue`) and freezing
 * nested `oldValue`/`newValue` containers once on write.
 */

import type { Mutation } from './types.js';

const WATCHED_KEYS = ['type', 'entityId', 'attributeName', 'oldValue', 'newValue'] as const;
const rowObserverKey = Symbol('mutationRowObserver');
type ObservedRow = Mutation & { [rowObserverKey]?: { onMutate: () => void; getters: Partial<Record<PropertyKey, () => unknown>> } };

function freezeNested(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  const known = seen.get(value);
  if (known) return known;
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) out[i] = freezeNested(value[i], seen);
    return Object.freeze(out);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const k of Object.keys(value)) out[k] = freezeNested((value as Record<string, unknown>)[k], seen);
  return Object.freeze(out);
}

/** Cooperative cloning may unwrap our own journal-row barrier, never a caller getter. */
export function mutationRowData(
  object: object,
  key: PropertyKey,
  descriptor: PropertyDescriptor | undefined,
): PropertyDescriptor | undefined {
  const obs = Object.hasOwn(object, rowObserverKey) ? (object as ObservedRow)[rowObserverKey] : undefined;
  const ownGet = obs?.getters[key];
  return ownGet && descriptor?.get === ownGet ? { value: ownGet() } : undefined;
}

/** Observe index-relevant mutations on a stored journal row without altering its enumerable shape. */
export function observeMutationRow(row: Mutation, onMutate: () => void): Mutation {
  const obs = row as ObservedRow;
  if (obs[rowObserverKey]) { obs[rowObserverKey].onMutate = onMutate; return row; }
  const getters: Partial<Record<PropertyKey, () => unknown>> = {};
  const slot = { onMutate, getters };
  Object.defineProperty(obs, rowObserverKey, { value: slot, enumerable: false, configurable: true });
  for (const key of WATCHED_KEYS) {
    const desc = Object.getOwnPropertyDescriptor(row, key);
    if (desc && !desc.configurable) continue;
    let present = Boolean(desc);
    let val: unknown = present ? Reflect.get(row, key) : undefined;
    if ((key === 'oldValue' || key === 'newValue') && val && typeof val === 'object') val = freezeNested(val);
    const get = () => val;
    getters[key] = get;
    Object.defineProperty(row, key, {
      configurable: true,
      enumerable: present,
      get,
      set(next: unknown) {
        val = (key === 'oldValue' || key === 'newValue') && next && typeof next === 'object' ? freezeNested(next) : next;
        if (!present) { present = true; Object.defineProperty(row, key, { enumerable: true }); }
        slot.onMutate();
      },
    });
  }
  return row;
}
