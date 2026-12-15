/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ColumnDefinition } from './types.js';

/**
 * Give every repeat of a column id after its first a fresh `<id>-<n>` id
 * (#13776). A hand-written or older list file can repeat an id, and every
 * consumer names columns by id (grouping, sums, sort, the table's state and
 * keys), so an action on the second such column would act on the first.
 * The first keeps its id, so `grouping` and `sortBy`, which name columns by
 * id, still resolve to the column they always did. A fresh id also avoids
 * `reserved`, the ids those settings name, so a stale reference to a column
 * the list no longer has cannot start applying to a renamed one. Idempotent;
 * returns `columns` itself when no id repeats.
 */
export function withUniqueColumnIds(columns: ColumnDefinition[], reserved: Iterable<string> = []): ColumnDefinition[] {
  const ids = new Set(columns.map((column) => column.id));
  if (ids.size === columns.length) return columns;
  const taken = new Set([...ids, ...reserved]);
  const seen = new Set<string>();
  return columns.map((column) => {
    if (!seen.has(column.id)) {
      seen.add(column.id);
      return column;
    }
    let n = 2;
    while (taken.has(`${column.id}-${n}`)) n += 1;
    const id = `${column.id}-${n}`;
    taken.add(id);
    return { ...column, id };
  });
}
