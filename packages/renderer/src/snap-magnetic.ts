/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Magnetic edge locking for `SnapDetector.detectMagneticSnap`: acquiring a lock on the nearest edge,
 * and keeping it (sliding along the edge, snapping to its corners) until the cursor escapes it.
 */

import type { Intersection, Vec3 } from './raycaster.js';
import { distance, vecEquals, closestPointOnEdgeWithT } from './snap-geometry-utils.js';
import type { MeshGeometryCache } from './snap-geometry-cache.js';
import type { SnapEdge } from './snap-edge-runs.js';
import { bestEdgeCandidate, detectCorner, type EdgeCandidate } from './snap-corner.js';
import { lerp } from './snap-project-edge.js';
import { SnapType, type EdgeLockInput, type MagneticSnapResult, type SnapTarget } from './snap-types.js';

// Magnetic snapping configuration constants
const MAGNETIC_CONFIG = {
  // Edge attraction zone = base radius × this multiplier
  EDGE_ATTRACTION_MULTIPLIER: 3.0,
  // Corner attraction zone = edge zone × this multiplier
  CORNER_ATTRACTION_MULTIPLIER: 2.0,
  // Confidence boost per connected edge at corner
  CORNER_CONFIDENCE_BOOST: 0.15,
  // Must move perpendicular × this factor to escape locked edge
  EDGE_ESCAPE_MULTIPLIER: 2.5,
};

/** A non-locked edge-lock result; `shouldRelease` tells the caller to drop any lock it holds. */
export function releasedEdgeLock(shouldRelease = true): MagneticSnapResult['edgeLock'] {
  return {
    edge: null,
    meshExpressId: null,
    edgeT: 0,
    shouldLock: false,
    shouldRelease,
    isCorner: false,
    cornerValence: 0,
  };
}

/** Whether `e` is the edge `v0`-`v1`, in either orientation. */
function sameEdge(e: { v0: Vec3; v1: Vec3 }, v0: Vec3, v1: Vec3): boolean {
  return (vecEquals(e.v0, v0) && vecEquals(e.v1, v1)) || (vecEquals(e.v0, v1) && vecEquals(e.v1, v0));
}

/**
 * Acquire a new edge lock near the hit: the closest visible edge (or, when the ray entered through a
 * section cut, the closest contour edge measured from that entry point), snapped to a corner when one
 * is in reach. Null when no edge is in reach.
 */
export function acquireEdgeLock(
  cache: MeshGeometryCache,
  intersection: Intersection,
  entry: Vec3 | null,
  worldSnapRadius: number,
  meshExpressId: number,
): MagneticSnapResult | null {
  const edgeRadius = worldSnapRadius * MAGNETIC_CONFIG.EDGE_ATTRACTION_MULTIPLIER;
  const cornerRadius = edgeRadius * MAGNETIC_CONFIG.CORNER_ATTRACTION_MULTIPLIER;

  // Find all nearby edges (filtered for visibility)
  const nearbyEdges: EdgeCandidate[] = [];
  const contourEdges: EdgeCandidate[] = [];

  for (const edge of cache.edges) {
    // A ray that entered through the section measures the contour from there.
    if (entry && edge.cut) {
      const result = closestPointOnEdgeWithT(entry, edge.v0, edge.v1);
      if (result.distance < edgeRadius) contourEdges.push({ edge, closestPoint: result.point, distance: result.distance, t: result.t });
      continue;
    }
    const result = closestPointOnEdgeWithT(intersection.point, edge.v0, edge.v1);
    if (result.distance < edgeRadius) {
      // Visibility check: edge should be on front-facing side
      // Compute vector from intersection point to edge closest point
      const toEdge = {
        x: result.point.x - intersection.point.x,
        y: result.point.y - intersection.point.y,
        z: result.point.z - intersection.point.z,
      };
      // Check if edge point is roughly on the visible side (dot with normal should be <= small positive)
      // Edges that are clearly behind the surface are filtered out
      const dotWithNormal = toEdge.x * intersection.normal.x + toEdge.y * intersection.normal.y + toEdge.z * intersection.normal.z;

      // Allow edges that are on the surface or slightly in front (tolerance for edge proximity)
      // Filter out edges that are clearly behind the intersected surface
      if (dotWithNormal <= edgeRadius * 0.5) {
        nearbyEdges.push({
          edge,
          closestPoint: result.point,
          distance: result.distance,
          t: result.t,
        });
      }
    }
  }

  // Pick the closest edge, with a geometric tiebreak: a plain distance sort
  // left equidistant candidates to array order, i.e. to wasm triangle
  // emission order (#2388's failure class).
  // The rim is nearer the viewer than anything seen past it inside the solid.
  const bestEdge = bestEdgeCandidate(contourEdges.length > 0 ? contourEdges : nearbyEdges);
  // No edge in reach: the detector falls back to faces and vertices.
  if (bestEdge === null) return null;

  // Check if we're at a corner (near a run endpoint or an interior junction)
  const cornerInfo = detectCorner(
    bestEdge.edge,
    bestEdge.t,
    cornerRadius,
    contourEdges.length > 0 && entry ? entry : intersection.point
  );

  // Determine snap target
  let snapTarget: SnapTarget;

  if (cornerInfo.isCorner && cornerInfo.vertex) {
    // Corner snap - snap to vertex
    const cornerVertex = cornerInfo.vertex;
    snapTarget = {
      type: SnapType.VERTEX,
      position: cornerVertex,
      expressId: meshExpressId,
      confidence: Math.min(1, 0.99 + cornerInfo.valence * MAGNETIC_CONFIG.CORNER_CONFIDENCE_BOOST),
      metadata: { vertices: [bestEdge.edge.v0, bestEdge.edge.v1] },
    };
  } else {
    // Edge snap - snap to closest point on edge
    snapTarget = {
      type: SnapType.EDGE,
      position: bestEdge.closestPoint,
      expressId: meshExpressId,
      confidence: 0.999 * (1.0 - bestEdge.distance / edgeRadius),
      metadata: { vertices: [bestEdge.edge.v0, bestEdge.edge.v1], edgeIndex: bestEdge.edge.index },
    };
  }

  // `edgeLock.isCorner` is restricted to ENDPOINT corners on purpose: its
  // only consumer encodes the ring position as `edgeT < 0.5`, a start/end
  // boolean that cannot place a mid-run junction (see `CornerInfo.atEndpoint`).
  // The junction keeps its exact vertex snap through `snapTarget` above.
  const cornerAtEnd = cornerInfo.isCorner && cornerInfo.atEndpoint;
  return {
    snapTarget,
    edgeLock: {
      edge: { v0: bestEdge.edge.v0, v1: bestEdge.edge.v1 },
      meshExpressId,
      edgeT: bestEdge.t,
      shouldLock: true,
      shouldRelease: false,
      isCorner: cornerAtEnd,
      cornerValence: cornerAtEnd ? cornerInfo.valence : 0,
    },
  };
}

/**
 * Maintain an existing edge lock - slide along edge or release if moved away. A contour lock is
 * measured from the ray's section `entry` point, like it was acquired; any other lock from the hit.
 */
export function maintainEdgeLock(
  hitPoint: Vec3,
  entry: Vec3 | null,
  currentLock: EdgeLockInput,
  cache: MeshGeometryCache,
  worldSnapRadius: number,
  meshExpressId: number
): MagneticSnapResult {
  if (!currentLock.edge) {
    return { snapTarget: null, edgeLock: releasedEdgeLock() };
  }

  const { v0, v1 } = currentLock.edge;
  const point = entry && cache.edges.some((e) => e.cut && sameEdge(e, v0, v1)) ? entry : hitPoint;

  // Project point onto the locked edge
  const result = closestPointOnEdgeWithT(point, v0, v1);

  // Calculate perpendicular distance (distance from point to edge line)
  const perpDistance = result.distance;

  // Calculate escape threshold based on lock strength
  const escapeMultiplier = MAGNETIC_CONFIG.EDGE_ESCAPE_MULTIPLIER * (1 + currentLock.lockStrength * 0.5);
  const escapeThreshold = worldSnapRadius * escapeMultiplier;

  // Check if we should release the lock
  if (perpDistance > escapeThreshold) {
    return { snapTarget: null, edgeLock: releasedEdgeLock() };
  }

  // Still locked - calculate position along edge
  const edgeT = Math.max(0, Math.min(1, result.t));

  // Check for corner at current position
  const cornerRadius = worldSnapRadius * MAGNETIC_CONFIG.EDGE_ATTRACTION_MULTIPLIER * MAGNETIC_CONFIG.CORNER_ATTRACTION_MULTIPLIER;

  // Find the matching edge in cache to recover its valences and junctions.
  // A locked edge always came from this cache, so the fallback below only
  // fires when the mesh changed under the lock: it carries no valence, which
  // means no corner snap until the lock re-acquires.
  const matchingEdge = cache.edges.find((e) => sameEdge(e, v0, v1));

  // `edgeT` runs along the LOCK's orientation, so a cache edge stored the
  // other way round has to be flipped before it is read - endpoints and
  // endpoint valences, AND every junction parameter: junction `t` was
  // computed along the cached run, so under a reversed lock a junction at
  // cached t = 0.2 sits at lock-space t = 0.8. Left unflipped, the real
  // junction lost its vertex snap and its mirror position claimed it.
  const flipped = matchingEdge !== undefined && !vecEquals(matchingEdge.v0, v0);
  const edgeForCorner: SnapEdge = matchingEdge
    ? (flipped
      ? {
        ...matchingEdge,
        v0: matchingEdge.v1,
        v1: matchingEdge.v0,
        v0Valence: matchingEdge.v1Valence,
        v1Valence: matchingEdge.v0Valence,
        // map + reverse keeps the list sorted ascending by `t`.
        junctions: matchingEdge.junctions.map((j) => ({ ...j, t: 1 - j.t })).reverse(),
      }
      : matchingEdge)
    : {
      v0, v1, index: -1, length: distance(v0, v1),
      v0Valence: 0, v1Valence: 0, junctions: [],
    };
  const cornerInfo = detectCorner(edgeForCorner, edgeT, cornerRadius, point);

  // Calculate snap position (on the edge)
  const snapPosition = lerp(v0, v1, edgeT);

  // Determine snap type
  let snapType: SnapType;
  let confidence: number;

  if (cornerInfo.isCorner && cornerInfo.vertex) {
    snapType = SnapType.VERTEX;
    confidence = Math.min(1, 0.99 + cornerInfo.valence * MAGNETIC_CONFIG.CORNER_CONFIDENCE_BOOST);
    // Snap to the exact corner vertex — an endpoint of the run, or an
    // interior junction the run was merged through.
    snapPosition.x = cornerInfo.vertex.x;
    snapPosition.y = cornerInfo.vertex.y;
    snapPosition.z = cornerInfo.vertex.z;
  } else {
    snapType = SnapType.EDGE;
    // Clamp confidence to 0-1 range (can go negative if perpDistance exceeds attraction radius)
    const rawConfidence = 0.999 * (1.0 - perpDistance / (worldSnapRadius * MAGNETIC_CONFIG.EDGE_ATTRACTION_MULTIPLIER));
    confidence = Math.max(0, Math.min(1, rawConfidence));
  }

  // Endpoint-only, for the same reason as in acquireEdgeLock: the ring
  // consumer cannot place a mid-run junction (see `CornerInfo.atEndpoint`).
  const cornerAtEnd = cornerInfo.isCorner && cornerInfo.atEndpoint;
  return {
    snapTarget: {
      type: snapType,
      position: snapPosition,
      expressId: meshExpressId,
      confidence,
      metadata: { vertices: [v0, v1] },
    },
    edgeLock: {
      edge: { v0, v1 },
      meshExpressId,
      edgeT,
      shouldLock: true,
      shouldRelease: false,
      isCorner: cornerAtEnd,
      cornerValence: cornerAtEnd ? cornerInfo.valence : 0,
    },
  };
}
