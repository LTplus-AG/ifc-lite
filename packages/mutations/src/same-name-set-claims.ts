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

import {
  deleteSurvivesOnInstance, memberHiddenByRemoval, renameHiddenIds,
  type DeleteIdentity, type RenameHiddenIds,
} from './rename-member-visibility.js';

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

/** Native member ids removed or live-claimed by rename mutations targeting `setName` on `entityId`. */
export function hiddenIdsForSet(
  entityId: number, setName: string, keysByEntity: ReadonlyMap<number, ReadonlySet<string>>,
  mutations: ReadonlyMap<string, DeleteIdentity & { readonly renameRemoval?: string }>, targets: ReadonlyMap<string, readonly [string, string]>,
  excludeProp?: string,
): RenameHiddenIds | undefined {
  const rows = setPropertyMutations(entityId, setName, keysByEntity, mutations, targets);
  return renameHiddenIds(excludeProp === undefined ? rows : rows.filter(([name]) => name !== excludeProp), setName);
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
  setHiddenIds?: RenameHiddenIds,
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
    if (memberHiddenByRemoval(mutation, member.expressId, set.name, setHiddenIds)) {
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
