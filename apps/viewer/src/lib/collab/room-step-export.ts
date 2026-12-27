/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { authoredText } from '@/utils/authoredText';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { validatePropertyDataType } from '@ifc-lite/export';
import { getInheritanceChainAcrossSchemas, normalizeIfcTypeName, type IfcDataStore } from '@ifc-lite/parser';
import type { Property } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor, type Mutation } from '@ifc-lite/mutations';
import { roomSymbolicSource } from './room-symbolic-source';
import { RoomExportQuantities } from './room-export-quantities';
import { propertyValueTypeFor } from './mutation-bridge';
import { attributeNamesForStore, roomSlotAttributeValue } from './schema-attribute-names';
import { conflictingSharedCoOwners, placementIntoSource, turnedAncestorAffectedEntities } from './placement-into-file';
import {
  DUPLICATE_PROP_REASON,
  LEGACY_ROOM_REASON,
  filterReplayedPropertyMutations,
  isAmbiguousPropertyTarget,
  lastSeededProperty,
  matchesSeededOriginal,
  omittedPropertiesWarning,
  type SourcePropertySets,
} from './room-step-export-properties';
import { omitProperty } from './room-property-omissions';

export { omittedPropertiesWarning };

export interface RoomStepExportSource {
  dataStore: IfcDataStore;
  mutationView?: MutablePropertyView;
  toSourceIds(ids: ReadonlySet<number> | null | undefined): Set<number> | null | undefined;
  /** Elements that stand where they were when the model was shared, because their place is not certain. */
  omittedPlacements?: readonly string[];
  /** Unowned relative followers that stayed on a split shared placement (#15403). */
  stayedFollowers?: readonly string[];
  /** Properties that are not in the file as they are in the room, each with its reason. */
  omittedProperties?: readonly string[];
  /** Quantities that are not in the file as they are in the room, each with its reason. */
  omittedQuantities: readonly string[];
  resources?: { modelPath?: string; resources: ReadonlyMap<string, Uint8Array> };
}

function snapshotView(
  roomStore: IfcDataStore,
  portable: NonNullable<ReturnType<typeof roomSymbolicSource>>,
  modelId: string,
  unplaced: string[],
  localNamedEdits: ReadonlySet<string>,
  stayed: string[],
  propertyOwners: ReadonlySet<number>,
): {
  view: MutablePropertyView;
  quantities: RoomExportQuantities;
  legacyProtectedNames: Map<number, ReadonlySet<string>>;
  originalPsetsBySource: Map<number, SourcePropertySets>;
  snapshotWrittenProps: Map<string, Set<string>>;
  omittedProperties: Map<string, string>;
} {
  const view = createModelMutationView(portable.dataStore, modelId);
  const quantities = new RoomExportQuantities(roomStore, portable.dataStore, view);
  const editor = new StoreEditor(portable.dataStore, view);
  const turnedAncestorAffected = turnedAncestorAffectedEntities(portable, view, editor);
  const sharedCoOwnerConflicts = conflictingSharedCoOwners(portable, view, editor);
  const stayedIds = new Set<number>();
  const omittedIds = new Set<number>();
  const legacyProtectedNames = new Map<number, ReadonlySet<string>>();
  const originalPsetsBySource = new Map<number, SourcePropertySets>();
  const snapshotWrittenProps = new Map<string, Set<string>>();
  const omittedProperties = new Map<string, string>();
  const attrs = [
    ['Name', (id: number) => portable.dataStore.entities.getName(id)],
    ['Description', (id: number) => portable.dataStore.entities.getDescription(id)],
    ['ObjectType', (id: number) => portable.dataStore.entities.getObjectType(id)],
    ['Tag', (id: number) => portable.dataStore.entities.getTag?.(id) ?? ''],
  ] as const;
  for (const [sourceId, roomId] of portable.ownerIds) {
    const roomAttributes = portable.structuredAttributes.get(sourceId) ?? {};
    const type = portable.dataStore.entities.getTypeName(sourceId);
    const slotNames = attributeNamesForStore(portable.dataStore, type);
    for (const [name, original] of attrs) {
      // A newer local edit in `roomView` is replayed below; do not shadow it with a snapshot write.
      if (localNamedEdits.has(`${sourceId}:${name}`)) continue;
      const value = roomAttributes[`bsi::ifc::prop::${name}`];
      const originalValue = original(sourceId);
      const index = slotNames.indexOf(name);
      if (value === undefined || value === null) {
        // `null` was cleared in the room. The table does not have every Description and ObjectType of the file.
        if (value === undefined && !originalValue) continue;
        if (index >= 0) editor.setPositionalAttribute(sourceId, index, null);
      } else {
        const text = authoredText(value);
        if (typeof text !== 'string' || text === originalValue) continue;
        // Keep ordinary strings on the named path; use positional only when a typed literal marker is required.
        const slotValue = index >= 0 ? roomSlotAttributeValue(portable.dataStore, type, index, text, true) : text;
        if (index >= 0 && typeof slotValue !== 'string') {
          editor.setPositionalAttribute(sourceId, index, slotValue as Parameters<StoreEditor['setPositionalAttribute']>[2]);
        } else {
          view.setAttribute(sourceId, name, text);
        }
      }
    }

    const originalPsets = portable.dataStore.getProperties(sourceId);
    if (propertyOwners.has(roomId)) originalPsetsBySource.set(sourceId, originalPsets);
    const roomPsets = portable.structuredPsets.get(sourceId) ?? {};
    // @raw-entity-enumeration-ok point class lookup for one portable STEP source entity
    const rawType = portable.dataStore.entityIndex.byId.get(sourceId)?.type
      ?? portable.dataStore.entities.getTypeName(sourceId);
    const isType = getInheritanceChainAcrossSchemas(normalizeIfcTypeName(rawType)).includes('IfcTypeObject');
    // Predefined sets (IfcDoorLiningProperties, etc.) are read-only and cannot be
    // deleted via deletePropertySet. Rooms seeded before #15360 never populated
    // IfcTypeObject.HasPropertySets into the room doc (only IfcRelDefinesByProperties
    // sets in onDemandPropertyMap). Skip set and property deletions for unseeded own
    // sets — and for any same-named set on that type — so edits, same-named related
    // sets, or by-name deletions never erase unseeded HasPropertySets on legacy rooms.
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
      // step-seed.ts skips null/undefined property values, so never delete an
      // unseeded property or a set that carried no seeded properties.
      if (!pset.properties.some((prop) => prop.value !== null && prop.value !== undefined)) continue;
      const current = roomPsets[pset.name];
      if (legacyUnseededOwnNames?.has(pset.name)) {
        // Seeded related set sharing a name with an unseeded own set: deleting by name
        // would mask the unseeded own set, so keep it and report if the room removed it.
        if (!current) {
          omitProperty(omittedProperties, sourceId, pset.name, LEGACY_ROOM_REASON);
        } else {
          for (const prop of pset.properties) {
            if (prop.value === null || prop.value === undefined) continue;
            if (!(prop.name in current)) {
              omitProperty(omittedProperties, sourceId, pset.name, LEGACY_ROOM_REASON, prop.name);
            }
          }
        }
        continue;
      }
      if (!current) {
        // The room only holds ordinary property sets; delete beside any same-named predefined set (#15360).
        view.deletePropertySet(sourceId, pset.name, { besidePredefined: true });
        continue;
      }
      for (const prop of pset.properties) {
        if (prop.value === null || prop.value === undefined) continue;
        if (!(prop.name in current)) {
          if (isAmbiguousPropertyTarget(originalPsets, pset.name, prop.name)) {
            omitProperty(omittedProperties, sourceId, pset.name, DUPLICATE_PROP_REASON, prop.name);
            continue;
          }
          view.deleteProperty(sourceId, pset.name, prop.name);
        }
      }
    }
    for (const [psetName, properties] of Object.entries(roomPsets)) for (const [propName, value] of Object.entries(properties)) {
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
      view.setProperty(
        sourceId,
        psetName,
        propName,
        value.value,
        declaration?.valueType ?? original?.type ?? current.type,
        original?.unit ?? value.unit,
        false,
        declaration?.dataType,
      );
      const setKey = `${sourceId}:${psetName}`;
      let written = snapshotWrittenProps.get(setKey);
      if (!written) snapshotWrittenProps.set(setKey, written = new Set());
      written.add(propName);
    }

    quantities.takeRoom(sourceId, roomId, portable.structuredQuantities.get(sourceId) ?? {}, portable.quantityNotes);

    const placement = portable.placements.get(sourceId);
    if (placement && !placementIntoSource(portable, view, editor, sourceId, placement, portable.baselines.get(sourceId), portable.points?.has(sourceId) === true, turnedAncestorAffected, sharedCoOwnerConflicts, stayedIds)) {
      omittedIds.add(sourceId);
      const name = authoredText(roomAttributes['bsi::ifc::prop::Name']) ?? portable.dataStore.entities.getName(sourceId);
      unplaced.push(typeof name === 'string' && name ? `${name} (#${sourceId})` : `#${sourceId}`);
    }
  }
  for (const id of [...stayedIds].sort((a, b) => a - b)) {
    if (omittedIds.has(id)) continue;
    const roomName = authoredText(portable.structuredAttributes.get(id)?.['bsi::ifc::prop::Name']);
    const name = typeof roomName === 'string' && roomName ? roomName : portable.dataStore.entities.getName(id);
    stayed.push(typeof name === 'string' && name ? `${name} (#${id})` : `#${id}`);
  }
  return { view, quantities, legacyProtectedNames, originalPsetsBySource, snapshotWrittenProps, omittedProperties };
}

/** The person's edits, without the ones undone. */
const editsInEffect = (roomView: MutablePropertyView | undefined): Mutation[] => (roomView?.getMutations() ?? []).filter(({ undone }) => !undone);

/**
 * True only while the portable source covers every root in the live room.
 * The strong question; `stepSkipReason` asks only whether a source is
 * registered, and says there why.
 */
export function canExportRoomAsStep(
  roomStore: IfcDataStore,
  roomView?: MutablePropertyView,
): boolean {
  const portable = roomSymbolicSource(roomStore);
  if (!portable) return false;
  if (portable.ownerIds.size !== portable.seededIds.size) return false;
  const portableRoomIds = new Set(portable.ownerIds.values());
  if (portableRoomIds.size !== roomStore.entities.expressId.length) return false;
  if (!roomStore.entities.expressId.every(roomId => portableRoomIds.has(roomId))) return false;
  if (!roomView) return true;
  return editsInEffect(roomView).every(mutation => portableRoomIds.has(mutation.entityId));
}

/**
 * Recover a room slot's complete STEP model for ordinary IFC export. Room
 * mutations address the reconstructed IFCX ids, so replay them under the
 * source ids matched by GlobalId before handing the model to StepExporter.
 */
export function roomStepExportSource(
  roomStore: IfcDataStore,
  roomView: MutablePropertyView | undefined,
  modelId: string,
): RoomStepExportSource | null {
  const known = roomSymbolicSource(roomStore);
  if (!known || !canExportRoomAsStep(roomStore, roomView)) return null;
  const portable = known.current ? known.current() : known;
  if (!portable) return null;

  const sourceIdByRoomId = new Map<number, number>();
  for (const [sourceId, roomId] of portable.ownerIds) sourceIdByRoomId.set(roomId, sourceId);
  const toSourceIds = (ids: ReadonlySet<number> | null | undefined): Set<number> | null | undefined => {
    if (ids === null || ids === undefined) return ids;
    const out = new Set<number>();
    for (const roomId of ids) {
      const sourceId = sourceIdByRoomId.get(roomId);
      if (sourceId === undefined) throw new Error(`Room entity #${roomId} is outside the portable IFC source.`);
      out.add(sourceId);
    }
    return out;
  };
  const omittedPlacements: string[] = [];
  const stayedFollowers: string[] = [];
  const liveEdits = editsInEffect(roomView);
  const propertyOwners = new Set<number>();
  const localNamedEdits = new Set<string>();
  for (const mutation of liveEdits) {
    // Quantity edits also carry psetName, but only property replay needs the decoded source sets.
    if (mutation.renamedPath || mutation.type.endsWith('_PROPERTY') || mutation.type.endsWith('_PROPERTY_SET')) {
      propertyOwners.add(mutation.entityId);
    }
    if (mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName) {
      const sourceId = sourceIdByRoomId.get(mutation.entityId);
      if (sourceId !== undefined) localNamedEdits.add(`${sourceId}:${mutation.attributeName}`);
    }
  }
  const {
    view, quantities, legacyProtectedNames, originalPsetsBySource, snapshotWrittenProps, omittedProperties,
  } = snapshotView(roomStore, portable, modelId, omittedPlacements, localNamedEdits, stayedFollowers, propertyOwners);
  const { mutations, clearAfterReplay } = filterReplayedPropertyMutations({
    rawEdits: quantities.takeEdits(roomView, liveEdits, sourceIdByRoomId),
    sourceIdByRoomId,
    modelId,
    roomView,
    portableDataStore: portable.dataStore,
    view,
    snapshotWrittenProps,
    legacyProtectedNames,
    originalPsetsBySource,
    omittedProperties,
  });
  view.applyMutations(mutations);
  for (const { sourceId, psetName, propName } of clearAfterReplay) {
    view.removePropertyMutation(sourceId, psetName, propName);
  }
  const omittedQuantities = quantities.settle();
  return {
    dataStore: portable.dataStore,
    mutationView: view.hasPendingChanges() ? view : undefined,
    toSourceIds,
    omittedPlacements,
    stayedFollowers,
    omittedProperties: [...omittedProperties.values()],
    omittedQuantities,
    resources: portable.resources,
  };
}
