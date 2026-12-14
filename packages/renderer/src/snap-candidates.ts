/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The snap candidates `SnapDetector` ranks: vertices, edges, faces and face centres near a hit, and
 * the priority + confidence ordering that picks the best of them.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { Raycaster, type Intersection, type Vec3 } from './raycaster.js';
import type { MeshGeometryCache } from './snap-geometry-cache.js';
import { distance } from './snap-geometry-utils.js';
import { SnapType, type SnapTarget } from './snap-types.js';

const segments = new Raycaster();

// Priority order: vertex > edge > face_center > face. POINT_CLOUD never
// reaches getBestSnapTarget (SnapDetector never produces it — RaycastEngine
// composes point-cloud snaps in afterwards, #1860) but the map must stay
// exhaustive over SnapType for the indexed lookup to type-check.
const SNAP_PRIORITY: Record<SnapType, number> = {
  [SnapType.VERTEX]: 4,
  [SnapType.EDGE]: 3,
  [SnapType.FACE_CENTER]: 2,
  [SnapType.FACE]: 1,
  [SnapType.POINT_CLOUD]: 0,
};

/**
 * Find vertices near point
 */
export function findVertices(mesh: MeshData, point: Vec3, radius: number, cache: MeshGeometryCache): SnapTarget[] {
  const targets: SnapTarget[] = [];

  // Find vertices within radius - ONLY when VERY close for smooth edge sliding
  for (const vertex of cache.vertices) {
    const dist = distance(vertex, point);
    // Only snap to vertices when within 20% of snap radius (very tight) to avoid sticky behavior
    if (dist < radius * 0.2) {
      targets.push({
        type: SnapType.VERTEX,
        position: vertex,
        expressId: mesh.expressId,
        confidence: 0.95 - dist / (radius * 0.2), // Lower than edges, only wins when VERY close
      });
    }
  }

  return targets;
}

/**
 * Find edges near point
 */
export function findEdges(mesh: MeshData, point: Vec3, radius: number, cache: MeshGeometryCache): SnapTarget[] {
  const targets: SnapTarget[] = [];

  // Use MUCH larger radius for edges - very forgiving, cursor "jumps" to edges
  const edgeRadius = radius * 3.0; // Tripled for easy detection

  // Find edges near point using cached data
  for (const edge of cache.edges) {
    const closestPoint = segments.closestPointOnSegment(point, edge.v0, edge.v1);
    const dist = distance(closestPoint, point);

    if (dist < edgeRadius) {
      // Edge snap - ABSOLUTE HIGHEST priority for smooth sliding along edges
      // Maximum confidence ensures edges ALWAYS win over vertices/faces
      targets.push({
        type: SnapType.EDGE,
        position: closestPoint,
        expressId: mesh.expressId,
        confidence: 0.999 * (1.0 - dist / edgeRadius), // Nearly perfect priority for edges
        metadata: { vertices: [edge.v0, edge.v1], edgeIndex: edge.index },
      });
    }
  }

  return targets;
}

/**
 * Find faces/planes near intersection
 */
export function findFaces(mesh: MeshData, intersection: Intersection, radius: number): SnapTarget[] {
  const targets: SnapTarget[] = [];

  // Add the intersected face
  targets.push({
    type: SnapType.FACE,
    position: intersection.point,
    normal: intersection.normal,
    expressId: mesh.expressId,
    confidence: 0.5, // Lower priority than vertices/edges
    metadata: { faceIndex: intersection.triangleIndex },
  });

  // Calculate face center (centroid of triangle). Positions are in the
  // element's local frame; the intersection point is world-space, so lift
  // each vertex by the per-mesh origin (world = origin + local).
  const positions = mesh.positions;
  const indices = mesh.indices;
  const ox = mesh.origin ? mesh.origin[0] : 0;
  const oy = mesh.origin ? mesh.origin[1] : 0;
  const oz = mesh.origin ? mesh.origin[2] : 0;

  if (indices) {
    const triIndex = intersection.triangleIndex * 3;
    const i0 = indices[triIndex] * 3;
    const i1 = indices[triIndex + 1] * 3;
    const i2 = indices[triIndex + 2] * 3;

    const v0: Vec3 = {
      x: positions[i0] + ox,
      y: positions[i0 + 1] + oy,
      z: positions[i0 + 2] + oz,
    };
    const v1: Vec3 = {
      x: positions[i1] + ox,
      y: positions[i1 + 1] + oy,
      z: positions[i1 + 2] + oz,
    };
    const v2: Vec3 = {
      x: positions[i2] + ox,
      y: positions[i2 + 1] + oy,
      z: positions[i2 + 2] + oz,
    };

    const center: Vec3 = {
      x: (v0.x + v1.x + v2.x) / 3,
      y: (v0.y + v1.y + v2.y) / 3,
      z: (v0.z + v1.z + v2.z) / 3,
    };

    const dist = distance(center, intersection.point);
    if (dist < radius) {
      targets.push({
        type: SnapType.FACE_CENTER,
        position: center,
        normal: intersection.normal,
        expressId: mesh.expressId,
        confidence: 0.7 * (1.0 - dist / radius),
        metadata: { faceIndex: intersection.triangleIndex },
      });
    }
  }

  return targets;
}

/**
 * Select best snap target based on confidence and priority
 */
export function getBestSnapTarget(targets: SnapTarget[]): SnapTarget | null {
  if (targets.length === 0) return null;

  // Sort by priority then confidence
  targets.sort((a, b) => {
    const priorityDiff = SNAP_PRIORITY[b.type] - SNAP_PRIORITY[a.type];
    if (priorityDiff !== 0) return priorityDiff;
    return b.confidence - a.confidence;
  });

  return targets[0];
}
