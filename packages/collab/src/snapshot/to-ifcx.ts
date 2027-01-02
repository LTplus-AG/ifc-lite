/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Y.Doc → IFCX snapshot.
 *
 * Round-trips with `seedFromIfcx`: seeding a doc, snapshotting, then
 * seeding a fresh doc from the snapshot must produce structurally equal
 * Y states (verified by tests).
 *
 * Structured branches (psets / quantities / classifications / materials
 * / geometryRef) fold into namespaced attributes on the wire — see
 * `structured-attrs.ts` for the representation contract (#1031).
 *
 * An entity that lost child edges gets more than one node: the first carries
 * everything and the edges as they once were, the ones after it only change
 * those edges, up to the `null` that removes a child (#14465). Composition
 * reads them in order, so it loses the same children the document did. Where
 * the entity itself is deleted since, its nodes say so with `ifclite::deleted`.
 */

import { IFCLITE_ATTR, stringifyIfcx, type IfcxFile, type IfcxHeader, type IfcxNode } from '@ifc-lite/ifcx';
import * as Y from 'yjs';
import { childRecords, edgeOpinions, goneHolders, readChildHistory, type ChildHistory, type EdgePast } from '../doc/child-history.js';
import { entityToJSON, iterEntities } from '../doc/entity.js';
import { metaMap } from '../doc/schema.js';
import { flattenStructuredBranches, geometryRecordLookup } from './structured-attrs.js';
import { pathInSlot, type ModelSlotRef } from '../doc/model-slot.js';
import { readIfcxFileMeta } from './slot-ifcx.js';
import { IFCX_VERSION } from '@ifc-lite/ifcx';

export interface SnapshotOptions {
  author?: string;
  /** Override timestamp; defaults to Date.now(). */
  timestamp?: string;
  /** Override the data version string. */
  dataVersion?: string;
  /** Override the file id. */
  id?: string;
  /** Override the IFCX version string. Defaults to whatever was seeded. */
  ifcxVersion?: string;
  /** Stable child-key ordering (defaults to insertion order from the Y.Map). */
  sortChildren?: boolean;
  /**
   * Emit only the entities of one model slot (#4444), paths kept as stored
   * (slot-qualified), with THAT slot's file header / imports / schemas. A
   * recipient reconstructs one viewer model per slot from one snapshot per
   * slot. Omitted: every entity in the room, file metadata merged across
   * slots (see slot-ifcx.ts).
   */
  slot?: ModelSlotRef;
}

export function snapshotToIfcx(doc: Y.Doc, options: SnapshotOptions = {}): IfcxFile {
  return writeSnapshot(doc, options, readChildHistory(doc));
}

/** `snapshotToIfcx` with the given part of the child history. */
export function writeSnapshot(
  doc: Y.Doc,
  options: SnapshotOptions,
  history: ChildHistory,
  preserveLiteralText = false,
): IfcxFile {
  const fileMeta = readIfcxFileMeta(metaMap(doc), options.slot);
  const seededHeader = fileMeta.header;
  const seededImports = fileMeta.imports ?? [];
  const seededSchemas = fileMeta.schemas ?? {};

  const header: IfcxHeader = {
    id: options.id ?? seededHeader?.id ?? 'ifc-lite/collab/snapshot',
    ifcxVersion: options.ifcxVersion ?? seededHeader?.ifcxVersion ?? IFCX_VERSION,
    dataVersion: options.dataVersion ?? seededHeader?.dataVersion ?? '1.0.0',
    author: options.author ?? seededHeader?.author ?? 'ifc-lite/collab',
    timestamp: options.timestamp ?? new Date().toISOString(),
  };

  if (options.slot) {
    for (const holder of history.keys()) if (!pathInSlot(options.slot, holder)) history.delete(holder);
  }
  const data: IfcxNode[] = [];
  const geometryRecordFor = geometryRecordLookup(doc);
  for (const [path, entity] of iterEntities(doc)) {
    if (options.slot && !pathInSlot(options.slot, path)) continue;
    const json = entityToJSON(entity);
    const node: IfcxNode = { path };

    const records = writeChildren(path, json.children, history.get(path), options.sortChildren);
    if (records.length) node.children = records[0];

    const inheritsKeys = options.sortChildren
      ? Object.keys(json.inherits).sort()
      : Object.keys(json.inherits);
    if (inheritsKeys.length > 0) {
      node.inherits = Object.fromEntries(inheritsKeys.map(k => [k, json.inherits[k]]));
    }

    // `seedFromIfcx` treats a literal `null` attribute value as an IFCX
    // removal opinion and never stores it (see from-ifcx.ts) — so a
    // doc attribute holding `null` (e.g. a root attribute the user
    // cleared, mirrored via mutation-bridge.ts's `toScalar`) must not
    // be emitted as-is: the very next seed would silently drop it,
    // disagreeing with what this writer just produced. Match the
    // reader's contract on the way out instead of losing the key on
    // the next round-trip.
    const flattened = flattenStructuredBranches(json, { geometryRecordFor, preserveLiteralText });
    // Flattening already returned a fresh record. Reuse it when no
    // removal opinions need stripping, without allocating entry pairs.
    const keys = Object.keys(flattened);
    if (keys.length > 0) {
      if (keys.some(key => flattened[key] === null || key === '__proto__')) {
        const attributes: Record<string, unknown> = {};
        for (const key of keys) if (flattened[key] !== null) attributes[key] = flattened[key];
        if (Object.keys(attributes).length > 0) node.attributes = attributes;
      } else node.attributes = flattened;
    }

    data.push(node);
    for (let i = 1; i < records.length; i++) data.push({ path, children: records[i] });
  }

  // No other node can say that a deleted entity had removed a child before.
  for (const [path, edges] of goneHolders(doc, history)) {
    const [children, ...later] = writeChildren(path, {}, edges, options.sortChildren);
    data.push({ path, children, attributes: { [IFCLITE_ATTR.DELETED]: true } }, ...later.map(record => ({ path, children: record })));
  }

  return {
    header,
    imports: seededImports as IfcxFile['imports'],
    schemas: seededSchemas as IfcxFile['schemas'],
    data,
  };
}

/** The `children` of each node for `path`, in order. */
function writeChildren(
  path: string,
  current: Readonly<Record<string, string>>,
  past: ReadonlyMap<string, EdgePast> | undefined,
  sort: boolean | undefined,
): Array<Record<string, string | null>> {
  const names = Object.keys(current);
  if (past) for (const name of past.keys()) if (!Object.hasOwn(current, name)) names.push(name);
  if (names.length === 0) return [];
  if (sort) names.sort();
  return childRecords(names.map(name => {
    const child = Object.hasOwn(current, name) ? current[name] : undefined;
    const edge = past?.get(name) ?? { lost: new Map(), nulled: false };
    return [name, edgeOpinions(path, edge, child)];
  }));
}

/** Serialize an IfcxFile to a string. */
export function serializeIfcx(file: IfcxFile, pretty = true): string {
  return stringifyIfcx(file, pretty);
}
