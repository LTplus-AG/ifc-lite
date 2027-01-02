/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SpatialNode } from '@ifc-lite/data';

/**
 * Elevations in metres for one spatial parent and one PlacementRelTo.
 * Read by the viewer and by the writer when it copies a storey (#15348).
 */
interface Floor {
  elevation: number;
  placement: { local: { x: number; y: number }; localZ: number; origin: { z: number } };
}

export const sameHeight = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-3;

/** What Elevation counts from at a shared origin. A real local lift always wins. */
export function placeholderDatum({ elevation, placement }: Floor, scope: readonly Floor[]): number | undefined {
  if (!sameHeight(placement.localZ, 0)) return undefined;
  const group = scope.filter(({ placement: other }) => sameHeight(other.localZ, 0)
    && sameHeight(other.local.x, placement.local.x) && sameHeight(other.local.y, placement.local.y));
  if (group.every(other => sameHeight(other.elevation, elevation))) return undefined;
  const z = placement.origin.z;
  if (group.some(other => sameHeight(other.elevation, 0))) return -z;
  if (group.some(other => sameHeight(other.elevation, z))) return 0;
  // Otherwise use the datum of the placed siblings if they agree on one.
  const [first, ...rest] = scope.filter(other => !sameHeight(other.placement.localZ, 0))
    .map(other => other.elevation - other.placement.origin.z);
  return first !== undefined && rest.every(value => sameHeight(value, first)) ? first : -z;
}

type VerticalPlacement = Pick<Floor['placement'], 'origin' | 'localZ'>;

/** World height of the frame a storey is placed in. */
const anchorZ = ({ origin, localZ }: VerticalPlacement) => origin.z - localZ;

/** The spatial parent of every container below the projects of the file (`spatialRoots`). */
export function spatialParents(roots: readonly SpatialNode[]): Map<number, number> {
  const parents = new Map<number, number>(), open = [...roots];
  for (let node = open.pop(); node; node = open.pop()) {
    for (const child of node.children) {
      if (parents.has(child.expressId)) continue;
      parents.set(child.expressId, node.expressId);
      open.push(child);
    }
  }
  return parents;
}

/** Height of a placeholder now: where the file puts it, plus what this session moved. */
export function placeholderHeight(parsed: Floor, datum: number, now: VerticalPlacement, elevation: number): number {
  // A re-level writes the same step to the placement and the Elevation: count it once.
  const own = sameHeight(elevation, parsed.elevation) ? now.localZ - parsed.placement.localZ : elevation - parsed.elevation;
  return parsed.elevation - datum + own + anchorZ(now) - anchorZ(parsed.placement);
}
