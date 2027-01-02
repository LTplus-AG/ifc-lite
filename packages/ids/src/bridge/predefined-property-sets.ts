/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  type IfcDataStore,
  EntityExtractor,
  readPredefinedPropertySet,
} from '@ifc-lite/parser';
import { RelationshipType } from '@ifc-lite/data';

import type { PropertySetInfo } from '../types.js';
import type { PredefinedKind, PredefinedRecord, PropertySetSources } from './compose-property-sets.js';
import { applyUnitConversion, type EntityMeasureScales } from './units.js';

const predefinedPropertyObjects = new WeakSet<object>();

export function isPredefinedProperty(prop: object): boolean {
  return predefinedPropertyObjects.has(prop);
}

const PANEL_ATTRS = new Set([
  'PanelDepth',
  'PanelOperation',
  'PanelWidth',
  'PanelPosition',
  'OperationType',
  'FrameDepth',
  'FrameThickness',
]);

const LINING_ATTRS = new Set([
  'LiningDepth',
  'LiningThickness',
  'ThresholdDepth',
  'ThresholdThickness',
  'TransomThickness',
  'TransomOffset',
  'LiningOffset',
  'ThresholdOffset',
  'CasingThickness',
  'CasingDepth',
  'LiningToPanelOffsetX',
  'LiningToPanelOffsetY',
  'MullionThickness',
  'FirstTransomOffset',
  'SecondTransomOffset',
  'FirstMullionOffset',
  'SecondMullionOffset',
]);

function inferPredefinedKind(properties: readonly { name: string }[]): PredefinedKind | undefined {
  for (const prop of properties) {
    if (PANEL_ATTRS.has(prop.name)) return 'panel';
    if (LINING_ATTRS.has(prop.name)) return 'lining';
  }
  return undefined;
}

function predefinedKey(globalId: string | undefined, psetId?: number): string {
  if (globalId) return `gid:${globalId}`;
  if (psetId !== undefined) return `id:${psetId}`;
  return '';
}

function definingPropertySetIds(store: IfcDataStore, expressId: number): number[] {
  return store.relationships?.getRelated?.(expressId, RelationshipType.DefinesByProperties, 'inverse') || [];
}

/** A type object's `HasPropertySets` (attribute 5 of `IfcTypeObject`). */
function hasPropertySetIds(store: IfcDataStore, typeId: number): number[] {
  // @raw-entity-enumeration-ok point lookup of one source type object reached through the element's DefinesByType relationship
  const ref = store.entityIndex?.byId?.get?.(typeId) ?? store.deferredEntityIndex?.get?.(typeId);
  if (!ref || !store.source?.length) return [];
  const attr = new EntityExtractor(store.source).extractEntity(ref)?.attributes?.[5];
  return Array.isArray(attr) ? attr.filter((id): id is number => typeof id === 'number') : [];
}

function readPredefinedRecordsFromIds(
  store: IfcDataStore,
  psetIds: readonly number[],
  scales: EntityMeasureScales
): PredefinedRecord[] {
  const out: PredefinedRecord[] = [];
  for (const psetId of psetIds) {
    // @raw-entity-enumeration-ok point lookup for one source pset reached through the parser's source-snapshot relationship index; this is not a base-entity enumeration
    const ref = store.entityIndex?.byId?.get?.(psetId) ?? store.deferredEntityIndex?.get?.(psetId);
    if (!ref) continue;
    const tu = String((ref as { type?: unknown }).type).toUpperCase();
    if (tu === 'IFCPROPERTYSET' || tu === 'IFCELEMENTQUANTITY') continue;
    if (!tu.endsWith('PROPERTIES')) continue;

    const set = readPredefinedPropertySet(store, psetId, tu);
    if (!set || !set.properties.length) continue;

    const properties = set.properties.map((a) => {
      // The attribute's declared EXPRESS type is its dataType (PanelOperation
      // → IFCDOORPANELOPERATIONENUM).
      const value =
        typeof a.value === 'number'
          ? applyUnitConversion(a.value, undefined, a.dataType, scales.length, scales).value
          : a.value;
      const prop = { name: a.name, value, dataType: a.dataType };
      predefinedPropertyObjects.add(prop);
      return prop;
    });
    const kind: PredefinedKind | undefined = tu.includes('PANEL')
      ? 'panel'
      : tu.includes('LINING')
        ? 'lining'
        : inferPredefinedKind(properties);
    const identity = predefinedKey(set.globalId, psetId);
    if (identity) {
      const existing = out.find((r) => r.identity === identity);
      if (existing) {
        if (kind && !existing.kind) existing.kind = kind;
        continue;
      }
    }
    out.push({ name: set.name, identity, kind, properties });
  }
  return out;
}

export function readOwnPredefinedRecords(
  store: IfcDataStore,
  expressId: number,
  scales: EntityMeasureScales
): PredefinedRecord[] {
  return readPredefinedRecordsFromIds(store, definingPropertySetIds(store, expressId), scales);
}

export function readTypeOwnPredefinedRecords(
  store: IfcDataStore,
  typeId: number,
  scales: EntityMeasureScales
): PredefinedRecord[] {
  const ids = new Set([...hasPropertySetIds(store, typeId), ...definingPropertySetIds(store, typeId)]);
  return readPredefinedRecordsFromIds(store, [...ids], scales);
}

export function readInheritedPredefinedRecords(
  store: IfcDataStore,
  expressId: number,
  scales: EntityMeasureScales
): PredefinedRecord[] {
  const typeId = store.relationships?.getRelated?.(expressId, RelationshipType.DefinesByType, 'inverse')?.[0];
  if (typeId === undefined) return [];
  return readTypeOwnPredefinedRecords(store, typeId, scales);
}

function appendUniquePredefinedRecords(
  target: PredefinedRecord[],
  additions: readonly PredefinedRecord[]
): void {
  for (const record of additions) {
    if (!record.properties.length) continue;
    if (record.identity) {
      const existing = target.find((r) => r.identity === record.identity);
      if (existing) {
        if (record.kind && !existing.kind) existing.kind = record.kind;
        continue;
      }
    }
    target.push(record);
  }
}

export function mergePredefinedSources(
  store: IfcDataStore,
  sourcePredefined: readonly PredefinedRecord[],
  parserPredefined: readonly PredefinedRecord[]
): PredefinedRecord[] {
  const out = [...sourcePredefined];
  appendUniquePredefinedRecords(
    out,
    store.source?.length ? parserPredefined.filter((r) => r.identity !== '') : parserPredefined,
  );
  return out;
}

export function partitionPropertySets<T extends { name: string; globalId?: string; predefined?: true }>(
  sets: readonly T[],
  project: (set: T) => PropertySetInfo
): PropertySetSources {
  const ordinary: PropertySetInfo[] = [];
  const predefined: PredefinedRecord[] = [];
  for (const pset of sets) {
    const projected = project(pset);
    if (pset.predefined) {
      for (const prop of projected.properties) predefinedPropertyObjects.add(prop);
      appendUniquePredefinedRecords(predefined, [{
        name: projected.name,
        identity: predefinedKey(pset.globalId),
        kind: inferPredefinedKind(projected.properties),
        properties: projected.properties,
      }]);
    } else {
      ordinary.push(projected);
    }
  }
  return { ordinary, predefined };
}
