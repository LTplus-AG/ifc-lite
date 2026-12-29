/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveSpatialMemberIds, effectiveSpatialMembersOf, type IfcDataStore } from '@ifc-lite/parser';
import { readEffectiveMutationRelationships } from '@/store/slices/mutationRuntimeBridge.entry';
import { canonicalEntityType } from '@/lib/canonical-entity-type';
import { effectiveContextType } from '@/components/viewer/EntityContextMenu.effective-selection';
import { entityOwnership } from '@/utils/entity-ownership';

/** The class an entity was parsed or created with, whatever it was retyped to. */
export function originalType(store: IfcDataStore, view: MutablePropertyView | null | undefined, expressId: number): string {
  // @raw-entity-enumeration-ok the parsed class of one entity: `getTypeName` reports a retype made in the app
  const type = view?.getNewEntity(expressId)?.type ?? store.entityIndex?.byId?.get(expressId)?.type ?? store.entities.getTypeName(expressId);
  return canonicalEntityType(type ?? '');
}

/**
 * Direct members of a spatial container in one model's current session. An
 * assembly retyped to a container keeps the parts nothing else contains (#14577).
 */
export function effectiveSpatialMembers(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  containerId: number,
): number[] {
  return effectiveSpatialMembersReader(store, view)(containerId);
}

/** `effectiveSpatialMembers` for many containers: the edits are read once. Make a new one after further edits. */
export function effectiveSpatialMembersReader(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
): (containerId: number) => number[] {
  const owns = entityOwnership(store, view);
  const members = view?.hasPendingChanges() ? effectiveSpatialMembersOf(store, {
    relationships: readEffectiveMutationRelationships(store, view),
    isDeleted: (id: number) => view.isDeleted(id),
    typeName: (id: number) => effectiveContextType(store, view, id),
  }) : (id: number) => effectiveSpatialMemberIds(store, id);
  return (containerId) => members(containerId).filter(owns);
}
