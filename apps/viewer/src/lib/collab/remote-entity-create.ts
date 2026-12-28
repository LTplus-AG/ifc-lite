/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ExpressIdsExhaustedError, StoreEditor, type MutablePropertyView } from '@ifc-lite/mutations';
import { getInheritanceChainAcrossSchemas, isInstantiable, type IfcDataStore } from '@ifc-lite/parser';
import { entityForPath, pathForEntity, registerEntityPath, unregisterEntityPath } from './entity-paths';
import { applyRemoteAttribute } from './mutation-bridge';
import { restoreRemoteSource } from './remote-entity-delete';
import { collabNotice } from './collab-notices';
export { deleteRemoteOverlayEntity } from './remote-entity-delete';

/** Create the entity a peer added, without its attributes. Returns what writes those, to run once every entity of the
 * same change is there, since one can refer to another that comes after it (#14700). Null when it is not taken. */
export function createRemoteOverlayEntity(
  store: IfcDataStore,
  view: MutablePropertyView,
  entityPath: string,
  ifcClass: string,
  attributes: Readonly<Record<string, unknown>>,
  onRejected?: (reason: string) => void,
  sourceExpressId?: number,
): (() => void) | null {
  if (!isInstantiable(ifcClass)) return null;
  const write = (expressId: number) => () => {
    for (const [name, value] of Object.entries(attributes)) {
      const rejected = applyRemoteAttribute(view, store, expressId, name, value);
      if (rejected) onRejected?.(rejected);
    }
  };
  const currentOwner = entityForPath(store, entityPath);
  if (currentOwner !== null && !view.isDeleted(currentOwner)) return null;
  const register = (expressId: number): void => {
    // A local delete keeps the path registration so outbound tombstoning can
    // resolve it. A later peer recreation of the same room path is a new live
    // entity; release the dead owner before rebinding the reverse map.
    if (currentOwner !== null) unregisterEntityPath(store, currentOwner);
    registerEntityPath(store, expressId, entityPath);
  };
  const restored = restoreRemoteSource(store, view, entityPath, ifcClass);
  if (restored !== null) {
    register(restored);
    return write(restored);
  }
  const guid = entityPath.slice(entityPath.lastIndexOf('/') + 1);
  // The number is that of the file. In a model rebuilt from the room it can be another record, which has its own path.
  if (sourceExpressId !== undefined && !view.isDeleted(sourceExpressId) && !pathForEntity(store, sourceExpressId)) {
    const source = store.getEntity?.(sourceExpressId);
    if (source && !store.entities.getGlobalId(sourceExpressId) && source.type.toUpperCase() === ifcClass.toUpperCase()) {
      register(sourceExpressId);
      return write(sourceExpressId);
    }
  }
  const initial = getInheritanceChainAcrossSchemas(ifcClass).includes('IfcRoot') ? [guid] : [];
  let created: ReturnType<StoreEditor['addEntity']>;
  try { created = new StoreEditor(store, view).addEntity(ifcClass, initial); }
  catch (error) {
    if (!(error instanceof ExpressIdsExhaustedError)) throw error;
    onRejected?.(collabNotice.noMoreElements());
    return null;
  }
  register(created.expressId);
  return write(created.expressId);
}
