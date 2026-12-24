// SPDX-License-Identifier: MPL-2.0
import type { MutablePropertyView } from './mutable-property-view.js';
import { cooperativeOverlay } from './cooperative-overlay-access.js';

type Listener = (id: number | null) => void;
const listeners = new WeakMap<object, Set<Listener>>();
const batches = new WeakMap<object, Set<number | null>>();
const origins = new WeakMap<MutablePropertyView, { view: MutablePropertyView; revision: number }>();

const answers = new WeakMap<object, Map<number, boolean>>();

/** @internal Yes or no per element, worked out from its rows and journal. Every change to the element drops its answer,
 * also within a batch. Ask again after a change: a full restoration drops the whole map. */
export function elementAnswers(view: object): Map<number, boolean> {
  let known = answers.get(view);
  if (!known) answers.set(view, known = new Map());
  return known;
}

/** @internal Notify only invalidation; subscribers must read after the write. */
export function overlayChanged(view: object, id: number | null = null): void {
  if (id === null) answers.delete(view);
  else answers.get(view)?.delete(id);
  const held = batches.get(view);
  if (held) { held.add(id); return; }
  const bucket = listeners.get(view);
  if (!bucket) return;
  // Listeners added by a callback wait for the next write; removed ones are skipped.
  for (const listener of [...bucket]) if (bucket.has(listener)) listener(id);
}
/** @internal Run a multi-step edit and notify once per changed id after it is whole. */
export function batchOverlayChanges<T>(view: object, action: () => T): T {
  if (batches.has(view)) return action();
  const held = new Set<number | null>();
  batches.set(view, held);
  try { return action(); }
  finally {
    batches.delete(view);
    for (const id of held) overlayChanged(view, id);
  }
}
/**
 * Calls `listener` after each effective write to `view`, including skip-history
 * and remote writes, which advance `getMutationRevision()` without any store
 * notification. The listener is told nothing about the write: read what you
 * need afterwards. It may fire several times for one restoration. A listener
 * that throws is reported to the console and never interrupts the write or the
 * other listeners. Returns the unsubscribe.
 */
export function subscribeOverlayChanges(view: object, listener: () => void): () => void {
  const subscriber: Listener = () => {
    try { listener(); } catch (error) { console.error('[ifc-lite] overlay change listener threw', error); }
  };
  let bucket = listeners.get(view);
  if (!bucket) listeners.set(view, bucket = new Set());
  bucket.add(subscriber);
  return () => { bucket.delete(subscriber); };
}
/** @internal Detached drafts may borrow a matching parent's read inventory. */
export function registerOverlayOrigin(draft: MutablePropertyView, view: MutablePropertyView): void {
  origins.set(draft, { view, revision: view.getMutationRevision() });
}

/** A bounded, disposable invalidation cursor, independent of undo history. */
export interface EntityChangeTracker {
  readonly origin: Readonly<{ view: MutablePropertyView; revision: number }> | undefined;
  /** null means a full restoration, or more than 65,536 distinct changes. */
  take(): ReadonlySet<number> | null;
  dispose(): void;
}

/** Track effective edits, including skip-history writes and atomic publication.
 * Escaped mutable creation arrays are conservatively dirty on every read.
 * The cursor retains IDs only, and must be disposed when no longer needed. */
export function trackEntityChanges(view: MutablePropertyView): EntityChangeTracker {
  let dirty: Set<number> | null = new Set();
  const listener: Listener = id => {
    if (id === null) dirty = null;
    else if (dirty) { dirty.add(id); if (dirty.size > 65_536) dirty = null; }
  };
  let bucket = listeners.get(view);
  if (!bucket) listeners.set(view, bucket = new Set());
  bucket.add(listener);
  return {
    origin: origins.get(view),
    take() {
      // The map may have changed after a full restoration. Its exposure list
      // includes existing aliases and is not cleared when an alias is read.
      cooperativeOverlay(view).capture().newEntities.watchAttributeExposure(listener)();
      const result = dirty;
      dirty = new Set();
      return result;
    },
    dispose() { bucket.delete(listener); },
  };
}
