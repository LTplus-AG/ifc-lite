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
const deeplyFrozen = new WeakSet<object>();
type ObservedRow = Mutation & {
  [rowObserverKey]?: {
    onMutate: () => void;
    onUntrusted?: () => void;
    getters: Partial<Record<PropertyKey, () => unknown>>;
    lockEntityId?: () => void;
  };
};

/** True when `value` is a primitive or an object recursively cloned and frozen by `freezeNested`. */
export function isDeeplyFrozen(value: unknown): boolean {
  return !value || typeof value !== 'object' || deeplyFrozen.has(value);
}

function freezeNested(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
  if (!value || typeof value !== 'object' || deeplyFrozen.has(value)) return value;
  const known = seen.get(value);
  if (known) return known;
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) out[i] = freezeNested(value[i], seen);
    deeplyFrozen.add(out);
    return Object.freeze(out);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const k of Object.keys(value)) out[k] = freezeNested((value as Record<string, unknown>)[k], seen);
  deeplyFrozen.add(out);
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
export function observeMutationRow(row: Mutation, onMutate: () => void, onUntrusted?: () => void): Mutation {
  const obs = row as ObservedRow;
  if (obs[rowObserverKey]) {
    obs[rowObserverKey].onMutate = onMutate;
    obs[rowObserverKey].onUntrusted = onUntrusted;
    return row;
  }
  const getters: Partial<Record<PropertyKey, () => unknown>> = {};
  const slot: NonNullable<ObservedRow[typeof rowObserverKey]> = { onMutate, onUntrusted, getters };
  Object.defineProperty(obs, rowObserverKey, { value: slot, enumerable: false, configurable: true });
  const isCreateRow = row.type === 'CREATE_ENTITY';
  const install = (key: (typeof WATCHED_KEYS)[number], configurable: boolean): void => {
    const desc = Object.getOwnPropertyDescriptor(row, key);
    if (desc && !desc.configurable) {
      if (desc.get !== getters[key] && (desc.writable || desc.get)) slot.onUntrusted?.();
      return;
    }
    const present = Boolean(desc);
    let val: unknown = present ? Reflect.get(row, key) : undefined;
    if ((key === 'oldValue' || key === 'newValue') && val && typeof val === 'object') val = freezeNested(val);
    const get = () => val;
    getters[key] = get;
    const set = (next: unknown) => {
      val = (key === 'oldValue' || key === 'newValue') && next && typeof next === 'object' ? freezeNested(next) : next;
      if (key === 'type' && next !== 'CREATE_ENTITY') slot.lockEntityId?.();
      slot.onMutate();
    };
    Object.defineProperty(row, key, { configurable, enumerable: present, get, set });
  };
  for (const key of WATCHED_KEYS) {
    // Keep `entityId` configurable only on `CREATE_ENTITY` rows (so read-count spies work) until/unless `type` changes;
    // all other watched fields are non-configurable so `delete row.oldValue` cannot strip the setter (#15403).
    const configurable = key === 'entityId' && isCreateRow;
    if (configurable) {
      slot.lockEntityId = () => {
        slot.lockEntityId = undefined;
        const cur = Object.getOwnPropertyDescriptor(row, 'entityId');
        if (cur && !cur.configurable) {
          if (cur.get !== getters.entityId && (cur.writable || cur.get)) slot.onUntrusted?.();
        } else if (cur && cur.get === getters.entityId) {
          Object.defineProperty(row, 'entityId', { configurable: false });
        } else {
          install('entityId', false);
        }
      };
    }
    install(key, configurable);
  }
  return row;
}
