/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Colour and class of the ordinary shapes a reopened model keeps in its stored copy (#14770).
 *
 * `geometryResult.meshes` is empty for them, and the copy's table of boxes and volumes has no colours. A tool that needs
 * nothing else of them asks for a read here, which keeps the looks and lets go of the shapes. The looks are kept per
 * opening of a model, so they end with it.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ViewerState } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { getViewerState } from '@/store/viewerStoreHandle';
import { keepsFlatMeshesStored, readStoredFlatMeshes } from './stored-flat-meshes';

/** How one stored mesh is drawn; an element of several pieces has several, in the order of its meshes. */
export type StoredLook = Pick<MeshData, 'expressId' | 'ifcType' | 'color'>;
type Models = ViewerState['models'];

/** The looks known now; a new value whenever more are, so it can stand in a list of dependencies. */
export interface StoredLooks {
  /** Those of the models that still keep their shapes stored, in global ids. */
  of(models: Models): Iterable<StoredLook>;
}

const known = new WeakMap<IfcDataStore, readonly StoredLook[]>();
const reading = new WeakMap<IfcDataStore, Promise<void>>();
const listeners = new Set<() => void>();

function* looksOf(models: Models): Generator<StoredLook> {
  for (const [id, model] of models) {
    if (!model.ifcDataStore || !keepsFlatMeshesStored(model)) continue;
    for (const look of known.get(model.ifcDataStore) ?? []) yield { ...look, expressId: toGlobalIdFromModels(models, id, look.expressId) };
  }
}
let current: StoredLooks = { of: looksOf };

export const storedLooks = (): StoredLooks => current;
export function subscribeStoredLooks(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Keep the looks of `meshes`: all stored meshes of the model of `store`, in its local ids. */
function noteStoredLooks(store: IfcDataStore, meshes: readonly MeshData[]): void {
  if (known.has(store)) return; // a stored copy does not change
  known.set(store, meshes.map(({ expressId, ifcType, color }): StoredLook => ({
    expressId, ifcType: ifcType ?? (store.entities.getTypeName(expressId) || undefined), color: [...color],
  })));
  current = { of: looksOf };
  for (const listener of listeners) listener();
}

/**
 * Make the looks of every reopened model known, one model after the other, so that only one is decoded at a time. Reads
 * nothing when they are. Rejects when a copy cannot be read, but only after the others were, and with the reason of
 * `signal`, which ends the wait only.
 */
export async function readStoredLooks(signal?: AbortSignal): Promise<void> {
  const failures: unknown[] = [];
  for (const model of Array.from(getViewerState().models.values())) {
    signal?.throwIfAborted();
    const store = model.ifcDataStore;
    if (!store || known.has(store) || !keepsFlatMeshesStored(model)) continue;
    let read = reading.get(store);
    if (!read) {
      read = readStoredFlatMeshes(model).then((meshes) => { if (meshes) noteStoredLooks(store, meshes); }).finally(() => { reading.delete(store); });
      reading.set(store, read);
    }
    try { await read; } catch (error) { failures.push(error); }
  }
  signal?.throwIfAborted();
  if (failures.length > 0) throw failures[0];
}
