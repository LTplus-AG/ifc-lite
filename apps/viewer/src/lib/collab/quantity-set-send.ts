/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sync whole quantity sets and property sets from a local `MutablePropertyView`
 * into a shared room document, with rollback entries for atomic modelling edits
 * (#14971).
 */

import type { CollabSession, PropertyValue, QuantityDeclaration, SlotUnits } from '@ifc-lite/collab';
import { PropertyValueType, type Property, type Quantity } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { FileUnit, IfcDataStore } from '@ifc-lite/parser';
import { pathForEntity } from './entity-paths.js';
import { propertyValueTypeFor } from './property-type.js';
import { declarationOf, withNamedUnit } from './quantity-declaration.js';
import { roomPropertyApi } from './room-property-api.js';
import { inUnitOfFile } from './room-units.js';

type RoomDoc = CollabSession['doc'];
interface RoomMap { get(key: string): unknown; entries(): IterableIterator<[string, unknown]> }

const PROPERTY_TYPE_NAMES: Record<number, string> = {
  [PropertyValueType.String]: 'IfcText',
  [PropertyValueType.Real]: 'IfcReal',
  [PropertyValueType.Integer]: 'IfcInteger',
  [PropertyValueType.Boolean]: 'IfcBoolean',
  [PropertyValueType.Logical]: 'IfcLogical',
  [PropertyValueType.Label]: 'IfcLabel',
  [PropertyValueType.Identifier]: 'IfcIdentifier',
  [PropertyValueType.Text]: 'IfcText',
  [PropertyValueType.Enum]: 'IfcLabel',
  [PropertyValueType.Reference]: 'IfcLabel',
  [PropertyValueType.List]: 'IfcText',
};

export type SavedRoomEntry =
  | { path: string; kind: 'quantity'; set: string; name: string; value: number | undefined; declaration?: QuantityDeclaration }
  | { path: string; kind: 'property'; set: string; name: string; value: PropertyValue | undefined };

/** Restore room properties and quantities recorded before an aborted transaction. */
export function rollbackRoomEntries(doc: RoomDoc, saved: readonly SavedRoomEntry[]): void {
  if (saved.length === 0) return;
  const api = roomPropertyApi();
  for (const previous of [...saved].reverse()) {
    try {
      if (previous.kind === 'quantity') {
        if (previous.value === undefined) api.deleteQuantityValue(doc, previous.path, previous.set, previous.name);
        else api.setQuantityValue(doc, previous.path, previous.set, previous.name, previous.value, previous.declaration);
      } else if (previous.value === undefined) {
        api.deletePropertyValue(doc, previous.path, previous.set, previous.name);
      } else {
        api.setPropertyValue(doc, previous.path, previous.set, previous.name, previous.value);
      }
    } catch (rollbackError) {
      console.warn('[collab] could not restore shared set entry during rollback', rollbackError);
    }
  }
}

function sameDeclaration(a: QuantityDeclaration | undefined, b: QuantityDeclaration | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.type !== b.type) return false;
  if (a.unit === b.unit) return true;
  if (!a.unit || !b.unit) return false;
  return a.unit.symbol === b.unit.symbol && a.unit.siScale === b.unit.siScale;
}

function toScalar(value: unknown): string | number | boolean | null {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  return Array.isArray(value) ? JSON.stringify(value) : String(value);
}

function propertyAgrees(there: { value?: unknown; type?: unknown }, { value, type, dataType }: Property): boolean {
  const scalar = toScalar(value);
  if (there.value !== scalar || typeof there.type !== 'string') return false;
  return dataType === undefined
    ? there.type === (PROPERTY_TYPE_NAMES[type] ?? 'IfcLabel') || propertyValueTypeFor(there.type) === type
    : there.type.toUpperCase() === dataType.toUpperCase();
}

function roomSubMap(doc: RoomDoc, path: string, bucket: 'psets' | 'quantities', setName: string): Map<string, unknown> {
  const entity = doc.getMap('entities').get(path) as RoomMap | undefined;
  const set = (entity?.get(bucket) as RoomMap | undefined)?.get(setName) as RoomMap | undefined;
  return new Map(set?.entries() as Iterable<[string, unknown]> | undefined);
}

/**
 * Sync one quantity set on `entityId` into the room doc.
 * Returns the quantity names now held by the room (or `null` when the entity is absent from the room).
 * Throws if a quantity has a non-finite value so the caller's transaction rolls back cleanly.
 */
export function mirrorQuantitySetInDoc(
  doc: RoomDoc,
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  entityId: number,
  qsetName: string,
  units: SlotUnits | undefined,
  namedUnits: readonly FileUnit[],
  saved?: SavedRoomEntry[],
): { held: boolean; names: string[] } {
  const path = pathForEntity(dataStore, entityId);
  const entities = doc.getMap('entities');
  if (!path || !entities.has(path)) return { held: false, names: [] };

  const sets = view.getQuantitiesForEntity(entityId).filter((s) => s.name === qsetName);
  const wanted = new Map<string, Quantity>();
  for (const set of sets) {
    for (const q of set.quantities) {
      if (!wanted.has(q.name)) wanted.set(q.name, q);
    }
  }

  const shared = roomSubMap(doc, path, 'quantities', qsetName);
  const holds = sets.length === 0 || wanted.size > 0;
  if (!holds && shared.size === 0) return { held: false, names: [] };

  const api = roomPropertyApi();
  const names: string[] = [];

  for (const quantity of wanted.values()) {
    const edit = view.getQuantityMutation(entityId, qsetName, quantity.name);
    const normalized = withNamedUnit(quantity, namedUnits, edit?.unitSiScale);
    const converted = inUnitOfFile(normalized, units);
    const roomValue = converted ?? normalized.value;
    if (!Number.isFinite(roomValue)) {
      throw new Error(`Quantity #${entityId} ${qsetName}.${quantity.name} has a non-finite value`);
    }
    const declaration = converted !== null
      ? declarationOf({ name: normalized.name, type: normalized.type, value: converted })
      : declarationOf(normalized);

    const thereValue = shared.get(quantity.name);
    const thereDecl = typeof thereValue === 'number'
      ? api.declaredQuantity(doc, path, qsetName, quantity.name, thereValue)
      : undefined;
    if (thereValue !== roomValue || !sameDeclaration(thereDecl, declaration)) {
      if (saved) {
        const prev = typeof thereValue === 'number' ? thereValue : undefined;
        saved.push({ path, kind: 'quantity', set: qsetName, name: quantity.name, value: prev, declaration: thereDecl });
      }
      api.setQuantityValue(doc, path, qsetName, quantity.name, roomValue, declaration);
    }
    names.push(quantity.name);
  }

  for (const [name, thereValue] of shared) {
    if (wanted.has(name)) continue;
    if (saved) {
      const prev = typeof thereValue === 'number' ? thereValue : undefined;
      const thereDecl = prev !== undefined ? api.declaredQuantity(doc, path, qsetName, name, prev) : undefined;
      saved.push({ path, kind: 'quantity', set: qsetName, name, value: prev, declaration: thereDecl });
    }
    api.deleteQuantityValue(doc, path, qsetName, name);
    names.push(name);
  }

  return { held: holds, names };
}

/**
 * Sync one property set on `entityId` into the room doc, with rollback tracking.
 * Returns whether the room holds the resulting set state.
 */
export function mirrorPropertySetInDoc(
  doc: RoomDoc,
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  entityId: number,
  psetName: string,
  saved?: SavedRoomEntry[],
): boolean {
  const path = pathForEntity(dataStore, entityId);
  const entities = doc.getMap('entities');
  if (!path || !entities.has(path)) return false;

  const sets = view.getForEntity(entityId).filter((s) => s.name === psetName);
  const wanted = new Map<string, Property>();
  for (const set of sets) {
    for (const property of set.properties) {
      if (property.value === undefined) continue;
      if (!wanted.has(property.name)) wanted.set(property.name, property);
    }
  }

  const shared = roomSubMap(doc, path, 'psets', psetName);
  const holds = sets.length === 0 || wanted.size > 0;
  if (!holds && shared.size === 0) return false;

  const api = roomPropertyApi();

  for (const own of wanted.values()) {
    const there = shared.get(own.name) as PropertyValue | undefined;
    if (there && propertyAgrees(there, own)) continue;
    const scalar = toScalar(own.value);
    const type = own.dataType === undefined
      ? PROPERTY_TYPE_NAMES[own.type] ?? 'IfcLabel'
      : validatePropertyDataType(scalar, own.dataType).dataType;
    if (saved) {
      saved.push({ path, kind: 'property', set: psetName, name: own.name, value: structuredClone(there) });
    }
    api.setPropertyValue(doc, path, psetName, own.name, { type, value: scalar, source: 'manual' });
  }

  for (const [name, there] of shared) {
    if (wanted.has(name)) continue;
    if (saved) {
      saved.push({ path, kind: 'property', set: psetName, name, value: structuredClone(there as PropertyValue | undefined) });
    }
    api.deletePropertyValue(doc, path, psetName, name);
  }

  return holds;
}
