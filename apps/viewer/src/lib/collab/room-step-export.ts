/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createModelMutationView } from '@/utils/model-mutation-view';
import { validatePropertyDataType } from '@ifc-lite/export';
import { PROPERTY_TYPE_NAMES } from '@ifc-lite/ifcx';
import { getAttributeNamesAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import type { Property, PropertyValue, Quantity } from '@ifc-lite/data';
import { MutablePropertyView, runWithoutRenameRefusal, StoreEditor, type Mutation } from '@ifc-lite/mutations';
import { roomSymbolicSource } from './room-symbolic-source';
import { holdsFileUnits, inUnitOfFile, quantityInRoom, roomUnitsOf } from './room-units';
import { propertyValueTypeFor } from './mutation-bridge';
import { asExpressIdRef, readAttributes, resolvePlacementChain } from '@/lib/placement-core';
import { resolveRotationState } from '@/lib/placement-rotate';
import '@/lib/placement-edit.boot';

export interface RoomStepExportSource {
  dataStore: IfcDataStore;
  mutationView?: MutablePropertyView;
  toSourceIds(ids: ReadonlySet<number> | null | undefined): Set<number> | null | undefined;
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

const hasOwnUnit = ({ explicitUnit, explicitUnitUnresolved }: Quantity): boolean => Boolean(explicitUnit || explicitUnitUnresolved);

/**
 * The number to write for an edit of a quantity that has a unit of its own in the file. That unit goes with the edit, and
 * the number is written in the unit of the file. The room holds it in that already, except in an older version's room,
 * where it is still in the quantity's own unit. `null`, with a warning, when that unit cannot be read.
 */
function writtenInUnitOfFile(roomStore: IfcDataStore, original: Quantity, value: number, units: ReturnType<typeof roomUnitsOf>, place: string): number | null {
  const written = holdsFileUnits(roomStore) ? value : inUnitOfFile({ ...original, value }, units);
  if (written === null) console.warn(`[room export] ${place} was edited, but its unit cannot be read: left as in the file`);
  return written;
}

function snapshotView(
  roomStore: IfcDataStore,
  portable: NonNullable<ReturnType<typeof roomSymbolicSource>>,
  modelId: string,
): MutablePropertyView {
  const view = createModelMutationView(portable.dataStore, modelId), units = roomUnitsOf(portable.dataStore);
  const editor = new StoreEditor(portable.dataStore, view);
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
      if (value === undefined) {
        if (!originalValue) continue;
        const type = portable.dataStore.entities.getTypeName(sourceId);
        const index = getAttributeNamesAcrossSchemas(type).indexOf(name);
        if (index >= 0) {
          if (name === 'Name') runWithoutRenameRefusal(view, () => editor.setPositionalAttribute(sourceId, index, null));
          else editor.setPositionalAttribute(sourceId, index, null);
        }
      } else if (typeof value === 'string' && value !== originalValue) {
        if (name === 'Name') runWithoutRenameRefusal(view, () => view.setAttribute(sourceId, name, value));
        else view.setAttribute(sourceId, name, value);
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

    const roomQsets = portable.structuredQuantities.get(sourceId) ?? {};
    const roomQsetDisplay = new Map(roomStore.getQuantities(roomId).map(qset => [qset.name, qset]));
    const originalQsets = portable.dataStore.getQuantities(sourceId);
    const originalQsetsByName = new Map(originalQsets.map(qset => [qset.name, qset]));
    const roomQsetNames = new Set(Object.keys(roomQsets));
    for (const qset of originalQsets) {
      // What the room was never given is not gone from it.
      const given = qset.quantities.filter(quantity => quantityInRoom(roomStore, quantity, units) !== null);
      if (!roomQsetNames.has(qset.name) && given.length === qset.quantities.length) view.deleteQuantitySet(sourceId, qset.name);
      else for (const quantity of given) {
        if (!(quantity.name in (roomQsets[qset.name] ?? {}))) view.deleteQuantity(sourceId, qset.name, quantity.name);
      }
    }
    for (const [qsetName, quantities] of Object.entries(roomQsets)) for (const [quantityName, value] of Object.entries(quantities)) {
      const original = originalQsetsByName.get(qsetName)?.quantities.find(item => item.name === quantityName);
      const displayed = roomQsetDisplay.get(qsetName)?.quantities.find(item => item.name === quantityName);
      const current: Quantity = { name: quantityName, type: original?.type ?? displayed?.type ?? 0, value };
      if (original && quantityInRoom(roomStore, original, units) === value) continue;
      const ownUnit = original !== undefined && hasOwnUnit(original);
      const written = ownUnit ? writtenInUnitOfFile(roomStore, original, value, units, `${qsetName}.${quantityName}`) : value;
      if (written === null) continue;
      view.setQuantity(
        sourceId,
        qsetName,
        quantityName,
        written,
        original?.type ?? current.type,
        ownUnit ? null : original?.unit ?? displayed?.unit,
      );
    }

    const placement = portable.placements.get(sourceId);
    if (!placement) continue;
    const chain = resolvePlacementChain(portable.dataStore, view, editor, sourceId);
    if (chain) editor.setPositionalAttribute(chain.cartesianPointId, 0, placement.location);
    const axisAttrs = chain ? readAttributes(portable.dataStore, view, editor, chain.axisPlacementId) : null;
    const axisId = asExpressIdRef(axisAttrs?.[1]);
    if (axisId && placement.axis) editor.setPositionalAttribute(axisId, 0, placement.axis);
    const rotation = resolveRotationState(portable.dataStore, view, editor, sourceId);
    if (rotation?.refDirectionId && placement.refDirection) {
      editor.setPositionalAttribute(rotation.refDirectionId, 0, placement.refDirection);
    }
  }
  return view;
}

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
  return roomView.getMutations().every(mutation => portableRoomIds.has(mutation.entityId));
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
  const portable = roomSymbolicSource(roomStore);
  if (!portable || !canExportRoomAsStep(roomStore, roomView)) return null;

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
  const view = snapshotView(roomStore, portable, modelId);
  const units = roomUnitsOf(portable.dataStore);
  /** An edit nobody was sent names no unit, because the room's model has none for the quantity. In the file it can have one. */
  const inFileUnit = (mutation: Mutation): Mutation[] => {
    const { type, entityId, psetName, propName, newValue } = mutation;
    if ((type !== 'CREATE_QUANTITY' && type !== 'UPDATE_QUANTITY') || mutation.unit !== undefined || typeof newValue !== 'number') return [mutation];
    const original = portable.dataStore.getQuantities(entityId).find(({ name }) => name === psetName)?.quantities.find(({ name }) => name === propName);
    if (!original || !hasOwnUnit(original)) return [mutation];
    const written = writtenInUnitOfFile(roomStore, original, newValue, units, `${psetName}.${propName}`);
    return written === null ? [] : [{ ...mutation, newValue: written, unitRemoved: true }];
  };
  const mutations: Mutation[] = (roomView?.getMutations() ?? []).map(({ setExpressId: _roomRecord, ...mutation }) => ({
    // A detachment also pins the room's own set record. In the source file that
    // id is another record, so the set's GlobalId alone selects it (#14641).
    ...mutation,
    modelId,
    entityId: sourceIdByRoomId.get(mutation.entityId)!,
  }));
  view.applyMutations(mutations.flatMap(inFileUnit));
  return {
    dataStore: portable.dataStore,
    mutationView: view.hasPendingChanges() ? view : undefined,
    toSourceIds,
    resources: portable.resources,
  };
}
