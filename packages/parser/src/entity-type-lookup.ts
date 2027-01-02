/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared internal type-lookup helpers for the legacy batch extractors
 * (`extractMaterials`, `extractClassifications`, `extractGeoreferencing`, and
 * their helpers).
 *
 * Callers pass `(entities, entitiesByType)` keyed either by canonical
 * PascalCase EXPRESS names (`IfcMaterial`) or by uppercase STEP names
 * (`IFCMATERIAL`, as `IfcParser.parse()` produces). These helpers use
 * two keyed lookups and reuse the ID array when only one spelling has IDs;
 * merging two non-empty arrays takes linear time.
 */

import type { IfcEntity } from './entity-extractor.js';

const EMPTY_IDS: readonly number[] = [];

/**
 * Return the express IDs registered for `typeName` in `entitiesByType`,
 * accepting both the given spelling (typically PascalCase) and its uppercase
 * STEP spelling. When both keys hold IDs, merges them in order without
 * dropping or duplicating any ID.
 */
export function getEntityIdsByType(
  entitiesByType: Map<string, number[]>,
  typeName: string,
): readonly number[] {
  const exact = entitiesByType.get(typeName);
  const upperKey = typeName.toUpperCase();
  const upper = upperKey === typeName ? undefined : entitiesByType.get(upperKey);

  if (!exact || exact.length === 0) return upper ?? EMPTY_IDS;
  if (!upper || upper.length === 0 || upper === exact) return exact;

  const seen = new Set<number>();
  const merged: number[] = [];
  for (let i = 0; i < exact.length; i++) {
    const id = exact[i];
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  }
  for (let i = 0; i < upper.length; i++) {
    const id = upper[i];
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  }
  return merged;
}

/**
 * True when `entity` is defined and its `type` matches `typeName` under either
 * PascalCase or uppercase STEP spelling. Not a type guard: a `false` only says
 * the name differs, so callers keep their own check for a missing entity.
 */
export function isEntityType(
  entity: IfcEntity | undefined,
  typeName: string,
): boolean {
  if (!entity || typeof entity.type !== 'string') return false;
  return entity.type === typeName || entity.type.toUpperCase() === typeName.toUpperCase();
}
