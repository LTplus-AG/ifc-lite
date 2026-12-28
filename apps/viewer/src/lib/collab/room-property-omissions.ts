/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet } from '@ifc-lite/data';
import type { Mutation, PropertyPath } from '@ifc-lite/mutations';
import { unitChoices, type IfcDataStore } from '@ifc-lite/parser';

/** Check explicit room changes against the same units the STEP writer can name.
 * The portable source supplies the unit table, even when the guest has no journal. */
export function propertyUnitsOf(store: IfcDataStore) {
  // @raw-entity-enumeration-ok room property snapshots refer to the immutable portable source units
  const ids = (type: string) => store.entityIndex.byType.get(type) ?? [];
  return unitChoices({
    store, projectIds: () => ids('IFCPROJECT'), idsOf: types => types.flatMap(ids),
    isDeleted: () => false, canName: () => true,
  });
}

// A structured IFCX key cannot distinguish a literal delimiter from a namespace.
export const UNSHARED_NAME = 'name contains "::" and cannot be shared, kept in the STEP file';

export function canShareProperty(set: string, member: string): boolean {
  return !set.includes('::') && !member.includes('::');
}

export const UNSEEDED_SET = 'a set of this name had no values in the room, kept in the STEP file';

/** A whole-set removal must not erase an unseen namesake. A partially seeded
 * set still belongs to the room. A completely empty one was never sent. */
export function unsharedSetReason(sets: readonly PropertySet[], name: string, globalId?: string): string | undefined {
  let reason: string | undefined;
  for (const set of sets) {
    if (set.name !== name || (globalId !== undefined && set.globalId !== globalId) || ('predefined' in set && set.predefined)) continue;
    if (!set.properties.some(prop => prop.value !== null && prop.value !== undefined)) return UNSEEDED_SET;
    if (set.properties.some(prop => !canShareProperty(name, prop.name))) reason = UNSHARED_NAME;
  }
  return reason;
}

// A detachment selects one source set. As in same-name-set-claims, an
// existing member belongs to its first holder and a new one to the first set.
export function detachedMembers(sets: readonly PropertySet[], name: string, globalId: string) {
  const ordinary = sets.filter(set => set.name === name && !('predefined' in set && set.predefined));
  if (ordinary.every(set => set.globalId === globalId)) return undefined;
  const owners = new Map<string, PropertySet>();
  for (const set of ordinary) for (const prop of set.properties) {
    if (!owners.has(prop.name)) owners.set(prop.name, set);
  }
  return (member: string) => (owners.get(member) ?? ordinary[0])?.globalId === globalId;
}

type Rename = NonNullable<Mutation['renamedPath']>;
const DEPENDENT_EDIT = 'depends on a skipped rename';

// IFC names may contain dots, arrows and other separators used in the warning text.
export function omissionKey(owner: number, set: string, member?: string): string {
  return JSON.stringify(member === undefined ? ['set', owner, set] : ['property', owner, set, member]);
}

function label({ psetName, propName }: PropertyPath): string {
  return propName === undefined ? psetName : `${psetName}.${propName}`;
}

export function omitProperty(
  omitted: Map<string, string>, owner: number, psetName: string, reason: string, propName?: string,
): void {
  omitted.set(omissionKey(owner, psetName, propName), `#${owner} ${label({ psetName, propName })} (${reason})`);
}

/** Follow the room history in order. A skipped rename never created its destination
 * in the file, so a later update must not implicitly materialize part of it. */
export class SkippedRenames {
  // Track the members of each skipped whole-set destination until its name becomes free.
  private readonly sets = new Map<string, Set<string>>();
  private readonly members = new Map<string, Set<string>>();
  private readonly skipped = new Set<string>();

  private readonly omitted: Map<string, string>;

  constructor(omitted: Map<string, string>) {
    this.omitted = omitted;
  }

  private overlaps(set: string, member?: string): boolean {
    if (this.sets.has(set)) return true;
    const missing = this.members.get(set);
    if (!missing) return false;
    return member === undefined ? missing.size > 0 : missing.has(member);
  }

  skipRename(owner: number, rename: Rename, reason: string | undefined, vacated: boolean, created: readonly string[]): boolean {
    const { from, to, operation } = rename;
    const key = JSON.stringify([owner, operation]);
    if (this.skipped.has(key)) return true;
    const source = omissionKey(owner, from.psetName);
    const target = omissionKey(owner, to.psetName);
    if (!reason && !this.overlaps(source, from.propName) && !this.overlaps(target, to.propName)) return false;

    // Both rows describe one move. Release the old path once, before blocking
    // the new one. Moving the last member also frees the containing set name.
    this.skipped.add(key);
    if (from.propName === undefined || vacated) {
      this.sets.delete(source);
      this.members.delete(source);
    } else {
      this.sets.get(source)?.delete(from.propName);
      const names = this.members.get(source);
      if (names?.delete(from.propName) && !names.size) this.members.delete(source);
    }
    const identity = JSON.stringify(['rename', owner, from.psetName, from.propName, to.psetName, to.propName]);
    this.omitted.set(identity, `#${owner} ${label(from)} -> ${label(to)} (${reason ?? DEPENDENT_EDIT})`);
    if (to.propName === undefined) {
      this.sets.set(target, new Set(created));
    } else {
      this.sets.get(target)?.add(to.propName);
      const names = this.members.get(target) ?? new Set<string>();
      names.add(to.propName);
      this.members.set(target, names);
    }
    return true;
  }

  skipEdit(owner: number, edit: Mutation): boolean {
    const { psetName, propName, type } = edit;
    if (psetName === undefined || (!this.sets.size && !this.members.size)) return false;
    const key = omissionKey(owner, psetName);
    if (type === 'CREATE_PROPERTY_SET' || type === 'DELETE_PROPERTY_SET') {
      // An explicit replacement starts a new set. Deleting a missing destination
      // also ends its lifetime, without sending that deletion to the source.
      this.members.delete(key);
      return this.sets.delete(key) && type === 'DELETE_PROPERTY_SET';
    }
    if (propName === undefined) return false;
    if (type !== 'CREATE_PROPERTY' && type !== 'UPDATE_PROPERTY' && type !== 'DELETE_PROPERTY') return false;
    const members = this.members.get(key);
    const whole = this.sets.get(key);
    if (!whole && !members?.has(propName)) return false;
    if (type === 'DELETE_PROPERTY') {
      members?.delete(propName);
      if (whole?.delete(propName) && !whole.size) {
        this.sets.delete(key);
        this.members.delete(key);
      }
    } else {
      whole?.add(propName);
      omitProperty(this.omitted, owner, psetName, DEPENDENT_EDIT, propName);
    }
    return true;
  }
}
