/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The property sets a later model's type leaves behind when it unifies by
 * GlobalId (#12648). A type's key leaves its sets' own GlobalIds out
 * (`merged-content-key.ts`), so a type whose sets only got new GlobalIds on
 * re-export unifies. The later type is not written, but its sets repeat no
 * GlobalId and were, with nothing naming them. They equal the earlier type's
 * sets when the content was compared; across a schema or unit they unify by
 * GlobalId alone and are left unreachable all the same.
 *
 * {@link withheldTypeSets} finds them for `planModel` to skip:
 * - the roots are the property set definitions a skipped type object names in
 *   `HasPropertySets`, and the non-rooted member targets (attributes past the
 *   `IfcRoot` header) of any skipped property/quantity set definition (#12718);
 * - the candidates are the roots and what they name, through records that are
 *   neither skipped, rooted, nor explicitly selected: an object a property
 *   names is kept as is. A skipped product's `ObjectPlacement` and
 *   `Representation` are not candidates: the kept product may adopt them
 *   after the plan (`SharedProductShapes`, #12265), and `finish` withholds
 *   them when it does not (#12290);
 * - a candidate is withheld unless a written record names it: one neither
 *   skipped, withheld, nor left out by `visibleOnly` (outside the closure, or
 *   a relationship whose subjects are all hidden). A set another written
 *   record names is still written, and so is what it names; a cycle among
 *   candidates that nothing written names is withheld.
 *
 * The drop planner (`PlannerGuids`) cannot see what is skipped, so it records
 * the GlobalId of every set a repeating type names as unknown
 * ({@link typeSetIds}). The Rust twin is `merged/type_sets.rs`.
 */

import type { IfcSourceBytes } from '@ifc-lite/parser';
import type { CompleteEntityIndex } from './entity-iteration.js';
import { getProductTypes } from './entity-type-sets.js';
import { HAS_PROPERTY_SETS, isPropertySetDefinition, isTypeObject } from './merged-content-key.js';
import { textOf } from './merged-content-guids.js';
import { isRelationshipType } from './merged-guid.js';
import { collectRefsInByteRange, filterHiddenRefsFromRelationshipLine } from './reference-collector.js';
import { readStepSlots } from './step-argument-parser.js';
import { refsOutsideStrings } from './step-subset-relations.js';

/** A `visibleOnly` export's closure, hidden products, and any explicitly isolated roots. */
export interface TypeSetVisibility {
  included: ReadonlySet<number>;
  hiddenProductIds: ReadonlySet<number>;
  selectedIds?: ReadonlySet<number> | null;
}

/** `IfcRoot` has 4 attributes (`GlobalId, OwnerHistory, Name, Description`); property-set members start at slot 4. */
const PSET_MEMBER_START = 4;
/** `IfcProduct.ObjectPlacement` and `.Representation`, the same slots in IFC2X3, IFC4 and IFC4X3. */
const PRODUCT_SHAPE_SLOTS = [5, 6];

/** What a type object's source record names in `HasPropertySets`. */
export function typeSetIds(record: string): number[] {
  const slot = readStepSlots(record)?.slots[HAS_PROPERTY_SETS];
  return slot === undefined ? [] : refsOutsideStrings(slot);
}

/** What a property/quantity set definition's source record names past its `IfcRoot` header (#12718). */
function psetMemberIds(record: string): number[] {
  const slots = readStepSlots(record)?.slots;
  if (slots === undefined) return [];
  const out: number[] = [];
  for (let i = PSET_MEMBER_START; i < slots.length; i++) out.push(...refsOutsideStrings(slots[i]));
  return out;
}

/** The local ids of one later model that no written record would name: see the module header. */
export function withheldTypeSets(
  index: CompleteEntityIndex,
  bytes: IfcSourceBytes,
  skipped: ReadonlySet<number>,
  rooted: ReadonlyMap<number, string>,
  visibility?: TypeSetVisibility | null,
  prunableTypes: ReadonlySet<number> = skipped,
): number[] {
  // Comment-aware, as the writer's remap is: an apostrophe in a comment must not hide a reference. Own id included.
  const refsOf = (id: number) => {
    const ref = index.get(id)!;
    return collectRefsInByteRange(bytes, ref.byteOffset, ref.byteLength);
  };
  const isSelected = (id: number) => Boolean(visibility?.selectedIds?.has(id) && !visibility.hiddenProductIds.has(id));
  const candidates = new Set<number>();
  for (const id of rooted.keys()) {
    if (visibility && !visibility.included.has(id)) continue;
    if (!prunableTypes.has(id)) continue;
    const type = index.get(id)!.type.toUpperCase();
    if (isTypeObject(type)) {
      for (const set of typeSetIds(textOf(bytes, index.get(id)!))) {
        const ref = index.get(set);
        const isSet = ref !== undefined && isPropertySetDefinition(ref.type.toUpperCase());
        if (isSet && !skipped.has(set) && !isSelected(set)) candidates.add(set);
      }
    } else if (isPropertySetDefinition(type)) {
      for (const member of psetMemberIds(textOf(bytes, index.get(id)!))) {
        if (index.has(member) && !skipped.has(member) && !rooted.has(member) && !isSelected(member)) candidates.add(member);
      }
    }
  }
  if (candidates.size === 0) return [];
  // What a written skipped product names as its shape or placement: `SharedProductShapes` decides those.
  const adoptable = new Set<number>();
  for (const id of rooted.keys()) {
    if (!skipped.has(id) || (visibility && !visibility.included.has(id)) || !getProductTypes().has(index.get(id)!.type.toUpperCase())) continue;
    const slots = readStepSlots(textOf(bytes, index.get(id)!))?.slots ?? [];
    for (const slot of PRODUCT_SHAPE_SLOTS) if (slots[slot] !== undefined) for (const ref of refsOutsideStrings(slots[slot])) adoptable.add(ref);
  }
  for (const id of adoptable) candidates.delete(id);
  for (const id of candidates) { // grows while iterated: a breadth-first walk
    for (const next of refsOf(id)) {
      if (index.has(next) && !skipped.has(next) && !rooted.has(next) && !isSelected(next) && !adoptable.has(next)) candidates.add(next);
    }
  }
  // Whether `renderEntity` writes a record it does not skip: in the closure, and a relationship not all of whose
  // subjects are hidden.
  const written = (id: number): boolean => {
    if (!visibility) return true;
    const ref = index.get(id)!;
    if (!visibility.included.has(id)) return false;
    if (!isRelationshipType(ref.type.toUpperCase())) return true;
    const hidden = (named: number) => visibility.hiddenProductIds.has(named) || !index.has(named);
    return filterHiddenRefsFromRelationshipLine(textOf(bytes, ref), hidden) !== null;
  };
  const namedBy = new Map<number, number[]>();
  for (const [id] of index) {
    if (skipped.has(id)) continue; // never written, so not scanned
    // Its own id, or naming itself, does not keep a candidate.
    const hits = refsOf(id).filter(named => named !== id && candidates.has(named));
    if (hits.length === 0 || !written(id)) continue;
    for (const named of hits) {
      const by = namedBy.get(named);
      if (by === undefined) namedBy.set(named, [id]);
      else by.push(id);
    }
  }
  // The greatest fixed point: start from every candidate, give back one a kept record names (#12718).
  const withheld = new Set(candidates);
  for (let shrank = true; shrank;) {
    shrank = false;
    for (const id of withheld) {
      if ((namedBy.get(id) ?? []).every(by => withheld.has(by))) continue;
      withheld.delete(id);
      shrank = true;
    }
  }
  return [...withheld];
}
