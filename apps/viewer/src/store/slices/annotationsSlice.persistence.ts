/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-tab-safe localStorage persistence for 3D annotation pins (#15622).
 *
 * Applies per-pin deltas against current storage instead of overwriting the
 * shared key with a stale in-memory snapshot, preserves unreadable/corrupt
 * storage untouched, preserves unknown/malformed array elements alongside
 * valid pins, retries unsaved local deltas after transient write failures,
 * and reports persistence failures through the toast store.
 */

import { toast } from '@/components/ui/toast-store';
import { refusal } from '@/lib/refusal';
import { saveFailure, shownSaveFailure, type SaveFailure, type SaveFailureReason } from '@/lib/storage/save-result';
import type { Annotation, AnnotationPosition } from './annotationsSlice.js';

export const ANNOTATIONS_STORAGE_KEY = 'ifc-lite:annotations:v1';
const STORAGE_TOAST_KEY = 'annotations-storage';
const QUOTA_ERROR_NAMES = new Set(['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED']);

export interface PendingAnnotationOps {
  readonly upserts: ReadonlyMap<string, Annotation>;
  readonly deletes: ReadonlySet<string>;
}

export type AnnotationStorageRead =
  | { ok: true; annotations: Map<string, Annotation>; preservedMalformed: unknown[] }
  | { ok: false; failure: SaveFailure<'unavailable'> };

export type AnnotationStorageDelta =
  | { kind: 'upsert'; annotation: Annotation }
  | { kind: 'delete'; id: string }
  | { kind: 'clear' };

export type AnnotationStorageWrite =
  | { ok: true; stored: Map<string, Annotation> | null }
  | { ok: false; failure: SaveFailure<SaveFailureReason> };

type StorageAccess =
  | { ok: true; storage: Storage | null }
  | { ok: false; failure: SaveFailure<'unavailable'> };

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isValidPosition(v: unknown): v is AnnotationPosition {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return isFiniteNumber(p.x) && isFiniteNumber(p.y) && isFiniteNumber(p.z);
}

function isValidAnnotation(v: unknown): v is Annotation {
  if (!v || typeof v !== 'object') return false;
  const a = v as Record<string, unknown>;
  if (typeof a.id !== 'string' || a.id.length === 0) return false;
  if (typeof a.note !== 'string') return false;
  if (!isValidPosition(a.position)) return false;
  if (a.entityExpressId !== null && !isFiniteNumber(a.entityExpressId)) return false;
  if (a.modelId !== null && typeof a.modelId !== 'string') return false;
  if (!isFiniteNumber(a.createdAt) || !isFiniteNumber(a.updatedAt)) return false;
  return true;
}

function annotationSaveFailure<R extends SaveFailureReason>(
  reason: R,
  key: 'notices.save.full' | 'notices.save.unavailable' | 'notices.save.unreadableKept' | 'notices.save.failed',
): SaveFailure<R> {
  return saveFailure(reason, key, { what: refusal('classVisibility.annotations.label') });
}

export function reportAnnotationPersistenceFailure(failure: SaveFailure<SaveFailureReason>): void {
  toast.error(shownSaveFailure(failure), STORAGE_TOAST_KEY);
}

function accessLocalStorage(): StorageAccess {
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) {
      return { ok: true, storage: null };
    }
    return { ok: true, storage: localStorage };
  } catch (err) {
    console.warn(`[annotations] failed to access ${ANNOTATIONS_STORAGE_KEY}`, err);
    return { ok: false, failure: annotationSaveFailure('unavailable', 'notices.save.unavailable') };
  }
}

/** Whether a browser `storage` event targets this slice's localStorage key. */
export function isAnnotationsStorageEvent(event: StorageEvent): boolean {
  if (event.storageArea) {
    const access = accessLocalStorage();
    if (!access.ok || !access.storage || event.storageArea !== access.storage) {
      return false;
    }
  }
  return event.key === null || event.key === ANNOTATIONS_STORAGE_KEY;
}

function readAnnotationsFromStorage(storage: Storage): AnnotationStorageRead {
  let raw: string | null;
  try {
    raw = storage.getItem(ANNOTATIONS_STORAGE_KEY);
  } catch (err) {
    console.warn(`[annotations] failed to read ${ANNOTATIONS_STORAGE_KEY}`, err);
    return { ok: false, failure: annotationSaveFailure('unavailable', 'notices.save.unavailable') };
  }
  if (!raw) {
    return { ok: true, annotations: new Map(), preservedMalformed: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.warn(`[annotations] failed to parse ${ANNOTATIONS_STORAGE_KEY}`, err);
    return { ok: false, failure: annotationSaveFailure('unavailable', 'notices.save.unreadableKept') };
  }
  if (!Array.isArray(parsed)) {
    console.warn(`[annotations] unexpected payload in ${ANNOTATIONS_STORAGE_KEY}`);
    return { ok: false, failure: annotationSaveFailure('unavailable', 'notices.save.unreadableKept') };
  }
  const annotations = new Map<string, Annotation>();
  const preservedMalformed: unknown[] = [];
  for (const item of parsed) {
    if (!isValidAnnotation(item)) {
      preservedMalformed.push(item);
      console.warn(`[annotations] preserving unrecognized entry from ${ANNOTATIONS_STORAGE_KEY}`, item);
      continue;
    }
    annotations.set(item.id, item);
  }
  return { ok: true, annotations, preservedMalformed };
}

/** Read and validate the persisted local pin map without mutating storage. */
export function readAnnotationsStorage(): AnnotationStorageRead {
  const access = accessLocalStorage();
  if (!access.ok) return access;
  if (!access.storage) {
    return { ok: true, annotations: new Map(), preservedMalformed: [] };
  }
  return readAnnotationsFromStorage(access.storage);
}

/** Initial slice hydration — falls back to an empty map without overwriting storage. */
export function loadInitialAnnotations(): Map<string, Annotation> {
  const read = readAnnotationsStorage();
  return read.ok ? read.annotations : new Map();
}

/**
 * Merge authoritative persisted local pins with any unsaved local deltas
 * (after a prior quota/storage write failure) and session-only remote pins.
 */
export function mergeWithRemoteAnnotations(
  current: ReadonlyMap<string, Annotation>,
  stored: ReadonlyMap<string, Annotation>,
  pending?: PendingAnnotationOps,
): Map<string, Annotation> {
  const merged = new Map<string, Annotation>(stored);
  if (pending) {
    for (const id of pending.deletes) {
      merged.delete(id);
    }
    for (const [id, ann] of pending.upserts) {
      if (!ann.remote) {
        merged.set(id, ann);
      }
    }
  }
  for (const [id, ann] of current) {
    if (ann.remote && !merged.has(id)) {
      merged.set(id, ann);
    }
  }
  return merged;
}

/**
 * Apply a single-pin (or clear) delta against current localStorage so concurrent
 * tabs do not clobber each other's pins or resurrect deleted ones (#15622).
 * Any previously failed local deltas in `pending` are replayed before `delta`
 * so freeing quota or retrying persists unsaved pins instead of dropping them.
 */
export function applyAnnotationStorageDelta(
  delta: AnnotationStorageDelta,
  pending?: PendingAnnotationOps,
): AnnotationStorageWrite {
  const access = accessLocalStorage();
  if (!access.ok) {
    reportAnnotationPersistenceFailure(access.failure);
    return { ok: false, failure: access.failure };
  }
  if (!access.storage) {
    return { ok: true, stored: null };
  }
  const current = readAnnotationsFromStorage(access.storage);
  if (!current.ok) {
    reportAnnotationPersistenceFailure(current.failure);
    return { ok: false, failure: current.failure };
  }

  const next = new Map(current.annotations);
  let mutated = false;
  if (delta.kind === 'clear') {
    next.clear();
    mutated = true;
  } else {
    if (pending) {
      for (const id of pending.deletes) {
        if (next.delete(id)) mutated = true;
      }
      for (const [id, ann] of pending.upserts) {
        if (!ann.remote) {
          next.set(id, ann);
          mutated = true;
        }
      }
    }
    if (delta.kind === 'upsert') {
      if (delta.annotation.remote) {
        if (next.delete(delta.annotation.id)) mutated = true;
      } else {
        next.set(delta.annotation.id, delta.annotation);
        mutated = true;
      }
    } else if (next.delete(delta.id)) {
      mutated = true;
    }
  }

  if (!mutated) {
    return { ok: true, stored: next };
  }

  let payload: string;
  try {
    const serialized: unknown[] = [...next.values(), ...current.preservedMalformed];
    payload = JSON.stringify(serialized);
  } catch (err) {
    console.warn(`[annotations] failed to serialize ${ANNOTATIONS_STORAGE_KEY}`, err);
    const failure = annotationSaveFailure('serialize', 'notices.save.failed');
    reportAnnotationPersistenceFailure(failure);
    return { ok: false, failure };
  }

  try {
    access.storage.setItem(ANNOTATIONS_STORAGE_KEY, payload);
    return { ok: true, stored: next };
  } catch (err) {
    console.warn(`[annotations] failed to persist to ${ANNOTATIONS_STORAGE_KEY}`, err);
    const quota = (err instanceof Error || err instanceof DOMException) && QUOTA_ERROR_NAMES.has(err.name);
    const failure = quota
      ? annotationSaveFailure('quota', 'notices.save.full')
      : annotationSaveFailure('unavailable', 'notices.save.unavailable');
    reportAnnotationPersistenceFailure(failure);
    return { ok: false, failure };
  }
}
