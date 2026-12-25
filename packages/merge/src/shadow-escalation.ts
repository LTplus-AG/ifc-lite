/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Conflict escalation for shadow-dead descendants under tombstoned ancestors.
 */

import type { ComponentAttributes, ComponentKey, MergeConflict, MergeOp } from './types.js';
import { componentEntries, snapshotOf, type EntityState, type StackState } from './component-state.js';
import { cloneComponentMap } from './layer-equality.js';

function componentsOf(entity: EntityState | undefined): Map<ComponentKey, ComponentAttributes> {
  return entity ? componentEntries(entity) : new Map();
}

/**
 * A conflict on a path that is SHADOW-dead on one side cannot be decided
 * on its own: subtree shadowing beats a child resurrect at composition
 * time, so any per-child resolution against a dead ancestor is a silent
 * no-op. The decision belongs to the tombstoned root:
 *
 * - Theirs tombstoned root R, ours edited descendants → R's auto
 *   tombstone is demoted to a `modify-vs-delete` conflict on R and the
 *   descendant conflicts fold into it (`subtree`): resolving R = theirs
 *   deletes the subtree knowingly; R = ours keeps it, edits and all.
 * - Ours tombstoned root R, theirs edited descendants → R gains a
 *   `delete-vs-modify` conflict (it had none: theirs never touched R
 *   itself). The descendant conflicts stay — their theirs-resolutions
 *   carry the actual edits and become satisfiable once R is resurrected.
 */
export function escalateShadowedConflicts(
  a: StackState,
  o: StackState,
  t: StackState,
  autoOps: MergeOp[],
  conflicts: MergeConflict[]
): { autoOps: MergeOp[]; conflicts: MergeConflict[] } {
  const shadowDeadIn = (state: StackState, path: string): boolean => {
    const entity = state.get(path);
    return entity !== undefined && entity.deleted && !entity.explicitDeleted;
  };
  const needsPass = conflicts.some(
    (c) => c.componentKey === undefined && (shadowDeadIn(t, c.path) || shadowDeadIn(o, c.path))
  );
  if (!needsPass) return { autoOps, conflicts };

  const parentMaps = new Map<StackState, Map<string, string>>();
  const parentsOf = (state: StackState): Map<string, string> => {
    let parents = parentMaps.get(state);
    if (!parents) {
      parents = new Map<string, string>();
      for (const entity of state.values()) {
        for (const child of entity.children.values()) {
          if (!parents.has(child)) parents.set(child, entity.path);
        }
      }
      parentMaps.set(state, parents);
    }
    return parents;
  };
  const rootCaches = new Map<StackState, Map<string, string | null>>();
  const rootIn = (state: StackState, path: string): string | undefined => {
    // Nearest ancestor (via the state's children graph) whose death is
    // explicit on its own path. Memoized per state so deep trees stay O(N)
    // instead of O(depth^2); `parents` is functional (out-degree <= 1) and no
    // node pushed onto `trail` is `explicitDeleted`, so cycle resolution to
    // `null` is exact for every node in `trail`.
    let cache = rootCaches.get(state);
    if (!cache) {
      cache = new Map();
      rootCaches.set(state, cache);
    }
    const cached = cache.get(path);
    if (cached !== undefined) return cached ?? undefined;

    const parents = parentsOf(state);
    const trail: string[] = [path];
    const inTrail = new Set<string>([path]);
    let current = parents.get(path);
    let resolved: string | null = null;
    while (current !== undefined) {
      if (inTrail.has(current)) {
        resolved = null;
        break;
      }
      const entity = state.get(current);
      if (entity?.explicitDeleted) {
        resolved = current;
        break;
      }
      const hit = cache.get(current);
      if (hit !== undefined) {
        resolved = hit;
        break;
      }
      trail.push(current);
      inTrail.add(current);
      current = parents.get(current);
    }
    for (const node of trail) cache.set(node, resolved);
    return resolved ?? undefined;
  };

  const keptConflicts: MergeConflict[] = [];
  // Root path → descendant conflict paths folded into its decision.
  const theirsRoots = new Map<string, string[]>();
  const oursRoots = new Map<string, string[]>();

  for (const conflict of conflicts) {
    if (conflict.componentKey === undefined && shadowDeadIn(t, conflict.path)) {
      const root = rootIn(t, conflict.path);
      if (root !== undefined) {
        // Folded into the root's decision; the ours-side edits need no
        // ops (they are already in the target stack).
        const list = theirsRoots.get(root) ?? [];
        list.push(conflict.path);
        theirsRoots.set(root, list);
        continue;
      }
    }
    if (conflict.componentKey === undefined && shadowDeadIn(o, conflict.path)) {
      const root = rootIn(o, conflict.path);
      if (root !== undefined) {
        const list = oursRoots.get(root) ?? [];
        list.push(conflict.path);
        oursRoots.set(root, list);
        // Kept: its theirs-resolution carries the descendant's edits.
        keptConflicts.push(conflict);
        continue;
      }
    }
    keptConflicts.push(conflict);
  }

  const ops =
    theirsRoots.size > 0
      ? autoOps.filter((op) => !(op.op === 'tombstone-entity' && theirsRoots.has(op.path)))
      : autoOps;

  // Index existing entity-level conflicts by path (first match wins, matching
  // Array.prototype.find) so mass-delete escalation stays O(N) instead of O(R * C).
  const entityConflictByPath = new Map<string, MergeConflict>();
  for (const c of keptConflicts) {
    if (c.componentKey === undefined && !entityConflictByPath.has(c.path)) {
      entityConflictByPath.set(c.path, c);
    }
  }

  for (const [root, subtree] of theirsRoots) {
    const existing = entityConflictByPath.get(root);
    if (existing) {
      existing.subtree = [...(existing.subtree ?? []), ...subtree].sort();
      continue;
    }
    const oEntity = o.get(root);
    const aEntity = a.get(root);
    const added: MergeConflict = {
      kind: 'modify-vs-delete',
      path: root,
      ours: snapshotOf(cloneComponentMap(componentsOf(oEntity))),
      ...(aEntity && !aEntity.deleted
        ? { base: snapshotOf(cloneComponentMap(componentsOf(aEntity))) }
        : {}),
      subtree: subtree.sort(),
    };
    keptConflicts.push(added);
    entityConflictByPath.set(root, added);
  }
  for (const [root, subtree] of oursRoots) {
    const existing = entityConflictByPath.get(root);
    if (existing) {
      existing.subtree = [...(existing.subtree ?? []), ...subtree].sort();
      continue;
    }
    const tEntity = t.get(root);
    const oEntity = o.get(root);
    const aEntity = a.get(root);
    const added: MergeConflict = {
      kind: 'delete-vs-modify',
      path: root,
      theirs: snapshotOf(cloneComponentMap(componentsOf(tEntity))),
      ours: snapshotOf(cloneComponentMap(componentsOf(oEntity))),
      ...(aEntity && !aEntity.deleted
        ? { base: snapshotOf(cloneComponentMap(componentsOf(aEntity))) }
        : {}),
      subtree: subtree.sort(),
    };
    keptConflicts.push(added);
    entityConflictByPath.set(root, added);
  }

  return { autoOps: ops, conflicts: keptConflicts };
}
