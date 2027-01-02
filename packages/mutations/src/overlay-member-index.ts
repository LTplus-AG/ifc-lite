/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * O(1) name-to-index lookup for overlay `newPsets` / `newQsets` member arrays.
 *
 * Keyed by the member array reference via a `WeakMap` so cloned, restored, and
 * merged sets never share another array's index and never carry extra own
 * properties on `PropertySet` / `QuantitySet`. Authored sets returned from
 * `readPropertiesForEntity` and `readQuantitiesForEntity` are defensively
 * cloned so external callers cannot mutate internal member arrays or elements.
 */

export interface NamedMember {
  readonly name: string;
}

interface MemberIndex {
  readonly byName: Map<string, number>;
  length: number;
}

const memberIndices = new WeakMap<readonly NamedMember[], MemberIndex>();

function indexFor<T extends NamedMember>(members: readonly T[]): MemberIndex {
  let entry = memberIndices.get(members);
  if (entry && entry.length === members.length) return entry;
  const byName = new Map<string, number>();
  for (let i = 0; i < members.length; i++) {
    const member = members[i];
    // Preserve first-match semantics matching Array.prototype.find / findIndex.
    if (member !== undefined && !byName.has(member.name)) byName.set(member.name, i);
  }
  entry = { byName, length: members.length };
  memberIndices.set(members, entry);
  return entry;
}

/** O(1) equivalent of `members.findIndex(m => m.name === name)`. */
export function findMemberIndex<T extends NamedMember>(members: readonly T[], name: string): number {
  if (members.length === 0) return -1;
  const entry = indexFor(members);
  const idx = entry.byName.get(name);
  if (idx !== undefined) {
    const current = members[idx];
    if (current !== undefined && current.name === name) return idx;
    // External in-place name or order mutation: rebuild once and re-read.
    memberIndices.delete(members);
    return indexFor(members).byName.get(name) ?? -1;
  }
  return -1;
}

/** O(1) equivalent of `members.find(m => m.name === name)`. */
export function findNamedMember<T extends NamedMember>(members: readonly T[] | undefined, name: string): T | undefined {
  if (!members || members.length === 0) return undefined;
  const idx = findMemberIndex(members, name);
  return idx >= 0 ? members[idx] : undefined;
}

/**
 * O(1) upsert matching:
 * `const idx = members.findIndex(m => m.name === member.name);`
 * `if (idx >= 0) members[idx] = member; else members.push(member);`
 */
export function upsertNamedMember<T extends NamedMember>(members: T[], member: T): void {
  const idx = findMemberIndex(members, member.name);
  if (idx >= 0) {
    members[idx] = member;
    return;
  }
  const entry = indexFor(members);
  const nextIndex = members.length;
  members.push(member);
  entry.byName.set(member.name, nextIndex);
  entry.length = members.length;
}
