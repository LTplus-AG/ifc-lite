/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation, PropertyPath } from './types.js';

/** A rename's history is a source removal and a destination write per owner,
 * all tagged with one `renamedPath.operation`. Replaying them separately would
 * write a fresh member and lose the source record's Unit, subtype and
 * references, so the operation repeats as one rename across its owners. */
interface RenameReplay {
  path: NonNullable<Mutation['renamedPath']>;
  owners: number[];
  vacated: number[];
  waiting: Mutation[];
  remaining: number;
}

/** Format a rename mutation's source/target path (or fallback set/property label) for incomplete-history errors. */
export function formatRenameMutationPath(
  mutation: Pick<Mutation, 'renamedPath' | 'psetName' | 'propName'>,
): string {
  const renamed = mutation.renamedPath;
  if (renamed?.from && renamed?.to) {
    const format = (p: PropertyPath) => (p.propName === undefined ? p.psetName : `${p.psetName}.${p.propName}`);
    return `${format(renamed.from)} -> ${format(renamed.to)}`;
  }
  return mutation.propName ? `${mutation.psetName ?? '?'}.${mutation.propName}` : (mutation.psetName ?? '?');
}

/** A complete rename has two adjacent records per owner. Histories may
 * group by owner, so buffer only edits following a pending owner pair.
 * Unrelated records stay in input order. */
export function replayOrder(mutations: Mutation[]): Array<Mutation | RenameReplay> {
  const groups = new Map<string, RenameReplay>();
  const first = new Set<Mutation>();
  const last = new Map<number, Mutation>();
  for (const row of mutations) {
    const prior = last.get(row.entityId);
    last.set(row.entityId, row);
    const path = row.renamedPath;
    if (!path) {
      if (row.renameRemoval || (row.propertyRename && row.type !== 'UPDATE_PROPERTY')) {
        throw new Error(`Incomplete rename history for ${formatRenameMutationPath(row)}: missing renamedPath`);
      }
      continue;
    }
    if (!path.operation?.trim()) {
      throw new Error(`Incomplete rename history for ${formatRenameMutationPath(row)}: missing operation id`);
    }
    const key = path.operation;
    let group = groups.get(key);
    if (!group) groups.set(key, group = { path, owners: [], vacated: [], waiting: [], remaining: 0 });
    group.remaining++;
    if (prior?.renamedPath?.operation !== key || prior.type.startsWith('DELETE') === row.type.startsWith('DELETE')) continue;
    first.add(prior);
    group.owners.push(row.entityId);
    const del = row.type.startsWith('DELETE') ? row : prior;
    if (del.renameRemoval === 'vacated') group.vacated.push(row.entityId);
  }
  for (const [key, group] of groups) {
    const { owners } = group;
    const duplicate = new Set(owners).size !== owners.length;
    if (owners.length * 2 !== group.remaining || duplicate) {
      const reason = duplicate
        ? `duplicate owner in operation "${key}"`
        : `expected a paired write and removal per owner in operation "${key}"`;
      throw new Error(`Incomplete rename history for ${formatRenameMutationPath({ renamedPath: group.path })}: ${reason}`);
    }
    group.remaining = owners.length;
  }
  if (!groups.size) return mutations;

  const blocked = new Map<number, RenameReplay>();
  const ordered: Array<Mutation | RenameReplay> = [];
  const pending = mutations.slice().reverse();
  while (pending.length) {
    const row = pending.pop()!;
    const group = row.renamedPath && groups.get(row.renamedPath.operation);
    if (group && first.has(row)) continue;
    const prior = blocked.get(row.entityId);
    if (prior) {
      prior.waiting.push(row);
    } else if (!group) {
      ordered.push(row);
    } else {
      blocked.set(row.entityId, group);
      if (--group.remaining) continue;
      ordered.push(group);
      for (const id of group.owners) blocked.delete(id);
      while (group.waiting.length) pending.push(group.waiting.pop()!);
    }
  }
  if (blocked.size) throw new Error('Inconsistent rename order across owners');
  return ordered;
}

/** A failed group leaves no destination for later edits. Protect the same
 * path on every owner, including the output of a dependent rename. */
export class SkippedRenames {
  private readonly paths = new Map<number, Map<string, Set<string | undefined>>>();

  add(owners: number[], to: PropertyPath): void {
    for (const id of owners) {
      let sets = this.paths.get(id);
      if (!sets) this.paths.set(id, sets = new Map());
      let members = sets.get(to.psetName);
      if (!members) sets.set(to.psetName, members = new Set());
      members.add(to.propName);
    }
  }

  /** A deletion ends a skipped destination's lifetime. Suppress the deletion
   * itself for a skipped set or member. */
  shouldSkip({ entityId, psetName, propName, type }: Mutation): boolean {
    if (!psetName || !type.includes('PROPERTY')) return false;
    const sets = this.paths.get(entityId);
    const members = sets?.get(psetName);
    if (!members) return false;
    const skip = members.has(undefined) || (propName !== undefined && members.has(propName));
    if (type === 'DELETE_PROPERTY_SET') sets?.delete(psetName);
    else if (type === 'DELETE_PROPERTY' && propName !== undefined && members.delete(propName) && !members.size) {
      sets?.delete(psetName);
    }
    return skip;
  }

  /** Moving a skipped path away ends its lifetime at `from` while `to` carries the skip. */
  release(owners: number[], { psetName, propName }: PropertyPath): void {
    for (const id of owners) {
      const sets = this.paths.get(id);
      const members = sets?.get(psetName);
      if (!members) continue;
      if (propName === undefined) sets!.delete(psetName);
      else if (members.delete(propName) && !members.size) sets!.delete(psetName);
      if (!sets!.size) this.paths.delete(id);
    }
  }

  overlaps(id: number, { psetName, propName }: PropertyPath): boolean {
    const members = this.paths.get(id)?.get(psetName);
    if (!members) return false;
    return propName === undefined || members.has(undefined) || members.has(propName);
  }
}
