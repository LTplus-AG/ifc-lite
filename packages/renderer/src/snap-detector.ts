/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { Ray, Vec3, Intersection } from './raycaster.js';
import { distance, screenToWorldRadius } from './snap-geometry-utils.js';
import { buildGeometryCache, type MeshGeometryCache } from './snap-geometry-cache.js';
import { GeometryCacheBuild, cachedStepBuild, type StepBuild } from './snap-geometry-build.js';
import type { PickClipState } from './pick-types.js';
import { entityClip } from './section-exclusions.js';
import { ClippedGeometryViews, cutEntryPoint, planesFor, planesKey } from './snap-clip.js';
import { pointClipped } from './scene-raycaster.js';
import { SnapType, type EdgeLockInput, type MagneticSnapResult, type SnapOptions, type SnapTarget } from './snap-types.js';
import { findEdges, findFaces, findVertices, getBestSnapTarget } from './snap-candidates.js';
import { acquireEdgeLock, maintainEdgeLock, releasedEdgeLock } from './snap-magnetic.js';

export { SnapType } from './snap-types.js';
export type { SnapTarget, SnapOptions, EdgeLockInput, MagneticSnapResult } from './snap-types.js';

export class SnapDetector {
  private defaultOptions: SnapOptions = {
    snapToVertices: true,
    snapToEdges: true,
    snapToFaces: true,
    snapRadius: 0.1, // 10cm in world units (meters)
    screenSnapRadius: 20, // pixels
  };

  // Cache for processed mesh geometry (vertices and edges).
  // Invalidated via clearCache(), which is called by Renderer.destroy() and
  // RaycastEngine.clearCaches(). The cache holds WORLD-space geometry, and both
  // keys below stay stable across an in-place geometry edit (a flat mesh's
  // positions or an instanced occurrence's matrix being mutated by
  // translateMeshesForEntity / translateInstancedEntity). So callers must invoke
  // clearCaches() not only on model load/unload but also after any in-place
  // mutation (gizmo move, numeric move, exploded view) — otherwise snap keeps
  // serving the pre-edit geometry. This is identical for flat and instanced
  // meshes; instancing adds no new staleness window.
  //
  // Keyed via cacheKeyFor(): GPU-instanced occurrences use their per-occurrence
  // `occurrenceKey` (issue #1405); flat meshes use a content signature
  // (expressId + origin + buffer sizes + sampled vertices), because one entity
  // is often emitted as several flat sub-pieces sharing an expressId — keying on
  // expressId alone served the first piece's edges/vertices for every later one,
  // so snap lit up on a single piece of a multi-piece element.
  private geometryCache = new Map<string, MeshGeometryCache>();
  private clippedViews = new ClippedGeometryViews();
  // The clip a held edge lock was acquired under. A lock is a trimmed edge or a
  // contour of THAT clip, so it cannot outlive a section change.
  private lockClipKey = '';

  /**
   * Detect best snap target near cursor
   */
  detectSnapTarget(
    ray: Ray,
    meshes: MeshData[],
    intersection: Intersection | null,
    camera: { position: Vec3; fov: number },
    screenHeight: number,
    options: Partial<SnapOptions> = {}, accept?: (target: SnapTarget) => boolean,
  ): SnapTarget | null {
    const opts = { ...this.defaultOptions, ...options };

    if (!intersection) {
      return null;
    }

    const targets: SnapTarget[] = [];

    // Calculate world-space snap radius based on screen-space radius and distance
    const distanceToCamera = distance(camera.position, intersection.point);
    const worldSnapRadius = screenToWorldRadius(
      opts.screenSnapRadius,
      distanceToCamera,
      camera.fov,
      screenHeight
    );

    // Only check the intersected mesh for snap targets (performance optimization)
    // Checking all meshes was causing severe framerate drops with large models
    const intersectedMesh = meshes[intersection.meshIndex];
    if (intersectedMesh) {
      // Detect vertices
      if (opts.snapToVertices) {
        targets.push(...findVertices(intersectedMesh, intersection.point, worldSnapRadius, this.getGeometryCache(intersectedMesh)));
      }

      // Detect edges
      if (opts.snapToEdges) {
        targets.push(...findEdges(intersectedMesh, intersection.point, worldSnapRadius, this.getGeometryCache(intersectedMesh)));
      }

      // Detect faces
      if (opts.snapToFaces) {
        targets.push(...findFaces(intersectedMesh, intersection, worldSnapRadius));
      }
    }

    // Return best target
    return getBestSnapTarget(accept ? targets.filter(accept) : targets);
  }

  /**
   * Detect snap target with magnetic edge locking behavior
   * This provides the "stick and slide along edges" experience
   */
  detectMagneticSnap(
    ray: Ray,
    meshes: MeshData[],
    intersection: Intersection | null,
    camera: { position: Vec3; fov: number },
    screenHeight: number,
    currentEdgeLock: EdgeLockInput,
    options: Partial<SnapOptions> = {},
    clip?: PickClipState | null,
  ): MagneticSnapResult {
    const opts = { ...this.defaultOptions, ...options };

    // Default result when no intersection
    if (!intersection) {
      return { snapTarget: null, edgeLock: releasedEdgeLock() };
    }

    const intersectedMesh = meshes[intersection.meshIndex];
    if (!intersectedMesh) {
      return { snapTarget: null, edgeLock: releasedEdgeLock() };
    }

    const { cache, key: clipKey, entry } = this.visibleGeometry(intersectedMesh, clip, ray, intersection);
    const distanceToCamera = distance(camera.position, entry ?? intersection.point);
    const worldSnapRadius = screenToWorldRadius(
      opts.screenSnapRadius,
      distanceToCamera,
      camera.fov,
      screenHeight
    );

    const entity = entityClip(clip, intersectedMesh.expressId);
    // Vertices and edges come from the clipped view and FACE is the accepted hit; only a triangle's centroid can be cut away.
    const visible = (t: SnapTarget) => t.type !== SnapType.FACE_CENTER || !pointClipped(entity, t.position.x, t.position.y, t.position.z);

    // If edge snapping is disabled, skip edge logic entirely (and release any existing lock)
    if (!opts.snapToEdges) {
      return this.faceOrVertexSnap(intersectedMesh, intersection, worldSnapRadius, cache, opts, visible, true);
    }

    // Track whether we're releasing from a previous lock
    let wasLockReleased = false;

    // If we have an active edge lock, try to maintain it
    if (currentEdgeLock.edge && currentEdgeLock.meshExpressId === intersectedMesh.expressId && this.lockClipKey !== clipKey) {
      wasLockReleased = true;
    } else if (currentEdgeLock.edge && currentEdgeLock.meshExpressId === intersectedMesh.expressId) {
      const lockResult = maintainEdgeLock(
        intersection.point,
        entry,
        currentEdgeLock,
        cache,
        worldSnapRadius,
        intersectedMesh.expressId
      );

      if (!lockResult.edgeLock.shouldRelease) {
        // Still locked - return the sliding position
        return lockResult;
      }
      // Lock was released - continue to find new edges but remember we released
      wasLockReleased = true;
    }

    // No active lock or lock released - find best snap target with magnetic behavior
    const acquired = acquireEdgeLock(cache, intersection, entry, worldSnapRadius, intersectedMesh.expressId);
    if (acquired) {
      this.lockClipKey = clipKey;
      return acquired;
    }
    // No nearby edges - use best available snap (faces/vertices), propagating a release from maintainEdgeLock
    return this.faceOrVertexSnap(intersectedMesh, intersection, worldSnapRadius, cache, opts, visible, wasLockReleased);
  }

  /** The best face or vertex snap at the hit, with no edge lock. */
  private faceOrVertexSnap(
    mesh: MeshData,
    intersection: Intersection,
    worldSnapRadius: number,
    cache: MeshGeometryCache,
    opts: SnapOptions,
    visible: (target: SnapTarget) => boolean,
    shouldRelease: boolean,
  ): MagneticSnapResult {
    const targets: SnapTarget[] = [];
    if (opts.snapToFaces) {
      targets.push(...findFaces(mesh, intersection, worldSnapRadius));
    }
    if (opts.snapToVertices) {
      targets.push(...findVertices(mesh, intersection.point, worldSnapRadius, cache));
    }
    return {
      snapTarget: getBestSnapTarget(targets.filter(visible)),
      edgeLock: releasedEdgeLock(shouldRelease),
    };
  }

  /** Get or compute geometry cache for a mesh */
  getGeometryCache(mesh: MeshData): MeshGeometryCache {
    const key = this.cacheKeyFor(mesh);
    const cached = this.geometryCache.get(key);
    if (cached) return cached;

    const cache = buildGeometryCache(mesh);
    this.geometryCache.set(key, cache);
    return cache;
  }

  /** The same cache as `getGeometryCache`, built in bounded steps for the idle corner pipeline (#11504). */
  startGeometryCache(mesh: MeshData): StepBuild<MeshGeometryCache> {
    return cachedStepBuild(this.geometryCache, this.cacheKeyFor(mesh), () => new GeometryCacheBuild(mesh));
  }

  /** The mesh's snap geometry under `clip`, and the key naming that clip ('' when nothing clips it). */
  private visibleGeometry(
    mesh: MeshData, clip: PickClipState | null | undefined, ray: Ray, hit: Intersection,
  ): { cache: MeshGeometryCache; key: string; entry: Vec3 | null } {
    const planes = planesFor(mesh.expressId, clip);
    if (planes.length === 0) return { cache: this.getGeometryCache(mesh), key: '', entry: null };
    const view = this.clippedViews.get(mesh, this.cacheKeyFor(mesh), this.getGeometryCache(mesh), planes);
    return { cache: view, key: planesKey(planes), entry: cutEntryPoint(ray, view, planes, hit) };
  }

  /**
   * Stable cache key for a mesh's snap geometry.
   *
   * GPU-instanced occurrences carry an explicit per-occurrence `occurrenceKey`
   * (issue #1405). Flat meshes do not, and keying them on `expressId` alone is
   * wrong whenever ONE entity is emitted as several flat sub-pieces — mesh
   * fragmentation routinely splits an element into many `MeshData` pieces (e.g.
   * an IfcMechanicalFastener "Bolt assembly" of mapped items materialized as 24
   * pieces), and mapped copies share both `expressId` and local positions while
   * differing only in `origin`. Keying on `expressId` served the first piece's
   * vertices/edges for every other, so snap lit up on a single piece.
   *
   * So flat pieces key on a cheap content signature: `expressId` + per-piece
   * `origin` (distinguishes same-template copies at different placements) +
   * buffer sizes + sampled vertices (distinguishes distinct sub-pieces of one
   * element). Pieces whose world geometry is genuinely identical collapse to the
   * same key, which is correct (their snap geometry is the same).
   */
  private cacheKeyFor(mesh: MeshData): string {
    if (mesh.occurrenceKey !== undefined) return mesh.occurrenceKey;
    const p = mesh.positions;
    const n = p.length;
    const o = mesh.origin;
    const ox = o ? o[0] : 0, oy = o ? o[1] : 0, oz = o ? o[2] : 0;
    // middle vertex offset, aligned to a 3-float stride
    const mid = n >= 3 ? (Math.floor(n / 6) * 3) : 0;
    return `${mesh.expressId}:${n}:${mesh.indices?.length ?? 0}` +
      `:${ox},${oy},${oz}` +
      `:${p[0]},${p[1]},${p[2]}` +
      `:${p[mid]},${p[mid + 1]},${p[mid + 2]}` +
      `:${p[n - 3]},${p[n - 2]},${p[n - 1]}`;
  }

  /**
   * Clear geometry cache (call when meshes change)
   */
  clearCache(): void {
    this.geometryCache.clear();
    this.clippedViews.clear();
  }
}
