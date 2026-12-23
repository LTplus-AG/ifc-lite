/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation } from '@ifc-lite/mutations';

/**
 * The order in which the pending georeference values were written. A model opened on its own goes by several ids, and
 * its edits stay under the one they were made with. When their history has been cleared, the values alone do not tell
 * which of two edits of one field is the newer one (#14814). Kept beside the values and the history steps, not in them:
 * nothing else needs it, and it goes when they go.
 */
type FieldOrder = Readonly<Record<string, number>>;
const valueOrder = new WeakMap<object, FieldOrder>();
const editOrder = new WeakMap<Mutation, { before: number; after: number }>();
let last = 0;

/** When `field` of these pending values was written; 0 if no edit in effect wrote it. */
export const georefValueOrder = (values: object | undefined, field: string): number => (values && valueOrder.get(values)?.[field]) ?? 0;
export const georefEditOrder = (edit: Mutation): number => editOrder.get(edit)?.after ?? 0;

/** `edits` made the pending values `after` out of `before`. */
export function orderGeorefEdits(before: object | undefined, after: object, edits: readonly Mutation[]): void {
  const order: Record<string, number> = { ...(before && valueOrder.get(before)) };
  for (const edit of edits) {
    const field = edit.propName!, written = ++last;
    editOrder.set(edit, { before: order[field] ?? 0, after: written });
    order[field] = written;
  }
  valueOrder.set(after, order);
}

/** Undo gives a field back the order of the value it restores. Redo writes the value once more, so it is the newest again. */
export function orderReplayedGeorefEdit(before: object | undefined, after: object, edit: Mutation, direction: 'undo' | 'redo'): void {
  const field = edit.propName!, known = editOrder.get(edit), orders = before && valueOrder.get(before);
  if (known && direction === 'redo') editOrder.set(edit, { before: orders?.[field] ?? 0, after: ++last });
  valueOrder.set(after, { ...orders, [field]: editOrder.get(edit)?.[direction === 'undo' ? 'before' : 'after'] ?? 0 });
}
