/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { authoredText } from '@/utils/authoredText';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { validatePropertyDataType } from '@ifc-lite/export';
import { PROPERTY_TYPE_NAMES } from '@ifc-lite/ifcx';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { Property, PropertyValue } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor, type Mutation } from '@ifc-lite/mutations';
import { registerEntityMaps, registeredPaths, entityForPath } from './entity-paths';
import { createRemoteOverlayEntity } from './remote-entity-create';
import { referencedExpressIds } from './entity-reference-wire';
import { roomSymbolicSource } from './room-symbolic-source';
import { RoomExportQuantities } from './room-export-quantities';
import { propertyValueTypeFor } from './mutation-bridge';
import { attributeNamesForStore, referenceAttributeSlotsForStore, roomSlotAttributeValue } from './schema-attribute-names';
import { conflictingSharedCoOwners, placementIntoSource, turnedAncestorAffectedEntities } from './placement-into-file';

export interface RoomStepExportSource {
  dataStore: IfcDataStore;
  mutationView?: MutablePropertyView;
  toSourceIds(ids: ReadonlySet<number> | null | undefined): Set<number> | null | undefined;
  /** Elements that stand where they were when the model was shared, because their place is not certain. */
  omittedPlacements?: readonly string[];
  /** Unowned relative followers that stayed on a split shared placement (#15403). */
  stayedFollowers?: readonly string[];
  /** Quantities that are not in the file as they are in the room, each with its reason. */
  omittedQuantities: readonly string[];
  resources?: { modelPath?: string; resources: ReadonlyMap<string, Uint8Array> };
}

function valuesEqual(left: PropertyValue, right: PropertyValue): boolean {
  if (!Array.isArray(left) || !Array.isArray(right)) return left === right;
  return left.length === right.length && left.every((value, index) => valuesEqual(value, right[index]!));
}

function propertyEqual(left: Property, right: Property): boolean {
  if (Array.isArray(right.value) && typeof left.value === 'string') {
    return left.value === JSON.stringify(right.value);
  }
  return valuesEqual(left.value, right.value) && (left.dataType ?? PROPERTY_TYPE_NAMES[left.type])?.toUpperCase() === (right.dataType ?? PROPERTY_TYPE_NAMES[right.type])?.toUpperCase();
}

function snapshotView(
  roomStore: IfcDataStore,
  portable: NonNullable<ReturnType<typeof roomSymbolicSource>>,
  modelId: string,
  unplaced: string[],
  localNamedEdits: ReadonlySet<string>,
  stayed: string[],
  sourceIdByRoomId: Map<number, number>,
): { view: MutablePropertyView; quantities: RoomExportQuantities } | null {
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
    const originalPsetsByName = new Map(originalPsets.map(pset => [pset.name, pset]));
    const roomPsets = portable.structuredPsets.get(sourceId) ?? {};
    for (const pset of originalPsets) {
      const current = roomPsets[pset.name];
      if (!current) {
        view.deletePropertySet(sourceId, pset.name);
        continue;
      }
      for (const prop of pset.properties) {
        if (!(prop.name in current)) view.deleteProperty(sourceId, pset.name, prop.name);
      }
    }
    for (const [psetName, properties] of Object.entries(roomPsets)) for (const [propName, value] of Object.entries(properties)) {
      const original = originalPsetsByName.get(psetName)?.properties.find(item => item.name === propName);
      const scalar = value.value;
      let declaration: ReturnType<typeof validatePropertyDataType> | undefined;
      if (scalar === null || typeof scalar === 'string' || typeof scalar === 'number' || typeof scalar === 'boolean') {
        try { declaration = validatePropertyDataType(scalar, value.type); }
        catch { console.warn('Rejected room export property with an invalid IFC declaration'); continue; }
      }
      const current: Property = { name: propName, type: declaration?.valueType ?? propertyValueTypeFor(value.type), value: scalar, unit: value.unit, dataType: declaration?.dataType };
      if (original && propertyEqual(current, original)) continue;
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
    }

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
  return { view, quantities };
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
  return editsInEffect(roomView).every(mutation => portableRoomIds.has(mutation.entityId) && !refersToRoomRecord(roomStore, mutation));
}

/** Whether an edit names a record by its number in the room's model, which is another record in the file. */
function refersToRoomRecord(roomStore: IfcDataStore, { type, entityId, attributeName, newValue }: Mutation): boolean {
  if (type !== 'UPDATE_POSITIONAL_ATTRIBUTE') return false;
  const slots = referenceAttributeSlotsForStore(roomStore, roomStore.entities.getTypeName(entityId));
  return referencedExpressIds(newValue, slots[Number(attributeName?.slice(1))] ?? false).size > 0;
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
  const omittedPlacements: string[] = [];
  const stayedFollowers: string[] = [];
  const liveEdits = editsInEffect(roomView);
  const localNamedEdits = new Set<string>();
  for (const mutation of liveEdits) {
    if (mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName) {
      const sourceId = sourceIdByRoomId.get(mutation.entityId);
      if (sourceId !== undefined) localNamedEdits.add(`${sourceId}:${mutation.attributeName}`);
    }
  }
  const snapshot = snapshotView(roomStore, portable, modelId, omittedPlacements, localNamedEdits, stayedFollowers, sourceIdByRoomId);
  if (!snapshot) return null;
  const { view, quantities } = snapshot;
  const mutations: Mutation[] = quantities.takeEdits(roomView, liveEdits, sourceIdByRoomId).map(({ setExpressId: _roomRecord, ...mutation }) => ({
    // A detachment also pins the room's own set record. In the source file that
    // id is another record, so the set's GlobalId alone selects it (#14641).
    ...mutation,
    modelId,
    entityId: sourceIdByRoomId.get(mutation.entityId)!,
  }));
  view.applyMutations(mutations);
  const omittedQuantities = quantities.settle();
  return {
    dataStore: portable.dataStore,
    mutationView: view.hasPendingChanges() ? view : undefined,
    toSourceIds,
    omittedPlacements,
    stayedFollowers,
    omittedQuantities,
    resources: portable.resources,
  };
}
