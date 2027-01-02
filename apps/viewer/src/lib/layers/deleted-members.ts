/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { propertyKey, recordsInEffect } from '@ifc-lite/mutations';
import type { Mutation, PropertyValue } from '@ifc-lite/mutations';

/** A property or quantity of one entity. `componentKey` is that of `changeSetToOps`. */
export interface DeletedMember {
  entityId: number;
  componentKey: string;
  member: string;
  /** Every value it ever had is one of these records. Otherwise it had one from the file or from somebody else. */
  isOnlyOurs: boolean;
}

type Value = PropertyValue | null | undefined;

/** Two list values are the same when their content is. A value that this misses keeps its deletion. */
const same = (a: Value, b: Value): boolean =>
  Object.is(a ?? null, b ?? null) || (typeof a === 'object' && a !== null && JSON.stringify(a) === JSON.stringify(b));

/** What a whole-set record tells of the set on one side of it, or undefined where it does not tell. */
function valuesIn({ entityId, psetName = '', setOverlay }: Mutation, side: 'before' | 'after'): Map<string, Value> | undefined {
  // An earlier version wrote a side without the mark, which can hold rows of another set (#14841).
  if (!setOverlay?.[side]?.ownRows) return undefined;
  const prefix = propertyKey(entityId, psetName, ''), values = new Map<string, Value>();
  for (const [key, row] of setOverlay[side].entries) if (row.operation !== 'DELETE') values.set(key.slice(prefix.length), row.value);
  return values;
}

/** One set of one entity, as far as the records have been read. */
interface SetState {
  entityId: number;
  componentKey: string;
  /** The members that the records name, with the last value they gave. `foreign`: one had a value from elsewhere, and others can still have it. */
  members: Map<string, { value?: Value; deleted: boolean; foreign: boolean }>;
  /** A record of the whole set does not tell what it replaced, so nothing is known of any member. */
  unknown?: true;
}

/**
 * The members that these records deleted (#14827), as far as the records tell.
 * `changeSetToOps` gives `null` for a deleted member, also for one that only
 * these records had added. A layer with that `null` deletes the value that
 * somebody else gave it meanwhile. For a set that was deleted or replaced as a
 * whole it names no members, so a layer does not know those that came from
 * elsewhere, as from a shared room.
 */
export function deletedMembers(mutations: Mutation[]): DeletedMember[] {
  const sets = new Map<string, SetState>();
  for (const row of recordsInEffect(mutations)) {
    const { entityId, psetName, propName, type } = row;
    if (psetName === undefined || !/PROPERTY|QUANTITY/.test(type)) continue;
    const quantity = type.includes('QUANTITY'), componentKey = `${quantity ? 'qset' : 'pset'}:${psetName}`, key = `${entityId}\n${componentKey}`;
    const set: SetState = sets.get(key) ?? { entityId, componentKey, members: new Map() };
    sets.set(key, set);
    /** Reads that `member` had the value `old`: it came from elsewhere if the records did not give it. */
    const had = (member: string, old: Value) => {
      const known = set.members.get(member), isOurs = known && !known.deleted && same(known.value, old);
      set.members.set(member, { value: old, deleted: false, foreign: !isOurs || known.foreign });
    };
    const write = (member: string, value: Value) =>
      set.members.set(member, { value, deleted: false, foreign: set.members.get(member)?.foreign ?? false });
    const remove = (member: string) =>
      set.members.set(member, { deleted: true, foreign: set.members.get(member)?.foreign ?? false });

    if (propName === undefined) {
      const replaced = valuesIn(row, 'before'), left = valuesIn(row, 'after');
      if (!replaced || !left) { set.unknown = true; continue; }
      for (const [member, value] of replaced) {
        had(member, value);
        if (!left.has(member)) remove(member);
      }
      if (!type.startsWith('CREATE') || !Array.isArray(row.newValue)) continue;
      for (const { name, value } of row.newValue as Array<{ name?: string; value?: PropertyValue }>) if (name !== undefined) write(name, value);
    } else if (type.startsWith('DELETE')) {
      // The deletion of a quantity has the old value only in the state of its set.
      had(propName, quantity ? valuesIn(row, 'before')?.get(propName) : row.oldValue);
      remove(propName);
    } else {
      if (!type.startsWith('CREATE') || row.oldDeleted) had(propName, row.oldValue);
      write(propName, row.newValue);
    }
  }
  return [...sets.values()].filter(({ unknown }) => !unknown).flatMap(({ entityId, componentKey, members }) => [...members]
    .filter(([, { deleted }]) => deleted).map(([member, { foreign }]) => ({ entityId, componentKey, member, isOnlyOurs: !foreign })));
}
