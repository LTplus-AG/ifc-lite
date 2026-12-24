/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { QuantitySet } from '@ifc-lite/data';
import { readLeadingGuid } from './merged-guid.js';
import { setNameOfLine } from './step-native-set-record.js';
import { entityLineText, getElementQuantityName, type PropertySetContext } from './step-property-set-readers.js';

/**
 * `sets` of an element under the names the session gives them (#14842).
 *
 * A caller's own quantity extractor may read the file alone. It then still
 * answers with the old name of a renamed set, and the edits made under the new
 * name stand in a second set beside it. The export replaces a set by its current
 * name, so the two become one here: every quantity of the file with the edits on
 * top. An extractor that reads the session gives nothing to bring together.
 *
 * `edited` holds the names the session edited. An edit made under the old name
 * counts for the renamed set, so its current name is added. A set recorded as
 * deleted under its new name is gone, whatever the extractor says.
 */
export function withCurrentSetNames(
  ctx: PropertySetContext,
  entityId: number,
  relationships: readonly { readonly psetId: number }[] | undefined,
  edited: Set<string>,
  sets: QuantitySet[],
): QuantitySet[] {
  let result = sets;
  for (const setId of new Set(relationships?.map(({ psetId }) => psetId))) {
    const line = entityLineText(ctx, setId);
    const before = setNameOfLine(line, 'IFCELEMENTQUANTITY');
    if (line === null || before === null) continue;
    const name = getElementQuantityName(ctx, setId);
    const globalId = readLeadingGuid(line);
    if (name === null || name === before || globalId === null) continue;
    const stale = result.find(set => set.name === before && set.globalId === globalId);
    if (!stale) continue;
    if (ctx.mutationView?.isQuantitySetDeleted?.(entityId, name)) {
      result = result.filter(set => set !== stale);
      continue;
    }
    // Without a GlobalId it holds the session's edits only, not another set of the file with that name.
    const edits = result.find(set => set.name === name && !set.globalId);
    const quantities = new Map(stale.quantities.map(quantity => [quantity.name, quantity]));
    for (const quantity of edits?.quantities ?? []) quantities.set(quantity.name, quantity);
    if (edited.has(before)) edited.add(name);
    result = result.filter(set => set !== edits)
      .map(set => set === stale ? { ...stale, name, quantities: [...quantities.values()] } : set);
  }
  return result;
}

/**
 * Whether the session deleted the quantity set `setId` of an element. Its name
 * now is `name`, and `sets` are the sets the element still has.
 *
 * A view that reads the file alone knows a renamed set by its old name, and
 * records a deletion under that one (#14842). It counts when the view no longer
 * gives the set: a view that reads the session gives it back under the new name.
 */
export function quantitySetDeleted(
  ctx: PropertySetContext,
  entityId: number,
  setId: number,
  name: string | null,
  sets: readonly QuantitySet[],
): boolean {
  if (!name) return false;
  const deleted = (setName: string) => ctx.mutationView?.isQuantitySetDeleted?.(entityId, setName) === true;
  if (deleted(name)) return true;
  const line = entityLineText(ctx, setId);
  const before = setNameOfLine(line, 'IFCELEMENTQUANTITY');
  if (line === null || !before || before === name || !deleted(before)) return false;
  const globalId = readLeadingGuid(line);
  return !sets.some(set => globalId === null ? set.name === name : set.globalId === globalId);
}
