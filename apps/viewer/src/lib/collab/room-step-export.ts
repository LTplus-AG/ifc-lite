/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createModelMutationView } from '@/utils/model-mutation-view';
import { validatePropertyDataType } from '@ifc-lite/export';
import { PROPERTY_TYPE_NAMES } from '@ifc-lite/ifcx';
import { getAttributeNamesAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import type { Property, PropertyValue } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor, type Mutation } from '@ifc-lite/mutations';
import { roomSymbolicSource } from './room-symbolic-source';
import { RoomExportQuantities } from './room-export-quantities';
import { propertyValueTypeFor } from './mutation-bridge';
import { asExpressIdRef, readPlacementAttributes } from '@/lib/placement-core';
import { ancestorCarrierYawInSource, createSourceAncestorYawMemo, topologicalPlacementOrder } from './placement-move-frame';
import { placementIntoSource, turnedAncestorYaws } from './placement-into-file';

export interface RoomStepExportSource {
  dataStore: IfcDataStore;
  mutationView?: MutablePropertyView;
  toSourceIds(ids: ReadonlySet<number> | null | undefined): Set<number> | null | undefined;
  /** Elements that stand where they were when the model was shared, because their place is not certain. */
  omittedPlacements?: readonly string[];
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
): { view: MutablePropertyView; quantities: RoomExportQuantities } {
  const view = createModelMutationView(portable.dataStore, modelId);
  const quantities = new RoomExportQuantities(roomStore, portable.dataStore, view);
  const editor = new StoreEditor(portable.dataStore, view);
  const turnedYaws = turnedAncestorYaws(portable, view, editor);
  const turnedAncestors = new Set(turnedYaws.keys());
  const attrs = [
    ['Name', (id: number) => portable.dataStore.entities.getName(id)],
    ['Description', (id: number) => portable.dataStore.entities.getDescription(id)],
    ['ObjectType', (id: number) => portable.dataStore.entities.getObjectType(id)],
    ['Tag', (id: number) => portable.dataStore.entities.getTag?.(id) ?? ''],
  ] as const;
  for (const [sourceId, roomId] of portable.ownerIds) {
    const roomAttributes = portable.structuredAttributes.get(sourceId) ?? {};
    for (const [name, original] of attrs) {
      const value = roomAttributes[`bsi::ifc::prop::${name}`];
      const originalValue = original(sourceId);
      if (value === undefined || value === null) {
        // `null` was cleared in the room. The table does not have every Description and ObjectType of the file.
        if (value === undefined && !originalValue) continue;
        const type = portable.dataStore.entities.getTypeName(sourceId);
        const index = getAttributeNamesAcrossSchemas(type).indexOf(name);
        if (index >= 0) editor.setPositionalAttribute(sourceId, index, null);
      } else if (typeof value === 'string' && value !== originalValue) {
        view.setAttribute(sourceId, name, value);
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
  }
  // Replay only moved/turned elements, strictly parents-before-children with a shared memo (#14913).
  const movedIds: number[] = [];
  for (const sourceId of portable.ownerIds.keys()) if (portable.placements.has(sourceId)) movedIds.push(sourceId);
  const omittedTurned = new Set<number>();
  const ancestorMemo = createSourceAncestorYawMemo();
  for (const sourceId of topologicalPlacementOrder(portable.dataStore, view, movedIds)) {
    const placement = portable.placements.get(sourceId)!;
    const moveFrame = portable.moveFrames?.get(sourceId) ?? null;
    const invalidMoveFrame = portable.invalidMoveFrames?.get(sourceId) ?? false;
    const ancestorYaw = ancestorCarrierYawInSource(portable.dataStore, sourceId, turnedYaws, omittedTurned, ancestorMemo);
    if (!placementIntoSource(portable, view, editor, sourceId, placement, portable.baselines.get(sourceId), portable.points?.has(sourceId) === true, turnedAncestors, moveFrame, ancestorYaw, invalidMoveFrame)) {
      const ownPid = asExpressIdRef(readPlacementAttributes(portable.dataStore, view, editor, sourceId)?.[5]);
      if (ownPid !== null && turnedYaws.has(ownPid)) omittedTurned.add(ownPid);
      const roomAttributes = portable.structuredAttributes.get(sourceId) ?? {};
      const name = roomAttributes['bsi::ifc::prop::Name'] ?? portable.dataStore.entities.getName(sourceId);
      unplaced.push(typeof name === 'string' && name ? `${name} (#${sourceId})` : `#${sourceId}`);
    }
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
  const { view, quantities } = snapshotView(roomStore, portable, modelId, omittedPlacements);
  const mutations: Mutation[] = quantities.takeEdits(roomView, editsInEffect(roomView), sourceIdByRoomId).map(({ setExpressId: _roomRecord, ...mutation }) => ({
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
    omittedQuantities,
    resources: portable.resources,
  };
}
