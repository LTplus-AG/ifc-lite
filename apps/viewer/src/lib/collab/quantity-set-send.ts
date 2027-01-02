/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sync touched quantity and property members from a local `MutablePropertyView`
 * into a shared room document, with rollback entries for atomic modelling edits
 * (#14971). Only explicitly touched member names are written or removed so
 * concurrent peer edits, untouched own-unit quantities, and unreadable peer
 * entries in the same set are never overwritten or deleted.
 */

import type { CollabSession, PropertyValue, QuantityDeclaration, SlotUnits } from '@ifc-lite/collab';
import { PropertyValueType, type Property, type Quantity } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import { unroundedPropertyValue } from '@ifc-lite/export/step-records';
import { guessQuantityType } from '@ifc-lite/ifcx';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { FileUnit, IfcDataStore } from '@ifc-lite/parser';
import { QUANTITY_TYPES_MAP } from './deleted-room-entities.js';
import { pathForEntity } from './entity-paths.js';
import { propertyValueTypeFor } from './property-type.js';
import { declarationOf, namedUnitsOf, withNamedUnit } from './quantity-declaration.js';
import { roomPropertyApi } from './room-property-api.js';
import { inUnitOfFile, roomUnitsOf } from './room-units.js';

type RoomDoc = CollabSession['doc'];
interface RoomMap { get(key: string): unknown; entries(): IterableIterator<[string, unknown]> }
interface RoomMutableMap extends RoomMap { set(key: string, value: unknown): void; delete(key: string): void }

export const PROPERTY_TYPE_NAMES: Record<number, string> = {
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
  | {
      path: string;
      kind: 'quantity';
      set: string;
      name: string;
      existed: boolean;
      value: unknown;
      declaration?: QuantityDeclaration;
      rawTypeExisted: boolean;
      rawType?: unknown;
    }
  | { path: string; kind: 'property'; set: string; name: string; value: PropertyValue | undefined };

export interface SetSyncResult {
  held: boolean;
  names: string[];
}

function restoreRawQuantityEntry(
  doc: RoomDoc,
  api: ReturnType<typeof roomPropertyApi>,
  path: string,
  setName: string,
  name: string,
  rawValue: unknown,
  rawTypeExisted: boolean,
  rawType: unknown,
): void {
  const entity = doc.getMap('entities').get(path) as RoomMap | undefined;
  const qsets = entity?.get('quantities') as RoomMap | undefined;
  let qset = qsets?.get(setName) as RoomMutableMap | undefined;
  if (!qset) {
    // Recreate the Y.Map sub-container through collab's own factory inside this
    // atomic transaction, then immediately overwrite with the raw prior value.
    api.setQuantityValue(doc, path, setName, name, 0);
    qset = qsets?.get(setName) as RoomMutableMap | undefined;
  }
  qset?.set(name, structuredClone(rawValue));
  const typeMap = doc.getMap(QUANTITY_TYPES_MAP);
  const typeKey = JSON.stringify([path, setName, name]);
  if (rawTypeExisted) typeMap.set(typeKey, structuredClone(rawType));
  else typeMap.delete(typeKey);
}

/** Restore room properties and quantities recorded before an aborted transaction. */
export function rollbackRoomEntries(doc: RoomDoc, saved: readonly SavedRoomEntry[]): void {
  if (saved.length === 0) return;
  const api = roomPropertyApi();
  for (const previous of [...saved].reverse()) {
    try {
      if (previous.kind === 'quantity') {
        if (!previous.existed) {
          api.deleteQuantityValue(doc, previous.path, previous.set, previous.name);
          if (previous.rawTypeExisted) {
            doc.getMap(QUANTITY_TYPES_MAP).set(
              JSON.stringify([previous.path, previous.set, previous.name]),
              structuredClone(previous.rawType),
            );
          }
        } else if (typeof previous.value === 'number') {
          api.setQuantityValue(doc, previous.path, previous.set, previous.name, previous.value, previous.declaration);
          if (previous.declaration === undefined && previous.rawTypeExisted) {
            doc.getMap(QUANTITY_TYPES_MAP).set(
              JSON.stringify([previous.path, previous.set, previous.name]),
              structuredClone(previous.rawType),
            );
          }
        } else {
          restoreRawQuantityEntry(
            doc, api, previous.path, previous.set, previous.name,
            previous.value, previous.rawTypeExisted, previous.rawType,
          );
        }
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

function recordQuantitySave(
  doc: RoomDoc,
  api: ReturnType<typeof roomPropertyApi>,
  path: string,
  qsetName: string,
  name: string,
  shared: ReadonlyMap<string, unknown>,
  saved: SavedRoomEntry[],
): void {
  const existed = shared.has(name);
  const rawValue = existed ? shared.get(name) : undefined;
  const typeMap = doc.getMap(QUANTITY_TYPES_MAP);
  const typeKey = JSON.stringify([path, qsetName, name]);
  const rawTypeExisted = typeMap.has(typeKey);
  const rawType = rawTypeExisted ? structuredClone(typeMap.get(typeKey)) : undefined;
  const declaration = typeof rawValue === 'number'
    ? api.declaredQuantity(doc, path, qsetName, name, rawValue)
    : undefined;
  saved.push({
    path,
    kind: 'quantity',
    set: qsetName,
    name,
    existed,
    value: existed ? structuredClone(rawValue) : undefined,
    declaration,
    rawTypeExisted,
    rawType,
  });
}

/**
 * Whether the room's existing declaration agrees with `wanted`. A missing
 * declaration (omitted by `declarationForSeed`) agrees when `wanted` is in the
 * file's unit and `guessQuantityType` yields the same IFC quantity class.
 */
function sameDeclaration(
  setName: string,
  qtyName: string,
  there: QuantityDeclaration | undefined,
  wanted: QuantityDeclaration,
): boolean {
  if (there === undefined) {
    return wanted.unit === undefined
      && declarationOf({ name: qtyName, value: 0, type: guessQuantityType(qtyName, setName) }).type === wanted.type;
  }
  if (there.type !== wanted.type) return false;
  if (there.unit === wanted.unit) return true;
  if (!there.unit || !wanted.unit) return false;
  return there.unit.symbol === wanted.unit.symbol && there.unit.siScale === wanted.unit.siScale;
}

export function toScalar(value: unknown): string | number | boolean | null {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  return Array.isArray(value) ? JSON.stringify(value) : String(value);
}

export const normalizedUnit = (unit: unknown): string | undefined =>
  typeof unit === 'string' && unit.length > 0 ? unit : undefined;

function propertyAgrees(
  there: { value?: unknown; type?: unknown; unit?: unknown },
  { value, type, dataType, unit }: Property,
): boolean {
  const scalar = toScalar(value);
  if (there.value !== scalar || typeof there.type !== 'string') return false;
  if (normalizedUnit(there.unit) !== normalizedUnit(unit)) return false;
  return dataType === undefined
    ? there.type === (PROPERTY_TYPE_NAMES[type] ?? 'IfcLabel') || propertyValueTypeFor(there.type) === type
    : there.type.toUpperCase() === dataType.toUpperCase();
}

export function quantityForRoom(quantity: Quantity, units: SlotUnits | undefined, named: readonly FileUnit[], scale?: number) {
  const normalized = withNamedUnit(quantity, named, scale);
  const converted = inUnitOfFile(normalized, units);
  const declaration = converted === null ? declarationOf(normalized)
    : declarationOf({ name: normalized.name, type: normalized.type, value: converted });
  return { roomValue: converted ?? normalized.value, declaration };
}

/** Snapshot the live members before applying a replacement. STEP seeding writes
 * the last member of each name, even across several sets of the same name.
 * Reapplying its display text would turn an untouched list into a scalar. */
export function liveRoomMembers(store: IfcDataStore, view: MutablePropertyView, id: number) {
  const key = (set: string, name: string) => JSON.stringify([set, name]);
  const properties = new Map<string, Property>();
  const quantities = new Map<string, Quantity>();
  for (const set of view.getForEntity(id)) {
    for (const prop of set.properties) {
      // A manual edit may carry a null label even though STEP seeding skips it.
      if (prop.value !== undefined) properties.set(key(set.name, prop.name), prop);
    }
  }
  for (const set of view.getQuantitiesForEntity(id)) {
    for (const qty of set.quantities) quantities.set(key(set.name, qty.name), qty);
  }
  const units = roomUnitsOf(store), named = namedUnitsOf(store);
  return {
    sameProperty(set: string, name: string, there: Partial<PropertyValue>) {
      const prop = properties.get(key(set, name));
      if (!prop) return false;
      // STEP seeds omit property units. A manual write can explicitly clear one.
      const seeded = there.source === undefined && there.unit === undefined && !view.getPropertyMutation(id, set, name);
      return propertyAgrees(there, {
        ...prop, value: unroundedPropertyValue(store, view, id, set, prop),
        dataType: prop.dataType ?? PROPERTY_TYPE_NAMES[prop.type] ?? 'IfcLabel',
        unit: seeded ? undefined : prop.unit,
      });
    },
    sameQuantity(set: string, name: string, value: number, there: QuantityDeclaration | undefined) {
      const qty = quantities.get(key(set, name));
      if (!qty || !Number.isFinite(value)) return false;
      const edit = view.getQuantityMutation(id, set, name);
      const { roomValue, declaration } = quantityForRoom(qty, units, named, edit?.unitSiScale);
      return roomValue === value && sameDeclaration(set, name, there, declaration);
    },
  };
}

function roomSubMap(doc: RoomDoc, path: string, bucket: 'psets' | 'quantities', setName: string): Map<string, unknown> {
  const entity = doc.getMap('entities').get(path) as RoomMap | undefined;
  const set = (entity?.get(bucket) as RoomMap | undefined)?.get(setName) as RoomMap | undefined;
  return new Map(set?.entries() as Iterable<[string, unknown]> | undefined);
}

/**
 * Sync only `touchedNames` of one quantity set on `entityId` into the room doc.
 * Untouched names (concurrent edits, own-unit quantities, unreadable peer entries)
 * are never rewritten or removed. Throws on non-finite values so the caller's
 * transaction rolls back cleanly.
 */
export function mirrorQuantitySetInDoc(
  doc: RoomDoc,
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  entityId: number,
  qsetName: string,
  touchedNames: ReadonlySet<string>,
  units: SlotUnits | undefined,
  namedUnits: readonly FileUnit[],
  saved?: SavedRoomEntry[],
): SetSyncResult {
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
  if (touchedNames.size === 0) return { held: sets.length === 0, names: [] };

  const api = roomPropertyApi();
  const names: string[] = [];

  for (const name of touchedNames) {
    const quantity = wanted.get(name);
    if (quantity) {
      const edit = view.getQuantityMutation(entityId, qsetName, name);
      const { roomValue, declaration } = quantityForRoom(quantity, units, namedUnits, edit?.unitSiScale);
      if (!Number.isFinite(roomValue)) {
        throw new Error(`Quantity #${entityId} ${qsetName}.${name} has a non-finite value`);
      }
      const thereValue = shared.get(name);
      const thereDecl = typeof thereValue === 'number'
        ? api.declaredQuantity(doc, path, qsetName, name, thereValue)
        : undefined;
      if (thereValue !== roomValue || !sameDeclaration(qsetName, name, thereDecl, declaration)) {
        if (saved) recordQuantitySave(doc, api, path, qsetName, name, shared, saved);
        api.setQuantityValue(doc, path, qsetName, name, roomValue, declaration);
      }
      names.push(name);
    } else if (shared.has(name)) {
      if (saved) recordQuantitySave(doc, api, path, qsetName, name, shared, saved);
      api.deleteQuantityValue(doc, path, qsetName, name);
      names.push(name);
    } else {
      // Already absent in both view and room; deletion is held.
      names.push(name);
    }
  }

  return { held: sets.length === 0 || wanted.size > 0, names };
}

/**
 * Sync only `touchedNames` of one property set on `entityId` into the room doc,
 * with rollback tracking. Untouched names in the room are left as they are.
 */
export function mirrorPropertySetInDoc(
  doc: RoomDoc,
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  entityId: number,
  psetName: string,
  touchedNames: ReadonlySet<string>,
  saved?: SavedRoomEntry[],
): SetSyncResult {
  const path = pathForEntity(dataStore, entityId);
  const entities = doc.getMap('entities');
  if (!path || !entities.has(path)) return { held: false, names: [] };

  const sets = view.getForEntity(entityId).filter((s) => s.name === psetName);
  const wanted = new Map<string, Property>();
  for (const set of sets) {
    for (const property of set.properties) {
      if (property.value === undefined) continue;
      if (!wanted.has(property.name)) wanted.set(property.name, property);
    }
  }

  const shared = roomSubMap(doc, path, 'psets', psetName);
  if (touchedNames.size === 0) return { held: sets.length === 0, names: [] };

  const api = roomPropertyApi();
  const names: string[] = [];

  for (const name of touchedNames) {
    const own = wanted.get(name);
    if (own) {
      const there = shared.get(name) as PropertyValue | undefined;
      if (!there || !propertyAgrees(there, own)) {
        const scalar = toScalar(own.value);
        const type = own.dataType === undefined
          ? PROPERTY_TYPE_NAMES[own.type] ?? 'IfcLabel'
          : validatePropertyDataType(scalar, own.dataType).dataType;
        if (saved) {
          saved.push({ path, kind: 'property', set: psetName, name, value: structuredClone(there) });
        }
        const unit = normalizedUnit(own.unit);
        api.setPropertyValue(doc, path, psetName, name, {
          type,
          value: scalar,
          ...(unit !== undefined ? { unit } : {}),
          source: 'manual',
        });
      }
      names.push(name);
    } else if (shared.has(name)) {
      if (saved) {
        saved.push({ path, kind: 'property', set: psetName, name, value: structuredClone(shared.get(name) as PropertyValue | undefined) });
      }
      api.deletePropertyValue(doc, path, psetName, name);
      names.push(name);
    } else {
      names.push(name);
    }
  }

  return { held: sets.length === 0 || wanted.size > 0, names };
}
