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

/** Minimal relationship-graph surface {@link resolveOwningIfcProjectId} needs. */
export interface RelatedLookup {
  getRelated(entityId: number, relType: RelationshipType, direction: 'forward' | 'inverse'): number[];
}

/** A relationship kind and the direction it leads to the owner in. */
export type OwnershipLink = readonly [type: RelationshipType, direction: 'forward' | 'inverse'];

/**
 * The links from an object to what it belongs to, those of equal rank together
 * and the strongest first: its place, the whole it is a part of, its host, the
 * opening it fills, the objects a type defines, and the declaration in a
 * project. The geometry engine picks the project whose units it draws an
 * element in by the same ranks, and among equals takes the first relationship
 * in the file (`rust/core/src/project_units/per_project.rs`). `IfcRelNests` is
 * recorded under `Aggregates` too, but an edited relationship goes by its own name.
 */
export const OWNERSHIP_LINKS: readonly (readonly OwnershipLink[])[] = [
  [[RelationshipType.ContainsElements, 'inverse']],
  [[RelationshipType.Aggregates, 'inverse']],
  [[RelationshipType.Nests, 'inverse']],
  [
    [RelationshipType.VoidsElement, 'inverse'],
    [RelationshipType.ProjectsElement, 'inverse'],
    [RelationshipType.CoversBldgElements, 'inverse'],
    [RelationshipType.CoversSpaces, 'inverse'],
    [RelationshipType.AdheresToElement, 'inverse'],
  ],
  [[RelationshipType.FillsElement, 'inverse']],
  [[RelationshipType.DefinesByType, 'forward']],
  [[RelationshipType.Declares, 'inverse']],
];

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
 * Walks the entity's real spatial containment up to its own project:
 * `IfcRelContainedInSpatialStructure` (element → structure), then
 * `IfcRelAggregates` (child → parent, repeated to the project), with an
 * `IfcRelDefinesByType` (type → one of the objects it defines) hop for a
 * type entity that has no containment of its own. Containment is tried
 * first since it's the one-hop case for the common "element straight into
 * its storey" shape.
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
  const projectIds = entityIndex.byType.get('IFCPROJECT') || [];
  if (projectIds.length <= 1) return undefined;
  if (!relationships) return undefined;

  const projectIdSet = new Set(projectIds);
  const visited = new Set<number>();
  let current: number | undefined = expressId;

  // Terminates on any input: each pass either returns or adds `current` to
  // `visited`, and the next pass returns on a revisit — so a malformed file's
  // containment cycle ends the walk instead of spinning.
  while (current !== undefined) {
    if (projectIdSet.has(current)) return current;
    if (visited.has(current)) return undefined; // containment cycle
    visited.add(current);

    const containers = relationships.getRelated(current, RelationshipType.ContainsElements, 'inverse');
    if (containers.length > 0) {
      current = containers[0];
      continue;
    }
    const parents = relationships.getRelated(current, RelationshipType.Aggregates, 'inverse');
    if (parents.length > 0) {
      current = parents[0];
      continue;
    }
    // Resource-level entity with no containment of its own (e.g. a type
    // like IfcWallType): hop to an object it defines and keep walking.
    const definedObjects = relationships.getRelated(current, RelationshipType.DefinesByType, 'forward');
    if (definedObjects.length > 0) {
      current = definedObjects[0];
      continue;
    }
    return undefined;
  }
  return undefined;
}
