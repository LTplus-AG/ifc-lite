/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The spellings of a list of references in a STEP argument. Besides `(#a,#b)`,
 * `IfcRelDefinesByProperties.RelatingPropertyDefinition` may hold several sets
 * as the typed `IFCPROPERTYSETDEFINITIONSET((#a,#b))` (#7681, #14583). Every
 * reader and rewriter of relationship lines goes through this module, so none
 * takes the typed list for a value that names nothing.
 */

import { splitStepListBody, unwrapStepListSlot, type StepListSlot } from './step-argument-parser.js';
import { skipStepTrivia } from './step-slot-grammar.js';

const DEFINITION_SET = 'IFCPROPERTYSETDEFINITIONSET';

/**
 * The reference list a slot holds, bare or as a typed definition set, else
 * `null`. For the typed form `leading` and `trailing` carry the wrapper, so
 * `leading + '(' + body + ')' + trailing` is the slot in its own spelling.
 */
export function unwrapReferenceListSlot(slot: string): StepListSlot | null {
  const list = unwrapStepListSlot(slot);
  if (list !== null) return list;
  const start = skipStepTrivia(slot, 0);
  if (start === -1) return null;
  const end = start + DEFINITION_SET.length;
  if (slot.slice(start, end).toUpperCase() !== DEFINITION_SET) return null;
  const wrapper = unwrapStepListSlot(slot.slice(end));
  if (wrapper === null) return null;
  const before = slot.slice(0, end) + wrapper.leading;
  // `IFCPROPERTYSETDEFINITIONSET(#a)`: the arguments themselves are the members.
  const inner = unwrapStepListSlot(wrapper.body);
  return inner === null
    ? { leading: before, body: wrapper.body, trailing: wrapper.trailing }
    : { leading: `${before}(${inner.leading}`, body: inner.body, trailing: `${inner.trailing})${wrapper.trailing}` };
}

/** `slot` with its members replaced by `ids`, in its own spelling; one id is written as a plain reference. */
export function withReferences(slot: string, ids: readonly number[]): string {
  if (ids.length === 1) return `#${ids[0]}`;
  const list = unwrapReferenceListSlot(slot);
  return `${list?.leading ?? ''}(${ids.map(id => `#${id}`).join(',')})${list?.trailing ?? ''}`;
}

/** Every entity a slot references: its one `#id`, or the members of its list. A member that is no reference is skipped. */
export function slotReferences(slot: string | undefined): number[] {
  if (slot === undefined) return [];
  const list = unwrapReferenceListSlot(slot);
  return (list === null ? [slot] : splitStepListBody(list.body)).flatMap(member => {
    const start = skipStepTrivia(member, 0);
    if (start === -1 || member[start] !== '#') return [];
    let end = start + 1;
    while (member[end] >= '0' && member[end] <= '9') end++;
    return end > start + 1 && skipStepTrivia(member, end) === member.length ? [Number(member.slice(start + 1, end))] : [];
  });
}
