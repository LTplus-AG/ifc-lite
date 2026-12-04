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
 * - a candidate is withheld when every record naming it is skipped or
 *   withheld, so a set another kept record names is still written. A cycle
 *   among candidates keeps them.
 *
 * The drop planner (`PlannerGuids`) cannot see what is skipped, so it records
 * the GlobalId of every set a repeating type names as unknown
 * ({@link typeSetIds}). The Rust twin is `merged/type_sets.rs`.
 */

import { asSourceBytes, type IfcSourceBytes } from '@ifc-lite/parser';
import type { CompleteEntityIndex } from './entity-iteration.js';
import { HAS_PROPERTY_SETS, isPropertySetDefinition, isTypeObject } from './merged-content-key.js';
import { referencesOf } from './merged-orphan-shape.js';
import { readStepSlots } from './step-argument-parser.js';

/** What a type object's source record names in `HasPropertySets`. */
export function typeSetIds(record: string): number[] {
  const slot = readStepSlots(record)?.slots[HAS_PROPERTY_SETS];
  return slot === undefined ? [] : referencesOf(`#0=X(${slot})`);
}

/** The local ids of one later model that no written record would name: see the module header. */
export function withheldTypeSets(index: CompleteEntityIndex, source: Uint8Array | IfcSourceBytes, skipped: ReadonlySet<number>, rooted: ReadonlyMap<number, string>): number[] {
  const bytes = asSourceBytes(source);
  const text = (id: number) => { const ref = index.get(id)!; return bytes.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength); };
  const candidates = new Set<number>();
  for (const id of rooted.keys()) {
    if (!skipped.has(id) || !isTypeObject(index.get(id)!.type.toUpperCase())) continue;
    for (const set of typeSetIds(text(id))) {
      const ref = index.get(set);
      if (ref !== undefined && !skipped.has(set) && isPropertySetDefinition(ref.type.toUpperCase())) candidates.add(set);
    }
  }
  if (candidates.size === 0) return [];
  for (const id of candidates) { // grows while iterated: a breadth-first walk
    for (const next of referencesOf(text(id))) if (index.has(next) && !skipped.has(next) && !rooted.has(next)) candidates.add(next);
  }
  const namedBy = new Map<number, number[]>();
  for (const [id] of index) {
    for (const named of referencesOf(text(id))) {
      if (named === id || !candidates.has(named)) continue;
      const by = namedBy.get(named);
      if (by === undefined) namedBy.set(named, [id]);
      else by.push(id);
    }
  }
  const withheld = new Set<number>();
  for (let grew = true; grew;) {
    grew = false;
    for (const id of candidates) {
      if (withheld.has(id) || !namedBy.get(id)!.every(by => skipped.has(by) || withheld.has(by))) continue;
      withheld.add(id);
      grew = true;
    }
  }
  return [...withheld];
}
