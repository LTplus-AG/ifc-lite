/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** One property on its way to or from the room, over the property as it is here (#14996). */
import { findPropertyInSets } from '@ifc-lite/query';
import type { CollabSession } from '@ifc-lite/collab';
import type { PropertyValueType } from '@ifc-lite/data';
import type { MutablePropertyView, PropertyValue } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { mirrorProperty, type CollabDocApi } from './mutation-bridge';
import { noteImplicitRemoteProperty, roomPropertyDeclaration } from './property-type';

/** Write a property another person set. Their edit names every unit it has, so one without a unit takes ours away. */
export function applyRemoteProperty(
  view: MutablePropertyView, entityId: number, pset: string, prop: string,
  value: PropertyValue, type: PropertyValueType, dataType: string | undefined, unit: string | undefined,
  explicit = false,
): void {
  const own = findPropertyInSets(view.getForEntity(entityId), pset, prop);
  const named = view.getPropertyMutation(entityId, pset, prop)?.unit !== undefined;
  const declared = roomPropertyDeclaration(dataType, unit, value, own, named, explicit);
  const mutation = view.setProperty(entityId, pset, prop, value, type, unit === undefined ? null : declared.unit, false, declared.dataType);
  if (!explicit) noteImplicitRemoteProperty(view, mutation.id);
}

/** Send a property as it is here, with its unit. False when the room cannot take it. */
export function sendProperty(
  view: MutablePropertyView | null | undefined, api: CollabDocApi, session: CollabSession, store: IfcDataStore,
  entityId: number, pset: string, prop: string, value: unknown, valueType: PropertyValueType, dataType?: string,
): boolean {
  const unit = view?.getForEntity(entityId, undefined, { asked: (name) => name === pset })
    .flatMap((set) => set.properties).find((property) => property.name === prop)?.unit;
  const explicit = dataType !== undefined && view?.getPropertyMutation(entityId, pset, prop)?.dataType !== undefined;
  try {
    return mirrorProperty(api, session, store, entityId, pset, prop, value, valueType, dataType, unit, explicit);
  } catch (error) {
    console.warn(`[collab] property ${pset}.${prop} on #${entityId} could not be sent:`, error);
    return false;
  }
}
