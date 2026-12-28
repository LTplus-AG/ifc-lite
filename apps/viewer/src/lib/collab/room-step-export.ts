/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { authoredText } from '@/utils/authoredText';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { validatePropertyDataType } from '@ifc-lite/export';
import { getInheritanceChainAcrossSchemas, normalizeIfcTypeName, type IfcDataStore } from '@ifc-lite/parser';
import type { IfcAttributeValue, Property, PropertyValue } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor, type Mutation } from '@ifc-lite/mutations';
import { roomSymbolicSource } from './room-symbolic-source';
import { RoomExportQuantities, type RoomQuantityGroup } from './room-export-quantities';
import { propertyValueTypeFor } from './mutation-bridge';
import { conflictingSharedCoOwners, placementIntoSource, turnedAncestorAffectedEntities } from './placement-into-file';
import { referenceList, refusedReferenceListText, roomListSourceMembers } from './attribute-edit-wire';
import { decodeRoomSlotValue } from './entity-reference-wire';
import { attributeNamesForStore, listAttributeSlotsForStore, referenceAttributeSlotsForStore, roomSlotAttributeValue } from './schema-attribute-names';
import {
  DUPLICATE_PROP_REASON, LEGACY_ROOM_REASON, filterReplayedPropertyMutations, snapshotRenameConflicts,
  isAmbiguousPropertyTarget, lastSeededProperty, matchesSeededOriginal, type SourcePropertySets,
} from './room-step-export-properties';
import { canShareProperty, omitProperty, propertyUnitsOf, UNSEEDED_SET, UNSHARED_NAME, unsharedSetReason } from './room-property-omissions';

export { omittedPropertiesWarning } from './room-step-export-properties';

interface AttributeOmission { id: number; name: string; references: boolean; reason: string }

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
  quantityGroups?: readonly RoomQuantityGroup[];
  attributeOmissions?: readonly AttributeOmission[];
  attributeWarnings: readonly string[];
  resources?: { modelPath?: string; resources: ReadonlyMap<string, Uint8Array> };
}

/** The room and its portable STEP source number the same roots differently.
 * A flat list of references is the only named list the writer accepts. */
function sourceList(value: PropertyValue | undefined, ids: ReadonlyMap<number, number>, sourceMembers?: readonly boolean[]): PropertyValue | undefined;
function sourceList(value: IfcAttributeValue[], ids: ReadonlyMap<number, number>, sourceMembers: readonly boolean[]): IfcAttributeValue[];
function sourceList(value: IfcAttributeValue | undefined, ids: ReadonlyMap<number, number>, sourceMembers?: readonly boolean[]) {
  const refs = typeof value === 'string' ? referenceList(value.trim()) : value;
  if (!Array.isArray(refs)) return value;
  const mapped = refs.map((item, index) => {
    // An unseeded resource (such as a geometric context) has no room path.
    // Its source number may coincide with an unrelated reconstructed root.
    if (sourceMembers?.[index]) return item;
    if (typeof item !== 'string' || !/^#\d+$/.test(item)) return item;
    const id = ids.get(Number(item.slice(1)));
    return id === undefined ? item : `#${id}`;
  });
  return typeof value === 'string' ? `(${mapped.join(',')})` : mapped;
}

function sourceEdit(mutation: Mutation, file: IfcDataStore, ids: ReadonlyMap<number, number>, view?: MutablePropertyView): Mutation {
  const entityId = ids.get(mutation.entityId)!;
  const edit = { ...mutation, entityId };
  if (mutation.type !== 'UPDATE_ATTRIBUTE' && mutation.type !== 'UPDATE_POSITIONAL_ATTRIBUTE') return edit;
  const type = view?.getEntityTypeMutation(mutation.entityId)?.newType ?? file.entities.getTypeName(entityId);
  const name = mutation.attributeName ?? '';
  const index = name.startsWith('@') ? Number(name.slice(1)) : attributeNamesForStore(file, type).indexOf(name);
  if (listAttributeSlotsForStore(file, type)[index] && referenceAttributeSlotsForStore(file, type)[index]) {
    edit.newValue = sourceList(mutation.newValue, ids, roomListSourceMembers(view, mutation));
  }
  return edit;
}

interface RoomSnapshot {
  propertyUnits: ReturnType<typeof propertyUnitsOf>;
  view: MutablePropertyView;
  quantities: RoomExportQuantities;
  attributeOmissions: AttributeOmission[];
  legacyProtectedNames: Map<number, ReadonlySet<string>>;
  originalPsetsBySource: Map<number, SourcePropertySets>;
  snapshotWrittenProps: Map<string, Set<string>>;
  omittedProperties: Map<string, string>;
}

function reconcileOwnerProperties(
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
    const unit = value.unit === original?.unit ? undefined : value.unit;
    if (unit !== undefined && (typeof unit !== 'string' || !unit.trim()
      || snapshot.propertyUnits.choose(unit, { measure: current.dataType }).kind === 'unwritable')) {
      omitProperty(omittedProperties, sourceId, psetName, 'unit cannot be written to STEP', propName);
      continue;
    }
    view.setProperty(sourceId, psetName, propName, scalar, declaration?.valueType ?? original?.type ?? current.type,
      unit, false, declaration?.dataType);
    const setKey = `${sourceId}:${psetName}`;
    let written = snapshotWrittenProps.get(setKey);
    if (!written) snapshotWrittenProps.set(setKey, written = new Set());
    written.add(propName);
  }
}

function snapshotView(
  roomStore: IfcDataStore,
  portable: NonNullable<ReturnType<typeof roomSymbolicSource>>,
  modelId: string,
  unplaced: string[],
  localNamedEdits: ReadonlySet<string>,
  stayed: string[],
  propertyOwners: ReadonlyMap<number, Mutation[]>,
  sourceIdByRoomId: ReadonlyMap<number, number>,
): RoomSnapshot {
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
  const snapshot: RoomSnapshot = {
    propertyUnits: propertyUnitsOf(portable.dataStore),
    view, quantities, attributeOmissions: [], legacyProtectedNames, originalPsetsBySource, snapshotWrittenProps, omittedProperties,
  };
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
    // A late join has only the current room value. Replay a string as a
    // named edit so a refusal keeps the file's list and reports the loss.
    for (const [key, value] of Object.entries(roomAttributes)) {
      if (!key.startsWith('bsi::ifc::prop::')) continue;
      const name = key.slice('bsi::ifc::prop::'.length), index = slotNames.indexOf(name);
      if (index < 0 || localNamedEdits.has(`${sourceId}:${name}`)) continue;
      if (!listAttributeSlotsForStore(portable.dataStore, type)[index]) continue;
      const named = typeof value === 'string' ? value : refusedReferenceListText(portable.dataStore, type, index, value);
      if (named !== undefined) {
        view.setAttribute(sourceId, name, named);
      } else if (value === null) {
        editor.setPositionalAttribute(sourceId, index, null);
      } else if (Array.isArray(value)) {
        const decoded = decodeRoomSlotValue(roomStore, type, index, value, undefined, portable.dataStore);
        if (!decoded.ok) {
          // Leave the source slot untouched, as room hydration does for invalid data.
          snapshot.attributeOmissions.push({ id: sourceId, name, references: decoded.expectedReferences === true, reason: decoded.reason });
          continue;
        }
        if (Array.isArray(decoded.value)) {
          // Lists such as IfcSite.RefLatitude need no room-to-file ID translation.
          const list = referenceAttributeSlotsForStore(portable.dataStore, type)[index]
            ? sourceList(decoded.value, sourceIdByRoomId, value.map(item => typeof item === 'string'))
            : decoded.value;
          editor.setPositionalAttribute(sourceId, index, list ?? null);
        }
      }
    }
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

    reconcileOwnerProperties(portable, sourceId, roomId, propertyOwners.get(roomId), snapshot);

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
  return snapshot;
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
  const omittedPlacements: string[] = [], stayedFollowers: string[] = [];
  const liveEdits = editsInEffect(roomView);
  const propertyOwners = new Map<number, Mutation[]>();
  const localNamedEdits = new Set<string>();
  for (const mutation of liveEdits) {
    // Quantity edits also carry psetName, but only property replay needs the decoded source sets.
    if (mutation.renamedPath || mutation.type.endsWith('_PROPERTY') || mutation.type.endsWith('_PROPERTY_SET')) {
      const propertyEdits = propertyOwners.get(mutation.entityId) ?? [];
      propertyEdits.push(mutation);
      propertyOwners.set(mutation.entityId, propertyEdits);
    }
    if (mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName) {
      const sourceId = sourceIdByRoomId.get(mutation.entityId);
      if (sourceId !== undefined) localNamedEdits.add(`${sourceId}:${mutation.attributeName}`);
    }
  }
  const {
    view, quantities, attributeOmissions, legacyProtectedNames, originalPsetsBySource, snapshotWrittenProps, omittedProperties,
  } = snapshotView(roomStore, portable, modelId, omittedPlacements, localNamedEdits, stayedFollowers, propertyOwners, sourceIdByRoomId);
  const { mutations, clearAfterReplay } = filterReplayedPropertyMutations({
    rawEdits: quantities.takeEdits(roomView, liveEdits, sourceIdByRoomId),
    sourceEdit: mutation => sourceEdit(mutation, portable.dataStore, sourceIdByRoomId, roomView),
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
    quantityGroups: quantities.groups(),
    attributeOmissions,
    attributeWarnings: attributeOmissions.map(({ id, name, reason }) => `entity #${id}: attribute ${name} not written - ${reason}`),
    resources: portable.resources,
  };
}
