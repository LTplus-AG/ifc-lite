/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR } from '@ifc-lite/ifcx';
import * as Y from 'yjs';
import { noteChild } from './child-history.js';
import { forgetQuantitiesOf } from './quantity-types.js';
import {
  ENTITY_KEY,
  entitiesMap,
  type ClassificationRef,
  type EntityMeta,
  type GeometryRefRecord,
  type MaterialAssignment,
  type PropertyValue,
} from './schema.js';

export const SPACE_QUANTITIES = 'Qto_SpaceBaseQuantities';

/** Options for `createEntity`. */
export interface CreateEntityOptions {
  ifcClass?: string;
  schemaVersion?: 'ifc4' | 'ifc4x3' | 'ifc5';
  attributes?: Record<string, unknown>;
  children?: Record<string, string>;
  inherits?: Record<string, string>;
  psets?: Record<string, Record<string, PropertyValue>>;
  quantities?: Record<string, Record<string, number>>;
  classifications?: ClassificationRef[];
  materials?: MaterialAssignment[];
  geometryRef?: GeometryRefRecord;
  meta?: EntityMeta;
  /**
   * Stamp `meta.createdAt` with the wall clock when the caller supplies
   * no `meta.createdAt` (default `true` — a genuinely new entity is
   * created *now*, and that stamp is real provenance).
   *
   * Seeders pass `false`: an entity restored from a wire that carries no
   * creation time has an UNKNOWN creation time, and the read clock is
   * indistinguishable from the real thing once written. Absent
   * provenance beats invented provenance — a missing field reads as
   * "unknown", a fabricated one gets trusted.
   */
  stampCreatedAt?: boolean;
}

/**
 * Pset/quantity set and member names ride in `::`-delimited IFCX wire
 * keys (#1031); a name containing the delimiter would flatten to an
 * irreversible key and corrupt the structured branch on re-seed.
 */
export function assertStructuredName(label: string, name: string): void {
  if (name.includes('::')) {
    throw new Error(
      `@ifc-lite/collab: ${label} "${name}" must not contain "::" (IFCX namespace delimiter)`,
    );
  }
}

/**
 * Look up the entity Y.Map by path. Returns `undefined` if missing or
 * tombstoned.
 */
export function getEntity(doc: Y.Doc, path: string): Y.Map<unknown> | undefined {
  return entitiesMap(doc).get(path) as Y.Map<unknown> | undefined;
}

/** Existence check that ignores tombstones. */
export function hasEntity(doc: Y.Doc, path: string): boolean {
  return entitiesMap(doc).has(path);
}

/**
 * Build a fresh entity Y.Map shape and register it under `path`.
 *
 * Idempotent: if the entity already exists, this is a no-op (use
 * `setAttribute` etc. for incremental updates). To replace an entity
 * outright, call `deleteEntity` first.
 */
export function createEntity(
  doc: Y.Doc,
  path: string,
  options: CreateEntityOptions = {},
): Y.Map<unknown> {
  const ents = entitiesMap(doc);
  const existing = ents.get(path) as Y.Map<unknown> | undefined;
  if (existing) {
    return existing;
  }

  const entity = new Y.Map<unknown>();

  const attributes = new Y.Map<unknown>();
  if (options.attributes) {
    for (const [k, v] of Object.entries(options.attributes)) {
      attributes.set(k, v);
    }
  }
  // `meta.ifcClass` is doc-local bookkeeping with no IFCX wire form, so an
  // entity whose class was only ever passed as the `ifcClass` option would
  // snapshot without `bsi::ifc::class` and come back classless. The
  // attribute IS the wire form — write it here, once, instead of leaving
  // every caller to remember (the MCP draft path already open-coded it).
  // A caller that supplied the attribute itself wins: it may carry more
  // than the bare code. That check reads the plain options record rather
  // than the Y.Map, because a Y.Map not yet integrated into a doc answers
  // `has` from prelim state and would not see what the loop just wrote.
  if (options.ifcClass && options.attributes?.[ATTR.CLASS] === undefined) {
    attributes.set(ATTR.CLASS, { code: options.ifcClass });
  }
  entity.set(ENTITY_KEY.ATTRIBUTES, attributes);

  const children = new Y.Map<string>();
  if (options.children) {
    for (const [role, target] of Object.entries(options.children)) {
      children.set(role, target);
    }
  }
  entity.set(ENTITY_KEY.CHILDREN, children);

  const inherits = new Y.Map<string>();
  if (options.inherits) {
    for (const [role, target] of Object.entries(options.inherits)) {
      inherits.set(role, target);
    }
  }
  entity.set(ENTITY_KEY.INHERITS, inherits);

  const psets = new Y.Map<Y.Map<PropertyValue>>();
  if (options.psets) {
    for (const [psetName, props] of Object.entries(options.psets)) {
      assertStructuredName('pset name', psetName);
      const pset = new Y.Map<PropertyValue>();
      for (const [propName, value] of Object.entries(props)) {
        assertStructuredName('property name', propName);
        pset.set(propName, value);
      }
      psets.set(psetName, pset);
    }
  }
  entity.set(ENTITY_KEY.PSETS, psets);

  const quantities = new Y.Map<Y.Map<number>>();
  if (options.quantities) {
    for (const [qsetName, qtys] of Object.entries(options.quantities)) {
      assertStructuredName('quantity set name', qsetName);
      const qset = new Y.Map<number>();
      for (const [qtyName, value] of Object.entries(qtys)) {
        assertStructuredName('quantity name', qtyName);
        qset.set(qtyName, value);
      }
      quantities.set(qsetName, qset);
    }
  }
  // Integrate the set with the space, before any peer can edit it. Two
  // offline first writers otherwise compete for one Y.Map key and Yjs
  // discards all the losing map's members, even for distinct names.
  const attr = options.attributes?.[ATTR.CLASS];
  const code = attr && typeof attr === 'object' && 'code' in attr ? attr.code : options.ifcClass ?? options.meta?.ifcClass;
  if (typeof code === 'string' && code.toUpperCase() === 'IFCSPACE'
    && !Object.hasOwn(options.quantities ?? {}, SPACE_QUANTITIES)) {
    quantities.set(SPACE_QUANTITIES, new Y.Map<number>());
  }
  entity.set(ENTITY_KEY.QUANTITIES, quantities);

  const classifications = new Y.Array<ClassificationRef>();
  if (options.classifications && options.classifications.length > 0) {
    classifications.push([...options.classifications]);
  }
  entity.set(ENTITY_KEY.CLASSIFICATIONS, classifications);

  const materials = new Y.Array<MaterialAssignment>();
  if (options.materials && options.materials.length > 0) {
    materials.push([...options.materials]);
  }
  entity.set(ENTITY_KEY.MATERIALS, materials);

  const geometryRef = new Y.Map<unknown>();
  if (options.geometryRef && options.geometryRef.geomIds.length > 0) {
    geometryRef.set('geomIds', [...options.geometryRef.geomIds]);
  }
  entity.set(ENTITY_KEY.GEOMETRY_REF, geometryRef);

  const meta = new Y.Map<unknown>();
  const stamp =
    options.meta?.createdAt ??
    (options.stampCreatedAt === false ? undefined : new Date().toISOString());
  if (options.ifcClass) meta.set('ifcClass', options.ifcClass);
  if (options.schemaVersion) meta.set('schemaVersion', options.schemaVersion);
  if (stamp !== undefined) meta.set('createdAt', stamp);
  if (options.meta) {
    for (const [k, v] of Object.entries(options.meta)) {
      // An explicit `undefined` is "not known", not a value: storing it
      // would make `meta.has(k)` true for a key with nothing behind it,
      // which `privacy.ts`'s redaction and every `has`-guarded reader
      // treat as present.
      if (v === undefined) continue;
      meta.set(k, v as unknown);
    }
  }
  entity.set(ENTITY_KEY.META, meta);

  ents.set(path, entity);
  return entity;
}

/**
 * Delete an entity. Yjs preserves the operation as a tombstone; observers
 * see a `delete` event. The children it still holds stay, as roots unless
 * something else holds them, and are noted as not removed (`child-history.ts`).
 */
export function deleteEntity(doc: Y.Doc, path: string): boolean {
  const ents = entitiesMap(doc);
  const entity = ents.get(path);
  if (!entity) return false;
  doc.transact(() => {
    const children = entity.get(ENTITY_KEY.CHILDREN) as Y.Map<string> | undefined;
    children?.forEach((child, role) => { noteChild(doc, path, role, child, false); });
    forgetQuantitiesOf(doc, path, entity.get(ENTITY_KEY.QUANTITIES));
    ents.delete(path);
  });
  return true;
}

/**
 * Type promotion (e.g. IfcWall → IfcCurtainWall). Implemented as
 * delete + create with `meta.previousPath` linking the new entity to the
 * old path so consumers can render history.
 */
export function promoteEntityType(
  doc: Y.Doc,
  oldPath: string,
  newPath: string,
  newIfcClass: string,
  options: { keepAttributes?: boolean } = {},
): Y.Map<unknown> | undefined {
  const old = getEntity(doc, oldPath);
  if (!old) return undefined;
  // createEntity is idempotent — a pre-existing target silently no-ops and
  // returns the existing entity unmodified. Without this check that no-op
  // would surface here as "success" (a truthy Y.Map) while oldPath has
  // already been deleted below, permanently losing its carried state.
  if (hasEntity(doc, newPath)) {
    throw new Error(
      `@ifc-lite/collab: promoteEntityType target "${newPath}" already exists`,
    );
  }

  const oldAttrs = old.get(ENTITY_KEY.ATTRIBUTES) as Y.Map<unknown> | undefined;
  const oldChildren = old.get(ENTITY_KEY.CHILDREN) as Y.Map<string> | undefined;
  const oldMeta = old.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;

  const carried: Record<string, unknown> = {};
  if (options.keepAttributes !== false && oldAttrs) {
    for (const [k, v] of oldAttrs.entries()) carried[k] = v;
  }
  // ifcClass attribute, if any, is overridden.
  carried['bsi::ifc::class'] = { code: newIfcClass };

  const carriedChildren: Record<string, string> = {};
  if (oldChildren) {
    for (const [role, target] of oldChildren.entries()) {
      carriedChildren[role] = target;
    }
  }

  const meta: EntityMeta = {
    ifcClass: newIfcClass,
    previousPath: oldPath,
    createdAt: new Date().toISOString(),
    lastEditedAt: new Date().toISOString(),
  };
  if (oldMeta) {
    const createdBy = oldMeta.get('createdBy');
    if (typeof createdBy === 'string') meta.createdBy = createdBy;
  }

  return doc.transact(() => {
    // The children go along: from here on only the new entity holds them, so
    // they leave the model when it lets go of them. Another peer may promote
    // the entity too: a child that only this one carried was not removed.
    for (const [role, target] of Object.entries(carriedChildren)) {
      noteChild(doc, oldPath, role, target, true);
      noteChild(doc, newPath, role, target, false);
    }
    oldChildren?.clear();
    deleteEntity(doc, oldPath);
    return createEntity(doc, newPath, {
      ifcClass: newIfcClass,
      attributes: carried,
      children: carriedChildren,
      meta,
    });
  });
}
