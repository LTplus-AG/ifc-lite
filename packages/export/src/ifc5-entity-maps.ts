/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial path mapping and visibility filtering helpers for IFC5 (IFCX) export.
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { EffectiveEntityIndex } from './effective-index.js';
import { propagateOpeningVisibility } from './host-feature-visibility.js';
import type { Ifc5ExportOptions } from './ifc5-types.js';
import type { Ifc5TreeScope } from './ifc5-tree-scope.js';
import type { Ifc5EntityRow } from './ifc5-effective-rows.js';
import { generateUuid, stepTypeToClassName, stripNodePathPrefix } from './ifc5-export-helpers.js';

/** Derived path, hierarchy, and unique child-name lookups for one IFC5 export pass. */
export interface Ifc5EntityMaps {
  /** UUID path for each entity expressId */
  entityUuids: Map<number, string>;
  /** The path of every row, also of one that is not emitted. */
  pathOf: Map<number, string>;
  /** Real names from SpatialNode tree (reliable for spatial containers) */
  spatialNodeNames: Map<number, string>;
  /** Effective parent→children map, keyed by parent expressId (`undefined` for document-root bucket). */
  childrenOf: Map<number | undefined, number[]>;
  /** Emitted entities without an emitted parent, which the document root lists: a filter took the parent, or the model states none. */
  rootIds: Set<number>;
  /** Unique child name per entity (with _<id> suffix when siblings collide) */
  childNames: Map<number, string>;
  /** Path of the document root node, which is no entity's. */
  rootPath: string;
  /** A path no entity has, for a node that is none; a new one with every call, the same ones in every export. */
  newPath: () => string;
}

/**
 * Build UUID paths and child-name maps for all entities.
 *
 * IFCX uses flat UUID paths (not hierarchical). Hierarchy is expressed
 * solely via the `children` dict on each node. This helper:
 * 1. Assigns a UUID to every emitted entity (using GlobalId when available)
 * 2. Builds the parent→children map (containment, then decomposition)
 * 3. Computes unique child names for the children dict keys
 *
 * @param isOmitted `export`'s single emission gate — true for an entity that
 *   will NOT be emitted as a node (deleted, hidden, or outside the exported
 *   tree). Every step below is driven by it rather than by the deletion
 *   check alone, so the maps can never describe a node `export` never wrote.
 * @param stripPathPrefix see {@link Ifc5ExportOptions.stripPathPrefix}.
 * @param sourceIds every row of the source with its GlobalId, deleted ones too: they keep their paths. After them the
 *   paths of its nodes that are no rows, with an id no row has: no element may take those.
 * @param isElement whether an emitted row without a parent belongs under the document root (#14869); types and
 *   relationships, emitted only without the tree filter, stay unlisted.
 */
export function buildIfc5EntityMaps(
  rows: readonly Ifc5EntityRow[],
  isOmitted: (id: number) => boolean,
  treeScope: Ifc5TreeScope,
  stripPathPrefix: string | undefined,
  isElement: (row: Ifc5EntityRow) => boolean,
  sourceIds: Iterable<readonly [id: number, globalId: string]>,
): Ifc5EntityMaps {
  // --- 1. Assign UUID paths ---
  // An omitted entity gets no UUID entry. `getIfc5ChildrenForEntity`'s `addChild`
  // looks up `entityUuids.get(childId)` and skips silently when absent, so
  // this is also what keeps an omitted entity from surviving as a *child
  // reference* of a still-exported parent even though `spatialHierarchy`
  // (computed once from the parsed source, not re-derived per export) may
  // still list it as contained (#2046, #2047).
  const entityUuids = new Map<number, string>();
  const pathOf = new Map<number, string>();
  // Nodes of one path are one element to a reader, so a GlobalId stands only for the first row of the source that has
  // it, omitted or deleted or not: a path must depend neither on a filter nor on an edit of another element.
  const owners = new Map<string, number>();
  for (const [id, globalId] of sourceIds) {
    const path = stripNodePathPrefix(globalId, stripPathPrefix);
    if (path && !owners.has(path)) owners.set(path, id);
  }
  const claimed = new Set<string>();
  const freePath = (id: number): string => {
    let path = generateUuid(id);
    for (let n = id + 2 ** 32; owners.has(path) || claimed.has(path); n += 2 ** 32) path = generateUuid(n);
    return path;
  };
  const rootPath = freePath(0);
  claimed.add(rootPath);
  for (const row of rows) {
    const id = row.expressId;
    // Use IFC GlobalId if available, otherwise generate a deterministic UUID.
    const own = row.globalId ? stripNodePathPrefix(row.globalId, stripPathPrefix) : '';
    const path = own && !claimed.has(own) && (owners.get(own) ?? id) === id ? own : freePath(id);
    claimed.add(path);
    pathOf.set(id, path);
    if (!isOmitted(id)) entityUuids.set(id, path);
  }

  // --- 2. Build parent→children and spatial maps ---
  // Containment first, decomposition second — see ifc5-tree-scope.ts. The
  // same scope answers tree membership, so what the filter KEEPS and what
  // the hierarchy can PLACE cannot drift apart (#4841).
  const { parentOf, spatialNodeNames } = treeScope;

  // --- 3. Compute unique child names ---
  // Build entity name lookup
  const entityNameById = new Map<number, string>();
  for (const row of rows) {
    const id = row.expressId;
    if (isOmitted(id)) continue;
    let name = row.name;
    if (!name) name = spatialNodeNames.get(id) || '';
    if (!name) {
      if (row.type !== 'IFCUNCLASSIFIED') name = stepTypeToClassName(row.type);
    }
    entityNameById.set(id, name);
  }

  // Resolve the nearest EMITTED ancestor for an emitted child, walking
  // `parentOf` up past any omitted parent (#2047: filtering out a container
  // — by deleting it, or by hiding it — must not strand its still-exported
  // contents; they move up to the nearest emitted ancestor). Returning
  // `undefined` means no ancestor was emitted; the caller records that in
  // `rootIds` and `export` lists the child directly under the
  // document-root node, so it stays reachable. Bounded by a visited-set so
  // a cycle in `parentOf` (malformed or adversarial hierarchy) roots the
  // child the same way instead of spinning.
  //
  // The cycle check MUST run before the omitted check. `childId` itself is
  // seeded into `visited` and is never omitted (the caller only resolves
  // emitted children), so a cycle that loops back through `childId` — e.g.
  // parentOf: childId -> omittedA -> childId, a malformed/adversarial
  // hierarchy — would otherwise pass `!isOmitted(current)` the instant
  // `current` becomes `childId` again and hand back `childId` as its own
  // parent. Checking `visited` first catches that revisit and roots the
  // walk instead.
  const resolveEmittedParent = (childId: number): number | undefined => {
    const visited = new Set<number>([childId]);
    let current = parentOf.get(childId);
    while (current !== undefined) {
      if (visited.has(current)) return undefined; // cycle: give up, root it
      if (!isOmitted(current)) return current;
      visited.add(current);
      current = parentOf.get(current);
    }
    return undefined;
  };

  // Group children by their nearest emitted ancestor. `spatialHierarchy` is
  // computed once from the parsed source and is not re-derived per export,
  // so it can still list a now-omitted id as contained (or as a container)
  // — omitted children are skipped outright, and an omitted parent no
  // longer strands its children in an unread bucket: they're re-parented to
  // whatever emitted ancestor `resolveEmittedParent` finds.
  const childrenOf = new Map<number | undefined, number[]>();
  const rootIds = new Set<number>();
  const emittedParents = new Map<number, number | undefined>();
  for (const [childId] of parentOf) {
    if (!entityUuids.has(childId)) continue;
    emittedParents.set(childId, resolveEmittedParent(childId));
  }
  cutLoops(emittedParents);
  for (const [childId, effectiveParent] of emittedParents) {
    // No emitted ancestor at all: the child had a place in the tree and a
    // filter took it away. Remember it so `export` can list it under the
    // document root — the `undefined` bucket itself is read only by the
    // collision-naming loop below, so bucket membership alone would leave
    // the child emitted but unreachable (#2047).
    if (effectiveParent === undefined) rootIds.add(childId);
    if (!childrenOf.has(effectiveParent)) childrenOf.set(effectiveParent, []);
    childrenOf.get(effectiveParent)!.push(childId);
  }
  for (const row of rows) {
    const id = row.expressId;
    if (isOmitted(id)) continue;
    if (!parentOf.has(id)) {
      if (isElement(row)) rootIds.add(id);
      if (!childrenOf.has(undefined)) childrenOf.set(undefined, []);
      childrenOf.get(undefined)!.push(id);
    }
  }

  // Compute unique child names: append _<expressId> on collision
  const childNames = new Map<number, string>();
  for (const [, siblings] of childrenOf) {
    const nameCount = new Map<string, number>();
    for (const id of siblings) {
      const raw = entityNameById.get(id) || `e${id}`;
      const safe = raw.replace(/[/\\]/g, '_').replace(/\s+/g, '_');
      nameCount.set(safe, (nameCount.get(safe) || 0) + 1);
    }
    const taken = new Set<string>();
    for (const id of siblings) {
      const raw = entityNameById.get(id) || `e${id}`;
      const safe = raw.replace(/[/\\]/g, '_').replace(/\s+/g, '_');
      let unique = nameCount.get(safe)! > 1 ? `${safe}_${id}` : safe;
      while (taken.has(unique)) unique += `_${id}`; // a sibling can be named like a suffixed one
      taken.add(unique);
      childNames.set(id, unique);
    }
  }

  let made = 0;
  const newPath = (): string => {
    const path = freePath(2 ** 40 + made++);
    claimed.add(path);
    return path;
  };
  return { entityUuids, pathOf, spatialNodeNames, childrenOf, rootIds, childNames, rootPath, newPath };
}

/** Take the parent from one member of every loop, so that all of its members can be reached from the document root. */
function cutLoops(parents: Map<number, number | undefined>): void {
  const reachesRoot = new Set<number>();
  for (const start of parents.keys()) {
    const path = new Set<number>();
    let id: number | undefined = start;
    while (id !== undefined && !reachesRoot.has(id)) {
      if (path.has(id)) { parents.set(id, undefined); break; }
      path.add(id);
      id = parents.get(id);
    }
    for (const member of path) reachesRoot.add(member);
  }
}

/**
 * Get children for a spatial entity.
 * IFCX children format: { childName: childUuid }
 */
export function getIfc5ChildrenForEntity(
  maps: Pick<Ifc5EntityMaps, 'entityUuids' | 'childrenOf' | 'childNames'>,
  entityId: number,
): Record<string, string | null> {
  const children: Record<string, string | null> = Object.create(null); // `__proto__` is a name like any other

  const addChild = (childId: number) => {
    const childUuid = maps.entityUuids.get(childId);
    if (!childUuid) return;
    const childName = maps.childNames.get(childId) || `e${childId}`;
    children[childName] = childUuid;
  };

  // Both spatial nesting (Project→Site→Building→Storey) and element
  // containment (Storey→Wall, etc.) were folded into `maps.childrenOf` by
  // `buildIfc5EntityMaps`, already re-parented past any omitted ancestor
  // (#2047) and already excluding omitted children (#2046). This is the
  // single source of truth for the emitted tree — do not re-derive it from
  // `spatialHierarchy` here, or an omitted node's children go unreachable
  // again.
  const childIds = maps.childrenOf.get(entityId);
  if (childIds) {
    for (const childId of childIds) {
      addChild(childId);
    }
  }

  return children;
}

/**
 * Build visible entity set if visibility filtering is requested. Openings,
 * projections and surface features follow their host as in the STEP export (#14627).
 * Not with `changesOnly`: those ids are the edits, and each edit counts for itself.
 */
export function buildIfc5VisibleSet(
  options: Pick<Ifc5ExportOptions, 'visibleOnly' | 'changesOnly' | 'hiddenEntityIds' | 'isolatedEntityIds'>,
  rows: readonly Ifc5EntityRow[],
  dataStore: IfcDataStore,
  effective: EffectiveEntityIndex,
): { visibleIds: Set<number> | null; excludedWithHost: ReadonlySet<number> } {
  if (!options.visibleOnly && !options.changesOnly) return { visibleIds: null, excludedWithHost: new Set() };

  const hidden = options.hiddenEntityIds ?? new Set<number>();
  const isolated = options.isolatedEntityIds ?? null;
  const visible = new Set<number>();
  const omitted = new Set<number>();

  // Hidden wins inside an isolation too, as in the STEP export (#10695).
  for (const row of rows) {
    const id = row.expressId;
    const set = !hidden.has(id) && (!isolated || isolated.has(id)) ? visible : omitted;
    set.add(id);
  }
  const excludedWithHost = options.changesOnly
    ? new Set<number>()
    : propagateOpeningVisibility(dataStore, visible, omitted, hidden, isolated, effective);

  return { visibleIds: visible, excludedWithHost };
}
