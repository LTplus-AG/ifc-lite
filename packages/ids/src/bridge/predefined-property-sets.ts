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

/**
 * Predefined property-set entities (`IfcDoorPanelProperties`, …) are
 * connected to elements via `IfcRelDefinesByProperties` like a normal
 * pset, but their properties live as schema-defined ATTRIBUTES on the
 * entity itself. Surface them as a pset whose name is the entity's
 * `Name` and whose properties are the schema-defined attribute slots
 * beyond Name/Description.
 *
 * A measure attribute (`IfcDoorLiningProperties.LiningDepth`, an
 * `IfcPositiveLengthMeasure`) is in the project's units like any other
 * property value, so it is converted to SI the same way (#7395).
 */
export function appendPredefinedPropertySets(
  store: IfcDataStore,
  expressId: number,
  scales: EntityMeasureScales,
  out: PropertySetInfo[]
): void {
  appendPredefinedFromIds(store, definingPropertySetIds(store, expressId), scales, out);
}

/**
 * Predefined property sets on the element's type object (an
 * `IfcDoorLiningProperties` in an `IfcDoorType`'s `HasPropertySets`), for
 * inheritance by the occurrence like the type's ordinary property sets, and
 * converted to SI with the occurrence's units (#7395).
 */
export function typePredefinedPropertySets(
  store: IfcDataStore,
  expressId: number,
  scales: EntityMeasureScales
): PropertySetInfo[] {
  const typeId = store.relationships?.getRelated?.(expressId, RelationshipType.DefinesByType, 'inverse')?.[0];
  if (typeId === undefined) return [];
  const out: PropertySetInfo[] = [];
  const ids = new Set([...hasPropertySetIds(store, typeId), ...definingPropertySetIds(store, typeId)]);
  appendPredefinedFromIds(store, [...ids], scales, out);
  return out;
}

function definingPropertySetIds(store: IfcDataStore, expressId: number): number[] {
  return store.relationships?.getRelated?.(expressId, RelationshipType.DefinesByProperties, 'inverse') || [];
}

/** A type object's `HasPropertySets` (attribute 5 of `IfcTypeObject`). */
function hasPropertySetIds(store: IfcDataStore, typeId: number): number[] {
  // @raw-entity-enumeration-ok point lookup of one source type object reached through the element's DefinesByType relationship
  const ref = store.entityIndex?.byId?.get?.(typeId);
  if (!ref || !store.source?.length) return [];
  const attr = new EntityExtractor(store.source).extractEntity(ref)?.attributes?.[5];
  return Array.isArray(attr) ? attr.filter((id): id is number => typeof id === 'number') : [];
}

/**
 * Marks `PropertySetInfo` entries bound to a predefined record with that
 * record's identity (`gid:<GlobalId>` or `id:<expressId>`). Kept off the public
 * `PropertySetInfo` shape so:
 *  - the first predefined record sharing an ordinary set's name augments that
 *    ordinary set in place (and snapshots its original ordinary properties in
 *    `ordinaryBase`);
 *  - each additional distinct same-named predefined record gets its own
 *    ordinary-augmented view cloned from `ordinaryBase` (so double-leaf LEFT +
 *    RIGHT `IfcDoorPanelProperties` beside an ordinary `Door Panel` set stay
 *    distinct and both carry the ordinary properties); and
 *  - repeated reads of the same predefined record deduplicate by record identity.
 */
const predefinedIdentity = new WeakMap<PropertySetInfo, string>();
const ordinaryBase = new WeakMap<PropertySetInfo, readonly PropertySetInfo['properties'][number][]>();

function predefinedKey(globalId: string | undefined, psetId?: number): string {
  if (globalId) return `gid:${globalId}`;
  if (psetId !== undefined) return `id:${psetId}`;
  return '';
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

/**
 * Merge a predefined property set into any same-named ordinary sets in `out`,
 * giving each distinct predefined identity its own ordinary-augmented view when
 * multiple predefined records share an ordinary set's name, or appending it as
 * its own predefined entry when no ordinary set shares its name. Deduplicates
 * repeated reads of the same record by identity.
 */
export function mergePredefinedPropertySet(
  out: PropertySetInfo[],
  pset: PropertySetInfo,
  identity = predefinedIdentity.get(pset) ?? ''
): void {
  if (pset.properties.length === 0) return;
  if (identity && out.some((p) => predefinedIdentity.get(p) === identity)) return;
  const pureOrdinary = pset.name ? out.filter((p) => !predefinedIdentity.has(p) && p.name === pset.name) : [];
  if (pureOrdinary.length > 0) {
    for (const target of pureOrdinary) {
      ordinaryBase.set(target, [...target.properties]);
      appendMissingProperties(target.properties, pset.properties);
      predefinedIdentity.set(target, identity);
    }
    return;
  }
  const ordinaryAnchors = pset.name ? out.filter((p) => ordinaryBase.has(p) && p.name === pset.name) : [];
  if (ordinaryAnchors.length > 0) {
    for (const anchor of ordinaryAnchors) {
      const properties = [...ordinaryBase.get(anchor)!];
      appendMissingProperties(properties, pset.properties);
      const entry: PropertySetInfo = { name: pset.name, properties };
      predefinedIdentity.set(entry, identity);
      out.push(entry);
    }
    return;
  }
  const entry: PropertySetInfo = { name: pset.name, properties: [...pset.properties] };
  predefinedIdentity.set(entry, identity);
  out.push(entry);
}

/**
 * Project a mixed list of ordinary and predefined property sets into
 * `PropertySetInfo[]`, preserving ordinary sets and distinct predefined records
 * while merging ordinary/predefined same-name pairs per property.
 */
export function projectPropertySetsWithPredefined<T extends { name: string; globalId?: string; predefined?: true }>(
  sets: readonly T[],
  project: (set: T) => PropertySetInfo,
  out: PropertySetInfo[] = []
): PropertySetInfo[] {
  const predefined: Array<{ projected: PropertySetInfo; identity: string }> = [];
  for (const pset of sets) {
    const projected = project(pset);
    if (pset.predefined) predefined.push({ projected, identity: predefinedKey(pset.globalId) });
    else out.push(projected);
  }
  for (const { projected, identity } of predefined) mergePredefinedPropertySet(out, projected, identity);
  return out;
}

function appendPredefinedFromIds(
  store: IfcDataStore,
  psetIds: number[],
  scales: EntityMeasureScales,
  out: PropertySetInfo[]
): void {
  for (const psetId of psetIds) {
    // @raw-entity-enumeration-ok point lookup for one source pset reached through the parser's source-snapshot relationship index; this is not a base-entity enumeration
    const ref = store.entityIndex?.byId?.get?.(psetId);
    if (!ref) continue;
    const tu = String((ref as { type?: unknown }).type).toUpperCase();
    if (tu === 'IFCPROPERTYSET' || tu === 'IFCELEMENTQUANTITY') continue;
    if (!tu.endsWith('PROPERTIES')) continue;

    const set = readPredefinedPropertySet(store, psetId, tu);
    if (!set) continue;

    const properties = set.properties.map((a) => {
      // The attribute's declared EXPRESS type is its dataType (PanelOperation
      // → IFCDOORPANELOPERATIONENUM).
      const value =
        typeof a.value === 'number'
          ? applyUnitConversion(a.value, undefined, a.dataType, scales.length, scales).value
          : a.value;
      return { name: a.name, value, dataType: a.dataType };
    });
    mergePredefinedPropertySet(out, { name: set.name, properties }, predefinedKey(set.globalId, psetId));
  }
}
