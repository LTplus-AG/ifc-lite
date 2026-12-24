/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The rows that a whole-set record stores. Their text joins set and member with ':', so that of `Q:X`
 * with `A` is that of `Q` with `X:A`. A record marked `ownRows` holds only rows of its own set.
 * Earlier versions wrote records without the mark, which can also hold rows of another set (#14841).
 */

import type { OverlaySnapshotV1 } from './overlay-snapshot-types.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { propertyKey, type Mutation, type PropertyMutation, type QuantityMutation, type SetOverlaySnapshot } from './types.js';

type Row = PropertyMutation | QuantityMutation;

/** The member and row of each entry that belongs to the set of `side`. The one place that reads a side without
 * the mark: there, a row that it names in `otherSets`, or that `ofOther` claims, is one of another set. */
export function ownRows(side: SetOverlaySnapshot, ofOther?: (text: string) => boolean): Array<[member: string, row: Row]> {
  const prefix = propertyKey(side.entityId, side.setName, ''); // `quantityKey` gives the same text
  const named = side.ownRows ? undefined : new Map<string, Row>(side.otherSets);
  const rows: Array<[string, Row]> = [];
  for (const [text, row] of side.entries as Array<[string, Row]>) {
    // One that a host has changed since is a row of its own.
    if (named && ((named.has(text) && sameOverlayValue(named.get(text), row)) || ofOther?.(text))) continue;
    if (text.startsWith(prefix)) rows.push([text.slice(prefix.length), row]);
  }
  return rows;
}

/** `side` with only the rows of its own set, and the mark that says so. */
export function withOwnRows(side: SetOverlaySnapshot, ofOther?: (text: string) => boolean): SetOverlaySnapshot {
  if (side.ownRows) return side;
  const { otherSets: _, ...rest } = side;
  const entries = ownRows(side, ofOther).map(([member, row]) => [propertyKey(side.entityId, side.setName, member), row]);
  return { ...rest, entries, ownRows: true } as SetOverlaySnapshot;
}

/** Decides once, while a saved session is opened, whose rows its earlier records hold. A row that the edit left
 * as it was, and that the session has at another set, is the row of that set. */
export function settleStoredRows({ state, journal }: OverlaySnapshotV1): void {
  const forgotten = state.forgotten.flatMap(({ rows }) => rows ?? []);
  const old = [journal, ...forgotten.map(rows => rows.journal)].flat()
    .filter(({ setOverlay }) => setOverlay?.before && setOverlay.after && !(setOverlay.before.ownRows && setOverlay.after.ownRows));
  if (!old.length) return;
  const setsWith = (rows: Array<[number, string, string, Row]>) => {
    const sets = new Map<string, Set<string>>();
    for (const [id, set, member] of rows) {
      const text = propertyKey(id, set, member);
      sets.set(text, (sets.get(text) ?? new Set()).add(set));
    }
    return sets;
  };
  const held = {
    property: setsWith([state.properties, ...forgotten.map(rows => rows.properties)].flat()),
    quantity: setsWith([state.quantities, ...forgotten.map(rows => rows.quantities)].flat()),
  };
  for (const record of old) settle(record, held);
}

function settle(record: Mutation, held: Record<SetOverlaySnapshot['kind'], ReadonlyMap<string, ReadonlySet<string>>>): void {
  const { before, after } = record.setOverlay!;
  const earlier = new Map<string, Row>(before.entries), later = new Map<string, Row>(after.entries);
  const ofOther = (text: string) => {
    const sets = held[after.kind].get(text);
    return sets !== undefined && !sets.has(after.setName)
      && earlier.has(text) && later.has(text) && sameOverlayValue(earlier.get(text), later.get(text));
  };
  Object.assign(record.setOverlay!, { before: withOwnRows(before, ofOther), after: withOwnRows(after, ofOther) });
}
