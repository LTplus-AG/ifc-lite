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
import type { MergeModelContext } from './step-merge-state.js';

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

/** Collect every canonical key that `entity` in `ctx` structurally depends on (container, host of an opening or projection, opening, type, placement parent). */
function referencedEntityKeys(key: string, ctx: MergeModelContext): string[] {
  const refs = new Set<string>();
  const entity = ctx.state.get(key);
  if (entity && !entity.deleted) {
    for (const target of entity.inherits.values()) {
      if (target && target !== key) refs.add(target);
    }
    const typeComp = entity.components.get('type-assignment');
    if (typeComp && typeof typeComp.typeKey === 'string' && typeComp.typeKey !== key) {
      refs.add(typeComp.typeKey);
    }
  }
  const meta = ctx.metaByKey.get(key);
  if (meta) {
    if (meta.containerRel && meta.containerRel.parentKey !== key) refs.add(meta.containerRel.parentKey);
    if (meta.hostRel && meta.hostRel.hostKey !== key) refs.add(meta.hostRel.hostKey);
    if (meta.fillsRel && meta.fillsRel.openingKey !== key) refs.add(meta.fillsRel.openingKey);
    if (meta.typeRel && meta.typeRel.typeKey !== key) refs.add(meta.typeRel.typeKey);
    if (meta.placementParentKey && meta.placementParentKey !== key) refs.add(meta.placementParentKey);
  }
  return [...refs];
}

function entitySnapshot(entity: EntityState | undefined) {
  if (!entity || entity.deleted) return undefined;
  return snapshotOf(Object.fromEntries(componentEntries(entity).entries()));
}

/**
 * What `--resolve theirs` deletes for a `modify-vs-delete` conflict: the entity
 * itself plus those of its parts and dependents that theirs deleted as well.
 * An element only ours has, or that theirs kept, is not deleted along with it.
 * The exception is an opening or projection left without a host: IFC requires
 * exactly one, so it goes with its host unless theirs has it on a surviving one.
 */
export function entitiesDeletedWith(
  conflict: MergeConflict,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
): Set<string> {
  const deleted = new Set<string>([conflict.path]);
  const goneInTheirs = (key: string): boolean => theirsCtx.state.get(key)?.deleted === true;
  const queue = [conflict.path, ...(conflict.subtree ?? []).filter(goneInTheirs)];
  while (queue.length > 0) {
    const key = queue.pop()!;
    deleted.add(key);
    for (const child of theirsCtx.state.get(key)?.children.values() ?? []) {
      if (!deleted.has(child) && goneInTheirs(child)) queue.push(child);
    }
  }
  // Repeated because a deleted opening or projection may itself be a host.
  for (let before = -1; before !== deleted.size;) {
    before = deleted.size;
    for (const [key, meta] of oursCtx.metaByKey) {
      if (deleted.has(key) || !meta.hostRel || !deleted.has(meta.hostRel.hostKey)) continue;
      if (!hasSurvivingHostInTheirs(key, oursCtx, theirsCtx)) deleted.add(key);
    }
  }
  return deleted;
}

function hasSurvivingHostInTheirs(key: string, oursCtx: MergeModelContext, theirsCtx: MergeModelContext): boolean {
  const hostKey = theirsCtx.metaByKey.get(key)?.hostRel?.hostKey;
  return hostKey !== undefined && oursCtx.state.get(hostKey)?.deleted !== true;
}

/** Openings and projections of ours whose host is in `deleted` and that theirs has on another host. */
export function featuresRehostedByTheirs(
  deleted: ReadonlySet<string>,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
): string[] {
  return [...oursCtx.metaByKey]
    .filter(([key, meta]) => meta.hostRel && deleted.has(meta.hostRel.hostKey) && !deleted.has(key) &&
      hasSurvivingHostInTheirs(key, oursCtx, theirsCtx))
    .map(([key]) => key);
}

/** Names what `--resolve theirs` deletes of ours along with `conflict.path`, and what it keeps. */
export function theirsDeletionWarning(
  conflict: MergeConflict,
  oursCtx: MergeModelContext,
  theirsCtx: MergeModelContext,
): string | undefined {
  const deleted = entitiesDeletedWith(conflict, oursCtx, theirsCtx);
  const goneInTheirs = (key: string): boolean => theirsCtx.state.get(key)?.deleted === true;
  const lost = [...deleted].filter((key) => key !== conflict.path && !goneInTheirs(key)).sort();
  const kept = new Set((conflict.subtree ?? []).filter((key) => !deleted.has(key)));
  if (lost.length > 0) {
    // A door in a lost opening stays, without its `IfcRelFillsElement`.
    for (const [key, entity] of oursCtx.state) {
      if (entity.deleted || deleted.has(key) || goneInTheirs(key)) continue;
      if (referencedEntityKeys(key, oursCtx).some((target) => lost.includes(target))) kept.add(key);
    }
  }
  if (lost.length === 0 && kept.size === 0) return undefined;
  const lostText = lost.length > 0 ? ` together with ${lost.join(', ')}, which cannot exist without a host` : '';
  const keptText = kept.size > 0 ? `; kept ${[...kept].sort().join(', ')}, which ours still linked to it` : '';
  return `deleted ${conflict.path} as in theirs${lostText}${keptText}.`;
}

export interface EscalatedMergePlan {
  readonly plan: MergePlan;
  /**
   * Paths whose `autoOps` must be held back on unresolved conflict (when `resolve`
   * is unset) because they depend on an entity deleted in `ours` (e.g. a newly
   * added wall whose target storey was deleted in `ours`). Applying `--resolve theirs`
   * resurrects the deleted target first and then applies these ops cleanly.
   */
  readonly blockedAutoPaths: ReadonlySet<string>;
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
  //    a `theirs`-added or `theirs`-retargeted entity references.
  const deletedInOurs = new Set<string>();
  for (const [key, entity] of oursCtx.state) {
    if (entity.deleted && baseCtx.state.has(key)) deletedInOurs.add(key);
  }

  if (deletedInOurs.size > 0) {
    const theirsPathsInOps = new Set<string>();
    for (const op of autoOps) {
      if (op.op !== 'tombstone-entity') theirsPathsInOps.add(op.path);
    }
    const theirsUseOfOursDeleted = new Map<string, Set<string>>();

    for (const key of theirsPathsInOps) {
      const theirsEntity = theirsCtx.state.get(key);
      if (!theirsEntity || theirsEntity.deleted) continue;
      for (const target of referencedEntityKeys(key, theirsCtx)) {
        if (!deletedInOurs.has(target)) continue;
        // `ours` deleted `target`, while `theirs` added or updated `key` to depend on `target`.
        blockedAutoPaths.add(key);
        let dependents = theirsUseOfOursDeleted.get(target);
        if (!dependents) {
          dependents = new Set<string>();
          theirsUseOfOursDeleted.set(target, dependents);
        }
        dependents.add(key);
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
  };
}
