/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  type IfcDataStore,
  EntityExtractor,
  mergeInheritedPropertySets,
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
  appendTypeOwnPredefinedPropertySets(store, typeId, scales, out);
  return out;
}

/**
 * Append a type object's own predefined property sets (from `HasPropertySets`
 * and `IfcRelDefinesByProperties`) into `out`, deduplicated by record identity.
 */
export function appendTypeOwnPredefinedPropertySets(
  store: IfcDataStore,
  typeId: number,
  scales: EntityMeasureScales,
  out: PropertySetInfo[]
): void {
  const ids = new Set([...hasPropertySetIds(store, typeId), ...definingPropertySetIds(store, typeId)]);
  appendPredefinedFromIds(store, [...ids], scales, out);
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
type PredefinedKind = 'lining' | 'panel';

const predefinedIdentity = new WeakMap<PropertySetInfo, string>();
const predefinedKind = new WeakMap<PropertySetInfo, PredefinedKind>();
const ordinaryBase = new WeakMap<PropertySetInfo, readonly PropertySetInfo['properties'][number][]>();
const carriedOrdinaryProps = new WeakMap<PropertySetInfo, readonly PropertySetInfo['properties'][number][]>();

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
  const kind = predefinedKind.get(pset) ?? inferPredefinedKind(pset.properties);
  if (!pset.properties.length) return;
  if (identity) {
    const existing = out.find((p) => predefinedIdentity.get(p) === identity);
    if (existing) {
      if (kind && !predefinedKind.has(existing)) predefinedKind.set(existing, kind);
      return;
    }
  }
  const { name } = pset;
  if (name) {
    let matched = false;
    for (const target of out) {
      if (target.name !== name || predefinedIdentity.has(target)) continue;
      const orig = [...target.properties];
      ordinaryBase.set(target, orig);
      carriedOrdinaryProps.set(target, orig);
      appendMissingProperties(target.properties, pset.properties);
      predefinedIdentity.set(target, identity);
      if (kind) predefinedKind.set(target, kind);
      matched = true;
    }
    if (matched) return;
    for (const anchor of [...out]) {
      if (anchor.name !== name || !ordinaryBase.has(anchor)) continue;
      const orig = ordinaryBase.get(anchor)!;
      const properties = [...orig];
      appendMissingProperties(properties, pset.properties);
      const entry: PropertySetInfo = { name, properties };
      predefinedIdentity.set(entry, identity);
      if (kind) predefinedKind.set(entry, kind);
      carriedOrdinaryProps.set(entry, orig);
      out.push(entry);
      matched = true;
    }
    if (matched) return;
  }
  const entry: PropertySetInfo = { name, properties: [...pset.properties] };
  predefinedIdentity.set(entry, identity);
  if (kind) predefinedKind.set(entry, kind);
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
    if (pset.predefined) {
      const kind = inferPredefinedKind(projected.properties);
      if (kind) predefinedKind.set(projected, kind);
      predefined.push({ projected, identity: predefinedKey(pset.globalId) });
    } else {
      out.push(projected);
    }
  }
  for (const { projected, identity } of predefined) mergePredefinedPropertySet(out, projected, identity);
  return out;
}

/**
 * Merge `additions` (ordinary sets or quantity sets) into `base` per property
 * while keeping `predefinedIdentity` and `ordinaryBase` markers attached to any
 * set copied by `mergeInheritedPropertySets`.
 */
export function mergePreservingPredefinedMeta(
  base: PropertySetInfo[],
  additions: PropertySetInfo[],
): PropertySetInfo[] {
  const merged = mergeInheritedPropertySets(base, additions);
  for (let i = 0; i < base.length; i++) {
    const before = base[i];
    const after = merged[i];
    if (before === after) continue;
    const id = predefinedIdentity.get(before);
    if (id !== undefined) predefinedIdentity.set(after, id);
    const kind = predefinedKind.get(before);
    if (kind !== undefined) predefinedKind.set(after, kind);
    const added = after.properties.slice(before.properties.length);
    const orig = ordinaryBase.get(before);
    if (orig) {
      ordinaryBase.set(after, [...orig, ...added]);
    }
    const carried = carriedOrdinaryProps.get(before);
    if (carried || added.length > 0) {
      carriedOrdinaryProps.set(after, [...(carried ?? []), ...added]);
    }
  }
  return merged;
}

/**
 * Merge an occurrence's own sets with inherited type sets, keeping each
 * distinct inherited predefined record (e.g. double-leaf LEFT and RIGHT
 * `IfcDoorPanelProperties`) as its own view rather than folding later panels
 * into an occurrence's ordinary set by name.
 */
export function mergeInheritedPropertySetsWithPredefined(
  own: PropertySetInfo[],
  inherited: PropertySetInfo[],
): PropertySetInfo[] {
  if (inherited.length === 0) return own.slice();

  const inheritedOrdinary: PropertySetInfo[] = [];
  const inheritedPredefined: PropertySetInfo[] = [];
  for (const set of inherited) {
    if (predefinedIdentity.has(set)) inheritedPredefined.push(set);
    else inheritedOrdinary.push(set);
  }

  const merged = mergePreservingPredefinedMeta(own, inheritedOrdinary);
  if (inheritedPredefined.length === 0) return merged;

  // Propagate type-level ordinary/quantity properties carried by inherited
  // predefined views onto every same-named own set (including distinct
  // occurrence-owned predefined panels) before identity/name branching.
  const inheritedOrdinaryByName = new Map<string, PropertySetInfo['properties']>();
  for (const set of inheritedPredefined) {
    const carried = carriedOrdinaryProps.get(set);
    if (!set.name || !carried?.length) continue;
    let bucket = inheritedOrdinaryByName.get(set.name);
    if (!bucket) {
      bucket = [];
      inheritedOrdinaryByName.set(set.name, bucket);
    }
    appendMissingProperties(bucket, carried);
  }
  if (inheritedOrdinaryByName.size > 0) {
    for (const target of merged) {
      const extra = inheritedOrdinaryByName.get(target.name);
      if (!extra) continue;
      appendMissingProperties(target.properties, extra);
      const orig = ordinaryBase.get(target);
      if (orig) {
        const nextOrig = [...orig];
        appendMissingProperties(nextOrig, extra);
        ordinaryBase.set(target, nextOrig);
      }
    }
  }

  const inheritedLiningCountByName = new Map<string, number>();
  for (const set of inheritedPredefined) {
    if (set.name && predefinedKind.get(set) === 'lining') {
      inheritedLiningCountByName.set(set.name, (inheritedLiningCountByName.get(set.name) ?? 0) + 1);
    }
  }
  const ownPredefined = new Set<PropertySetInfo>(merged.filter((set) => predefinedIdentity.has(set)));

  for (const pset of inheritedPredefined) {
    const identity = predefinedIdentity.get(pset) ?? '';
    if (identity) {
      const sameIdentity = merged.filter((target) => predefinedIdentity.get(target) === identity);
      if (sameIdentity.length > 0) {
        for (const target of sameIdentity) appendMissingProperties(target.properties, pset.properties);
        continue;
      }
    }
    const hasOrdinary = Boolean(pset.name) && merged.some(
      (target) => target.name === pset.name && (!predefinedIdentity.has(target) || (ordinaryBase.has(target) && !ownPredefined.has(target)))
    );
    // Only single-slot lining records (IfcDoorLiningProperties / IfcWindowLiningProperties)
    // override per property by name; distinct panel records (e.g. LEFT vs MIDDLE) stay separate.
    if (!hasOrdinary && pset.name && predefinedKind.get(pset) === 'lining' && inheritedLiningCountByName.get(pset.name) === 1) {
      const ownTargets = merged.filter(
        (target) => target.name === pset.name && ownPredefined.has(target) && predefinedKind.get(target) === 'lining'
      );
      if (ownTargets.length > 0) {
        for (const target of ownTargets) appendMissingProperties(target.properties, pset.properties);
        continue;
      }
    }
    mergePredefinedPropertySet(merged, pset, identity);
  }
  return merged;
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
    const entry: PropertySetInfo = { name: set.name, properties };
    const kind: PredefinedKind | undefined = tu.includes('PANEL')
      ? 'panel'
      : tu.includes('LINING')
        ? 'lining'
        : inferPredefinedKind(properties);
    if (kind) predefinedKind.set(entry, kind);
    mergePredefinedPropertySet(out, entry, predefinedKey(set.globalId, psetId));
  }
}
