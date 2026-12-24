/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A damaged file can have a relation that names records it does not define. A
 * subset must not repeat such a reference, and must not lose the parts, openings
 * or features the relation does have because of it (#15018).
 */

import { slotRef } from './schema-converter-structural-source.js';
import { unwrapStepListSlot } from './step-argument-parser.js';
import { parseRelationMembers } from './step-subset-attachments.js';
import { refsOutsideStrings, spliceArguments, type StepRecord } from './step-subset-relations.js';

const OWNER_HISTORY = 1;
const RELATED = 5;

/**
 * The relation without the members that the file does not define, and with `$`
 * for an `OwnerHistory` that it does not define. `inst` itself when all it names
 * is there, `null` when no such record can be written.
 *
 * @param args the six attributes of `inst`.
 */
export function withoutMissingRefs(
  inst: StepRecord, args: readonly string[], defined: { has(id: number): boolean },
): StepRecord | null {
  const isMissing = (id: number): boolean => !defined.has(id);
  if (!args.some((arg) => refsOutsideStrings(arg).some(isMissing))) return inst;

  const next = [...args];
  const owner = slotRef(args[OWNER_HISTORY]);
  if (owner !== null && isMissing(owner)) next[OWNER_HISTORY] = '$';
  const list = unwrapStepListSlot(args[RELATED]);
  const members = list && parseRelationMembers(list.body);
  if (list && members?.some(isMissing)) {
    const kept = members.filter((id) => !isMissing(id));
    if (!kept.length) return null;
    next[RELATED] = `${list.leading}(${kept.map((id) => `#${id}`).join(',')})${list.trailing}`;
  }
  // A missing reference anywhere else has no replacement that is known to be right.
  if (next.some((arg) => refsOutsideStrings(arg).some(isMissing))) return null;
  const full = spliceArguments(inst, next);
  return full === null ? null : { ...inst, body: next.join(','), full };
}
