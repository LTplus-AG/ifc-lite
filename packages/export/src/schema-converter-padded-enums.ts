/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { IFC4_NOTDEFINED_SLOTS, IFC4X3_NOTDEFINED_SLOTS, type NotDefinedSlotRow } from './generated/ifc4-required-slots.js';

const ROWS: Readonly<Record<string, readonly NotDefinedSlotRow[]>> = { IFC4: IFC4_NOTDEFINED_SLOTS, IFC4X3: IFC4X3_NOTDEFINED_SLOTS };
const byTarget = new Map<string, ReadonlyMap<string, readonly number[]>>();

/** The target's rows by entity type, built on first use so importing this module does no work. */
function slotsOf(target: string): ReadonlyMap<string, readonly number[]> | undefined {
  const rows = ROWS[target];
  if (rows === undefined) return undefined;
  let map = byTarget.get(target);
  if (map === undefined) byTarget.set(target, map = new Map(rows.map(([type, , slots]) => [type, slots])));
  return map;
}

/**
 * The `,`-joined values appended to a record padded from `from` to `to`
 * attributes: `$` for each slot, except a slot the target requires whose enum
 * has NOTDEFINED, which takes `.NOTDEFINED.`. The source schema did not declare
 * an appended slot, so no value is lost and none is invented: NOTDEFINED claims
 * nothing, as for `Ifc2x3SlotFill`. The table is generated from the target
 * registry (`generate-ifc4-required-slots.mjs`), the same one the Rust twin reads.
 */
export function paddedSlots(target: string, entityType: string, from: number, to: number): string {
  const wanted = slotsOf(target)?.get(entityType);
  let out = '';
  for (let index = from; index < to; index++) out += wanted?.includes(index) ? ',.NOTDEFINED.' : ',$';
  return out;
}
