/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Visibility and removal-identity predicates shared between the overlay
 * property views (`MutablePropertyView`) and STEP set regeneration.
 */

import type { Property, PropertySet } from '@ifc-lite/data';
import { editableMember } from './base-property-sets.js';
import type { PropertyMutation } from './types.js';

export type RemovedIds = { readonly operation?: 'SET' | 'DELETE'; readonly removedId?: number; readonly removedIds?: readonly number[] };
export type DeleteIdentity = RemovedIds & {
  readonly operation: 'SET' | 'DELETE';
  readonly deleteAll?: boolean;
  readonly renamedFrom?: {
    readonly psetName: string;
    readonly sourceId?: number;
    readonly property?: { readonly name: string };
  };
};

/** Native member ids, plus id-less STEP source names consulted only by STEP regeneration (`liveSetMembers` and `refuseUnwritableMembers`), hidden across a set by rename removals or live source claims. */
export interface RenameHiddenIds {
  readonly removed?: ReadonlySet<number>;
  readonly claimed?: ReadonlySet<number>;
  readonly removedNames?: ReadonlySet<string>;
  readonly claimedNames?: ReadonlySet<string>;
}

/** Native member ids explicitly hidden by a rename removal (preserved across edits and deletes at the same key). */
export function removedMemberIds(mutation: RemovedIds | undefined): readonly number[] | undefined {
  if (!mutation) return undefined;
  if (mutation.removedIds?.length) return mutation.removedIds;
  return mutation.removedId !== undefined ? [mutation.removedId] : undefined;
}

/** Native member ids (and id-less source names for STEP regeneration callers) hidden by `renameRemoval` tombstones or live `renamedFrom` claims in `setName`. */
export function renameHiddenIds(
  rows: Iterable<readonly [string, DeleteIdentity & { readonly renameRemoval?: string }]>,
  setName: string,
  excludeClaimProp?: string,
): RenameHiddenIds | undefined {
  let removed: Set<number> | undefined;
  let claimed: Set<number> | undefined;
  let removedNames: Set<string> | undefined;
  let claimedNames: Set<string> | undefined;
  for (const [propName, mut] of rows) {
    if (mut.renameRemoval) {
      const ids = removedMemberIds(mut);
      if (ids) {
        for (const id of ids) (removed ??= new Set()).add(id);
      } else if (!mut.deleteAll) {
        (removedNames ??= new Set()).add(propName);
      }
    }
    if (propName !== excludeClaimProp && mut.operation === 'SET' && mut.renamedFrom?.psetName === setName) {
      if (mut.renamedFrom.sourceId !== undefined) {
        (claimed ??= new Set()).add(mut.renamedFrom.sourceId);
      } else if (mut.renamedFrom.property !== undefined) {
        (claimedNames ??= new Set()).add(mut.renamedFrom.property.name);
      }
    }
  }
  return removed || claimed || removedNames || claimedNames
    ? { removed, claimed, removedNames, claimedNames }
    : undefined;
}

/**
 * True when `mutation` or set-level rename state hides `expressId` across every
 * same-named instance, or (for STEP regeneration callers that pass
 * `sourceName`) hides an id-less member natively renamed away from its file
 * name: `setHiddenIds.removed` / `removedNames` hide explicitly removed
 * entries, `setHiddenIds.claimed` / `claimedNames` hide live-claimed
 * `renamedFrom` entries under any other native name so one source record backs
 * at most one live member, and `deleteAll` hides every base member at that key
 * except a same-set SET row restoring `expressId`. Mutations-side view callers
 * omit `sourceName` because base `Property` rows have no separate pre-native
 * file name and id-less key removals follow claiming-instance semantics instead.
 */
export function memberHiddenByRemoval(
  mutation: DeleteIdentity | undefined,
  expressId: number | undefined,
  setName: string,
  setHiddenIds?: RenameHiddenIds,
  sourceName?: string,
): boolean {
  if (expressId !== undefined && setHiddenIds?.removed?.has(expressId)) return true;
  const claimedHere = mutation?.operation === 'SET'
    && expressId !== undefined
    && mutation.renamedFrom?.sourceId === expressId
    && mutation.renamedFrom.psetName === setName;
  if (expressId !== undefined && setHiddenIds?.claimed?.has(expressId) && !claimedHere) return true;
  if (sourceName !== undefined) {
    if (setHiddenIds?.removedNames?.has(sourceName)) return true;
    const claimedByNameHere = mutation?.operation === 'SET'
      && mutation.renamedFrom?.sourceId === undefined
      && mutation.renamedFrom?.psetName === setName
      && mutation.renamedFrom.property?.name === sourceName;
    if (setHiddenIds?.claimedNames?.has(sourceName) && !claimedByNameHere) return true;
  }
  if (mutation?.deleteAll) return !claimedHere;
  const removed = removedMemberIds(mutation);
  return removed !== undefined && expressId !== undefined && removed.includes(expressId);
}

/** True when a DELETE row names specific other member id(s) and therefore leaves `expressId` alive. */
export function deletePassesThroughMember(mutation: DeleteIdentity | undefined, expressId: number | undefined): boolean {
  if (mutation?.operation !== 'DELETE' || mutation.deleteAll || expressId === undefined) return false;
  const ids = removedMemberIds(mutation);
  return ids !== undefined && !ids.includes(expressId);
}

/** Native express id of a base property member, if it has one. */
export function memberId(p: Property): number | undefined {
  return (p as Property & { expressId?: number }).expressId;
}

/** True when a DELETE row leaves a member alive on its claiming instance (another concrete id, or an id-less member while a sibling holds a hidden id). */
export function deleteSurvivesOnInstance(mutation: DeleteIdentity, expressId: number | undefined, hiddenOnSibling: boolean): boolean {
  return deletePassesThroughMember(mutation, expressId)
    || (!mutation.deleteAll && expressId === undefined && hiddenOnSibling && removedMemberIds(mutation) !== undefined);
}

/** First non-predefined set instance carrying a `propName` member hidden by `mutation`. */
function hiddenOwnerInSets(
  sets: readonly PropertySet[], propName: string, mutation: DeleteIdentity | undefined, setHiddenIds?: RenameHiddenIds,
): PropertySet | undefined {
  return sets.find(set => !set.predefined && set.properties.some(
    p => p.name === propName && memberHiddenByRemoval(mutation, memberId(p), set.name, setHiddenIds),
  ));
}

/**
 * True when `propName`'s surviving base member is id-less while a sibling
 * set instance holds a concrete removed id at this key, so another rename
 * removal cannot record a distinct `removedId` and would leave the member visible.
 */
export function hasUnidentifiableHiddenSibling(
  sets: readonly PropertySet[], propName: string, mutation: DeleteIdentity | undefined, setHiddenIds?: RenameHiddenIds,
): boolean {
  if (mutation?.deleteAll || !removedMemberIds(mutation)) return false;
  const hiddenOwner = hiddenOwnerInSets(sets, propName, mutation, setHiddenIds);
  if (!hiddenOwner) return false;
  for (const set of sets) {
    if (set.predefined) continue;
    const match = set.properties.find(p => p.name === propName && !memberHiddenByRemoval(mutation, memberId(p), set.name, setHiddenIds));
    if (match) return memberId(match) === undefined && set !== hiddenOwner;
  }
  return false;
}

/** Encode removed native member id(s) as `removedId` (single) or `removedIds` (multiple). */
export function removedIdentity(
  ids: readonly number[] | undefined,
): Pick<PropertyMutation, 'removedId' | 'removedIds'> | undefined {
  if (!ids?.length) return undefined;
  return ids.length === 1 ? { removedId: ids[0] } : { removedIds: [...ids] };
}

/** Carry prior rename-removal metadata onto a SET row so removed native ids and `deleteAll` stay hidden. */
export function preservedRenameRemoval(
  prior: Pick<PropertyMutation, 'operation' | 'renameRemoval' | 'removedId' | 'removedIds' | 'deleteAll'> | undefined,
  /** The row's new origin; when it renames back into `target.psetName`, its source id is no longer removed. */
  renamedFrom?: PropertyMutation['renamedFrom'],
  /** The row's own pset and property name; a rename back onto itself clears the removal. */
  target?: { readonly psetName: string; readonly propName: string; readonly renameDestination?: boolean },
): Pick<PropertyMutation, 'renameRemoval' | 'removedId' | 'removedIds' | 'deleteAll'> | undefined {
  const sameSet = renamedFrom !== undefined && renamedFrom.psetName === target?.psetName;
  const restoredId = sameSet ? renamedFrom.sourceId : undefined;
  const existing = removedMemberIds(prior);
  const remaining = restoredId !== undefined && existing
    ? existing.filter(id => id !== restoredId)
    : existing;
  const identity = removedIdentity(remaining);
  const plainDelete = prior?.operation === 'DELETE' && !prior.renameRemoval && !existing;
  if (prior?.deleteAll || (target?.renameDestination && plainDelete)) {
    return { ...(prior?.renameRemoval && { renameRemoval: prior.renameRemoval }), ...identity, deleteAll: true };
  }
  if (existing && !remaining?.length) return undefined;
  if (!identity && sameSet && renamedFrom.property.name === target?.propName) return undefined;
  if (!prior?.renameRemoval && !identity) return undefined;
  return { ...(prior?.renameRemoval && { renameRemoval: prior.renameRemoval }), ...identity };
}

/** First non-predefined base member claimed for `propName` that survives `mutation`, or undefined if hidden or absent. Excludes members hidden by `memberHiddenByRemoval` (without `sourceName`, since base `Property` rows carry no separate pre-native file name) and, for DELETE rows, additionally applies the claiming-instance rule via `deleteSurvivesOnInstance` to match `mutatedMembersForInstance`. */
export function survivingBaseMember(
  sets: readonly PropertySet[],
  propName: string,
  mutation: DeleteIdentity | undefined,
  setHiddenIds?: RenameHiddenIds,
): (Property & { expressId?: number }) | undefined {
  const isDelete = mutation?.operation === 'DELETE';
  const removed = removedMemberIds(mutation);
  if (isDelete && (!removed || mutation.deleteAll)) return undefined;
  if (mutation?.deleteAll && mutation.renamedFrom?.sourceId === undefined) return undefined;
  if (!removed && !mutation?.deleteAll && !setHiddenIds?.removed?.size && !setHiddenIds?.claimed?.size) {
    return editableMember(sets, propName);
  }
  const hiddenOwner = isDelete ? hiddenOwnerInSets(sets, propName, mutation, setHiddenIds) : undefined;
  for (const set of sets) {
    if (set.predefined) continue;
    const hiddenOnSibling = hiddenOwner !== undefined && hiddenOwner !== set;
    const match = set.properties.find(p => {
      if (p.name !== propName) return false;
      const id = memberId(p);
      if (memberHiddenByRemoval(mutation, id, set.name, setHiddenIds)) return false;
      return !isDelete || deleteSurvivesOnInstance(mutation, id, hiddenOnSibling);
    });
    if (match) return match as Property & { expressId?: number };
  }
  return undefined;
}

/** Record removed native member id(s) on a rename DELETE, preserving prior distinct ids at the same key. */
function nextRemovedIdentity(
  prior: RemovedIds | undefined,
  expressId: number | undefined,
): Pick<PropertyMutation, 'removedId' | 'removedIds'> | undefined {
  const existing = removedMemberIds(prior);
  if (expressId === undefined) return removedIdentity(existing);
  if (!existing) return { removedId: expressId };
  const ids = existing.includes(expressId) ? existing : [...existing, expressId];
  return removedIdentity(ids);
}

/** Build the overlay DELETE row for a property removal, or undefined when the key should be cleared. */
export function nextDeleteMutation(
  prior: Pick<PropertyMutation, 'operation' | 'renameRemoval' | 'removedId' | 'removedIds' | 'deleteAll'> | undefined,
  baseMember: { expressId?: number } | undefined,
  hasBaseSet: boolean,
  renameRemoval: PropertyMutation['renameRemoval'] | undefined,
): PropertyMutation | undefined {
  const effectiveRemoval = renameRemoval === 'vacated' || prior?.renameRemoval === 'vacated'
    ? 'vacated'
    : (renameRemoval ?? prior?.renameRemoval);
  const priorRemoved = removedMemberIds(prior);
  if (!baseMember && !(effectiveRemoval === 'vacated' && hasBaseSet) && !priorRemoved && !prior?.deleteAll) return undefined;
  const identity = renameRemoval
    ? nextRemovedIdentity(prior, baseMember?.expressId)
    : removedIdentity(priorRemoved);
  const deleteAll = prior?.deleteAll || (!renameRemoval && baseMember && priorRemoved) ? { deleteAll: true as const } : undefined;
  return {
    operation: 'DELETE',
    ...(effectiveRemoval && { renameRemoval: effectiveRemoval }),
    ...identity,
    ...deleteAll,
  };
}

/** Build the overlay DELETE row for a property removal, recording a claimed source id natively renamed away so it stays hidden. */
export function resolveDeleteMutation(
  baseSets: readonly PropertySet[],
  psetName: string,
  propName: string,
  prior: PropertyMutation | undefined,
  setHiddenIds: RenameHiddenIds | undefined,
  claimedElsewhere: ReadonlySet<number> | undefined,
  renameRemoval: PropertyMutation['renameRemoval'] | undefined,
): PropertyMutation | undefined {
  const baseMember = survivingBaseMember(baseSets, propName, prior, setHiddenIds);
  const claimedId = prior?.operation === 'SET' && prior.renamedFrom?.psetName === psetName
    ? prior.renamedFrom.sourceId
    : undefined;
  const claimedMember = claimedId !== undefined && !setHiddenIds?.removed?.has(claimedId)
    ? baseSets.flatMap(set => set.properties).find(p => memberId(p) === claimedId) as (Property & { expressId?: number }) | undefined
    : undefined;
  if (claimedMember && claimedMember !== baseMember) {
    if (claimedElsewhere?.has(claimedId!)) {
      return nextDeleteMutation(prior, undefined, !baseMember && baseSets.length > 0, baseMember ? 'member' : renameRemoval);
    }
    const effectivePrior = prior && !renameRemoval && baseMember
      ? { ...prior, deleteAll: true as const }
      : prior;
    return nextDeleteMutation(effectivePrior, claimedMember, baseSets.length > 0, renameRemoval ?? 'member');
  }
  if (renameRemoval && prior?.operation === 'SET' && (prior.renamedFrom || prior.renameDestination)) {
    const ownTarget = prior.renamedFrom?.psetName === psetName
      && (prior.renamedFrom.sourceId !== undefined
        ? claimedMember !== undefined && claimedMember === baseMember
        : prior.renamedFrom.property.name === propName && baseMember !== undefined && memberId(baseMember) === undefined);
    const keepIdlessPrior = Boolean(prior.renameRemoval && !removedMemberIds(prior) && baseMember && memberId(baseMember) === undefined);
    const targetMember = ownTarget || keepIdlessPrior ? baseMember : undefined;
    const effectiveRemoval = !ownTarget && baseMember ? 'member' : renameRemoval;
    return nextDeleteMutation(prior, targetMember, !baseMember && baseSets.length > 0, effectiveRemoval);
  }
  return nextDeleteMutation(prior, baseMember, baseSets.length > 0, renameRemoval);
}
