/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The property sets of one element of a room, written over those it has in the portable STEP source. */

import { validatePropertyDataType } from '@ifc-lite/export';
import { getInheritanceChainAcrossSchemas, normalizeIfcTypeName } from '@ifc-lite/parser';
import type { Property } from '@ifc-lite/data';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import { findPropertyInSets } from '@ifc-lite/query';
import { EXPLICIT_PROPERTY_SOURCE, propertyValueTypeFor, roomPropertyDeclaration } from './property-type';
import type { RoomExportQuantities } from './room-export-quantities';
import { canShareProperty, omitProperty, UNSEEDED_SET, UNSHARED_NAME, unsharedSetReason, type propertyUnitsOf } from './room-property-omissions';
import {
  DUPLICATE_PROP_REASON,
  LEGACY_ROOM_REASON,
  isAmbiguousPropertyTarget,
  lastSeededProperty,
  matchesSeededOriginal,
  snapshotRenameConflicts,
  type SourcePropertySets,
} from './room-step-export-properties';
import type { roomSymbolicSource } from './room-symbolic-source';

export interface AttributeOmission { id: number; name: string; references: boolean; reason: string }

/** The room written over its source, and what is needed to replay the person's own edits on top. */
export interface RoomSnapshot {
  propertyUnits: ReturnType<typeof propertyUnitsOf>;
  view: MutablePropertyView;
  quantities: RoomExportQuantities;
  attributeOmissions: AttributeOmission[];
  legacyProtectedNames: Map<number, ReadonlySet<string>>;
  originalPsetsBySource: Map<number, SourcePropertySets>;
  snapshotWrittenProps: Map<string, Set<string>>;
  omittedProperties: Map<string, string>;
}

export function reconcileOwnerProperties(
  portable: NonNullable<ReturnType<typeof roomSymbolicSource>>,
  sourceId: number,
  roomId: number,
  propertyEdits: readonly Mutation[] | undefined,
  snapshot: RoomSnapshot,
): void {
  const { view, legacyProtectedNames, originalPsetsBySource, snapshotWrittenProps, omittedProperties } = snapshot;
  const originalPsets = portable.dataStore.getProperties(sourceId);
  if (propertyEdits) originalPsetsBySource.set(sourceId, originalPsets);
  const roomPsets = portable.structuredPsets.get(sourceId) ?? {};
  const conflicts = propertyEdits?.length ? snapshotRenameConflicts(originalPsets, propertyEdits) : undefined;
  // @raw-entity-enumeration-ok point class lookup for one portable STEP source entity
  const rawType = portable.dataStore.entityIndex.byId.get(sourceId)?.type
    ?? portable.dataStore.entities.getTypeName(sourceId);
  const isType = getInheritanceChainAcrossSchemas(normalizeIfcTypeName(rawType)).includes('IfcTypeObject');
  // Older rooms shared only related sets. A deletion by name must also protect
  // any type-owned namesake missing from that seed (#15360).
  const legacyRelatedIds = isType && !portable.typeOwnPsetsSeeded
    ? new Set(portable.dataStore.onDemandPropertyMap?.get(sourceId) ?? [])
    : null;
  const isLegacyUnseededOwnSet = (pset: { expressId?: number }): boolean =>
    legacyRelatedIds !== null && (pset.expressId === undefined || !legacyRelatedIds.has(pset.expressId));
  const legacyUnseededOwnNames = legacyRelatedIds
    ? new Set(
        originalPsets
          .filter((pset) => !('predefined' in pset && pset.predefined) && isLegacyUnseededOwnSet(pset as { expressId?: number }))
          .map((pset) => pset.name),
      )
    : null;
  if (legacyUnseededOwnNames && legacyUnseededOwnNames.size > 0) {
    legacyProtectedNames.set(sourceId, legacyUnseededOwnNames);
  }
  for (const pset of originalPsets) {
    if ('predefined' in pset && pset.predefined) continue;
    if (isLegacyUnseededOwnSet(pset as { expressId?: number })) continue;
    // A set with no seedable values is absent even without a deletion.
    if (!pset.properties.some((prop) => prop.value !== null && prop.value !== undefined)) continue;
    const current = Object.hasOwn(roomPsets, pset.name) ? roomPsets[pset.name] : undefined;
    if (legacyUnseededOwnNames?.has(pset.name)) {
      // Seeded related set sharing a name with an unseeded own set: deleting by name
      // would mask the unseeded own set, so keep it and report if the room removed it.
      if (!current) {
        omitProperty(omittedProperties, sourceId, pset.name, LEGACY_ROOM_REASON);
      } else {
        for (const prop of pset.properties) {
          if (prop.value === null || prop.value === undefined) continue;
          if (!Object.hasOwn(current, prop.name)) {
            omitProperty(omittedProperties, sourceId, pset.name, LEGACY_ROOM_REASON, prop.name);
          }
        }
      }
      continue;
    }
    if (!current && !conflicts?.sources.has(pset.name)) {
      const reason = unsharedSetReason(originalPsets, pset.name);
      if (reason === UNSEEDED_SET) omitProperty(omittedProperties, sourceId, pset.name, reason);
      else if (!reason) view.deletePropertySet(sourceId, pset.name, { besidePredefined: true });
      if (reason !== UNSHARED_NAME) continue;
    }
    for (const prop of pset.properties) {
      if (prop.value === null || prop.value === undefined) continue;
      if (!canShareProperty(pset.name, prop.name)) {
        omitProperty(omittedProperties, sourceId, pset.name, UNSHARED_NAME, prop.name);
        continue;
      }
      if (current && Object.hasOwn(current, prop.name)) continue;
      if (conflicts?.sources.get(pset.name)?.has(prop.name)) continue;
      if (isAmbiguousPropertyTarget(originalPsets, pset.name, prop.name)) {
        omitProperty(omittedProperties, sourceId, pset.name, DUPLICATE_PROP_REASON, prop.name);
        continue;
      }
      view.deleteProperty(sourceId, pset.name, prop.name);
    }
  }
  for (const [psetName, properties] of Object.entries(roomPsets)) for (const [propName, value] of Object.entries(properties)) {
    if (conflicts?.blocked.blocksWrite(roomId, psetName, propName)) continue;
    const original = lastSeededProperty(originalPsets, psetName, propName);
    const scalar = value.value;
    let declaration: ReturnType<typeof validatePropertyDataType> | undefined;
    if (scalar === null || typeof scalar === 'string' || typeof scalar === 'number' || typeof scalar === 'boolean') {
      try { declaration = validatePropertyDataType(scalar, value.type); }
      catch { console.warn('Rejected room export property with an invalid IFC declaration'); continue; }
    }
    const current: Property = { name: propName, type: declaration?.valueType ?? propertyValueTypeFor(value.type), value: scalar, unit: value.unit, dataType: declaration?.dataType };
    if (matchesSeededOriginal(portable.dataStore, sourceId, psetName, current, original)) continue;
    if (isAmbiguousPropertyTarget(originalPsets, psetName, propName)) {
      omitProperty(omittedProperties, sourceId, psetName, DUPLICATE_PROP_REASON, propName);
      continue;
    }
    const own = original ?? findPropertyInSets(originalPsets, psetName, propName); // one without a value can have a unit (#14996)
    const { dataType, unit } = roomPropertyDeclaration(declaration?.dataType, value.unit, scalar, own, false, value.source === EXPLICIT_PROPERTY_SOURCE);
    if (unit !== undefined && (typeof unit !== 'string' || !unit.trim()
      || snapshot.propertyUnits.choose(unit, { measure: dataType ?? own?.dataType }).kind === 'unwritable')) {
      omitProperty(omittedProperties, sourceId, psetName, 'unit cannot be written to STEP', propName);
      continue;
    }
    view.setProperty(sourceId, psetName, propName, scalar, declaration?.valueType ?? original?.type ?? current.type,
      unit, false, dataType);
    const setKey = `${sourceId}:${psetName}`;
    let written = snapshotWrittenProps.get(setKey);
    if (!written) snapshotWrittenProps.set(setKey, written = new Set());
    written.add(propName);
  }
}
