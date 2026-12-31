/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { recordId } from './detached-sets.js';
import type { SetOverlaySnapshot } from './types.js';

/** Native source set expressIds bound to a name-wide whole-set deletion (`entityId -> setName -> Set<expressId>`). */
export type DeletedSetRecords = Map<number, Map<string, Set<number>>>;

/** Whether a whole-set deletion masks `setName` (or the specific native `setId`, regardless of later Name edits). */
export function isSetRecordDeleted(
  deletedSets: ReadonlySet<string>,
  deletedRecords: DeletedSetRecords | undefined,
  entityId: number,
  setName: string,
  setId?: number,
): boolean {
  if (setId !== undefined) {
    const byName = deletedRecords?.get(entityId);
    if (byName) {
      for (const ids of byName.values()) {
        if (ids.has(setId)) return true;
      }
      if (byName.has(setName)) return false;
    }
    return deletedSets.has(`${entityId}:${setName}`);
  }
  return deletedSets.has(`${entityId}:${setName}`);
}

/** Whether a base property or quantity set instance is masked by a whole-set deletion. */
export function isBaseSetMasked(
  deletedSets: ReadonlySet<string>,
  deletedRecords: DeletedSetRecords | undefined,
  entityId: number,
  set: { name: string },
): boolean {
  return isSetRecordDeleted(deletedSets, deletedRecords, entityId, set.name, recordId(set));
}

/** Bind a name-wide deletion to the exact native set record IDs present at deletion time.
 * Returns `true` when every deleted base set had a native `expressId`; otherwise leaves the deletion name-bound. */
export function recordDeletedSetIds(
  deletedRecords: DeletedSetRecords | undefined,
  entityId: number,
  setName: string,
  baseSets: ReadonlyArray<{ name: string }>,
): boolean {
  if (!deletedRecords || baseSets.length === 0) return false;
  const validIds: number[] = [];
  for (const set of baseSets) {
    const id = recordId(set);
    if (id === undefined) {
      const byName = deletedRecords.get(entityId);
      if (byName) {
        byName.delete(setName);
        if (byName.size === 0) deletedRecords.delete(entityId);
      }
      return false;
    }
    validIds.push(id);
  }
  let byName = deletedRecords.get(entityId);
  if (!byName) deletedRecords.set(entityId, byName = new Map());
  let set = byName.get(setName);
  if (!set) byName.set(setName, set = new Set());
  for (const id of validIds) set.add(id);
  return true;
}

/** Record explicit native set IDs for a replayed deletion when no base extractor is attached yet. */
export function addDeletedSetRecordIds(
  deletedRecords: DeletedSetRecords,
  entityId: number,
  setName: string,
  ids: readonly number[] | undefined,
): void {
  if (!ids || ids.length === 0) return;
  let byName = deletedRecords.get(entityId);
  if (!byName) deletedRecords.set(entityId, byName = new Map());
  let set = byName.get(setName);
  if (!set) byName.set(setName, set = new Set());
  for (const id of ids) set.add(id);
}

/** Snapshot field for `SetOverlaySnapshot.deletedRecordIds`. */
export function deletedRecordIdsForSnapshot(
  deletedRecords: DeletedSetRecords,
  entityId: number,
  setName: string,
): { deletedRecordIds?: number[] } {
  const ids = deletedRecords.get(entityId)?.get(setName);
  return ids && ids.size > 0 ? { deletedRecordIds: [...ids] } : {};
}

/** Restore `deletedRecordIds` from a `SetOverlaySnapshot` on undo or redo. */
export function restoreDeletedRecordIds(
  deletedRecords: DeletedSetRecords,
  snapshot: Pick<SetOverlaySnapshot, 'entityId' | 'setName' | 'deletedRecordIds'>,
): void {
  const { entityId, setName, deletedRecordIds } = snapshot;
  if (deletedRecordIds && deletedRecordIds.length > 0) {
    let byName = deletedRecords.get(entityId);
    if (!byName) deletedRecords.set(entityId, byName = new Map());
    byName.set(setName, new Set(deletedRecordIds));
    return;
  }
  const byName = deletedRecords.get(entityId);
  if (byName) {
    byName.delete(setName);
    if (byName.size === 0) deletedRecords.delete(entityId);
  }
}

/** Remove and return an entity's bound deleted-set records for forgotten-entity stashing. */
export function stashDeletedSetRecords(
  deletedRecords: DeletedSetRecords,
  entityId: number,
): Map<string, Set<number>> | undefined {
  const rows = deletedRecords.get(entityId);
  if (!rows) return undefined;
  deletedRecords.delete(entityId);
  return new Map([...rows].map(([name, ids]) => [name, new Set(ids)]));
}

/** Restore stashed deleted-set records onto an entity. */
export function restoreStashedDeletedSetRecords(
  deletedRecords: DeletedSetRecords,
  entityId: number,
  stash: Map<string, Set<number>> | undefined,
): void {
  if (stash && stash.size > 0) deletedRecords.set(entityId, stash);
}

/** Merge two `DeletedSetRecords` maps, unioning record IDs per `(entityId, setName)`. */
export function mergeDeletedSetRecords(
  other: DeletedSetRecords,
  preferred: DeletedSetRecords,
): DeletedSetRecords {
  const merged: DeletedSetRecords = new Map();
  for (const source of [other, preferred]) {
    for (const [entityId, byName] of source) {
      let target = merged.get(entityId);
      if (!target) merged.set(entityId, target = new Map());
      for (const [name, ids] of byName) {
        let set = target.get(name);
        if (!set) target.set(name, set = new Set());
        for (const id of ids) set.add(id);
      }
    }
  }
  return merged;
}

/** Serialize `DeletedSetRecords` to snapshot tuples `[entityId, setName, expressIds]`. */
export function serializeDeletedSetRecords(deletedRecords: DeletedSetRecords): Array<[number, string, number[]]> {
  const rows: Array<[number, string, number[]]> = [];
  for (const [entityId, byName] of deletedRecords) {
    for (const [name, ids] of byName) {
      if (ids.size > 0) rows.push([entityId, name, [...ids]]);
    }
  }
  return rows;
}
