/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as Y from 'yjs';
import {
  ENTITY_KEY,
  type ClassificationRef,
  type GeometryRefRecord,
  type MaterialAssignment,
  type PropertyValue,
} from './schema.js';
import { noteChild } from './child-history.js';
import { declareQuantity, forgetQuantity, type QuantityDeclaration } from './quantity-types.js';
import { assertStructuredName, getEntity, SPACE_QUANTITIES } from './entity-core.js';
import { isOlderAttributeEdit } from '../snapshot/older-attribute-edits.js';

const CANONICAL_PROP_PREFIX = 'bsi::ifc::prop::';

/* ------------------------------------------------------------------ */
/* Attributes                                                          */
/* ------------------------------------------------------------------ */

/**
 * Set a flat namespaced attribute (e.g. `bsi::ifc::class` or
 * `usd::xformOp::translate`). Mirrors IFCX's wire shape.
 */
export function setAttribute(doc: Y.Doc, path: string, name: string, value: unknown): void {
  const entity = getEntity(doc, path);
  if (!entity) throw new Error(`@ifc-lite/collab: entity "${path}" not found`);
  const attrs = entity.get(ENTITY_KEY.ATTRIBUTES) as Y.Map<unknown> | undefined;
  if (!attrs) throw new Error(`@ifc-lite/collab: entity "${path}" missing attributes map`);
  if (name.startsWith(CANONICAL_PROP_PREFIX)) {
    const plain = name.slice(CANONICAL_PROP_PREFIX.length);
    if (attrs.has(plain)) {
      const snapshot = attrs.toJSON();
      if (snapshot['bsi::ifc::class'] && isOlderAttributeEdit(snapshot, plain, snapshot[plain])) {
        doc.transact(() => {
          attrs.set(name, value);
          attrs.delete(plain);
        });
        return;
      }
    }
  }
  attrs.set(name, value);
}

export function deleteAttribute(doc: Y.Doc, path: string, name: string): boolean {
  const entity = getEntity(doc, path);
  if (!entity) return false;
  const attrs = entity.get(ENTITY_KEY.ATTRIBUTES) as Y.Map<unknown> | undefined;
  if (!attrs || !attrs.has(name)) return false;
  attrs.delete(name);
  return true;
}

export function getAttribute(doc: Y.Doc, path: string, name: string): unknown {
  return (getEntity(doc, path)?.get(ENTITY_KEY.ATTRIBUTES) as Y.Map<unknown> | undefined)?.get(name);
}

/* ------------------------------------------------------------------ */
/* Children / hierarchy                                                */
/* ------------------------------------------------------------------ */

/** Set or update a `role → child path` entry on an entity. */
export function setChild(doc: Y.Doc, path: string, role: string, childPath: string): void {
  const entity = getEntity(doc, path);
  if (!entity) throw new Error(`@ifc-lite/collab: entity "${path}" not found`);
  const children = entity.get(ENTITY_KEY.CHILDREN) as Y.Map<string> | undefined;
  if (!children) throw new Error(`@ifc-lite/collab: entity "${path}" missing children map`);
  const previous = children.get(role);
  doc.transact(() => {
    if (previous !== childPath) {
      if (previous !== undefined) noteChild(doc, path, role, previous, false);
      // Another peer may set the same role now: then this child was displaced.
      noteChild(doc, path, role, childPath, false);
    }
    children.set(role, childPath);
  });
}

/**
 * Take the child under `role` away, like an IFCX `null` edge: unless something
 * else holds the child, it leaves the model with its subtree, though not the
 * document. A role without a child here is noted as well, since the entity may
 * inherit one under it. Returns whether there was a child to remove.
 */
export function removeChild(doc: Y.Doc, path: string, role: string): boolean {
  const entity = getEntity(doc, path);
  const children = entity?.get(ENTITY_KEY.CHILDREN) as Y.Map<string> | undefined;
  if (!children) return false;
  const previous = children.get(role);
  doc.transact(() => {
    noteChild(doc, path, role, null, true);
    if (previous === undefined) return;
    noteChild(doc, path, role, previous, true);
    children.delete(role);
  });
  return previous !== undefined;
}

/** Set or update a `role → inherited path` entry on an entity. */
export function setInherit(doc: Y.Doc, path: string, role: string, targetPath: string): void {
  const entity = getEntity(doc, path);
  if (!entity) throw new Error(`@ifc-lite/collab: entity "${path}" not found`);
  const inherits = entity.get(ENTITY_KEY.INHERITS) as Y.Map<string> | undefined;
  if (!inherits) throw new Error(`@ifc-lite/collab: entity "${path}" missing inherits map`);
  inherits.set(role, targetPath);
}

export function removeInherit(doc: Y.Doc, path: string, role: string): boolean {
  const entity = getEntity(doc, path);
  if (!entity) return false;
  const inherits = entity.get(ENTITY_KEY.INHERITS) as Y.Map<string> | undefined;
  if (!inherits || !inherits.has(role)) return false;
  inherits.delete(role);
  return true;
}

/** Move an entity's containment by updating both endpoints atomically. */
export function moveEntity(
  doc: Y.Doc,
  childPath: string,
  fromParentPath: string,
  toParentPath: string,
  role: string,
): void {
  doc.transact(() => {
    removeChild(doc, fromParentPath, role);
    setChild(doc, toParentPath, role, childPath);
  });
}

/**
 * Note on an entity that one of its sets was emptied (#15606). An emptied set keeps its map, since another peer may be
 * adding to that very map. So a set that was emptied and filled again looks like one with a few members edited, and
 * only this number, one higher each time, says that it was replaced. An undo puts the lower number back.
 *
 * Like the placement notes in `meta` it stays in the room: no snapshot has it. The viewer reads the key in
 * `remote-set-events.ts`.
 */
function noteEmptied(entity: Y.Map<unknown>, bucket: string, setName: string): void {
  const meta = entity.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
  const key = `setEmptied::${bucket}::${setName}`, times = meta?.get(key);
  meta?.set(key, (typeof times === 'number' ? times : 0) + 1);
}

/* ------------------------------------------------------------------ */
/* Property sets                                                        */
/* ------------------------------------------------------------------ */

// An older peer replaces the entire value. Keep the explicit measure beside
// it so a fresh snapshot can recover the same declaration as a live peer.
const measureKey = (set: string, name: string) => 'propertyMeasure:' + JSON.stringify([set, name]);

function legacyNumber(value: PropertyValue): boolean {
  return value?.source === 'manual' && typeof value.value === 'number'
    && /^Ifc(Real|Integer)$/i.test(value.type);
}

export function effectiveProperty(meta: Y.Map<unknown> | undefined, set: string, name: string, value: PropertyValue): PropertyValue {
  if (!legacyNumber(value) || !value.unit) return value;
  const prior = meta?.get(measureKey(set, name)) as { type?: unknown; unit?: unknown } | undefined;
  return prior?.unit === value.unit && typeof prior?.type === 'string' && /^Ifc[A-Z]+Measure$/i.test(prior.type)
    ? { ...value, type: prior.type, source: 'manual:explicit' } : value;
}

/** Set a property within a Pset; creates the Pset map if missing. */
export function setPropertyValue(
  doc: Y.Doc,
  path: string,
  psetName: string,
  propName: string,
  value: PropertyValue,
): void {
  assertStructuredName('pset name', psetName);
  assertStructuredName('property name', propName);
  const entity = getEntity(doc, path);
  if (!entity) throw new Error(`@ifc-lite/collab: entity "${path}" not found`);
  const psets = entity.get(ENTITY_KEY.PSETS) as Y.Map<Y.Map<PropertyValue>> | undefined;
  if (!psets) throw new Error(`@ifc-lite/collab: entity "${path}" missing psets map`);

  let pset = psets.get(psetName);
  if (!pset) {
    pset = new Y.Map<PropertyValue>();
    psets.set(psetName, pset);
  }
  const meta = entity.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
  const key = measureKey(psetName, propName);
  doc.transact(() => {
    if (value.source === 'manual:explicit' && typeof value.value === 'number' && value.unit && /^Ifc[A-Z]+Measure$/i.test(value.type)) {
      meta?.set(key, { type: value.type, unit: value.unit });
    } else if (meta?.has(key) && effectiveProperty(meta, psetName, propName, value) === value) {
      meta.delete(key);
    }
    pset.set(propName, value);
  });
}

/** Delete a property. The set's map stays when it was the last one: a peer may be adding to it (#15606). */
export function deletePropertyValue(
  doc: Y.Doc,
  path: string,
  psetName: string,
  propName: string,
): boolean {
  const entity = getEntity(doc, path);
  const psets = entity?.get(ENTITY_KEY.PSETS) as Y.Map<Y.Map<PropertyValue>> | undefined;
  const pset = psets?.get(psetName);
  if (!entity || !pset || !pset.has(propName)) return false;
  doc.transact(() => {
    const meta = entity.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
    meta?.delete(measureKey(psetName, propName));
    pset.delete(propName);
    if (pset.size === 0) noteEmptied(entity, ENTITY_KEY.PSETS, psetName);
  });
  return true;
}

export function getPropertyValue(
  doc: Y.Doc,
  path: string,
  psetName: string,
  propName: string,
): PropertyValue | undefined {
  const psets = getEntity(doc, path)?.get(ENTITY_KEY.PSETS) as
    | Y.Map<Y.Map<PropertyValue>>
    | undefined;
  const value = psets?.get(psetName)?.get(propName);
  const meta = getEntity(doc, path)?.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
  return value && effectiveProperty(meta, psetName, propName, value);
}

/* ------------------------------------------------------------------ */
/* Quantities                                                           */
/* ------------------------------------------------------------------ */

export function setQuantityValue(
  doc: Y.Doc,
  path: string,
  qsetName: string,
  qtyName: string,
  value: number,
  /** What the number measures. Without it, whatever was noted before no longer holds. */
  declaration?: QuantityDeclaration,
): void {
  assertStructuredName('quantity set name', qsetName);
  assertStructuredName('quantity name', qtyName);
  const entity = getEntity(doc, path);
  if (!entity) throw new Error(`@ifc-lite/collab: entity "${path}" not found`);
  const qsets = entity.get(ENTITY_KEY.QUANTITIES) as Y.Map<Y.Map<number>> | undefined;
  if (!qsets) throw new Error(`@ifc-lite/collab: entity "${path}" missing quantities map`);
  let qset = qsets.get(qsetName);
  if (!qset) {
    qset = new Y.Map<number>();
    qsets.set(qsetName, qset);
  }
  qset.set(qtyName, value);
  if (declaration) declareQuantity(doc, path, qsetName, qtyName, value, declaration);
  else forgetQuantity(doc, path, qsetName, qtyName);
}

/** Delete a quantity. As with a property, the set's map stays (#15606). */
export function deleteQuantityValue(
  doc: Y.Doc,
  path: string,
  qsetName: string,
  qtyName: string,
): boolean {
  const entity = getEntity(doc, path);
  const qsets = entity?.get(ENTITY_KEY.QUANTITIES) as Y.Map<Y.Map<number>> | undefined;
  const qset = qsets?.get(qsetName);
  if (!entity || !qset || !qset.has(qtyName)) return false;
  doc.transact(() => {
    qset.delete(qtyName);
    forgetQuantity(doc, path, qsetName, qtyName);
    // A space has its set from the start and never lost the map, so its members are always compared one by one.
    if (qset.size === 0 && qsetName !== SPACE_QUANTITIES) noteEmptied(entity, ENTITY_KEY.QUANTITIES, qsetName);
  });
  return true;
}

export function getQuantityValue(
  doc: Y.Doc,
  path: string,
  qsetName: string,
  qtyName: string,
): number | undefined {
  const qsets = getEntity(doc, path)?.get(ENTITY_KEY.QUANTITIES) as
    | Y.Map<Y.Map<number>>
    | undefined;
  return qsets?.get(qsetName)?.get(qtyName);
}

/* ------------------------------------------------------------------ */
/* Classifications & materials                                          */
/* ------------------------------------------------------------------ */

export function addClassification(doc: Y.Doc, path: string, ref: ClassificationRef): number {
  const entity = getEntity(doc, path);
  if (!entity) throw new Error(`@ifc-lite/collab: entity "${path}" not found`);
  const arr = entity.get(ENTITY_KEY.CLASSIFICATIONS) as Y.Array<ClassificationRef> | undefined;
  if (!arr) throw new Error(`@ifc-lite/collab: entity "${path}" missing classifications`);
  arr.push([ref]);
  return arr.length - 1;
}

export function removeClassification(doc: Y.Doc, path: string, index: number): boolean {
  const arr = getEntity(doc, path)?.get(ENTITY_KEY.CLASSIFICATIONS) as
    | Y.Array<ClassificationRef>
    | undefined;
  if (!arr || index < 0 || index >= arr.length) return false;
  arr.delete(index, 1);
  return true;
}

export function addMaterial(doc: Y.Doc, path: string, assignment: MaterialAssignment): number {
  const entity = getEntity(doc, path);
  if (!entity) throw new Error(`@ifc-lite/collab: entity "${path}" not found`);
  const arr = entity.get(ENTITY_KEY.MATERIALS) as Y.Array<MaterialAssignment> | undefined;
  if (!arr) throw new Error(`@ifc-lite/collab: entity "${path}" missing materials`);
  arr.push([assignment]);
  return arr.length - 1;
}

export function removeMaterial(doc: Y.Doc, path: string, index: number): boolean {
  const arr = getEntity(doc, path)?.get(ENTITY_KEY.MATERIALS) as
    | Y.Array<MaterialAssignment>
    | undefined;
  if (!arr || index < 0 || index >= arr.length) return false;
  arr.delete(index, 1);
  return true;
}

/* ------------------------------------------------------------------ */
/* Geometry reference                                                   */
/* ------------------------------------------------------------------ */

/** Read the geomIds list off a geometryRef map (legacy single `geomId` wraps to one element). */
function readGeomIds(refMap: Y.Map<unknown> | undefined): string[] {
  if (!refMap) return [];
  const ids = refMap.get('geomIds');
  if (Array.isArray(ids)) return ids.filter((v): v is string => typeof v === 'string');
  const legacy = refMap.get('geomId');
  return typeof legacy === 'string' ? [legacy] : [];
}

/** Point an entity at one or more entries in the top-level geometry map (replaces any existing refs). */
export function setGeometryRef(doc: Y.Doc, path: string, ref: GeometryRefRecord): void {
  const entity = getEntity(doc, path);
  if (!entity) throw new Error(`@ifc-lite/collab: entity "${path}" not found`);
  const refMap = entity.get(ENTITY_KEY.GEOMETRY_REF) as Y.Map<unknown> | undefined;
  if (!refMap) throw new Error(`@ifc-lite/collab: entity "${path}" missing geometryRef`);
  refMap.set('geomIds', [...ref.geomIds]);
}

/** Append a geomId to an entity's geometry refs (idempotent — no duplicates). */
export function addGeometryRef(doc: Y.Doc, path: string, geomId: string): void {
  const entity = getEntity(doc, path);
  if (!entity) throw new Error(`@ifc-lite/collab: entity "${path}" not found`);
  const refMap = entity.get(ENTITY_KEY.GEOMETRY_REF) as Y.Map<unknown> | undefined;
  if (!refMap) throw new Error(`@ifc-lite/collab: entity "${path}" missing geometryRef`);
  const ids = readGeomIds(refMap);
  if (ids.includes(geomId)) return;
  refMap.set('geomIds', [...ids, geomId]);
}

export function clearGeometryRef(doc: Y.Doc, path: string): boolean {
  const refMap = getEntity(doc, path)?.get(ENTITY_KEY.GEOMETRY_REF) as
    | Y.Map<unknown>
    | undefined;
  if (!refMap || (!refMap.has('geomIds') && !refMap.has('geomId'))) return false;
  if (refMap.has('geomIds')) refMap.delete('geomIds');
  // Legacy single-id docs store `geomId`; clear both spellings.
  if (refMap.has('geomId')) refMap.delete('geomId');
  return true;
}

export function getGeometryRef(doc: Y.Doc, path: string): GeometryRefRecord | undefined {
  const refMap = getEntity(doc, path)?.get(ENTITY_KEY.GEOMETRY_REF) as
    | Y.Map<unknown>
    | undefined;
  const geomIds = readGeomIds(refMap);
  return geomIds.length > 0 ? { geomIds } : undefined;
}
