/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFCX → Y.Doc seeding.
 *
 * Idempotent: seeding the same buffer into a fresh Y.Doc twice produces
 * the same state. Used both at session start and when resetting from a
 * snapshot.
 */

import type { IfcxFile, IfcxNode, ParamDiagnostic } from '@ifc-lite/ifcx';
import { parseIfcxJson, storedBakeDiagnostics } from '@ifc-lite/ifcx';
import * as Y from 'yjs';
import {
  createEntity,
  deleteAttribute,
  deleteEntity,
  getEntity,
  hasEntity,
  removeChild,
  removeInherit,
  getAttribute,
  setAttribute,
  setChild,
  setGeometryRef,
  setInherit,
  setPropertyValue,
  setQuantityValue,
} from '../doc/entity.js';
import { quantityTypesMap } from '../doc/quantity-types.js';
import { childHistoryMap, noteGoneHolder } from '../doc/child-history.js';
import { createGeometry, upsertGeometry, type GeometryType } from '../doc/geometry.js';
import {
  ENTITY_KEY,
  SEED_ORIGIN,
  assertSchemaInvariants,
  metaMap,
} from '../doc/schema.js';
import { decodeNode, mergeNodes, nodesByPath, onlyLostEdges, type DecodedNode } from './decode-node.js';
import type { ModelSlotRef } from '../doc/model-slot.js';
import { clearOverlayTombstones, readOverlayTombstones, resurrectionBlocked, writeOverlayTombstone } from './overlay-tombstones.js';
import { qualifyNode, writeIfcxFileMeta } from './slot-ifcx.js';
import { isLiteralText } from './structured-attrs.js';
import { snapshotToIfcx } from './to-ifcx.js';
import { setClassifications, setMaterials } from './overlay-entity-attrs.js';

export interface SeedOptions {
  /** Origin tag for the seeding transaction. Defaults to SEED_ORIGIN. */
  origin?: unknown;
  /** If true, clear any existing top-level state before seeding. */
  reset?: boolean;
  /**
   * The model slot the file's nodes belong to (#4444). Every node path, and
   * every `children` / `inherits` reference, is qualified with the slot's
   * prefix, and the file's header / imports / schemas are recorded for that
   * slot (see slot-ifcx.ts). Omitted: the implicit legacy slot (paths and
   * room-wide metadata untouched).
   */
  slot?: ModelSlotRef;
}

export type IfcxInput = ArrayBuffer | Uint8Array | string | IfcxFile;

/** Decode whatever the caller hands us into a parsed IfcxFile. */
export function parseIfcxInput(input: IfcxInput): IfcxFile {
  if (typeof input === 'string') {
    return parseIfcxJson(input) as IfcxFile;
  }
  if (input instanceof ArrayBuffer) {
    const text = new TextDecoder().decode(new Uint8Array(input));
    return parseIfcxJson(text) as IfcxFile;
  }
  if (input instanceof Uint8Array) {
    const text = new TextDecoder().decode(input);
    return parseIfcxJson(text) as IfcxFile;
  }
  return input;
}

/**
 * Seed `doc` with the contents of an IFCX file. Returns the parsed file
 * for callers that want to inspect headers / schemas.
 */
export function seedFromIfcx(doc: Y.Doc, input: IfcxInput, opts: SeedOptions = {}): IfcxFile {
  const file = parseIfcxInput(input);
  assertSchemaInvariants(doc);

  doc.transact(() => {
    const meta = metaMap(doc);
    if (opts.reset) {
      const ents = doc.getMap('entities');
      const rels = doc.getMap('relationships');
      const geom = doc.getMap('geometry');
      ents.clear();
      rels.clear();
      geom.clear();
      // Overlay tombstones describe deletions in the discarded entity
      // universe; retaining them would block a same-path entity in this
      // freshly seeded snapshot.
      clearOverlayTombstones(doc);
      childHistoryMap(doc).clear();
      quantityTypesMap(doc).clear();
    }

    // Stash file-level metadata so we can re-emit it during snapshotting —
    // per slot, so a second IFC5 model does not overwrite the first's.
    writeIfcxFileMeta(meta, opts.slot, file);

    const qualified = (node: IfcxNode) => (opts.slot ? qualifyNode(opts.slot, node) : node);
    for (const nodes of nodesByPath(file.data ?? [])) {
      if (onlyLostEdges(nodes)) {
        const path = qualified(nodes[0]).path;
        if (!hasEntity(doc, path)) noteGoneHolder(doc, path, nodes.map(node => qualified(node).children ?? {}));
        continue;
      }
      const [first, ...later] = nodes;
      const decoded = decodeNode(qualified(later.length > 0 ? mergeNodes(first, later) : first), false);
      if (!decoded) continue;
      restoreGeometryCarriers(doc, decoded, createGeometry);
      // An entity the doc already has is left as it is, edges included.
      if (hasEntity(doc, decoded.path)) continue;
      createNodeEntity(doc, decoded);
      for (const node of later) {
        for (const [role, target] of Object.entries(qualified(node).children ?? {})) {
          if (target === null) removeChild(doc, decoded.path, role);
          else setChild(doc, decoded.path, role, target);
        }
      }
    }
  }, opts.origin ?? SEED_ORIGIN);

  return file;
}

/* ------------------------------------------------------------------ */
/* Writing a decoded node, shared by the seeder and the overlay applier */
/* ------------------------------------------------------------------ */

/**
 * A carrier with the embedded geometry record recreates the geometry map
 * entry, so the restored ref is never dangling. Bare-id carriers keep
 * pointing at out-of-band hydrated geometry.
 */
function restoreGeometryCarriers(
  doc: Y.Doc,
  decoded: DecodedNode,
  write: typeof createGeometry,
): void {
  for (const carrier of decoded.inflated.geometryCarriers) {
    if (typeof carrier.type !== 'string' || typeof carrier.source !== 'string') continue;
    write(doc, carrier.geomId, {
      type: carrier.type as GeometryType,
      source: carrier.source,
      blobHash: carrier.blobHash,
      params: carrier.params,
      bbox: carrier.bbox as [number, number, number, number, number, number] | undefined,
    });
  }
}

function createNodeEntity(doc: Y.Doc, decoded: DecodedNode): void {
  const { ifcClass, inflated } = decoded;
  createEntity(doc, decoded.path, {
    ifcClass,
    attributes: inflated.attributes,
    children: decoded.children,
    inherits: decoded.inherits,
    psets: inflated.psets,
    quantities: inflated.quantities,
    classifications: inflated.classifications,
    materials: inflated.materials,
    geometryRef: inflated.geometryRefRecord,
    // Provenance comes from the node's own `ifclite::meta` carrier and
    // from nowhere else (#3092). The file header describes the FILE, and a
    // snapshot of a collab doc puts the snapshotter's own name and write
    // clock there; copying that onto every node fabricated a `createdBy`/
    // `createdAt` indistinguishable from real attribution. Absent reads as
    // "unknown"; invented gets trusted.
    stampCreatedAt: false,
    meta: {
      ifcClass,
      schemaVersion: 'ifc5',
      ...inflated.meta,
    },
  });
  for (const role of decoded.removedChildren) removeChild(doc, decoded.path, role);
}

/* ------------------------------------------------------------------ */
/* Overlay application                                                  */
/* ------------------------------------------------------------------ */

export interface OverlayOptions {
  /** Receives known bake mismatches in the composed document after applying the overlay. */
  onParamDiagnostic?: (diagnostic: ParamDiagnostic) => void;
  /** Origin tag for the overlay transaction. Defaults to SEED_ORIGIN. */
  origin?: unknown;
}

/**
 * Apply an IFCX file to `doc` as a *layer of opinions* rather than as a
 * seed.
 *
 * `seedFromIfcx` routes every node through `createEntity`, a deliberate
 * no-op on a path the doc already has — right for seeding from a
 * snapshot, wrong for merging a layer whose purpose is to modify entities
 * that already exist. This applier creates missing entities exactly as
 * the seeder does, and writes existing entities' opinions on top: values
 * overwrite, anything unmentioned is left alone. `null` removes a FLAT
 * attribute, child or inherit ONLY: a nulled pset/quantity property
 * survives, silently (pinned in `test/apply-ifcx-overlay.test.ts`). A child
 * removed that way is out of the model, but not out of the doc: see
 * `doc/child-history.ts`.
 *
 * Deliberately NOT part of `seedFromIfcx`'s option surface: the seeder is
 * additive-and-idempotent (`apps/viewer`, `snapshot/worker.ts` seed a
 * live session doc with it), and this is a different operation.
 *
 * Deletion opinions are honoured where the layer states them: an
 * `ifclite::deleted: true` node removes the entity, matching composition,
 * `bakeLayers` and the MCP layer store. A full IFCX snapshot emits only
 * what an entity has though, so a key or entity deleted in the source doc
 * is simply absent rather than nulled or tombstoned, and an overlay
 * cannot tell that apart from "no opinion" — deletions propagate only
 * from layers that state them explicitly. Across separate calls, a path
 * this function itself deleted stays deleted regardless: see
 * `overlay-tombstones.ts`.
 */
export function applyIfcxOverlay(
  doc: Y.Doc,
  input: IfcxInput,
  opts: OverlayOptions = {},
): IfcxFile {
  const file = parseIfcxInput(input);
  assertSchemaInvariants(doc);

  doc.transact(() => {
    const meta = metaMap(doc);
    if (file.header) meta.set('header', file.header);
    if (file.imports) meta.set('imports', file.imports);
    if (file.schemas) meta.set('schemas', file.schemas);

    const tombstonesFromEarlierCalls = readOverlayTombstones(doc);

    // Composition resolves `ifclite::deleted` after every node in the
    // layer has been applied — the strongest (last) opinion wins — so a
    // base → delete → resurrect sequence within one file must seed the
    // entity's state first and only then act on the final verdict.
    const tombstoned = new Map<string, boolean>();
    for (const node of file.data ?? []) {
      const decoded = decodeNode(node, true);
      if (!decoded) continue;
      const opinion = decoded.tombstone;
      if (opinion !== undefined) tombstoned.set(decoded.path, opinion);
      restoreGeometryCarriers(doc, decoded, upsertGeometry);
      if (!hasEntity(doc, decoded.path)) {
        if (resurrectionBlocked(tombstonesFromEarlierCalls, decoded.path, opinion)) continue;
        createNodeEntity(doc, decoded);
        continue;
      }
      overlayEntity(doc, decoded);
    }
    for (const [path, deleted] of tombstoned) {
      if (deleted) deleteEntity(doc, path);
      // Per-path write: two concurrent calls tombstoning different paths
      // now touch different registry keys and both survive the merge
      // (see overlay-tombstones.ts module doc).
      writeOverlayTombstone(doc, path, deleted);
    }
  }, opts.origin ?? SEED_ORIGIN);

  if (opts.onParamDiagnostic) {
    for (const diagnostic of storedBakeDiagnostics([snapshotToIfcx(doc)])) opts.onParamDiagnostic(diagnostic);
  }
  return file;
}

function overlayEntity(doc: Y.Doc, decoded: DecodedNode): void {
  const { path, inflated } = decoded;

  for (const [key, value] of Object.entries(inflated.attributes)) {
    // The layer carries held text as plain text; saying the same text again keeps the marker
    // while still calling setAttribute so any stale older-client plain-key edit is cleared (#14568).
    const held = getAttribute(doc, path, key);
    setAttribute(doc, path, key, isLiteralText(held) && held.literal === value ? held : value);
  }
  for (const key of decoded.removedAttributes) deleteAttribute(doc, path, key);

  for (const [role, target] of Object.entries(decoded.children)) {
    setChild(doc, path, role, target);
  }
  for (const role of decoded.removedChildren) removeChild(doc, path, role);

  for (const [role, target] of Object.entries(decoded.inherits)) {
    setInherit(doc, path, role, target);
  }
  for (const role of decoded.removedInherits) removeInherit(doc, path, role);

  for (const [psetName, props] of Object.entries(inflated.psets)) {
    for (const [propName, value] of Object.entries(props)) {
      setPropertyValue(doc, path, psetName, propName, value);
    }
  }
  for (const [qsetName, qtys] of Object.entries(inflated.quantities)) {
    for (const [qtyName, value] of Object.entries(qtys)) {
      setQuantityValue(doc, path, qsetName, qtyName, value);
    }
  }

  // Lists are single-valued opinions: a node that carries one replaces
  // the doc's list wholesale, a node that carries none says nothing and
  // must leave the doc's list untouched.
  if (inflated.classifications.length > 0) {
    setClassifications(doc, path, inflated.classifications);
  }
  if (inflated.materials.length > 0) {
    setMaterials(doc, path, inflated.materials);
  }
  if (inflated.geometryRefRecord && inflated.geometryRefRecord.geomIds.length > 0) {
    setGeometryRef(doc, path, inflated.geometryRefRecord);
  }

  // `meta.ifcClass` mirrors the class attribute; keep the two in step.
  if (decoded.ifcClass) {
    const entityMeta = getEntity(doc, path)?.get(ENTITY_KEY.META) as Y.Map<unknown> | undefined;
    entityMeta?.set('ifcClass', decoded.ifcClass);
  }
}
