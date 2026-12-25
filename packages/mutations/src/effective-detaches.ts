/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { recordId, selectsReadOnly, type DetachedSet, type DetachedSets } from './detached-sets.js';
import type { MutablePropertyView } from './mutable-property-view.js';

/** A predefined set of an element. Its GlobalId and record number tell it from an ordinary set of the same name. */
export interface PredefinedSetRef { name: string; globalId?: string; expressId?: number }

/** Finds the predefined sets of an element, also those that the property reader leaves out. */
export type PredefinedSetLookup = (baseId: number, entityId: number, current: MutablePropertyView) => readonly (string | PredefinedSetRef)[];

export type ListedSets = Parameters<typeof selectsReadOnly>[1];

export const predefinedNames = (found: ReturnType<PredefinedSetLookup> | undefined): string[] | undefined =>
  found?.map(set => typeof set === 'string' ? set : set.name);

/** The sets of an element, the predefined ones as the lookup gives them. Its bare names do not say which set is meant. */
export function withPredefined(listed: ListedSets, found: ReturnType<PredefinedSetLookup> | undefined): ListedSets {
  const known = (found ?? []).flatMap(set => typeof set === 'string' ? [] : [{ ...set, predefined: true }]);
  return known.length ? [...listed.filter(set => !set.predefined), ...known] : listed;
}

/**
 * The detaches that hide a set. A replayed one can name a predefined set, which
 * stays, so it is no change (#14736). The answers are kept until the overlay or
 * a reader changes, because the pending count is asked for often.
 */
export class EffectiveDetaches {
  private state: readonly unknown[] = [];
  private answers = new WeakMap<DetachedSet, boolean>();

  /** `read` lists the sets of an element: as the session left them, or as the file has them.
   * `retyped` says whether the session changed the class of a record that is still there. */
  read(masks: DetachedSets, state: readonly unknown[], read: (entityId: number, inFile: boolean) => ListedSets, retyped: (record: number) => boolean, only?: number): DetachedSets {
    if (state.some((part, index) => part !== this.state[index])) {
      this.state = state;
      this.answers = new WeakMap();
    }
    const result: DetachedSets = new Map();
    for (const [entityId, rows] of only === undefined ? masks : [[only, masks.get(only) ?? new Map()] as const]) {
      const kept = new Map([...rows].filter(([, row]) => {
        let hides = this.answers.get(row);
        if (hides === undefined) this.answers.set(row, hides = !namesReadOnly(row, inFile => read(entityId, inFile), retyped));
        return hides;
      }));
      if (kept.size) result.set(entityId, kept);
    }
    return result;
  }
}

/** The file says which record a detach names: a predefined set may have taken over the GlobalId of a
 * detached ordinary one since. What that record is now says whether it can be hidden: a session can turn
 * a predefined set into an ordinary one, or the reverse. A set that the element no longer lists is what
 * it was, unless it was retyped. Only a set that the file does not have is compared as the session made it. */
function namesReadOnly(row: DetachedSet, read: (inFile: boolean) => ListedSets, retyped: (record: number) => boolean): boolean {
  if (row.kind !== 'property') return false;
  const inFile = read(true), now = read(false), records = new Set(inFile.map(recordId));
  const predefinedNow = new Map(now.map(set => [recordId(set), set.predefined === true]));
  const asNow = inFile.map(set => {
    const expressId = recordId(set);
    return expressId === undefined ? set : { name: set.name, globalId: set.globalId, expressId,
      predefined: predefinedNow.get(expressId) ?? (set.predefined && !retyped(expressId)) };
  });
  return selectsReadOnly(row, asNow)
    ?? selectsReadOnly(row, now.filter(set => recordId(set) === undefined || !records.has(recordId(set))))
    ?? false;
}
