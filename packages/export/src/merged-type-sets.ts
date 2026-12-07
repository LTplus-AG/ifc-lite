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
 *   `HasPropertySets`;
 * - the candidates are the roots and what they name, through records that are
 *   neither skipped nor rooted: an object a property names is kept as is;
 * - a candidate is withheld when no record naming it is written: each is
 *   skipped, withheld, or left out by `visibleOnly` (outside the closure, or
 *   a relationship whose subjects are all hidden). A set another written
 *   record names is still written. A cycle among candidates keeps them.
 *
 * The drop planner (`PlannerGuids`) cannot see what is skipped, so it records
 * the GlobalId of every set a repeating type names as unknown
 * ({@link typeSetIds}). The Rust twin is `merged/type_sets.rs`.
 */

import { getInheritanceChainAcrossSchemas, type IfcSourceBytes } from '@ifc-lite/parser';
import type { CompleteEntityIndex } from './entity-iteration.js';
import { HAS_PROPERTY_SETS, isPropertySetDefinition, isTypeObject } from './merged-content-key.js';
import { textOf, type ModelOrigin, type RecordOrigin, type RecordSpan } from './merged-content-guids.js';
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

/** What a type object's source record names in `HasPropertySets`. */
export function typeSetIds(record: string): number[] {
  const slot = readStepSlots(record)?.slots[HAS_PROPERTY_SETS];
  return slot === undefined ? [] : refsOutsideStrings(slot);
}

/** Attribute index of the member-list slot for property/quantity containers, or -1. */
function memberListSlot(typeUpper: string): number {
  const chain = getInheritanceChainAcrossSchemas(typeUpper);
  if (chain.includes('IfcPropertySet')) return 4; // HasProperties
  if (chain.includes('IfcQuantitySet')) return 5; // Quantities (IfcElementQuantity)
  if (chain.includes('IfcComplexProperty')) return 3; // HasProperties
  if (chain.includes('IfcPhysicalComplexQuantity')) return 2; // HasQuantities
  return -1;
}

/** True when a type object's `HasPropertySets` contains an `IfcPropertyReferenceValue` with a non-`$` reference. */
function originHasUncomparedRef(origin: ModelOrigin, span: RecordSpan | undefined): boolean {
  if (span === undefined || !isTypeObject(span.type.toUpperCase())) return false;
  const queue = typeSetIds(textOf(origin.bytes, span));
  const visited = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const ref = origin.index.get(queue[i]);
    if (ref === undefined) continue;
    const typeUpper = ref.type.toUpperCase();
    const chain = getInheritanceChainAcrossSchemas(typeUpper);
    if (chain.includes('IfcPropertyReferenceValue')) {
      const slot = readStepSlots(textOf(origin.bytes, ref))?.slots[3];
      if (slot === undefined || refsOutsideStrings(slot).length > 0) return true;
      continue;
    }
    const listIdx = memberListSlot(typeUpper);
    if (listIdx < 0) continue;
    const slot = readStepSlots(textOf(origin.bytes, ref))?.slots[listIdx];
    if (slot === undefined) return true;
    for (const next of refsOutsideStrings(slot)) {
      if (!visited.has(next)) { visited.add(next); queue.push(next); }
    }
  }
  return false;
}

/** Whether either unified type carries an uncompared `IfcPropertyReferenceValue` reference (#12648). */
export function hasUncomparedTypeSetRef(earlier: RecordOrigin, laterOrigin: ModelOrigin, laterId: number): boolean {
  return originHasUncomparedRef(earlier.origin, earlier.span)
    || originHasUncomparedRef(laterOrigin, laterOrigin.index.get(laterId));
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
    if (!prunableTypes.has(id) || !isTypeObject(index.get(id)!.type.toUpperCase())) continue;
    for (const set of typeSetIds(textOf(bytes, index.get(id)!))) {
      const ref = index.get(set);
      const isSet = ref !== undefined && isPropertySetDefinition(ref.type.toUpperCase());
      if (isSet && !skipped.has(set) && !isSelected(set)) candidates.add(set);
    }
  }
  if (candidates.size === 0) return [];
  for (const id of candidates) { // grows while iterated: a breadth-first walk
    for (const next of refsOf(id)) if (index.has(next) && !skipped.has(next) && !rooted.has(next) && !isSelected(next)) candidates.add(next);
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
  const withheld = new Set<number>();
  for (let grew = true; grew;) {
    grew = false;
    for (const id of candidates) {
      if (withheld.has(id) || !(namedBy.get(id) ?? []).every(by => withheld.has(by))) continue;
      withheld.add(id);
      grew = true;
    }
  }
  return [...withheld];
}
