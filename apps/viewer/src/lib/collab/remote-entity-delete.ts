/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { pathForEntity, unregisterEntityPath } from './entity-paths';

// Only an inbound delete can be reversed by a peer. A local tombstone
// remains under the local user's Undo history.
const sourceDeletes = new WeakMap<IfcDataStore, Map<string, number>>();
export function restoreRemoteSource(store: IfcDataStore, view: MutablePropertyView, path: string, type: string): number | null {
  const deleted = sourceDeletes.get(store), id = deleted?.get(path);
  if (id === undefined || store.getEntity(id)?.type.toUpperCase() !== type.toUpperCase() || !view.restoreFromTombstone(id)) return null;
  deleted?.delete(path);
  return id;
}

/** Apply a remote tombstone atomically with path removal. */
export function deleteRemoteOverlayEntity(
  store: IfcDataStore,
  view: MutablePropertyView | undefined,
  entityId: number,
): boolean {
  if (!view) return false;
  const path = pathForEntity(store, entityId);
  if (path && !store.sharedFile && !view.isDeleted(entityId) && !view.getNewEntity(entityId)) {
    const deleted = sourceDeletes.get(store) ?? new Map<string, number>();
    sourceDeletes.set(store, deleted.set(path, entityId));
  }
  view.deleteEntity(entityId);
  unregisterEntityPath(store, entityId);
  return true;
}
