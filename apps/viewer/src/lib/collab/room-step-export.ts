/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { authoredText } from '@/utils/authoredText';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { getInheritanceChainAcrossSchemas, normalizeIfcTypeName, type IfcDataStore } from '@ifc-lite/parser';
import type { IfcAttributeValue, PropertyValue } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor, type Mutation } from '@ifc-lite/mutations';
import { entityForPath, pathForEntity, registerEntityMaps, registeredPaths } from './entity-paths';
import { createRemoteOverlayEntity } from './remote-entity-create';
import { sourcePropertyEdit } from './property-type';
import { roomSymbolicSource } from './room-symbolic-source';
import { RoomExportQuantities, type RoomQuantityGroup } from './room-export-quantities';
import { conflictingSharedCoOwners, placementIntoSource, turnedAncestorAffectedEntities } from './placement-into-file';
import { referenceList, refusedReferenceListText, roomListSourceMembers } from './attribute-edit-wire';
import { decodeRoomSlotValue, referencedExpressIds } from './entity-reference-wire';
import { attributeNamesForStore, listAttributeSlotsForStore, referenceAttributeSlotsForStore, roomSlotAttributeValue } from './schema-attribute-names';
import { filterReplayedPropertyMutations, type SourcePropertySets } from './room-step-export-properties';
import { propertyUnitsOf } from './room-property-omissions';
import { reconcileOwnerProperties, type AttributeOmission, type RoomSnapshot } from './room-step-owner-properties';

export { omittedPropertiesWarning } from './room-step-export-properties';

/** Older parsers populated ObjectType only for `IfcGroup` descendants (`groupRefs`); all other classes left it empty. */
function legacySeededObjectType(store: IfcDataStore, sourceId: number, type: string): boolean {
  // @raw-entity-enumeration-ok point class lookup for one portable STEP source entity
  const rawType = type && type !== 'Unknown' ? type : store.entityIndex.byId.get(sourceId)?.type ?? type;
  return getInheritanceChainAcrossSchemas(normalizeIfcTypeName(rawType)).includes('IfcGroup');
}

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

function sourceEdit(
  mutation: Mutation,
  file: IfcDataStore,
  ids: ReadonlyMap<number, number>,
  view?: MutablePropertyView,
  structuredPsets?: ReadonlyMap<number, Readonly<Record<string, Record<string, { type?: string; unit?: string; source?: string }>>>>,
): Mutation {
  const entityId = ids.get(mutation.entityId)!;
  const roomEntry = mutation.psetName && mutation.propName
    ? structuredPsets?.get(entityId)?.[mutation.psetName]?.[mutation.propName]
    : undefined;
  const edit = sourcePropertyEdit({ ...mutation, entityId }, file, view, roomEntry);
  if (mutation.type !== 'UPDATE_ATTRIBUTE' && mutation.type !== 'UPDATE_POSITIONAL_ATTRIBUTE') return edit;
  const type = view?.getEntityTypeMutation(mutation.entityId)?.newType ?? file.entities.getTypeName(entityId);
  const name = mutation.attributeName ?? '';
  const index = name.startsWith('@') ? Number(name.slice(1)) : attributeNamesForStore(file, type).indexOf(name);
  if (listAttributeSlotsForStore(file, type)[index] && referenceAttributeSlotsForStore(file, type)[index]) {
    edit.newValue = sourceList(mutation.newValue, ids, roomListSourceMembers(view, mutation));
  }
  return edit;
}

function snapshotView(
  roomStore: IfcDataStore,
  portable: NonNullable<ReturnType<typeof roomSymbolicSource>>,
  modelId: string,
  unplaced: string[],
  localNamedEdits: ReadonlySet<string>,
  stayed: string[],
  propertyOwners: ReadonlyMap<number, Mutation[]>,
  sourceIdByRoomId: Map<number, number>,
): RoomSnapshot | null {
  const view = createModelMutationView(portable.dataStore, modelId);
  for (const id of portable.deletedHosts ?? []) view.deleteEntity(id);
  const quantities = new RoomExportQuantities(roomStore, portable.dataStore, view);
  let placementGraph = portable;
  if (portable.additions?.size) {
    // Allocate every shell first, as on the owner. Keep the path bindings
    // private to this export: the immutable source is cached across rebuilds.
    const source = { ...portable.dataStore };
    const ids = new Map<string, number>(), paths = new Map<number, string>();
    for (const [roomId, path] of registeredPaths(roomStore)) {
      const sourceId = sourceIdByRoomId.get(roomId);
      if (sourceId !== undefined) { ids.set(path, sourceId); paths.set(sourceId, path); }
    }
    registerEntityMaps(source, paths, ids);
    const ownerIds = new Map(portable.ownerIds);
    const placements = new Map(portable.placements), baselines = new Map(portable.baselines);
    const writes: Array<() => void> = [];
    const rejected: string[] = [];
    for (const [roomId, { path, ifcClass, attributes, placement, baseline }] of portable.additions) {
      const write = createRemoteOverlayEntity(source, view, path, ifcClass, attributes, reason => rejected.push(reason));
      const sourceId = entityForPath(source, path);
      if (!write || sourceId === null) return null;
      sourceIdByRoomId.set(roomId, sourceId);
      ownerIds.set(sourceId, roomId);
      if (placement) placements.set(sourceId, placement);
      if (baseline) baselines.set(sourceId, baseline);
      writes.push(write);
    }
    for (const write of writes) write();
    if (rejected.length) return null;

    // Include additions before checking ancestor turns and co-owners.
    // The checks use pre-split entity IDs, not mutable placement IDs.
    placementGraph = { ...portable, ownerIds, placements, baselines };
  }
  const editor = new StoreEditor(portable.dataStore, view);
  const turnedAncestorAffected = turnedAncestorAffectedEntities(placementGraph, view, editor);
  const sharedCoOwnerConflicts = conflictingSharedCoOwners(placementGraph, view, editor);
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
      if (value === null) {
        if (index >= 0) editor.setPositionalAttribute(sourceId, index, null);
      } else if (value === undefined) {
        // Older rooms only seeded ObjectType for IfcGroup descendants; keep the file's value on other
        // classes unless cleared with `null`. An older viewer still leaves a key-deleted ObjectType unchanged in a new room.
        if (!originalValue || (name === 'ObjectType' && !portable.objectTypeSeeded && !legacySeededObjectType(portable.dataStore, sourceId, type))) continue;
        if (index >= 0) editor.setPositionalAttribute(sourceId, index, null);
      } else {
        const text = authoredText(value);
        if (typeof text !== 'string' || text === originalValue) continue;
        // The table may lack a value that the record has, such as the ObjectType of a roof plane (#14903).
        // Unmarked older rooms also carry seeded '*' from unquoted derived `*`; marked rooms never do,
        // so '*' on Name/Description/ObjectType in a marked room is an explicit literal edit and must be quoted.
        const keepUneditedDerivedStar = text === '*' && (!portable.objectTypeSeeded || name === 'Tag');
        if (!originalValue && index >= 0 && (text !== '*' || keepUneditedDerivedStar)
          && text === portable.dataStore.getEntity(sourceId)?.attributes[index]) continue;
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
  // A cut and its fill inherit the wall move via PlacementRelTo. Apply
  // only each added record's own transform, after resolving the full graph.
  for (const [roomId, { placement, baseline, hasPoint }] of portable.additions ?? []) {
    if (!placement) continue;
    const id = sourceIdByRoomId.get(roomId)!;
    if (!placementIntoSource(portable, view, editor, id, placement, baseline, !!hasPoint, turnedAncestorAffected, sharedCoOwnerConflicts, stayedIds)) return null;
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
  const known = roomSymbolicSource(roomStore);
  if (!known) return false;
  const portable = known.current ? known.current() : known;
  if (!portable) return false;
  if (portable.ownerIds.size + (portable.deletedHosts?.size ?? 0) !== portable.seededIds.size) return false;
  // The export starts from the file, and would write the placement that an element had there.
  if (portable.otherPlacements?.size) return false;
  // Records that the room holds as the source does are in the source. One that was changed is not covered by it.
  if (portable.changedSharedRecords?.size) return false;
  const portableRoomIds = new Set(portable.ownerIds.values());
  const sharedRoomIds = new Set(portable.sharedRecords?.values());
  if (!roomStore.entities.expressId.every(roomId => portableRoomIds.has(roomId) || sharedRoomIds.has(roomId) || portable.additions?.has(roomId))) return false;
  if (!roomView) return true;
  const inSource = (roomId: number) => portableRoomIds.has(roomId) || sharedRoomIds.has(roomId) || !!portable.additions?.has(roomId);
  return editsInEffect(roomView).every(mutation => portableRoomIds.has(mutation.entityId) && !refersToRoomRecord(roomStore, roomView, mutation, inSource));
}

/** Whether an edit names a record by its number in the room's model, which `sourceEdit` cannot turn into the file's. */
function refersToRoomRecord(
  roomStore: IfcDataStore, roomView: MutablePropertyView, mutation: Mutation, inSource: (roomId: number) => boolean,
): boolean {
  const { type, entityId, attributeName, newValue } = mutation;
  if (type !== 'UPDATE_POSITIONAL_ATTRIBUTE') return false;
  const ifcType = roomView.getEntityTypeMutation(entityId)?.newType ?? roomStore.entities.getTypeName(entityId);
  const index = Number(attributeName?.slice(1));
  if (!referenceAttributeSlotsForStore(roomStore, ifcType)[index]) return false;
  if (!Array.isArray(newValue) || !listAttributeSlotsForStore(roomStore, ifcType)[index]) return referencedExpressIds(newValue, true).size > 0;
  // A flat list is translated member by member. A member without a room path keeps the file's own number.
  const sourceMembers = roomListSourceMembers(roomView, mutation);
  return newValue.some((item, at) => {
    if (sourceMembers?.[at]) return false;
    const ids = [...referencedExpressIds(item, true)];
    return typeof item === 'string' ? ids.some(id => !inSource(id) && pathForEntity(roomStore, id) !== null) : ids.length > 0;
  });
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
  for (const [sourceId, roomId] of [...portable.ownerIds, ...(portable.sharedRecords ?? [])]) sourceIdByRoomId.set(roomId, sourceId);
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
  const snapshot = snapshotView(roomStore, portable, modelId, omittedPlacements, localNamedEdits, stayedFollowers, propertyOwners, sourceIdByRoomId);
  if (!snapshot) return null;
  const {
    view, quantities, attributeOmissions, legacyProtectedNames, originalPsetsBySource, snapshotWrittenProps, omittedProperties,
  } = snapshot;
  const { mutations, clearAfterReplay } = filterReplayedPropertyMutations({
    propertyUnits: snapshot.propertyUnits,
    rawEdits: quantities.takeEdits(roomView, liveEdits, sourceIdByRoomId),
    sourceEdit: mutation => sourceEdit(mutation, portable.dataStore, sourceIdByRoomId, roomView, portable.structuredPsets),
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
