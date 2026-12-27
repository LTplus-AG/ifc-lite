/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation, PropertyPath } from '@ifc-lite/mutations';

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
  private readonly sets = new Set<string>();
  private readonly members = new Map<string, Set<string>>();
  private readonly skipped = new Set<string>();

  private readonly omitted: Map<string, string>;

  constructor(omitted: Map<string, string>) {
    this.omitted = omitted;
  }

  skipRename(owner: number, rename: Rename, reason?: string): boolean {
    const { from, to, operation } = rename;
    const key = JSON.stringify([owner, operation]);
    if (this.skipped.has(key)) return true;
    const source = omissionKey(owner, from.psetName);
    const target = omissionKey(owner, to.psetName);
    const missingMember = from.propName !== undefined && this.members.get(source)?.has(from.propName);
    if (!reason && !this.sets.has(source) && !this.sets.has(target) && !missingMember) return false;

    this.skipped.add(key);
    const identity = JSON.stringify(['rename', owner, from.psetName, from.propName, to.psetName, to.propName]);
    this.omitted.set(identity, `#${owner} ${label(from)} -> ${label(to)} (${reason ?? DEPENDENT_EDIT})`);
    if (to.propName === undefined) {
      this.sets.add(target);
    } else {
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
    if (!this.sets.has(key) && !members?.has(propName)) return false;
    if (type === 'DELETE_PROPERTY') members?.delete(propName);
    else omitProperty(this.omitted, owner, psetName, DEPENDENT_EDIT, propName);
    return true;
  }
}
