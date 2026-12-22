/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Differential layer composer (spec §2 / §10 / §12.4).
 *
 * `extractMinimalLayer(doc, baseline)` produces an IFCX layer that
 * contains *only* what changed since `baseline`:
 *   - Entities created since baseline.
 *   - Entities whose attributes / children / inherits changed since
 *     baseline (only the changed fields appear). Structured branches
 *     (psets / quantities / classifications / materials / geometryRef)
 *     participate via the same flattened-attribute view the full
 *     snapshot writer emits (`structured-attrs.ts`, #1031).
 *
 * Composed with the baseline, the layer reproduces `doc`'s current
 * state — that's the IFCX layer composition contract from §2 (each
 * peer becomes a layer author, layer composition is the merge
 * function).
 *
 * Strategy: reconstruct a "before" Y.Doc from the baseline state,
 * compare entity-by-entity with the live doc, and emit IFCX nodes
 * containing only the diff.
 *
 * Deletions are expressed as overlays (layer-prs spec 02 §2.3):
 *   - a deleted entity emits a tombstone opinion
 *     `{ "ifclite::deleted": true }` which shadows weaker opinions for
 *     the path (and its children) during composition;
 *   - removed children / inherits emit `null` values (standard IFCX
 *     removal semantics);
 *   - removed attributes emit `null` values (the convention the merge
 *     engine and `bakeLayers` resolve).
 *
 * A child edge that changed more than once since the baseline takes more than
 * one node, so that the layer removes the same children the doc did (#14465).
 */

import type { IfcxFile, IfcxNode } from '@ifc-lite/ifcx';
import { IFCLITE_ATTR } from '@ifc-lite/ifcx';
import * as Y from 'yjs';
import { createCollabDoc, entitiesMap } from '../doc/schema.js';
import { childHistoryMap, childRecords, edgeOpinions, goneHolders, readChildHistory, wasRemoved, type EdgePast } from '../doc/child-history.js';
import { entityToJSON } from '../doc/entity.js';
import { snapshotToIfcx, type SnapshotOptions } from './to-ifcx.js';
import { flattenStructuredBranches, geometryRecordLookup } from './structured-attrs.js';

export interface ExtractMinimalLayerOptions {
  /** Forwarded to `snapshotToIfcx` for header / timestamp / id. */
  snapshot?: SnapshotOptions;
  /**
   * If true (default), include attributes that changed value from the
   * baseline as well as new attributes. If false, only include keys
   * that didn't exist in the baseline at all.
   */
  includeUpdatedValues?: boolean;
  /**
   * If true (default), express deletions since the baseline as
   * tombstone opinions (`ifclite::deleted`) and `null` removals. Set to
   * false for the legacy additive-only layer shape.
   */
  includeDeletions?: boolean;
}

/**
 * Build a minimal IFCX layer expressing the diff between `baseline`
 * and `doc`. `baseline` is whatever `Y.encodeStateAsUpdate(doc)`
 * returned at the fork / snapshot point.
 */
export function extractMinimalLayer(
  doc: Y.Doc,
  baseline: Uint8Array,
  options: ExtractMinimalLayerOptions = {},
): IfcxFile {
  const includeUpdatedValues = options.includeUpdatedValues ?? true;
  const includeDeletions = options.includeDeletions ?? true;
  // Reconstruct the "before" state by replaying the baseline update on
  // a fresh doc.
  const before = createCollabDoc({ gc: false });
  try {
    if (baseline.byteLength > 0) Y.applyUpdate(before, baseline);

    // Snapshot the live doc through the standard writer so we get a
    // header + imports + schemas template, then trim the data array down
    // to the diff.
    const live = snapshotToIfcx(doc, options.snapshot);
    const beforeEnts = entitiesMap(before);
    const liveEnts = entitiesMap(doc);
    const liveGeometryFor = geometryRecordLookup(doc);
    const beforeGeometryFor = geometryRecordLookup(before);

    const diffNodes: IfcxNode[] = [];
    const fullDiff = includeUpdatedValues && includeDeletions;
    const notesBefore = childHistoryMap(before);
    const notes = childHistoryMap(doc);
    // Without removals or changed values, edges have no past to state.
    const history = readChildHistory(doc, key => fullDiff && notes.get(key) !== notesBefore.get(key));
    const pushNode = (node: IfcxNode, edges: Array<[string, Array<string | null>]>): void => {
      const [children, ...later] = childRecords(edges);
      if (children) node.children = children;
      if (node.attributes || node.children || node.inherits || !beforeEnts.has(node.path)) diffNodes.push(node);
      for (const record of later) diffNodes.push({ path: node.path, children: record });
    };

    liveEnts.forEach((entUntyped, path) => {
      const liveJson = entityToJSON(entUntyped as Y.Map<unknown>);
      // Diff over the flattened attribute view so structured-branch
      // edits (psets / quantities / classifications / materials /
      // geometryRef) surface exactly like the full writer emits them —
      // the two writers stay in lockstep by construction (#1031).
      const liveAttrs = flattenStructuredBranches(liveJson, { geometryRecordFor: liveGeometryFor });
      const beforeUntyped = beforeEnts.get(path);
      if (!beforeUntyped) {
        // Entity is new — emit it whole (sans empty branches).
        const node: IfcxNode = { path };
        if (Object.keys(liveAttrs).length > 0) node.attributes = liveAttrs;
        if (Object.keys(liveJson.inherits).length > 0) node.inherits = { ...liveJson.inherits };
        pushNode(node, childEdges(path, liveJson.children, {}, history.get(path)));
        return;
      }

      const beforeJson = entityToJSON(beforeUntyped as Y.Map<unknown>);
      const beforeAttrs = flattenStructuredBranches(beforeJson, { geometryRecordFor: beforeGeometryFor });
      const node: IfcxNode = { path };

      // Attributes: include keys that are new OR (when configured)
      // whose value changed; removed keys emit null.
      const addedAttrs: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(liveAttrs)) {
        const wasInBaseline = key in beforeAttrs;
        if (!wasInBaseline) {
          addedAttrs[key] = value;
          continue;
        }
        if (includeUpdatedValues && !deepEqual(value, beforeAttrs[key])) {
          addedAttrs[key] = value;
        }
      }
      if (includeDeletions) {
        for (const key of Object.keys(beforeAttrs)) {
          if (!(key in liveAttrs)) addedAttrs[key] = null;
        }
      }
      if (Object.keys(addedAttrs).length > 0) {
        node.attributes = addedAttrs;
      }

      // Inherits: same rule.
      const addedInherits: Record<string, string | null> = {};
      for (const [role, inh] of Object.entries(liveJson.inherits)) {
        const wasInBaseline = role in beforeJson.inherits;
        if (!wasInBaseline || (includeUpdatedValues && beforeJson.inherits[role] !== inh)) {
          addedInherits[role] = inh;
        }
      }
      if (includeDeletions) {
        for (const role of Object.keys(beforeJson.inherits)) {
          if (!(role in liveJson.inherits)) addedInherits[role] = null;
        }
      }
      if (Object.keys(addedInherits).length > 0) {
        node.inherits = addedInherits;
      }

      // Children: same rule; removed roles emit null (IFCX removal).
      const removed = (role: string, child: string): boolean => !fullDiff || wasRemoved(doc, path, role, child);
      pushNode(node, childEdges(path, liveJson.children, beforeJson.children, history.get(path), removed)
        .filter(([role]) => (role in liveJson.children
          ? includeUpdatedValues || !(role in beforeJson.children)
          : includeDeletions)));
    });

    // Entities deleted since the baseline: tombstone opinions that shadow
    // the entity (and its subtree) when the stack composes.
    if (includeDeletions) {
      const gone = goneHolders(doc, history, readChildHistory(doc));
      for (const path of new Set([...beforeEnts.keys(), ...gone.keys()])) {
        if (liveEnts.has(path)) continue;
        const node: IfcxNode = { path, attributes: { [IFCLITE_ATTR.DELETED]: true } };
        const beforeEnt = beforeEnts.get(path);
        const had = beforeEnt ? entityToJSON(beforeEnt).children : {};
        // The tombstone takes the children along that the baseline has there. An
        // edge that was gone before the deletion says so; one that was not, does not.
        const past = new Map([...(beforeEnt ? history : gone).get(path) ?? []].filter(([role, { lost }]) =>
          !(Object.hasOwn(had, role) && lost.size === 1 && lost.get(had[role]) === false)));
        const lostHere = Object.fromEntries(Object.entries(had).filter(([role]) => past.has(role)));
        pushNode(node, childEdges(path, {}, lostHere, past, (role, child) => wasRemoved(doc, path, role, child)));
      }
    }

    return {
      ...live,
      data: diffNodes,
    };
  } finally {
    // Deterministic cleanup even when extraction throws.
    before.destroy();
  }
}

/** The opinions, by role, that turn the children of `path` from `before` into `live`. */
function childEdges(
  path: string,
  live: Readonly<Record<string, string>>,
  before: Readonly<Record<string, string>>,
  past: ReadonlyMap<string, EdgePast> = new Map(),
  removed: (role: string, child: string) => boolean = () => false,
): Array<[string, Array<string | null>]> {
  const at = (children: Readonly<Record<string, string>>, role: string) =>
    (Object.hasOwn(children, role) ? children[role] : undefined);
  const edges: Array<[string, Array<string | null>]> = [];
  for (const role of new Set([...Object.keys(live), ...Object.keys(before), ...past.keys()])) {
    const current = at(live, role);
    const start = at(before, role);
    const edge = past.get(role) ?? { lost: new Map<string, boolean>(), nulled: false };
    // The baseline's child may have the same note now, or none after an undo.
    if (start !== undefined && start !== current) edge.lost.set(start, removed(role, start));
    const opinions = edgeOpinions(path, edge, current, start);
    if (opinions.length > 1 || opinions[0] !== start) edges.push([role, opinions]);
  }
  return edges;
}

/**
 * Heuristic deep-equal: handles primitives, arrays, and plain objects.
 * Sufficient for IFCX values which are JSON-shaped by construction.
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === 'object') {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
    for (const k of keys) {
      if (!deepEqual(ao[k], bo[k])) return false;
    }
    return true;
  }
  return false;
}
