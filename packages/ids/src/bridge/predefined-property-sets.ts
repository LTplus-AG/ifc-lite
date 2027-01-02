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
import { applyUnitConversion, type EntityMeasureScales } from './units.js';

type PredefinedKind = 'lining' | 'panel';

/**
 * One predefined property-set entity (`IfcDoorLiningProperties`,
 * `IfcDoorPanelProperties`, ...) kept distinct from ordinary property and
 * quantity sets until final view projection, so multiple same-named ordinary
 * sets never collapse onto one predefined record and ordinary/quantity values
 * always keep precedence over predefined attributes.
 */
export interface PredefinedRecord {
  name: string;
  identity: string;
  kind?: PredefinedKind;
  properties: PropertySetInfo['properties'];
}

export interface PropertySetSources {
  ordinary: PropertySetInfo[];
  predefined: PredefinedRecord[];
}

const ordinaryViewGroup = new WeakMap<PropertySetInfo, symbol>();
const predefinedPropertyObjects = new WeakSet<object>();

export function ordinaryViewGroupOf(pset: PropertySetInfo): symbol | undefined {
  return ordinaryViewGroup.get(pset);
}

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

function appendMissingProperties(
  target: PropertySetInfo['properties'],
  source: readonly PropertySetInfo['properties'][number][]
): void {
  for (const prop of source) {
    if (!target.some((p) => p.name === prop.name)) {
      target.push(prop);
    }
  }
}

function appendGroupInherited(
  targets: ReadonlyArray<{ ownProps: PropertySetInfo['properties']; inheritedProps: PropertySetInfo['properties'] }>,
  source: readonly PropertySetInfo['properties'][number][]
): void {
  const shadowed = new Set<string>();
  for (const t of targets) {
    for (const p of t.ownProps) shadowed.add(p.name);
    for (const p of t.inheritedProps) shadowed.add(p.name);
  }
  const additions: PropertySetInfo['properties'] = [];
  for (const p of source) {
    if (!shadowed.has(p.name)) { shadowed.add(p.name); additions.push(p); }
  }
  if (additions.length > 0) for (const t of targets) t.inheritedProps.push(...additions);
}

interface ComposedOrdinary {
  name: string;
  ownProps: PropertySetInfo['properties'];
  inheritedProps: PropertySetInfo['properties'];
}

interface ComposedPredefined {
  name: string;
  identity: string;
  kind?: PredefinedKind;
  ownProps: PropertySetInfo['properties'];
  inheritedProps: PropertySetInfo['properties'];
}

/**
 * Compose occurrence and type property sources into final `PropertySetInfo[]`
 * views:
 *  - independent same-named ordinary sets stay separate; a property on any
 *    same-named occurrence set shadows the type across the whole group (#16136);
 *  - distinct predefined records sharing an ordinary set's name fan out into
 *    separate views, each carrying that ordinary set's properties;
 *  - same-identity predefined records deduplicate across occurrence and type;
 *  - precedence per property is: occurrence ordinary/quantity > occurrence
 *    predefined > type ordinary/quantity > type predefined.
 */
export function combineOwnAndInheritedSources(
  own: PropertySetSources,
  inherited: PropertySetSources
): PropertySetInfo[] {
  const composedOrdinary: ComposedOrdinary[] = own.ordinary.map((o) => ({
    name: o.name,
    ownProps: [...o.properties],
    inheritedProps: [],
  }));
  const ownIndicesByName = new Map<string, number[]>();
  for (let i = 0; i < composedOrdinary.length; i++) {
    const name = composedOrdinary[i].name;
    if (!name) continue;
    const bucket = ownIndicesByName.get(name);
    if (bucket) bucket.push(i);
    else ownIndicesByName.set(name, [i]);
  }
  for (const inh of inherited.ordinary) {
    const indices = inh.name ? ownIndicesByName.get(inh.name) : undefined;
    if (!indices) {
      composedOrdinary.push({ name: inh.name, ownProps: [], inheritedProps: [...inh.properties] });
      continue;
    }
    appendGroupInherited(indices.map((index) => composedOrdinary[index]), inh.properties);
  }

  const composedPredefined: ComposedPredefined[] = own.predefined
    .filter((p) => p.properties.length > 0)
    .map((p) => ({
      name: p.name,
      identity: p.identity,
      kind: p.kind,
      ownProps: [...p.properties],
      inheritedProps: [],
    }));
  const inheritedLiningCountByName = new Map<string, number>();
  for (const inh of inherited.predefined) {
    if (inh.properties.length > 0 && inh.name && inh.kind === 'lining') {
      inheritedLiningCountByName.set(inh.name, (inheritedLiningCountByName.get(inh.name) ?? 0) + 1);
    }
  }
  for (const inh of inherited.predefined) {
    if (!inh.properties.length) continue;
    if (inh.identity) {
      const same = composedPredefined.filter((r) => r.identity === inh.identity);
      if (same.length > 0) {
        for (const target of same) if (inh.kind && !target.kind) target.kind = inh.kind;
        appendGroupInherited(same, inh.properties);
        continue;
      }
    }
    // Single-slot lining records (IfcDoorLiningProperties / IfcWindowLiningProperties)
    // merge per property by name; distinct panel records stay separate.
    if (inh.name && inh.kind === 'lining' && inheritedLiningCountByName.get(inh.name) === 1) {
      const ownTargets = composedPredefined.filter(
        (target) => target.name === inh.name && target.ownProps.length > 0 && target.kind === 'lining'
      );
      if (ownTargets.length > 0) {
        appendGroupInherited(ownTargets, inh.properties);
        continue;
      }
    }
    composedPredefined.push({
      name: inh.name,
      identity: inh.identity,
      kind: inh.kind,
      ownProps: [],
      inheritedProps: [...inh.properties],
    });
  }

  const predefinedByName = new Map<string, ComposedPredefined[]>();
  for (const pre of composedPredefined) {
    if (!pre.name) continue;
    const bucket = predefinedByName.get(pre.name);
    if (bucket) bucket.push(pre);
    else predefinedByName.set(pre.name, [pre]);
  }

  const out: PropertySetInfo[] = [];
  const matchedPredefinedNames = new Set<string>();
  for (const ord of composedOrdinary) {
    const preList = ord.name ? predefinedByName.get(ord.name) : undefined;
    if (!preList) {
      const properties = [...ord.ownProps];
      appendMissingProperties(properties, ord.inheritedProps);
      out.push({ name: ord.name, properties });
      continue;
    }
    matchedPredefinedNames.add(ord.name);
    const ownIndices = ownIndicesByName.get(ord.name);
    const groupOwnNames = ownIndices && ownIndices.length > 1
      ? new Set(ownIndices.flatMap((i) => composedOrdinary[i].ownProps.map((p) => p.name)))
      : undefined;
    const group = preList.length > 1 ? Symbol(ord.name) : undefined;
    for (const pre of preList) {
      const properties = [...ord.ownProps];
      appendMissingProperties(properties, pre.ownProps);
      appendMissingProperties(properties, ord.inheritedProps);
      appendMissingProperties(properties, groupOwnNames ? pre.inheritedProps.filter((p) => !groupOwnNames.has(p.name)) : pre.inheritedProps);
      const entry: PropertySetInfo = { name: ord.name, properties };
      if (group) ordinaryViewGroup.set(entry, group);
      out.push(entry);
    }
  }

  for (const pre of composedPredefined) {
    if (pre.name && matchedPredefinedNames.has(pre.name)) continue;
    const properties = [...pre.ownProps];
    appendMissingProperties(properties, pre.inheritedProps);
    out.push({ name: pre.name, properties });
  }
  return out;
}

export function projectSingleOwnerSources(sources: PropertySetSources): PropertySetInfo[] {
  return combineOwnAndInheritedSources(sources, { ordinary: [], predefined: [] });
}
