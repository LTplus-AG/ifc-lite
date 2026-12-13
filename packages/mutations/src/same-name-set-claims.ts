/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `getForEntity`/`getQuantitiesForEntity`'s shared helper for entities that
 * carry two (or more) base property/quantity sets sharing a name (a type
 * pset and an occurrence pset, say). A mutation key
 * (`${entityId}:${setName}:${memberName}`) has no identity past the set
 * NAME, so it can't tell apart which instance a SET/DELETE on an existing
 * member, or a brand-new member, was meant for. Both must still land on
 * exactly ONE instance: the FIRST one (in base-set order) whose own base
 * members already carry that name -- matching the "first match across the
 * sequence wins" read semantics `findPropertyInSets`/
 * `PropertyTable.getProperty` already use for same-named reads (#3468). A
 * member that exists on NO instance yet (a genuinely new property/quantity)
 * is claimed by the first instance of that set name, same as a brand-new
 * set would be.
 *
 * One implementation, parameterised over the set/member shapes, backs both
 * the property and quantity paths -- they are one mechanism (a name-only
 * mutation key over possibly-repeated set names) and must agree; a
 * property-only or quantity-only copy would drift the same way the pset and
 * qset paths themselves drifted before this file existed.
 */

import type { Property, PropertySet } from '@ifc-lite/data';
import { editableMember } from './base-property-sets.js';
import type { PropertyMutation } from './types.js';

export interface SetClaims<S> {
  /** Exact set name, then member name, to the first owning instance. */
  readonly claimingInstanceForMember: Map<string, Map<string, S>>;
  /** `setName` -> the first base set instance carrying that name. */
  readonly firstInstanceOfSetName: Map<string, S>;
  /** Instances eligible to claim edits (and subject to rename-removal filtering). */
  readonly eligibleSets?: ReadonlySet<S>;
  /** Exact set name, then member name, to the first instance whose member was hidden by removal. */
  readonly hiddenOwnerForMember?: Map<string, Map<string, S>>;
}

export function computeSetClaims<S extends { name: string }, M extends { name: string } = { name: string }>(
  sets: readonly S[],
  membersOf: (set: S) => readonly M[],
  /** A set that answers false never claims edits (existing or new members). */
  claimsMembers: (set: S) => boolean = () => true,
  isRemovedMember: (set: S, member: M) => boolean = () => false,
): SetClaims<S> {
  const claimingInstanceForMember = new Map<string, Map<string, S>>();
  const firstInstanceOfSetName = new Map<string, S>();
  const eligibleSets = new Set<S>();
  const hiddenOwnerForMember = new Map<string, Map<string, S>>();
  for (const set of sets) {
    if (!claimsMembers(set)) continue;
    eligibleSets.add(set);
    if (!firstInstanceOfSetName.has(set.name)) {
      firstInstanceOfSetName.set(set.name, set);
    }
    let owners = claimingInstanceForMember.get(set.name);
    if (!owners) claimingInstanceForMember.set(set.name, owners = new Map());
    for (const member of membersOf(set)) {
      if (isRemovedMember(set, member)) {
        let hidden = hiddenOwnerForMember.get(set.name);
        if (!hidden) hiddenOwnerForMember.set(set.name, hidden = new Map());
        if (!hidden.has(member.name)) hidden.set(member.name, set);
        continue;
      }
      if (!owners.has(member.name)) owners.set(member.name, set);
    }
  }
  return { claimingInstanceForMember, firstInstanceOfSetName, eligibleSets, hiddenOwnerForMember };
}

/** Whether `key` is currently written for a member of `setName`. */
export function targetsSet(targets: ReadonlyMap<string, readonly [string, string]>, key: string, setName: string): boolean {
  return targets.get(key)?.[0] === setName;
}

/** A key reused after whole-set deletion belongs only to the set it now targets. */
export function targetedMutation<Mut>(
  mutations: ReadonlyMap<string, Mut>, targets: ReadonlyMap<string, readonly [string, string]> | undefined,
  key: string, setName: string,
): Mut | undefined {
  const target = targets?.get(key);
  return target && target[0] !== setName ? undefined : mutations.get(key);
}

/** Enumerate every overlay mutation currently targeting `setName` on `entityId`. */
export function setPropertyMutations<Mut>(
  entityId: number,
  setName: string,
  keysByEntity: ReadonlyMap<number, ReadonlySet<string>>,
  mutations: ReadonlyMap<string, Mut>,
  targets: ReadonlyMap<string, readonly [string, string]>,
): Array<readonly [propName: string, mutation: Readonly<Mut>]> {
  const keys = keysByEntity.get(entityId);
  if (!keys) return [];
  const prefix = `${entityId}:${setName}:`;
  const rows: Array<readonly [string, Readonly<Mut>]> = [];
  for (const key of keys) {
    const target = targets.get(key);
    let propName: string;
    if (target) {
      if (target[0] !== setName) continue;
      propName = target[1];
    } else if (key.startsWith(prefix)) {
      propName = key.slice(prefix.length);
    } else {
      continue;
    }
    const mutation = mutations.get(key);
    if (mutation) rows.push([propName, mutation]);
  }
  return rows;
}

/** Native member ids explicitly removed by any `renameRemoval` mutation in `rows`. */
export function renameRemovedIds(
  rows: Iterable<readonly [string, RemovedIds & { readonly renameRemoval?: string }]>,
): Set<number> | undefined {
  let ids: Set<number> | undefined;
  for (const [, mut] of rows) if (mut.renameRemoval) for (const id of removedMemberIds(mut) ?? []) (ids ??= new Set()).add(id);
  return ids;
}

/** Native member ids removed by any `renameRemoval` mutation targeting `setName` on `entityId`. */
export function removedIdsForSet(
  entityId: number, setName: string, keysByEntity: ReadonlyMap<number, ReadonlySet<string>>,
  mutations: ReadonlyMap<string, RemovedIds & { readonly renameRemoval?: string }>, targets: ReadonlyMap<string, readonly [string, string]>,
): Set<number> | undefined {
  return renameRemovedIds(setPropertyMutations(entityId, setName, keysByEntity, mutations, targets));
}

type RemovedIds = { readonly operation?: 'SET' | 'DELETE'; readonly removedId?: number; readonly removedIds?: readonly number[] };
type DeleteIdentity = RemovedIds & { readonly operation: 'SET' | 'DELETE'; readonly deleteAll?: boolean; readonly renamedFrom?: { readonly psetName: string; readonly sourceId?: number } };

/** Native member ids explicitly hidden by a rename removal (preserved across edits and deletes at the same key). */
export function removedMemberIds(mutation: RemovedIds | undefined): readonly number[] | undefined {
  if (!mutation) return undefined;
  if (mutation.removedIds?.length) return mutation.removedIds;
  return mutation.removedId !== undefined ? [mutation.removedId] : undefined;
}

/** True when `mutation` hides `expressId` across every same-named instance: `deleteAll` on a SET or DELETE row hides every base member at that pset/property key (including members natively renamed into the key later) except a same-set SET row restoring `expressId`, and explicit removed ids hide those ids. `survivingBaseMember` filters with this predicate and additionally applies the DELETE claiming-instance rule via `deleteSurvivesOnInstance`. */
export function memberHiddenByRemoval(
  mutation: DeleteIdentity | undefined, expressId: number | undefined, setName: string, setRemovedIds?: ReadonlySet<number>,
): boolean {
  if (expressId !== undefined && setRemovedIds?.has(expressId)) return true;
  if (mutation?.deleteAll) {
    return !(mutation.operation === 'SET' && expressId !== undefined && mutation.renamedFrom?.sourceId === expressId && mutation.renamedFrom.psetName === setName);
  }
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
function memberId(p: Property): number | undefined {
  return (p as Property & { expressId?: number }).expressId;
}

/** True when a DELETE row leaves a member alive on its claiming instance (another concrete id, or an id-less member while a sibling holds a hidden id). */
function deleteSurvivesOnInstance(mutation: DeleteIdentity, expressId: number | undefined, hiddenOnSibling: boolean): boolean {
  return deletePassesThroughMember(mutation, expressId)
    || (!mutation.deleteAll && expressId === undefined && hiddenOnSibling && removedMemberIds(mutation) !== undefined);
}

/** First non-predefined set instance carrying a `propName` member hidden by `mutation`. */
function hiddenOwnerInSets(
  sets: readonly PropertySet[], propName: string, mutation: DeleteIdentity | undefined, setRemovedIds?: ReadonlySet<number>,
): PropertySet | undefined {
  return sets.find(set => !set.predefined && set.properties.some(
    p => p.name === propName && memberHiddenByRemoval(mutation, memberId(p), set.name, setRemovedIds),
  ));
}

/**
 * True when `propName`'s surviving base member is id-less while a sibling
 * set instance holds a concrete removed id at this key, so another rename
 * removal cannot record a distinct `removedId` and would leave the member visible.
 */
export function hasUnidentifiableHiddenSibling(
  sets: readonly PropertySet[], propName: string, mutation: DeleteIdentity | undefined, setRemovedIds?: ReadonlySet<number>,
): boolean {
  if (mutation?.deleteAll || !removedMemberIds(mutation)) return false;
  const hiddenOwner = hiddenOwnerInSets(sets, propName, mutation, setRemovedIds);
  if (!hiddenOwner) return false;
  for (const set of sets) {
    if (set.predefined) continue;
    const match = set.properties.find(p => p.name === propName && !memberHiddenByRemoval(mutation, memberId(p), set.name, setRemovedIds));
    if (match) return memberId(match) === undefined && set !== hiddenOwner;
  }
  return false;
}

/** Encode removed native member id(s) as `removedId` (single) or `removedIds` (multiple). */
function removedIdentity(
  ids: readonly number[] | undefined,
): Pick<PropertyMutation, 'removedId' | 'removedIds'> | undefined {
  if (!ids?.length) return undefined;
  return ids.length === 1 ? { removedId: ids[0] } : { removedIds: [...ids] };
}

/** Carry prior rename-removal metadata onto a SET row so removed native ids and `deleteAll` stay hidden. */
export function preservedRenameRemoval(
  prior: Pick<PropertyMutation, 'renameRemoval' | 'removedId' | 'removedIds' | 'deleteAll'> | undefined,
  /** The row's new origin; when it renames back into `target.psetName`, its source id is no longer removed. */
  renamedFrom?: PropertyMutation['renamedFrom'],
  /** The row's own pset and property name; a rename back onto itself clears the removal. */
  target?: { readonly psetName: string; readonly propName: string },
): Pick<PropertyMutation, 'renameRemoval' | 'removedId' | 'removedIds' | 'deleteAll'> | undefined {
  const sameSet = renamedFrom !== undefined && renamedFrom.psetName === target?.psetName;
  const restoredId = sameSet ? renamedFrom.sourceId : undefined;
  const existing = removedMemberIds(prior);
  const remaining = restoredId !== undefined && existing
    ? existing.filter(id => id !== restoredId)
    : existing;
  const identity = removedIdentity(remaining);
  if (prior?.deleteAll) {
    return { ...(prior.renameRemoval && { renameRemoval: prior.renameRemoval }), ...identity, deleteAll: true };
  }
  if (existing && !remaining?.length) return undefined;
  if (!identity && sameSet && renamedFrom.property.name === target?.propName) return undefined;
  if (!prior?.renameRemoval && !identity) return undefined;
  return { ...(prior?.renameRemoval && { renameRemoval: prior.renameRemoval }), ...identity };
}

/** First non-predefined base member claimed for `propName` that survives `mutation`, or undefined if hidden or absent. Excludes members hidden by `memberHiddenByRemoval` and, for DELETE rows, additionally applies the claiming-instance rule via `deleteSurvivesOnInstance` to match `mutatedMembersForInstance`. */
export function survivingBaseMember(
  sets: readonly PropertySet[],
  propName: string,
  mutation: DeleteIdentity | undefined,
  setRemovedIds?: ReadonlySet<number>,
): (Property & { expressId?: number }) | undefined {
  const isDelete = mutation?.operation === 'DELETE';
  const removed = removedMemberIds(mutation);
  if (isDelete && (!removed || mutation.deleteAll)) return undefined;
  if (mutation?.deleteAll && mutation.renamedFrom?.sourceId === undefined) return undefined;
  if (!removed && !mutation?.deleteAll && !setRemovedIds?.size) return editableMember(sets, propName);
  const hiddenOwner = isDelete ? hiddenOwnerInSets(sets, propName, mutation, setRemovedIds) : undefined;
  for (const set of sets) {
    if (set.predefined) continue;
    const hiddenOnSibling = hiddenOwner !== undefined && hiddenOwner !== set;
    const match = set.properties.find(p => {
      if (p.name !== propName) return false;
      const id = memberId(p);
      if (memberHiddenByRemoval(mutation, id, set.name, setRemovedIds)) return false;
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

/**
 * The mutated member list for ONE base set instance: its own members with
 * SET/DELETE applied only where this instance is the claiming one for that
 * name, plus any genuinely-new member this instance claims as the first
 * instance of its set name.
 *
 * @param memberKey builds the mutation-map key, e.g. `propertyKey`/`quantityKey`.
 * @param applySet builds the output row for an own member a SET mutation targets.
 * @param passthrough builds the output row for an own member with no mutation
 *   applied here (either unmutated, or mutated on a sibling instance instead).
 * @param buildNew builds the output row for a brand-new member this instance claims.
 */
export function mutatedMembersForInstance<
  S extends { name: string },
  M extends { name: string; expressId?: number },
  Mut extends { operation: 'SET' | 'DELETE'; removedId?: number; removedIds?: readonly number[]; deleteAll?: boolean; renamedFrom?: { readonly psetName: string; readonly sourceId?: number } },
  Out extends { name: string },
>(
  entityId: number,
  set: S,
  members: readonly M[],
  claims: SetClaims<S>,
  mutations: ReadonlyMap<string, Mut>,
  entityMemberKeys: ReadonlySet<string> | undefined,
  memberKey: (entityId: number, setName: string, memberName: string) => string,
  applySet: (member: M, mutation: Mut) => Out,
  passthrough: (member: M) => Out,
  buildNew: (name: string, mutation: Mut) => Out,
  targets?: ReadonlyMap<string, readonly [string, string]>,
  setRemovedIds?: ReadonlySet<number>,
): Out[] {
  const { claimingInstanceForMember, firstInstanceOfSetName, eligibleSets, hiddenOwnerForMember } = claims;

  const owners = claimingInstanceForMember.get(set.name);
  const hiddenOwners = hiddenOwnerForMember?.get(set.name);
  const isEligible = !eligibleSets || eligibleSets.has(set);
  const forSet = (key: string) => targetedMutation(mutations, targets, key, set.name);
  const mutatedMembers: Out[] = [];
  for (const member of members) {
    if (!isEligible) {
      mutatedMembers.push(passthrough(member));
      continue;
    }
    const key = memberKey(entityId, set.name, member.name);
    const mutation = forSet(key);
    if (memberHiddenByRemoval(mutation, member.expressId, set.name, setRemovedIds)) {
      if (mutation?.operation === 'SET'
        && !owners?.has(member.name)
        && hiddenOwners?.get(member.name) === set
        && !mutatedMembers.some(m => m.name === member.name)) {
        mutatedMembers.push(buildNew(member.name, mutation));
      }
      continue;
    }

    const isClaimingInstance = owners?.get(member.name) === set;
    if (!isClaimingInstance) {
      mutatedMembers.push(passthrough(member));
      continue;
    }

    if (mutation) {
      if (mutation.operation === 'DELETE') {
        const hiddenOwner = hiddenOwners?.get(member.name);
        const hiddenOnSibling = hiddenOwner !== undefined && hiddenOwner !== set;
        if (deleteSurvivesOnInstance(mutation, member.expressId, hiddenOnSibling)) {
          mutatedMembers.push(passthrough(member));
        }
        continue;
      }
      mutatedMembers.push(applySet(member, mutation));
    } else {
      mutatedMembers.push(passthrough(member));
    }
  }

  // Hidden-owner SET rows are emitted in-place above; append any remaining
  // hidden-owner SET rows (e.g. keyed via targets) or genuinely new members
  // on the first instance of this set name.
  if (isEligible && entityMemberKeys) {
    const isFirst = firstInstanceOfSetName.get(set.name) === set;
    const setPrefix = `${entityId}:${set.name}:`;
    for (const key of entityMemberKeys) {
      if (!key.startsWith(setPrefix)) continue;
      const mutation = forSet(key);
      if (!mutation || mutation.operation !== 'SET') continue;
      const memberName = key.slice(setPrefix.length);
      if (owners?.has(memberName)) continue; // owned by a surviving member on some instance
      const hiddenOwner = hiddenOwners?.get(memberName);
      if (hiddenOwner ? hiddenOwner !== set : !isFirst) continue;
      if (!mutatedMembers.some(m => m.name === memberName)) {
        mutatedMembers.push(buildNew(memberName, mutation));
      }
    }
  }

  return mutatedMembers;
}
