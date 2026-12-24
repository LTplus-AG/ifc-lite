/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reconciles pending property and quantity edits against merged set `Name` /
 * `@2` overrides during `prepareMutationViewMerge` (#15089).
 */

import type { OverlaySnapshot } from './cooperative-overlay-access.js';
import {
  applyRenameMoves, liveSetsOf, planEntitySetRename, recordExpressId, SetRenameConflictError,
  type PlannedMove, type RenamedEditContext,
} from './renamed-set-edits.js';
import { cloneMaterializedOverlay } from './sparse-overlay.js';

export interface RebasedSnapshot {
  readonly snapshot: OverlaySnapshot;
  /** Old member key (`entity:before:member`) -> new set name `after`, for shadow checks. */
  readonly movedKeys: ReadonlyMap<string, string>;
}

/** Collect every record id whose `Name` or positional `@2` slot is touched in any snapshot. */
export function collectRenamedRecordIds(snapshots: readonly OverlaySnapshot[]): Set<number> {
  const ids = new Set<number>();
  for (const snap of snapshots) {
    for (const [key, mut] of snap.attributeMutations) {
      if (mut.attribute === 'Name') ids.add(Number(key.slice(0, key.indexOf(':'))));
    }
    for (const [id, pos] of snap.positionalAttrMutations) {
      if (pos.has(2)) ids.add(id);
    }
  }
  return ids;
}

/**
 * Rebase `snapshot`'s pending property/quantity edits from the set names live
 * in `snapshot` onto the set names live under `(mergedAttributes, mergedPositionals)`.
 * Throws `SetRenameConflictError` without mutating `snapshot` if any moved edit conflicts.
 */
export function rebaseSnapshotSetRenames(
  snapshot: OverlaySnapshot,
  mergedAttributes: OverlaySnapshot['attributeMutations'],
  mergedPositionals: OverlaySnapshot['positionalAttrMutations'],
  renamedIds: ReadonlySet<number>,
  contextFor: (snap: OverlaySnapshot) => { ctx: RenamedEditContext; capture(): OverlaySnapshot },
): RebasedSnapshot {
  const movedKeys = new Map<string, string>();
  if (renamedIds.size === 0 || (snapshot.propertyKeysByEntity.size === 0 && snapshot.quantityKeysByEntity.size === 0)) {
    return { snapshot, movedKeys };
  }

  const rebased = cloneMaterializedOverlay(snapshot);
  const afterSnap = cloneMaterializedOverlay(snapshot);
  afterSnap.attributeMutations = new Map(mergedAttributes);
  const mergedAttrKeys = new Map<number, Set<string>>();
  for (const key of mergedAttributes.keys()) {
    const id = Number(key.slice(0, key.indexOf(':')));
    let bucket = mergedAttrKeys.get(id);
    if (!bucket) mergedAttrKeys.set(id, bucket = new Set());
    bucket.add(key);
  }
  afterSnap.attributeKeysByEntity = mergedAttrKeys;
  afterSnap.positionalAttrMutations = new Map(
    [...mergedPositionals].map(([id, map]) => [id, new Map(map)]),
  );

  const before = contextFor(rebased);
  const beforeCtx = before.ctx;
  const afterCtx = contextFor(afterSnap).ctx;

  const plans: PlannedMove[] = [];
  for (const kind of ['property', 'quantity'] as const) {
    const entityIds = kind === 'property' ? rebased.propertyKeysByEntity.keys() : rebased.quantityKeysByEntity.keys();
    for (const entityId of entityIds) {
      const beforeSets = liveSetsOf(beforeCtx, kind, entityId);
      const afterSets = liveSetsOf(afterCtx, kind, entityId);
      const afterById = new Map<number, string>();
      for (const set of afterSets) {
        const id = recordExpressId(set);
        if (id !== undefined) afterById.set(id, set.name);
      }
      for (const set of beforeSets) {
        const id = recordExpressId(set);
        if (id === undefined || !renamedIds.has(id)) continue;
        const afterName = afterById.get(id);
        if (afterName === undefined || afterName === set.name) continue;
        const { move, conflicts } = planEntitySetRename(beforeCtx, kind, entityId, id, beforeSets, afterSets, set.name, afterName);
        if (conflicts.length > 0) throw new SetRenameConflictError(conflicts[0]);
        if (move) plans.push(move);
      }
    }
  }

  if (plans.length === 0) return { snapshot, movedKeys };
  applyRenameMoves(beforeCtx, plans);
  for (const plan of plans) {
    for (const entry of plan.entries) movedKeys.set(entry.oldKey, plan.after);
  }
  return { snapshot: before.capture(), movedKeys };
}
