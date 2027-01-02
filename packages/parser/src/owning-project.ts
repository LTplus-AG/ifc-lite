/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Owning-`IFCPROJECT` resolution for a multi-project IFC file.
 *
 * Split out of unit-extractor.ts: this module's containment walk is a
 * self-contained concern (spatial-graph traversal) that {@link
 * resolveEntityLengthUnitScale} in unit-extractor.ts composes with unit
 * extraction, but does not itself need any of unit-extractor.ts's unit
 * tables or IFCUNITASSIGNMENT parsing.
 */

import type { EntityRef } from './types.js';
import { RelationshipType } from '@ifc-lite/data';
import { orderIdsByByteOffset } from './file-order.js';

/** The edges whose relating end places the related one. IfcRelNests is filed under Aggregates. */
const PLACING_EDGES = [
  RelationshipType.ContainsElements,
  RelationshipType.Aggregates,
  RelationshipType.VoidsElement,
  RelationshipType.FillsElement,
  RelationshipType.Declares,
] as const;

/** What an object without a place belongs to: its group, the item a structural activity acts on, the building a system serves. */
const GROUP_EDGES = [
  [RelationshipType.AssignsToGroup, 'inverse'],
  [RelationshipType.ConnectsStructuralActivity, 'inverse'],
  [RelationshipType.ServicesBuildings, 'forward'],
] as const;

/** Minimal relationship-graph surface {@link resolveOwningIfcProjectId} needs. */
export interface RelatedLookup {
  getRelated(entityId: number, relType: RelationshipType, direction: 'forward' | 'inverse'): number[];
}

/**
 * Resolve the express id of the `IFCPROJECT` that owns `expressId`, for files
 * that legitimately contain more than one `IFCPROJECT` — the shape
 * `MergedExporter`'s documented `auto` unit-reconciliation mode produces for
 * a federated merge of differently-unit'd models (see issue #1332). An
 * ordinary IFC file has exactly one `IFCPROJECT` by EXPRESS invariant, so
 * this is a no-op fast path there.
 *
 * `extractLengthUnitScale`/`extractProjectUnits` resolve the file's FIRST
 * `IFCPROJECT` only unless given an explicit `projectId`; every entity
 * belonging to a LATER project in a multi-project file was silently read
 * against the first project's units. Callers needing per-entity correctness
 * (both {@link resolveEntityLengthUnitScale} in unit-extractor.ts and
 * `@ifc-lite/ids`'s area/volume resolution, which needs the project id
 * itself rather than just a length scale) resolve this id first and pass it
 * on to `extractLengthUnitScale`/`extractProjectUnits`'s `projectId`
 * parameter.
 *
 * Climbs from the entity over every edge that places it in a project:
 * `IfcRelContainedInSpatialStructure`, `IfcRelAggregates` and `IfcRelNests`,
 * an opening to the element it voids, a filling to its opening, and
 * `IfcRelDeclares`. A project is never climbed through. When several projects
 * are reached, the one earliest in the file owns the entity, the same answer
 * the geometry gives (#14634). Only when none is reached does a type take the
 * project of the first object it defines (`IfcRelDefinesByType`), so the cost
 * does not depend on how many objects share the type. What still has none,
 * such as the members of a structural analysis model, takes the project its
 * group leads to.
 *
 * @returns The owning project's express id, or `undefined` when the file has
 *   zero or one `IFCPROJECT` (nothing to resolve) or the walk can't reach one
 *   (e.g. a resource-level entity with no containment, a cyclic/malformed
 *   graph). Callers should fall back to the file's default project on
 *   `undefined`, matching prior single-project behaviour.
 */
export function resolveOwningIfcProjectId(
  entityIndex: { byId: { get(expressId: number): EntityRef | undefined }; byType: Map<string, number[]> },
  relationships: RelatedLookup | undefined,
  expressId: number
): number | undefined {
  // @raw-entity-enumeration-ok file-level unit resolution checks the source projects; live entity membership is not inferred from this count
  const rawProjectIds = entityIndex.byType.get('IFCPROJECT') || [];
  if (rawProjectIds.length <= 1) return undefined;
  if (!relationships) return undefined;
  // @raw-entity-enumeration-ok byId supplies immutable source byteOffset so source IfcProject ids are ordered by file position
  const projectIds = orderIdsByByteOffset(rawProjectIds, entityIndex.byId);

  // Terminates on any input: an id joins `climbed` once, and `hop` only grows.
  let visited = new Set([expressId]);
  let climbed = [expressId];
  let grouped = false;
  let owner = -1;
  let next = 0;
  let hop = 0;
  const climb = (parents: readonly number[]): void => {
    for (const parent of parents) {
      if (visited.has(parent)) continue;
      visited.add(parent);
      climbed.push(parent);
    }
  };
  for (;;) {
    for (; next < climbed.length; next++) {
      const rank = projectIds.indexOf(climbed[next]);
      if (rank >= 0) {
        if (owner < 0 || rank < owner) owner = rank;
        continue;
      }
      for (const edge of PLACING_EDGES) climb(relationships.getRelated(climbed[next], edge, 'inverse'));
      if (grouped) for (const [edge, direction] of GROUP_EDGES) climb(relationships.getRelated(climbed[next], edge, direction));
    }
    if (owner >= 0) return projectIds[owner];
    if (grouped) return undefined;
    let defined: number | undefined;
    for (; hop < climbed.length && defined === undefined; hop++) {
      defined = relationships.getRelated(climbed[hop], RelationshipType.DefinesByType, 'forward')[0];
    }
    if (defined === undefined) {
      grouped = true;
      visited = new Set([expressId]);
      climbed = [expressId];
      next = 0;
      continue;
    }
    if (visited.has(defined)) continue;
    visited.add(defined);
    climbed.push(defined);
  }
}
