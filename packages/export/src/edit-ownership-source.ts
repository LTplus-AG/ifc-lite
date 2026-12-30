/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a model's immutable source says about who references an id, cached per
 * store (#15459). A few ids are read by id. Once a class scope has used up its
 * read allowance, one full inverse answers the rest, so no number of ids can
 * cost more than the allowance, the lookup that used it up and one full scan.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { collectRefsInByteRange } from './reference-collector.js';
import { getCompleteEntityIndex, type CompleteEntityIndex } from './entity-iteration.js';
import {
  classRecords,
  filterRecordsByScope,
  idMatchesScope,
  type NormalizedClassScope,
  type ResolvedSourceRecord,
} from './edit-ownership-index.js';
import { canReadById, lookupSourceRefs, type EarlyStopSpec } from './edit-ownership-targeted.js';

/** One exact STEP class, or a test for the uppercase class name. */
export type ClassScope = string | ((sourceClass: string) => boolean);
type Scope = NormalizedClassScope | undefined;
type Inverse = Map<number, number[]>;
type ClassTest = Exclude<ClassScope, string>;

interface ScopeState {
  /** Every reference held by records of this scope, once built. */
  inverse?: Inverse;
  /** What reads by id have cost this scope, as a share of its allowance; from 1 on the inverse answers. */
  spent: number;
}

interface StoreRefCache {
  source: IfcDataStore['source'];
  primary: IfcDataStore['entityIndex']['byId'];
  deferred: IfcDataStore['deferredEntityIndex'];
  size: number;
  scopes: Map<string | undefined, ScopeState>;
  /** Weak: a test written inline for one call must not keep its scan for as long as the model is open. */
  testScopes: WeakMap<ClassTest, ScopeState>;
  /** All source referencers, of any class, of the ids read by id. */
  complete: Map<number, readonly ResolvedSourceRecord[]>;
  /** A few holders of ids that were only asked whether they are shared. */
  witnesses: Map<number, readonly number[]>;
}

const MAX_WITNESSES = 4;
const sourceReferences = new WeakMap<IfcDataStore, StoreRefCache>();

/** `stores.map(sourceReferencers)` passes an index and the array after the model. */
export const normalizeScope = (sourceClass: ClassScope | undefined): Scope => (
  typeof sourceClass === 'string' ? sourceClass.toUpperCase() : typeof sourceClass === 'function' ? sourceClass : undefined);

function getRefCache(store: IfcDataStore, index: CompleteEntityIndex): StoreRefCache {
  let cache = sourceReferences.get(store);
  // @raw-entity-enumeration-ok identity only, actual enumeration uses the complete index
  const primary = store.entityIndex.byId;
  if (!cache || cache.source !== store.source || cache.primary !== primary
    || cache.deferred !== store.deferredEntityIndex || cache.size !== index.size) {
    cache = {
      source: store.source, primary, deferred: store.deferredEntityIndex, size: index.size,
      scopes: new Map(), testScopes: new WeakMap(), complete: new Map(), witnesses: new Map(),
    };
    sourceReferences.set(store, cache);
  }
  return cache;
}

function scopeState(cache: StoreRefCache, scope: Scope): ScopeState {
  let state = typeof scope === 'function' ? cache.testScopes.get(scope) : cache.scopes.get(scope);
  if (!state) {
    state = { spent: 0 };
    if (typeof scope === 'function') cache.testScopes.set(scope, state);
    else cache.scopes.set(scope, state);
  }
  return state;
}

function sourceInverse(store: IfcDataStore, index: CompleteEntityIndex, state: ScopeState, scope: Scope): Inverse {
  if (state.inverse) return state.inverse;
  const inverse: Inverse = new Map();
  for (const [id, record] of scope === undefined ? index : classRecords(index, scope)) {
    for (const ref of new Set(collectRefsInByteRange(store.source, record.byteOffset, record.byteLength))) {
      if (ref === id) continue;
      const parents = inverse.get(ref) ?? [];
      parents.push(id);
      inverse.set(ref, parents);
    }
  }
  state.inverse = inverse;
  return inverse;
}

/** The answer the cache already holds, or undefined when the source has to be read. */
function cachedReferencers(cache: StoreRefCache, index: CompleteEntityIndex, scope: Scope, id: number): number[] | undefined {
  const own = scopeState(cache, scope).inverse;
  if (own) return [...(own.get(id) ?? [])];
  const every = cache.scopes.get(undefined)?.inverse;
  if (every) return (every.get(id) ?? []).filter((holder) => idMatchesScope(index, holder, scope));
  const records = cache.complete.get(id);
  return records && filterRecordsByScope(index, records, scope);
}

const hasWitness = (cache: StoreRefCache, index: CompleteEntityIndex, id: number, stop: EarlyStopSpec): boolean => (
  cache.witnesses.get(id)?.some((holder) => holder !== stop.knownHolderId && idMatchesScope(index, holder, stop.scope)) ?? false);

/** Read `targets` by id into the cache at the expense of `scopes`. False when one of them has no allowance left. */
function readTargets(
  store: IfcDataStore, index: CompleteEntityIndex, cache: StoreRefCache,
  targets: ReadonlyMap<number, EarlyStopSpec | undefined>, scopes: Iterable<Scope>,
): boolean {
  const states = Array.from(scopes, (scope) => scopeState(cache, scope));
  if (!canReadById(store.source) || states.some((state) => state.spent >= 1)) return false;
  const read = lookupSourceRefs(store.source, index, targets);
  if (!read) return false;
  for (const state of states) state.spent += read.spent;
  for (const [id, records] of read.complete) cache.complete.set(id, records);
  for (const [id, holder] of read.earlyWitnesses) {
    cache.witnesses.set(id, [...(cache.witnesses.get(id) ?? []).slice(1 - MAX_WITNESSES), holder]);
  }
  return true;
}

/** Source ids of `scope` that reference `id`, as a fresh array. */
export function sourceReferencersForId(store: IfcDataStore, scope: Scope, id: number): number[] {
  const index = getCompleteEntityIndex(store), cache = getRefCache(store, index);
  let answer = cachedReferencers(cache, index, scope, id);
  if (!answer && readTargets(store, index, cache, new Map([[id, undefined]]), [scope])) {
    answer = cachedReferencers(cache, index, scope, id);
  }
  return answer ?? [...(sourceInverse(store, index, scopeState(cache, scope), scope).get(id) ?? [])];
}

/**
 * True when a source entity of `sourceClass` other than `knownHolderId` references `targetId`.
 * Stops at the first one where the source can be read by id, so a point the whole file shares
 * costs one block (#15459).
 */
export function hasOtherSourceReferencer(
  store: IfcDataStore, targetId: number, knownHolderId: number, sourceClass?: ClassScope,
): boolean {
  const index = getCompleteEntityIndex(store), cache = getRefCache(store, index);
  const stop = { knownHolderId, scope: normalizeScope(sourceClass) };
  if (!cachedReferencers(cache, index, stop.scope, targetId) && (hasWitness(cache, index, targetId, stop)
    || (readTargets(store, index, cache, new Map([[targetId, stop]]), [stop.scope]) && hasWitness(cache, index, targetId, stop)))) {
    return true;
  }
  return sourceReferencersForId(store, stop.scope, targetId).some((id) => id !== knownHolderId);
}

/** How a target will be asked about: in which class scope, and whether any holder but one is enough to know. */
export interface PrefetchTarget {
  readonly sourceClass?: ClassScope;
  readonly knownHolderId?: number;
}

/** Read several targets in one pass when supported. Uncompressed sources build the cached reverse index on first use (#15459). */
export function prefetchSourceReferencers(store: IfcDataStore, targets: ReadonlyMap<number, PrefetchTarget>): void {
  if (!canReadById(store.source) || targets.size === 0) return;
  const index = getCompleteEntityIndex(store), cache = getRefCache(store, index);
  const missing = new Map<number, EarlyStopSpec | undefined>(), scopes = new Set<Scope>();
  for (const [id, { sourceClass, knownHolderId }] of targets) {
    const scope = normalizeScope(sourceClass);
    const stop = knownHolderId === undefined ? undefined : { knownHolderId, scope };
    if (cachedReferencers(cache, index, scope, id) || (stop && hasWitness(cache, index, id, stop))) continue;
    missing.set(id, stop);
    scopes.add(scope);
  }
  if (missing.size > 0) readTargets(store, index, cache, missing, scopes);
}
