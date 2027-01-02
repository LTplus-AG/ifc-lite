/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityChangeTracker, MutablePropertyView, NewEntity } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { PendingOverlay } from './overlay.js';

interface CachedOverlayEntry {
  readonly store: IfcDataStore;
  readonly tracker: EntityChangeTracker;
  revision: number;
  effectiveRevision: number;
  overlay: PendingOverlay | null;
  exposedSnapshots: Map<number, NewEntity | null> | null;
}

const cachedEntries = new WeakMap<MutablePropertyView, CachedOverlayEntry>();
const unsupportedTrackedViews = new WeakSet<MutablePropertyView>();
const UNREGISTERED_MUTATION_VIEW_ERROR = 'Unregistered mutation view.';
let nextEffectiveRevision = 1;

/** Iterative deep equality for frozen created-entity attribute snapshots (cycle-safe). */
function sameAttributeValue(left: unknown, right: unknown): boolean {
  const pending: Array<[unknown, unknown]> = [[left, right]];
  const visited = new WeakMap<object, WeakSet<object>>();
  while (pending.length > 0) {
    const [a, b] = pending.pop()!;
    if (Object.is(a, b)) continue;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    let matches = visited.get(a);
    if (matches?.has(b)) continue;
    if (!matches) {
      matches = new WeakSet();
      visited.set(a, matches);
    }
    matches.add(b);
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        pending.push([a[i], b[i]]);
      }
      continue;
    }
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.hasOwn(b, key)) return false;
      pending.push([(a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]]);
    }
  }
  return true;
}

function sameNewEntitySnapshot(prev: NewEntity | null | undefined, now: NewEntity | null): boolean {
  if (prev === undefined) return false;
  if (prev === null || now === null) return prev === now;
  return prev.expressId === now.expressId
    && prev.type === now.type
    && sameAttributeValue(prev.attributes, now.attributes);
}

function isUnregisteredMutationViewError(error: unknown): boolean {
  return error instanceof Error && error.message === UNREGISTERED_MUTATION_VIEW_ERROR;
}

function supportsTrackedBorrow(view: MutablePropertyView): boolean {
  return !unsupportedTrackedViews.has(view)
    && typeof view.getMutationRevision === 'function'
    && typeof view.trackEntityChanges === 'function'
    && typeof view.readNewEntity === 'function';
}

function disposeEntry(view: MutablePropertyView): void {
  const existing = cachedEntries.get(view);
  if (existing) {
    existing.tracker.dispose();
    cachedEntries.delete(view);
  }
}

function captureExposedSnapshots(
  view: MutablePropertyView,
  tracker: EntityChangeTracker,
): Map<number, NewEntity | null> | null {
  // First take() drains queued overlayChanged IDs; the immediate second take()
  // yields only created entity IDs whose mutable attributes array escaped.
  tracker.take();
  const exposed = tracker.take();
  if (exposed === null) return null;
  const snapshots = new Map<number, NewEntity | null>();
  for (const id of exposed) {
    snapshots.set(id, view.readNewEntity(id));
  }
  return snapshots;
}

function syncEntry(view: MutablePropertyView, store: IfcDataStore): CachedOverlayEntry | null {
  if (!view.hasPendingChanges()) {
    disposeEntry(view);
    return null;
  }
  const revision = view.getMutationRevision?.();
  if (typeof revision !== 'number' || !Number.isFinite(revision) || !supportsTrackedBorrow(view)) {
    disposeEntry(view);
    return null;
  }

  let entry = cachedEntries.get(view);
  if (entry && entry.store !== store) {
    disposeEntry(view);
    entry = undefined;
  }

  if (!entry) {
    let tracker: EntityChangeTracker | null = null;
    try {
      tracker = view.trackEntityChanges();
      const exposedSnapshots = captureExposedSnapshots(view, tracker);
      entry = {
        store,
        tracker,
        revision,
        effectiveRevision: ++nextEffectiveRevision,
        overlay: null,
        exposedSnapshots,
      };
      cachedEntries.set(view, entry);
      return entry;
    } catch (error) {
      tracker?.dispose();
      if (isUnregisteredMutationViewError(error)) {
        unsupportedTrackedViews.add(view);
        return null;
      }
      throw error;
    }
  }

  if (entry.revision !== revision) {
    entry.revision = revision;
    entry.effectiveRevision = ++nextEffectiveRevision;
    entry.overlay = null;
    entry.exposedSnapshots = captureExposedSnapshots(view, entry.tracker);
    return entry;
  }

  const dirty = entry.tracker.take();
  if (dirty === null || entry.exposedSnapshots === null) {
    entry.effectiveRevision = ++nextEffectiveRevision;
    entry.overlay = null;
    entry.exposedSnapshots = captureExposedSnapshots(view, entry.tracker);
    return entry;
  }

  if (dirty.size === 0) {
    if (entry.exposedSnapshots.size > 0) {
      entry.effectiveRevision = ++nextEffectiveRevision;
      entry.overlay = null;
      entry.exposedSnapshots.clear();
    }
    return entry;
  }

  let changed = dirty.size !== entry.exposedSnapshots.size;
  let nextSnapshots: Map<number, NewEntity | null> | null = null;
  for (const id of dirty) {
    const now = view.readNewEntity(id);
    if (!changed && !sameNewEntitySnapshot(entry.exposedSnapshots.get(id), now)) {
      changed = true;
    }
    if (changed) {
      if (!nextSnapshots) {
        nextSnapshots = new Map();
        for (const prevId of dirty) {
          if (prevId === id) break;
          nextSnapshots.set(prevId, entry.exposedSnapshots.get(prevId) ?? null);
        }
      }
      nextSnapshots.set(id, now);
    }
  }

  if (changed) {
    entry.effectiveRevision = ++nextEffectiveRevision;
    entry.overlay = null;
    entry.exposedSnapshots = nextSnapshots ?? new Map();
  }
  return entry;
}

export function getOrCreateCachedOverlay(
  view: MutablePropertyView | null,
  store: IfcDataStore,
  create: (view: MutablePropertyView, store: IfcDataStore) => PendingOverlay,
): PendingOverlay | null {
  if (!view || !view.hasPendingChanges()) {
    if (view) disposeEntry(view);
    return null;
  }
  const entry = syncEntry(view, store);
  if (!entry) return create(view, store);
  if (!entry.overlay) entry.overlay = create(view, store);
  return entry.overlay;
}

export function overlayRevisionFromView(
  view: MutablePropertyView | null,
  store: IfcDataStore,
  alreadySynced = false,
): number {
  if (!view) return -1;
  if (!view.hasPendingChanges()) {
    disposeEntry(view);
    if (unsupportedTrackedViews.has(view)) return NaN;
    const rev = view.getMutationRevision?.();
    return typeof rev === 'number' && Number.isFinite(rev) ? -(rev + 1) : NaN;
  }
  if (alreadySynced) {
    const existing = cachedEntries.get(view);
    if (existing && existing.store === store) return existing.effectiveRevision;
  }
  const entry = syncEntry(view, store);
  return entry ? entry.effectiveRevision : NaN;
}

export interface OverlayReadScope {
  overlay(): PendingOverlay | null;
  revision(): number;
  run<T>(fn: () => T): T;
}

/** Pin one resolved overlay and effective revision across a synchronous read pass. */
export function createOverlayReadScope(
  store: IfcDataStore,
  overlay: () => PendingOverlay | null,
  mutationView: () => MutablePropertyView | null,
): OverlayReadScope {
  let pinDepth = 0;
  let pinnedOverlay: PendingOverlay | null = null;
  let pinnedRevision = NaN;
  return {
    overlay(): PendingOverlay | null {
      return pinDepth > 0 ? pinnedOverlay : overlay();
    },
    revision(): number {
      return pinDepth > 0 ? pinnedRevision : overlayRevisionFromView(mutationView(), store);
    },
    run<T>(fn: () => T): T {
      if (pinDepth === 0) {
        const nextOverlay = overlay();
        const nextRevision = overlayRevisionFromView(mutationView(), store, true);
        pinnedOverlay = nextOverlay;
        pinnedRevision = nextRevision;
      }
      pinDepth++;
      try {
        return fn();
      } finally {
        pinDepth--;
        if (pinDepth === 0) {
          pinnedOverlay = null;
          pinnedRevision = NaN;
        }
      }
    },
  };
}
