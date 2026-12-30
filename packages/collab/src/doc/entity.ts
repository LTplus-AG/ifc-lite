/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Entity-level operations on the Y.Doc.
 *
 * Each function maps directly to a row in the spec §6 operations table.
 * Callers are expected to wrap multi-step edits in `ydoc.transact()`.
 */

import { effectiveProperty } from './entity-structured.js';
import type * as Y from 'yjs';
import {
  ENTITY_KEY,
  entitiesMap,
  type ClassificationRef,
  type MaterialAssignment,
  type PropertyValue,
} from './schema.js';

export {
  type CreateEntityOptions,
  getEntity,
  hasEntity,
  createEntity,
  deleteEntity,
  promoteEntityType,
} from './entity-core.js';

export {
  setAttribute,
  deleteAttribute,
  getAttribute,
  setChild,
  removeChild,
  setInherit,
  removeInherit,
  moveEntity,
  setPropertyValue,
  deletePropertyValue,
  getPropertyValue,
  setQuantityValue,
  deleteQuantityValue,
  getQuantityValue,
  addClassification,
  removeClassification,
  addMaterial,
  removeMaterial,
  setGeometryRef,
  addGeometryRef,
  clearGeometryRef,
  getGeometryRef,
} from './entity-structured.js';

/* ------------------------------------------------------------------ */
/* Iteration helpers                                                    */
/* ------------------------------------------------------------------ */

/** Iterate every (path, entity) pair currently live. */
export function* iterEntities(
  doc: Y.Doc,
): IterableIterator<[string, Y.Map<unknown>]> {
  const ents = entitiesMap(doc);
  for (const [path, entity] of ents.entries()) {
    yield [path, entity];
  }
}

/**
 * Convert an entity Y.Map into a plain JSON snapshot. Useful for tests and
 * for the IFCX writer.
 */
export function entityToJSON(entity: Y.Map<unknown>): {
  attributes: Record<string, unknown>;
  children: Record<string, string>;
  inherits: Record<string, string>;
  psets: Record<string, Record<string, PropertyValue>>;
  quantities: Record<string, Record<string, number>>;
  classifications: ClassificationRef[];
  materials: MaterialAssignment[];
  geometryRefs: string[];
  meta: Record<string, unknown>;
} {
  const attrs = entity.get(ENTITY_KEY.ATTRIBUTES) as Y.Map<unknown> | undefined;
  const children = entity.get(ENTITY_KEY.CHILDREN) as Y.Map<string> | undefined;
  const inherits = entity.get(ENTITY_KEY.INHERITS) as Y.Map<string> | undefined;
  const psets = entity.get(ENTITY_KEY.PSETS) as Y.Map<Y.Map<PropertyValue>> | undefined;
  const quantities = entity.get(ENTITY_KEY.QUANTITIES) as Y.Map<Y.Map<number>> | undefined;
  const classifications = entity.get(ENTITY_KEY.CLASSIFICATIONS) as
    | Y.Array<ClassificationRef>
    | undefined;
  const materials = entity.get(ENTITY_KEY.MATERIALS) as Y.Array<MaterialAssignment> | undefined;
  const geomRef = entity.get(ENTITY_KEY.GEOMETRY_REF) as Y.Map<unknown> | undefined;
  const meta = entity.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;

  const attributes: Record<string, unknown> = {};
  if (attrs) for (const [k, v] of attrs.entries()) attributes[k] = v;

  // `fromEntries` keeps an edge that is called `__proto__`.
  const childrenJson: Record<string, string> = Object.fromEntries(children?.entries() ?? []);
  const inheritsJson: Record<string, string> = Object.fromEntries(inherits?.entries() ?? []);

  const psetsJson: Record<string, Record<string, PropertyValue>> = Object.create(null);
  if (psets) {
    for (const [psetName, pset] of psets.entries()) {
      // An empty set is synchronization state, not IFC data: its map stays for what peers add to it (#15606).
      if (pset.size === 0) continue;
      const props: Record<string, PropertyValue> = Object.create(null);
      for (const [propName, val] of pset.entries()) {
        props[propName] = effectiveProperty(meta, psetName, propName, val);
      }
      psetsJson[psetName] = props;
    }
  }

  const quantitiesJson: Record<string, Record<string, number>> = Object.create(null);
  if (quantities) {
    for (const [qsetName, qset] of quantities.entries()) {
      if (qset.size === 0) continue;
      const qtys: Record<string, number> = Object.create(null);
      for (const [qtyName, val] of qset.entries()) {
        qtys[qtyName] = val;
      }
      quantitiesJson[qsetName] = qtys;
    }
  }

  const metaJson: Record<string, unknown> = {};
  if (meta) for (const [k, v] of meta.entries()) metaJson[k] = v;

  const geomIdsRaw = geomRef?.get('geomIds');
  const geometryRefs = Array.isArray(geomIdsRaw)
    ? geomIdsRaw.filter((v): v is string => typeof v === 'string')
    : typeof geomRef?.get('geomId') === 'string'
      ? [geomRef.get('geomId') as string]
      : [];

  return {
    attributes,
    children: childrenJson,
    inherits: inheritsJson,
    psets: psetsJson,
    quantities: quantitiesJson,
    classifications: classifications ? classifications.toArray() : [],
    materials: materials ? materials.toArray() : [],
    geometryRefs,
    meta: metaJson,
  };
}
