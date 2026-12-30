/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Conflict detector.
 *
 * Observes Y.Doc transactions and emits structured events when concurrent
 * edits land on the same target within a tunable window. The viewer (or
 * any UI) listens to these events and renders a conflict badge plus an
 * optional ghost overlay (§9.4 / §9.7).
 *
 * The CRDT itself never blocks or rolls back on conflict — it converges
 * deterministically. Detection here is purely advisory: it tells the user
 * "your peer changed this at the same time."
 *
 * Implementation note: we use `Transaction.changed` (struct-level
 * changes) rather than `YEvent.keys` (head-level changes) because LWW
 * can keep the existing head value when a remote struct loses, in which
 * case `YEvent.keys` is empty even though there was a concurrent write.
 * The struct-level view is what we want for the conflict surface.
 */

import * as Y from 'yjs';
import { writersInTransaction } from './transaction-writers.js';
import {
  ENTITY_KEY,
  entitiesMap,
  geometryMap,
  GEOMETRY_KEY,
  relationshipsMap,
  RELATIONSHIP_KEY,
  TOP,
} from '../doc/schema.js';

export type ConflictKind =
  | 'attribute'
  | 'pset-property'
  | 'quantity'
  | 'hierarchy'
  | 'geometry-blob'
  | 'geometry-param'
  | 'relationship-target'
  | 'concurrent-delete'
  | 'concurrent-create';

export interface ConflictEvent {
  kind: ConflictKind;
  /** Entity / relationship / geometry path involved. */
  path: string;
  /** Sub-path (e.g. attribute name, `pset.prop`, role). */
  field?: string;
  /** clientIDs that contributed conflicting writes within the window. */
  contributors: number[];
  /** Wall-clock ms when the detector first flagged this conflict. */
  detectedAt: number;
}

export type ConflictListener = (event: ConflictEvent) => void;

export interface ConflictDetectorOptions {
  /** Window in ms inside which two writes count as concurrent (default 750). */
  windowMs?: number;
}

export interface ConflictDetector {
  onConflict(listener: ConflictListener): () => void;
  /** All currently-active conflicts (cleared after `windowMs * 4`). */
  active(): ConflictEvent[];
  destroy(): void;
}

interface PendingWrite {
  client: number;
  at: number;
}

interface PathInfo {
  kind: ConflictKind;
  path: string;
  field?: string;
}

/**
 * Build a conflict detector for `doc`.
 *
 * Subscribes to `afterTransaction` and inspects `tr.changed`, which
 * reports every key whose underlying struct list changed (independent of
 * the head value). For each entry we resolve where in the tree the
 * change happened and classify it into one of `ConflictKind`s.
 */
export function createConflictDetector(
  doc: Y.Doc,
  options: ConflictDetectorOptions = {},
): ConflictDetector {
  const windowMs = options.windowMs ?? 750;
  const listeners = new Set<ConflictListener>();
  const conflicts: ConflictEvent[] = [];
  /** key = `${kind}|${path}|${field}` → recent writers. */
  const recentWrites = new Map<string, PendingWrite[]>();

  // Specialise the three top-level maps this detector classifies against
  // BEFORE any update can decode into them (#5215). Struct decoding resolves
  // a named top-level parent through `Y.Doc#get`, whose default constructor
  // is the bare `Y.AbstractType`; only `getMap` turns it into a `Y.Map`.
  // `createCollabDoc` warms them, but `CollabSessionOptions.doc` accepts a
  // raw `Y.Doc`, and there the first remote update left `entities` an
  // `AbstractType` with no `.has()`: the handler threw out of
  // `Y.applyUpdate`, i.e. inside the websocket provider's message handling.
  entitiesMap(doc);
  relationshipsMap(doc);
  geometryMap(doc);

  const flag = (info: PathInfo, contributors: number[]) => {
    const event: ConflictEvent = {
      kind: info.kind,
      path: info.path,
      field: info.field,
      contributors,
      detectedAt: Date.now(),
    };
    conflicts.push(event);
    listeners.forEach((l) => l(event));
  };

  const record = (info: PathInfo, client: number) => {
    if (client < 0) return;
    const key = `${info.kind}|${info.path}|${info.field ?? ''}`;
    const now = Date.now();
    let writes = recentWrites.get(key);
    if (!writes) recentWrites.set(key, writes = []);
    // Compact in arrival order. A, B, A must stay separate: after the
    // first A expires the order becomes B, A.
    let kept = 0;
    let hasOther = false;
    for (const write of writes) {
      if (now - write.at < windowMs) {
        writes[kept++] = write;
        if (write.client !== client) hasOther = true;
      }
    }
    writes.length = kept;
    // Adjacent writes by one author have just one position in that order.
    // The greatest timestamp survives as long as any of them would, even
    // if the wall clock moved backwards.
    const last = writes.at(-1);
    if (last?.client === client) last.at = Math.max(last.at, now);
    else writes.push({ client, at: now });
    if (hasOther) {
      const contributors = new Set<number>();
      for (const write of writes) contributors.add(write.client);
      flag(info, Array.from(contributors));
    }
  };

  const onAfterTransaction = (tr: Y.Transaction) => {
    if (tr.changed.size === 0) return;
    const { writers, fallback } = writersInTransaction(tr);

    for (const [type, keys] of tr.changed.entries()) {
      const top = topLevelKey(type);
      if (top !== TOP.ENTITIES && top !== TOP.RELATIONSHIPS && top !== TOP.GEOMETRY) continue;
      const path = pathFromTop(type);
      if (!path) continue;
      for (const key of keys) {
        // For top-level Y.Map changes the parent map's `has(key)` tells
        // us whether this was a delete (key absent → yes) or an add.
        // Only deletes count as conflict-inducing at the top level. The
        // top-level maps are real `Y.Map`s thanks to the warm-up above.
        const isDelete = path.length === 0 && key != null && type instanceof Y.Map && !type.has(key);
        const info = classify(top, path, key, isDelete);
        if (!info) continue;
        // Every client that inserted a struct at (type, key) in THIS
        // transaction, not one guess for the whole transaction: a single
        // `Y.applyUpdate` routinely batches several remote clients' structs
        // (relay catch-up, merged diff, coalesced updates), and a guess
        // attributed the whole batch to one of them, so a conflict delivered
        // batched went unreported while the same edits delivered one per
        // transaction were flagged (#5215). A delete inserts no struct, so it
        // alone falls back to the transaction-level guess.
        const clients = writers.get(type)?.get(key) ?? fallback;
        if (typeof clients === 'number') record(info, clients);
        else for (const client of clients) record(info, client);
      }
    }

    const cutoff = Date.now() - windowMs * 4;
    let expired = 0;
    while (expired < conflicts.length && conflicts[expired].detectedAt < cutoff) expired++;
    if (expired > 0) {
      conflicts.copyWithin(0, expired);
      conflicts.length -= expired;
    }
  };

  doc.on('afterTransaction', onAfterTransaction);

  return {
    onConflict(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    active: () => [...conflicts],
    destroy() {
      doc.off('afterTransaction', onAfterTransaction);
      listeners.clear();
      conflicts.length = 0;
      recentWrites.clear();
    },
  };
}

/**
 * Resolve a changed Y.AbstractType's path from its top-level shared
 * type as a list of keys/indices. Keys at intermediate levels are
 * always strings — we only nest Y.Maps under named keys.
 */
type YChangedType = Y.Transaction['changed'] extends Map<infer K, unknown> ? K : never;

function pathFromTop(type: YChangedType): string[] | null {
  const out: string[] = [];
  let node: YChangedType | null = type;
  while (node) {
    const item: Y.Item | null = node._item;
    if (!item) break; // top-level
    const parentSub = item.parentSub;
    if (typeof parentSub !== 'string') return null; // array-indexed nesting; unsupported here
    out.unshift(parentSub);
    node = item.parent instanceof Y.AbstractType ? item.parent : null;
  }
  return out;
}

function topLevelKey(type: YChangedType): string | undefined {
  let node: YChangedType | null = type;
  while (node) {
    const item: Y.Item | null = node._item;
    if (!item) {
      const doc = node.doc;
      if (!doc) return undefined;
      for (const [name, shared] of doc.share) {
        if (shared === node) return name;
      }
      return undefined;
    }
    node = item.parent instanceof Y.AbstractType ? item.parent : null;
  }
  return undefined;
}

/**
 * Map a (top, path[], key) triple to a ConflictKind + path + field.
 * `path` is the list of map keys descending from the top-level shared
 * type to the changed AbstractType. `key` is the changed leaf key (or
 * null for array-shaped changes). `isDelete` only matters at
 * `path.length === 0` (top-level entity churn).
 */
function classify(
  top: string,
  path: string[],
  key: string | null,
  isDelete: boolean,
): PathInfo | null {
  if (top === TOP.ENTITIES) {
    if (path.length === 0) {
      // Entity create OR delete on the top-level entities map.
      //
      // Creates are CRDT-friendly *only* when two peers pick different
      // paths — both entities coexist and no data is lost. When two
      // peers independently create at the SAME path (e.g. each assigns
      // the next sequential id from its own local view), Yjs LWW keeps
      // exactly one peer's entity and silently discards the other's
      // class/attributes/psets. We surface that as `concurrent-create`.
      //
      // This can't false-positive on an ordinary, non-colliding create:
      // `record()` below only flags once >=2 distinct clients write the
      // same `(kind, path)` key within the window, so a create at a
      // unique path never accumulates a second contributor and never
      // fires.
      if (!key) return null;
      return isDelete
        ? { kind: 'concurrent-delete', path: key }
        : { kind: 'concurrent-create', path: key };
    }
    const entityPath = path[0];
    if (path.length === 1) {
      // Change on the entity Y.Map itself; sub-key is `key` (e.g. the
      // attributes Y.Map being added/replaced). Not a leaf conflict.
      return null;
    }
    const subMap = path[1];
    if (path.length === 2) {
      switch (subMap) {
        case ENTITY_KEY.ATTRIBUTES:
          return key ? { kind: 'attribute', path: entityPath, field: key } : null;
        case ENTITY_KEY.CHILDREN:
          return key ? { kind: 'hierarchy', path: entityPath, field: key } : null;
        case ENTITY_KEY.PSETS:
          // A new (or replaced) Pset Y.Map at the entity level. Treat
          // the pset name as the field — useful when two peers seed the
          // same Pset concurrently.
          return key ? { kind: 'pset-property', path: entityPath, field: key } : null;
        case ENTITY_KEY.QUANTITIES:
          // Mirrors PSETS above: a new (or replaced) Qset Y.Map at the
          // entity level, keyed by qset name.
          return key ? { kind: 'quantity', path: entityPath, field: key } : null;
        default:
          return null;
      }
    }
    if (path.length === 3 && subMap === ENTITY_KEY.PSETS) {
      const psetName = path[2];
      return key
        ? { kind: 'pset-property', path: entityPath, field: `${psetName}.${key}` }
        : null;
    }
    if (path.length === 3 && subMap === ENTITY_KEY.QUANTITIES) {
      const qsetName = path[2];
      return key
        ? { kind: 'quantity', path: entityPath, field: `${qsetName}.${key}` }
        : null;
    }
    return null;
  }

  if (top === TOP.GEOMETRY) {
    if (path.length === 0) {
      return null;
    }
    const geomId = path[0];
    if (path.length === 1) {
      // direct field on a geometry node
      if (key === GEOMETRY_KEY.BLOB_HASH) {
        return { kind: 'geometry-blob', path: geomId };
      }
      return null;
    }
    if (path.length === 2 && path[1] === GEOMETRY_KEY.PARAMS) {
      return key ? { kind: 'geometry-param', path: geomId, field: key } : null;
    }
    return null;
  }

  if (top === TOP.RELATIONSHIPS) {
    if (path.length === 0) {
      return null;
    }
    const relPath = path[0];
    if (path.length === 1 && key === RELATIONSHIP_KEY.TARGETS) {
      return { kind: 'relationship-target', path: relPath };
    }
    // Targets array changes: the Y.Array is at path=[relPath, 'targets']
    if (path.length === 2 && path[1] === RELATIONSHIP_KEY.TARGETS) {
      return { kind: 'relationship-target', path: relPath };
    }
    return null;
  }

  return null;
}
