/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** One property on its way to or from the room, over the property as it is here (#14996). */
import { findPropertyInSets } from '@ifc-lite/query';
import type { CollabSession } from '@ifc-lite/collab';
import type { PropertyValueType } from '@ifc-lite/data';
import type { MutablePropertyView, PropertyValue } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { pathForEntity } from './entity-paths';
import { mirrorProperty, type CollabDocApi } from './mutation-bridge';
import {
  EXPLICIT_PROPERTY_SOURCE,
  isGenericNumericDataType,
  isImplicitRemoteProperty,
  isNumericMeasureDataType,
  noteImplicitRemoteProperty,
  roomPropertyDeclaration,
} from './property-type';
import { roomSymbolicSource } from './room-symbolic-source';

interface RoomMap { get?(key: string): unknown }

function existingRoomProperty(
  session: CollabSession, store: IfcDataStore, entityId: number, pset: string, prop: string,
): { type?: unknown; source?: unknown } | undefined {
  const path = pathForEntity(store, entityId);
  if (!path) return undefined;
  const entity = session.doc.getMap('entities').get(path) as RoomMap | undefined;
  const psets = entity?.get?.('psets') as RoomMap | undefined;
  const set = psets?.get?.(pset) as RoomMap | undefined;
  const entry = set?.get?.(prop);
  return entry && typeof entry === 'object' ? entry as { type?: unknown; source?: unknown } : undefined;
}

function sourceIdForRoomEntity(store: IfcDataStore, entityId: number): number | undefined {
  const portable = roomSymbolicSource(store);
  if (!portable) return undefined;
  for (const [sourceId, roomId] of portable.ownerIds) {
    if (roomId === entityId) return sourceId;
  }
  return undefined;
}

function isExplicitPropertySend(
  view: MutablePropertyView | null | undefined, api: CollabDocApi, session: CollabSession, store: IfcDataStore,
  entityId: number, pset: string, prop: string, valueType: PropertyValueType, dataType?: string,
): boolean {
  if (dataType !== undefined && view?.getPropertyMutation(entityId, pset, prop)?.dataType !== undefined) return true;
  const outgoingType = (dataType ?? api.PROPERTY_TYPE_NAMES[valueType] ?? 'IfcLabel').trim().toUpperCase();
  const existing = existingRoomProperty(session, store, entityId, pset, prop);
  if (existing?.source === EXPLICIT_PROPERTY_SOURCE && typeof existing.type === 'string') {
    const existingType = existing.type.trim().toUpperCase();
    if (existingType === outgoingType || (isGenericNumericDataType(existingType) && isGenericNumericDataType(outgoingType))) {
      return true;
    }
  }
  if (!isGenericNumericDataType(outgoingType) || existing?.source === 'manual') return false;
  const portable = roomSymbolicSource(store);
  const sourceId = sourceIdForRoomEntity(store, entityId);
  if (!portable || sourceId === undefined) return false;
  const baseType = findPropertyInSets(store.getProperties?.(entityId) ?? [], pset, prop)?.dataType?.trim().toUpperCase();
  const portableType = findPropertyInSets(portable.dataStore.getProperties?.(sourceId) ?? [], pset, prop)?.dataType?.trim().toUpperCase();
  return isGenericNumericDataType(baseType)
    && portableType !== undefined
    && portableType !== baseType
    && (isNumericMeasureDataType(portableType) || (outgoingType === 'IFCINTEGER' && portableType === 'IFCREAL'));
}

function priorPropertyHasExplicitDeclaration(
  view: MutablePropertyView, entityId: number, pset: string, prop: string,
): boolean {
  const history = view.getMutationsForEntity(entityId);
  for (let i = history.length - 1; i >= 0; i--) {
    const mutation = history[i];
    if (mutation.undone) continue;
    if (
      (mutation.type === 'UPDATE_PROPERTY' || mutation.type === 'CREATE_PROPERTY')
      && mutation.psetName === pset
      && mutation.propName === prop
    ) {
      return mutation.dataType !== undefined && !isImplicitRemoteProperty(view, mutation.id);
    }
  }
  return false;
}

/** Write a property another person set. Their edit names every unit it has, so one without a unit takes ours away. */
export function applyRemoteProperty(
  view: MutablePropertyView, entityId: number, pset: string, prop: string,
  value: PropertyValue, type: PropertyValueType, dataType: string | undefined, unit: string | undefined,
  explicit = false,
): void {
  const own = findPropertyInSets(view.getForEntity(entityId), pset, prop);
  const prior = view.getPropertyMutation(entityId, pset, prop);
  const named = prior?.unit !== undefined;
  const declared = roomPropertyDeclaration(dataType, unit, value, own, named, explicit);
  // Retaining a prior SET overlay's `dataType` when `declared.dataType` is omitted keeps the live target consistent
  // with unit validation instead of reverting to the underlying file row's original type (#14996).
  const inheritedPriorDataType = declared.dataType === undefined && prior?.operation === 'SET' && prior.dataType !== undefined;
  const appliedDataType = declared.dataType ?? (prior?.operation === 'SET' ? prior.dataType : undefined);
  const preservesPriorExplicit = !explicit
    && prior?.operation === 'SET'
    && prior.dataType !== undefined
    && priorPropertyHasExplicitDeclaration(view, entityId, pset, prop)
    && (
      inheritedPriorDataType
      || (appliedDataType !== undefined && (
        appliedDataType.trim().toUpperCase() === prior.dataType.trim().toUpperCase()
        || (isGenericNumericDataType(prior.dataType) && isGenericNumericDataType(appliedDataType))
      ))
    );
  const mutation = view.setProperty(entityId, pset, prop, value, type, unit === undefined ? null : declared.unit, false, appliedDataType);
  if (!explicit && !preservesPriorExplicit) noteImplicitRemoteProperty(view, mutation.id);
}

/** Send a property as it is here, with its unit. False when the room cannot take it. */
export function sendProperty(
  view: MutablePropertyView | null | undefined, api: CollabDocApi, session: CollabSession, store: IfcDataStore,
  entityId: number, pset: string, prop: string, value: unknown, valueType: PropertyValueType, dataType?: string,
): boolean {
  const unit = view?.getForEntity(entityId, undefined, { asked: (name) => name === pset })
    .flatMap((set) => set.properties).find((property) => property.name === prop)?.unit;
  const explicit = isExplicitPropertySend(view, api, session, store, entityId, pset, prop, valueType, dataType);
  try {
    return mirrorProperty(api, session, store, entityId, pset, prop, value, valueType, dataType, unit, explicit);
  } catch (error) {
    console.warn(`[collab] property ${pset}.${prop} on #${entityId} could not be sent:`, error);
    return false;
  }
}
