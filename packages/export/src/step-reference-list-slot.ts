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

/**
 * `RelatingPropertyDefinition` naming `ids`, each once, in place of what `slot`
 * names: one as a plain reference, several as the typed set IFC4 and IFC4X3
 * require (#14588). The one place that spells the type for a relation this export
 * writes; IFC2X3 has no such set, and its relations name one each
 * (`step-relation-splits.ts`).
 */
export function withPropertyDefinitions(slot: string, ids: readonly number[]): string {
  const unique = [...new Set(ids)];
  if (unique.length === 1) return `#${unique[0]}`;
  const members = `(${unique.map(id => `#${id}`).join(',')})`;
  const list = unwrapReferenceListSlot(slot);
  const typed = list !== null && unwrapStepListSlot(slot) === null;
  return typed ? `${list.leading}${members}${list.trailing}`
    : `${list?.leading ?? ''}${DEFINITION_SET}(${members})${list?.trailing ?? ''}`;
}

/** `slot` with a list of definitions, bare or typed, as {@link withPropertyDefinitions} writes it; any other value as it is. */
export function typedPropertyDefinitions(slot: string): string {
  const list = unwrapReferenceListSlot(slot);
  if (list === null) return slot;
  const ids = slotReferences(slot);
  return ids.length > 0 && ids.length === splitStepListBody(list.body).length ? withPropertyDefinitions(slot, ids) : slot;
}

/** The sets a list of references names, bare or typed, each once; `null` for any other value, an empty list and a list holding anything else. */
export function setMembers(slot: string): number[] | null {
  const list = unwrapReferenceListSlot(slot);
  if (list === null) return null;
  const ids = slotReferences(slot);
  return ids.length > 0 && ids.length === splitStepListBody(list.body).length ? [...new Set(ids)] : null;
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
