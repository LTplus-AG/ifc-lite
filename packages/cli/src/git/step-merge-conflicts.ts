/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shadow-aware tombstones and referential-integrity conflict escalation for
 * STEP three-way merge.
 *
 * Guarantees the core safety invariant: a merge NEVER silently deletes an
 * entity (storey, host wall, opening, or type object) that a surviving,
 * conflicting, or newly-added entity on the other side still references, and
 * NEVER emits an uncontained orphan entity when its required parent/host was
 * deleted on the other side.
 */

import {
  componentEntries,
  snapshotOf,
  type EntityState,
  type MergeConflict,
  type MergeOp,
  type MergePlan,
} from '@ifc-lite/merge';
import {
  entitiesDeletedWith,
  featuresRehostedByTheirs,
  filterUnsafeAutoOps,
  referencedEntityKeys,
  theirsDeletionWarning,
} from './step-merge-conflict-guards.js';
import type { MergeModelContext } from './step-merge-state.js';

export { entitiesDeletedWith, featuresRehostedByTheirs, theirsDeletionWarning };

/**
 * Insert tombstones into `sideCtx.state` for every entity present in `baseCtx`
 * and absent from `sideCtx`.
 *
 * Preserves `baseCtx`'s `children` map on deleted containers/hosts and marks
 * descendants of a deleted ancestor as shadow deaths (`explicitDeleted: false`)
 * so `@ifc-lite/merge`'s `escalateShadowedConflicts` elevates child conflicts
 * to the deleted root container instead of auto-deleting the parent.
 */
export function insertShadowAwareTombstones(
  baseCtx: MergeModelContext,
  sideCtx: MergeModelContext,
): void {
  const missing = new Set<string>();
  for (const key of baseCtx.state.keys()) {
    if (!sideCtx.state.has(key)) missing.add(key);
  }
  if (missing.size === 0) return;

  // Build parent lookup from base's children graph (containment, aggregation, nesting, voids, fills).
  const baseParents = new Map<string, string[]>();
  for (const [parentKey, entity] of baseCtx.state) {
    for (const childKey of entity.children.values()) {
      const list = baseParents.get(childKey);
      if (list) list.push(parentKey);
      else baseParents.set(childKey, [parentKey]);
    }
  }

  const hasMissingAncestor = (key: string): boolean => {
    const visited = new Set<string>([key]);
    const stack = [...(baseParents.get(key) ?? [])];
    while (stack.length > 0) {
      const parent = stack.pop()!;
      if (visited.has(parent)) continue;
      visited.add(parent);
      if (missing.has(parent)) return true;
      const grandParents = baseParents.get(parent);
      if (grandParents) stack.push(...grandParents);
    }
    return false;
  };

  for (const key of missing) {
    const baseEntity = baseCtx.state.get(key);
    const shadowed = hasMissingAncestor(key);
    const tombstone: EntityState = {
      path: key,
      components: new Map(),
      // Retain base's children links so `escalateShadowedConflicts` can trace shadow-dead children back to this root.
      children: baseEntity ? new Map(baseEntity.children) : new Map(),
      inherits: new Map(),
      deleted: true,
      explicitDeleted: !shadowed,
    };
    sideCtx.state.set(key, tombstone);
  }
}

function entitySnapshot(entity: EntityState | undefined) {
  if (!entity || entity.deleted) return undefined;
  return snapshotOf(Object.fromEntries(componentEntries(entity).entries()));
}

export interface EscalatedMergePlan {
  readonly plan: MergePlan;
  /**
   * Newly-added entities of `theirs` whose dependency chain transitively hits
   * an entity deleted in `ours` (computed to fixpoint, `A2`). Held back unless
   * `--resolve theirs` resurrects the deleted target chain.
   */
  readonly blockedAutoPaths: ReadonlySet<string>;
  /**
   * All entity keys unavailable when keeping `ours` (`deletedInOurs ∪ blockedAutoPaths`):
   * reference-bearing ops on EXISTING `ours` entities pointing into this set are
   * held back while unrelated scalar/pset edits on those entities still apply (`A1`).
   */
  readonly blockedTargets: ReadonlySet<string>;
  /** Component keys that `--resolve theirs` cannot safely apply automatically (`B6`, `B8`). */
  readonly manualComponentKeys: ReadonlySet<string>;
}

/**
 * Escalate referential delete-vs-use conflicts that component-level diffing
 * alone cannot see (e.g. `ours` adds Wall 2 assigned to Type T while `theirs`
 * deletes Type T, or `theirs` adds Wall 2 inside Storey S while `ours` deletes S).
 */
export function escalateReferentialConflicts(
  baseCtx: MergeModelContext,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
  plan: MergePlan,
): EscalatedMergePlan {
  let autoOps: MergeOp[] = [...plan.autoOps];
  const conflicts: MergeConflict[] = [...plan.conflicts];
  const blockedAutoPaths = new Set<string>();

  // 1. Entities `theirs` wants to auto-delete via `tombstone-entity`.
  //    Check whether ANY surviving entity in `ours` (not also being deleted) references it.
  const pendingTheirsDeletes = new Set<string>();
  for (const op of autoOps) {
    if (op.op === 'tombstone-entity') pendingTheirsDeletes.add(op.path);
  }

  const requestedTheirsDeletes = new Set(pendingTheirsDeletes);
  for (const conflict of conflicts) {
    if (conflict.kind === 'modify-vs-delete' && conflict.componentKey === undefined) requestedTheirsDeletes.add(conflict.path);
  }

  // Fixpoint: rescuing one entity may mean its own parent/type must also be rescued.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [key, entity] of oursCtx.state) {
      if (entity.deleted || pendingTheirsDeletes.has(key)) continue;
      for (const target of referencedEntityKeys(key, oursCtx)) {
        if (!pendingTheirsDeletes.has(target)) continue;
        // Target is being auto-deleted by theirs, but surviving `ours` entity `key` still references it!
        pendingTheirsDeletes.delete(target);
        changed = true;
      }
    }
  }

  // Name EVERY surviving dependent of a rescued entity, not only the one that rescued it.
  const rescuedFromTheirsDelete = new Map<string, Set<string>>();
  for (const [key, entity] of oursCtx.state) {
    if (entity.deleted || pendingTheirsDeletes.has(key)) continue;
    for (const target of referencedEntityKeys(key, oursCtx)) {
      if (!requestedTheirsDeletes.has(target)) continue;
      const dependents = rescuedFromTheirsDelete.get(target);
      if (dependents) dependents.add(key);
      else rescuedFromTheirsDelete.set(target, new Set([key]));
    }
  }

  if (rescuedFromTheirsDelete.size > 0) {
    autoOps = autoOps.filter(
      (op) => !(op.op === 'tombstone-entity' && rescuedFromTheirsDelete.has(op.path)),
    );
    for (const [target, dependents] of rescuedFromTheirsDelete) {
      const subtree = [...dependents].sort();
      const existing = conflicts.find((c) => c.path === target && c.componentKey === undefined);
      if (existing) {
        existing.subtree = [...new Set([...(existing.subtree ?? []), ...subtree])].sort();
      } else {
        conflicts.push({
          kind: 'modify-vs-delete',
          path: target,
          ours: entitySnapshot(oursCtx.state.get(target)),
          base: entitySnapshot(baseCtx.state.get(target)),
          subtree,
        });
      }
    }
  }

  // 2. Entities deleted in `ours` (present in `base`, tombstoned in `ours`) that
  //    a `theirs`-added or `theirs`-retargeted entity transitively references (`A1`, `A2`).
  const deletedInOurs = new Set<string>();
  for (const [key, entity] of oursCtx.state) {
    if (entity.deleted && baseCtx.state.has(key)) deletedInOurs.add(key);
  }
  const blockedTargets = new Set<string>(deletedInOurs);
  const manualComponentKeys = new Set<string>();

  if (deletedInOurs.size > 0) {
    const theirsPathsInOps = new Set<string>();
    for (const op of autoOps) {
      if (op.op !== 'tombstone-entity') theirsPathsInOps.add(op.path);
    }
    const isAddedInTheirs = (key: string): boolean => !oursCtx.expressIdByKey.has(key) && theirsCtx.expressIdByKey.has(key);
    const theirsUseOfOursDeleted = new Map<string, Set<string>>();

    // Fixpoint (`A2`): any newly-added entity of `theirs` referencing `deletedInOurs` OR
    // another blocked addition is itself blocked (catches A2a assembly->storey, A2b opening->wall->storey).
    let addedChanged = true;
    while (addedChanged) {
      addedChanged = false;
      for (const key of theirsPathsInOps) {
        if (!isAddedInTheirs(key) || blockedAutoPaths.has(key)) continue;
        const theirsEntity = theirsCtx.state.get(key);
        if (!theirsEntity || theirsEntity.deleted) continue;
        for (const target of referencedEntityKeys(key, theirsCtx)) {
          if (!blockedTargets.has(target)) continue;
          blockedAutoPaths.add(key);
          blockedTargets.add(key);
          addedChanged = true;
          if (deletedInOurs.has(target)) {
            let deps = theirsUseOfOursDeleted.get(target);
            if (!deps) theirsUseOfOursDeleted.set(target, (deps = new Set()));
            deps.add(key);
          }
          break;
        }
      }
    }

    // Existing `ours` entities whose `theirs` ops point at a deleted/blocked target (`A1`, `A2a`):
    // escalate the deleted target (never block unrelated scalar/pset edits on the existing entity!).
    for (const op of autoOps) {
      if (op.op === 'tombstone-entity' || blockedAutoPaths.has(op.path)) continue;
      let target: string | undefined;
      if (op.op === 'set-inherit') target = op.target;
      else if (op.op === 'set-component' && op.componentKey === 'type-assignment') {
        target = typeof op.attributes.typeKey === 'string' ? op.attributes.typeKey : undefined;
      }
      if (!target || !blockedTargets.has(target)) continue;
      // Walk back to the root `deletedInOurs` target(s) that caused `target` to be blocked.
      const seen = new Set<string>();
      const walk = [target];
      while (walk.length > 0) {
        const cur = walk.pop()!;
        if (seen.has(cur)) continue;
        seen.add(cur);
        if (deletedInOurs.has(cur)) {
          let deps = theirsUseOfOursDeleted.get(cur);
          if (!deps) theirsUseOfOursDeleted.set(cur, (deps = new Set()));
          deps.add(op.path);
        } else {
          for (const parent of referencedEntityKeys(cur, theirsCtx)) {
            if (blockedTargets.has(parent)) walk.push(parent);
          }
        }
      }
    }

    // Also pull in any deleted ancestors of escalated `target`s so `--resolve theirs`
    // resurrects the full parent chain cleanly instead of stranding `target`.
    const queue = [...theirsUseOfOursDeleted.keys()];
    while (queue.length > 0) {
      const target = queue.pop()!;
      for (const ancestor of referencedEntityKeys(target, theirsCtx)) {
        if (!deletedInOurs.has(ancestor)) continue;
        let deps = theirsUseOfOursDeleted.get(ancestor);
        if (!deps) {
          deps = new Set<string>();
          theirsUseOfOursDeleted.set(ancestor, deps);
          queue.push(ancestor);
        }
        deps.add(target);
      }
    }

    for (const [target, dependents] of theirsUseOfOursDeleted) {
      const subtree = [...dependents].sort();
      const existing = conflicts.find((c) => c.path === target && c.componentKey === undefined);
      if (existing) {
        existing.subtree = [...new Set([...(existing.subtree ?? []), ...subtree])].sort();
      } else {
        conflicts.push({
          kind: 'delete-vs-modify',
          path: target,
          theirs: entitySnapshot(theirsCtx.state.get(target)),
          base: entitySnapshot(baseCtx.state.get(target)),
          subtree,
        });
      }
    }
  }

  // 3. Guard `B6` (duplicate/unnamed sets), `B8` (multi-material), and `B9` (lossy class retype).
  autoOps = filterUnsafeAutoOps(baseCtx, oursCtx, theirsCtx, autoOps, conflicts, manualComponentKeys);

  return {
    plan: {
      autoOps,
      conflicts,
      stats: {
        touched: plan.stats.touched,
        autoMerged: autoOps.length,
        conflicting: conflicts.length,
      },
    },
    blockedAutoPaths,
    blockedTargets,
    manualComponentKeys,
  };
}
