/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';

type Read = { read: () => unknown; value: string | undefined };
type Entry = { revision: number; input: string | undefined; reads: Map<string, Read>; value: unknown };
const ROOT_TYPES = new Set([
  'IFCBUILDINGSTOREY', 'IFCGRID', 'IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCWALLELEMENTEDCASE',
  'IFCCURTAINWALL', 'IFCVIRTUALELEMENT', 'IFCPLATE', 'IFCMEMBER', 'IFCRAILING',
  'IFCRELAGGREGATES', 'IFCRELNESTS', 'IFCRELVOIDSELEMENT', 'IFCRELFILLSELEMENT',
  'IFCRELCONTAINEDINSPATIALSTRUCTURE',
]);
const models = new WeakMap<IfcDataStore, WeakMap<MutablePropertyView, Map<string | object, Entry>>>();

function signature(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item instanceof Map) return [...item];
    if (item instanceof Set) return [...item];
    return item;
  });
}

/**
 * Read-only IFC derivations (#9296). Record the overlay reads made by the real
 * reader, including absent entities and placement/representation leaves. A
 * revision change checks those reads without parsing source bytes again.
 * Undo, skipHistory, atomic publication and remote writes all advance the
 * view revision, so this does not depend on viewer history or mutationVersion.
 * Source and view identities scope the cache; closing a model releases it.
 *
 * Unfiltered creation walks inspect class membership before reading payloads.
 * ROOT_TYPES covers the discovery classes of these UI readers. Point reads
 * still track ANY entity class. Retypes and inventory tombstones are conservative.
 * Callers must not mutate returned derived values or the supplied read view.
 * `input` is for state worked out from the whole overlay: its result is compared
 * instead of every overlay read behind it, so an unrelated edit still reuses.
 */
export function derivedState<T>(
  store: IfcDataStore,
  view: MutablePropertyView,
  key: string | object,
  derive: (tracked: MutablePropertyView) => T,
): T;
export function derivedState<T, I>(
  store: IfcDataStore,
  view: MutablePropertyView,
  key: string | object,
  derive: (tracked: MutablePropertyView, input: I) => T,
  input: () => I,
): T;
export function derivedState<T, I>(
  store: IfcDataStore,
  view: MutablePropertyView,
  key: string | object,
  derive: (tracked: MutablePropertyView, input: I) => T,
  input?: () => I,
): T {
  let views = models.get(store);
  if (!views) models.set(store, views = new WeakMap());
  let entries = views.get(view);
  if (!entries) views.set(view, entries = new Map());
  const revision = view.getMutationRevision();
  const previous = entries.get(key);
  if (previous?.revision === revision) return previous.value as T;
  const inputValue = input?.() as I;
  const inputSignature = signature(inputValue);
  if (previous && previous.input === inputSignature && [...previous.reads.values()].every(read => signature(read.read()) === read.value)) {
    previous.revision = revision;
    return previous.value as T;
  }
  const reads = new Map<string, Read>();
  const tracked = new Proxy(view, {
    get(target, name, receiver) {
      // Derived readers must record point dependencies. A persistent inventory
      // cursor could hide those reads and outlive this temporary proxy.
      if (name === 'trackEntityChanges') return undefined;
      const member: unknown = Reflect.get(target, name, receiver);
      if (typeof member !== 'function') return member;
      if (name === 'getMutationRevision') return member.bind(target);
      if (typeof name !== 'string' || !/^(get|read|is|has|peek)/.test(name)) {
        throw new Error(`Derived IFC state attempted non-read operation ${String(name)}`);
      }
      return (...args: unknown[]) => {
        const enumeration = /^(getNewEntitiesOfType|readNewEntitiesOfType|readNewEntityKinds|getNewEntitiesReferencing)$/.test(name);
        const allCreations = name === 'getNewEntities' || name === 'readNewEntities' || (name === 'readNewEntityKinds' && args[0] === undefined);
        const call = () => {
          // Borrow read-only snapshots rather than exposing mutable creation
          // rows to the next atomic transaction's external-write guard.
          const method = name === 'getNewEntity' ? target.readNewEntity
            : name === 'getNewEntities' ? target.readNewEntities
            : name === 'getNewEntitiesOfType' ? target.readNewEntitiesOfType : member;
          const result: unknown = Reflect.apply(method, target, args);
          return enumeration ? Array.from(result as Iterable<unknown>) : result;
        };
        const select = (result: unknown) => allCreations
          ? (result as Array<{ type: string }>).filter(row => ROOT_TYPES.has(row.type.toUpperCase()))
          : result;
        const result = call();
        const id = `${name}:${JSON.stringify(args)}`;
        // Save on each read: some results retain a reader that lazily reads
        // more records after derive returns (StoreyInventory).
        reads.set(id, { read: () => select(call()), value: signature(select(result)) });
        return result;
      };
    },
    set() { throw new Error('Derived IFC state is read-only'); },
  });
  const value = derive(tracked, inputValue);
  entries.set(key, { revision, input: inputSignature, reads, value });
  return value;
}
