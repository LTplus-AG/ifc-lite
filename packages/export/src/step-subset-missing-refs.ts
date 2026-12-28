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
import { refsOutsideStrings, spliceArguments, splitTopLevelArgs, type StepRecord } from './step-subset-relations.js';

const OWNER_HISTORY = 1;
const RELATING = 4;
const RELATED = 5;

const ownerOf = (record: StepRecord | undefined): number | null =>
  slotRef((record && splitTopLevelArgs(record.body))?.[OWNER_HISTORY]);

/**
 * The relation without the members that the file does not define, and without an
 * `OwnerHistory` that it does not define. `inst` itself when all it names is
 * there, `null` when no such record can be written.
 *
 * An `OwnerHistory` is optional from IFC4 on, so `$` stands for a missing one.
 * IFC2X3 requires it: there the relation takes the one of its host, which the
 * subset has as well. None is made up, as in the downgrade to IFC2X3 (#4686).
 *
 * @param args the six attributes of `inst`.
 */
export function withoutMissingRefs(
  inst: StepRecord, args: readonly string[], defined: ReadonlyMap<number, StepRecord>, ownerRequired: boolean,
): StepRecord | null {
  const isMissing = (id: number): boolean => !defined.has(id);
  if (!args.some((arg) => refsOutsideStrings(arg).some(isMissing))) return inst;

  const next = [...args];
  const owner = slotRef(args[OWNER_HISTORY]);
  if (owner !== null && isMissing(owner)) {
    const host = ownerRequired ? ownerOf(defined.get(slotRef(args[RELATING]) ?? -1)) : null;
    next[OWNER_HISTORY] = host !== null && defined.get(host)?.type === 'IFCOWNERHISTORY' ? `#${host}` : '$';
  }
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

/**
 * What a reader of an IFC2X3 subset has to know about its relations whose
 * `OwnerHistory` the file does not define.
 *
 * @param written the relations of the subset that {@link withoutMissingRefs} changed.
 */
export function missingOwnerWarnings(written: readonly StepRecord[], source: ReadonlyMap<number, StepRecord>): string[] {
  const missing = written.filter(({ id }) => {
    const owner = ownerOf(source.get(id));
    return owner !== null && !source.has(owner);
  });
  const without = missing.filter((relation) => ownerOf(relation) === null).length;
  const reused = missing.length - without;
  const warnings: string[] = [];
  if (reused) {
    warnings.push(`${reused} relation(s) name an OwnerHistory that the file does not have. IFC2X3 requires one, so they now have the OwnerHistory of their host.`);
  }
  if (without) {
    warnings.push(`${without} relation(s) keep $ in OwnerHistory, which IFC2X3 requires, because the file has none for the relation or for its host; the extract is not valid IFC2X3.`);
  }
  return warnings;
}
