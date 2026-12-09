/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { ModelChangeReceipt } from '@/lib/actions/model-change-commit';
import type { ToolHost } from '../types';
import { unavailable } from './refusals';

/** Lazily initialize per-host state and clean it up once when the host's lifetime aborts. */
export function createHostState<T>(create: () => T, onAbort?: (state: T) => void): (host: ToolHost) => T {
  const hosts = new WeakMap<ToolHost, T>();
  return (host: ToolHost): T => {
    let state = hosts.get(host);
    if (!state) {
      state = create();
      hosts.set(host, state);
      const owned = state;
      if (onAbort) host.lifetimeSignal?.addEventListener('abort', () => onAbort(owned), { once: true });
    }
    return state;
  };
}

/**
 * Make room for one more host-owned handle (run, candidate) by dropping the oldest
 * one `canEvict` allows. Agents rarely free handles, so a hard cap would lock the
 * host out. The cap is soft: handles `canEvict` pins can keep the map above it.
 */
export function evictOldest<K, V>(handles: Map<K, V>, cap: number, canEvict: (handle: V) => boolean = () => true): void {
  for (const [key, handle] of handles) {
    if (handles.size < cap) return;
    if (canEvict(handle)) handles.delete(key);
  }
}

/**
 * Store `value` under `token` for the caller, and register its removal for when the caller never receives the result
 * (the executor runs it). `keep` spares an entry that has since been applied; `release` frees what it holds.
 */
export function retainCandidate<V>(c: { retain(undo: () => void): void }, store: Map<string, V>, token: string, value: V,
  { keep, release }: { keep?: (value: V) => boolean; release?: (value: V) => void } = {}): void {
  store.set(token, value);
  c.retain(() => {
    const entry = store.get(token);
    if (entry === undefined || keep?.(entry)) return;
    store.delete(token); release?.(entry);
  });
}

/**
 * Make room for `count` more reviewed candidates (one by default). Every admission site answers one question, `canApply`: could this
 * candidate still apply (or, once applied, replay)? Those that cannot are dropped and `release`d. Of the rest, only
 * `pending` ones count against `cap`, and a host full of them is refused with `refusal`; the others share the cap
 * and the oldest goes first. Call it again after any await: a concurrent prepare may have taken the room. With `evict`
 * false it only checks: a prepare checks before its own work and evicts once the new candidate is ready, so a prepare
 * that then fails has taken no settled candidate's place.
 */
export function admitCandidate<K, V>(handles: Map<K, V>, { cap, refusal, pending, canApply, release = () => {}, count = 1, evict = true }: {
  cap: number; refusal: string; pending: (value: V) => boolean; canApply: (value: V) => boolean; release?: (value: V) => void; count?: number; evict?: boolean;
}): void {
  let open = 0;
  for (const [key, value] of handles) {
    if (canApply(value)) { if (pending(value)) open++; continue; }
    handles.delete(key);
    try { release(value); } catch (error) { console.warn('[viewer operations] Releasing a stale candidate failed:', error); }
  }
  // Refused before any candidate that can still apply is evicted (only stale ones are gone by now).
  if (open + count > cap) throw unavailable(refusal);
  if (!evict) return;
  for (const [key, value] of handles) {
    if (handles.size + count <= cap) break;
    if (!pending(value)) handles.delete(key);
  }
}

/**
 * The one staleness test every admission site passes as `canApply`: a candidate can still apply while the model it
 * was prepared on is loaded with the same store (the host's model list also covers the single-model session) and it
 * either already applied (a replay) or is `unchanged` since its prepare, by the same permanent check its own apply
 * makes. Temporary refusals such as Edit mode being off are not staleness, so they keep the candidate.
 */
export function candidateStillApplies(host?: ToolHost) {
  const live = host ? new Map(host.models().map(model => [model.id, model.store])) : null;
  return (applied: boolean, unchanged: () => boolean, bound?: { modelId: string; store: unknown }): boolean =>
    (!live || !bound || live.get(bound.modelId) === bound.store) && (applied || unchanged());
}

/** Where an applied candidate's receipt is. Absent: nothing the library holds (not applied, or its write failed
 * before the library recorded it), so a replay puts it. `writing`: a write in flight, which a replay shares.
 * `handed-off`: the library took it, as an unsaved draft only its `retry` writes again, or dropped it since (a restore),
 * and then a replay writes nothing. `saved`: done. */
export type ReceiptPersistence = { state: 'writing'; write: Promise<boolean> } | { state: 'handed-off' } | { state: 'saved' };
export interface ReceiptHolder { persistence?: ReceiptPersistence }
const SAVED: ReceiptPersistence = { state: 'saved' }, HANDED_OFF: ReceiptPersistence = { state: 'handed-off' };
/** Admission may evict a candidate once the library took its receipt: the library owns it from then on, and a replay
 * would never write it again. A write still in flight keeps its candidate until it settles. */
export const libraryHoldsReceipt = (holder: ReceiptHolder) => holder.persistence?.state === 'handed-off' || holder.persistence?.state === 'saved';

/**
 * Save an applied candidate's receipt. A saved one is never written again, so a replay never overwrites the library
 * row the Changes panel has since marked undone. A draft the library holds is written only through its `retry`, which
 * saves the library's latest draft (an undone mark included), never this receipt again. Each write ends in the state
 * the library reports for the receipt, so a failure at any point leaves a state the next replay can act on.
 */
export function persistReceipt(holder: ReceiptHolder, receipt: ModelChangeReceipt): Promise<boolean> {
  const before = holder.persistence;
  if (before?.state === 'writing') return before.write;
  if (before?.state === 'saved') return Promise.resolve(true);
  const write = import('@/lib/actions/receipts').then(async ({ modelChangeLibrary, useModelChangeReceipts }) => {
    // A restore resets every item status, so a receipt with none that the library lists was read back from storage.
    const status = () => {
      const { status: { items }, entries } = useModelChangeReceipts.getState();
      return items[receipt.id] ?? (entries.some(entry => entry.id === receipt.id) ? 'saved' : undefined);
    };
    // A write that saved is done, even while a newer write of the same row (the panel's undo) is still in flight.
    // Once handed off, the library owns the receipt: if it later drops it (a restore), a replay never puts it back.
    const settle = (saved = false) => {
      const now = status();
      holder.persistence = saved || now === 'saved' ? SAVED : now !== undefined || before?.state === 'handed-off' ? HANDED_OFF : undefined;
      return holder.persistence === SAVED;
    };
    try {
      if (before?.state !== 'handed-off') return settle(await modelChangeLibrary.put(receipt.id, receipt));
      // Retry only a draft the library still has (a restore may have dropped it); the panel's Retry may have saved it.
      const now = status();
      if (now !== undefined && now !== 'saved') await modelChangeLibrary.retry();
      return settle();
    } catch (error) { settle(); throw error; }
  }, (error: unknown) => { holder.persistence = before; throw error; });
  holder.persistence = { state: 'writing', write };
  return write;
}
