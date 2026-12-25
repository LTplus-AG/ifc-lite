/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { entityClip } from './section-exclusions.js';
/**
 * RaycastEngine - raycasting, BVH management and snap detection, composed into `Renderer`.
 * Textured enumeration is optional for existing custom SceneContents adapters.
 */

import { Camera } from './camera.js';
import { BVH } from './bvh.js';
import { isEntityVisible } from './entity-visibility.js';
import { Raycaster, type Intersection, type Ray } from './raycaster.js';
import { SnapDetector, type SnapTarget, type SnapOptions, type EdgeLockInput, type MagneticSnapResult } from './snap-detector.js';
import { RaycastFlatIndex, type RaycastScene } from './raycast-flat-index.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { PickClipState, PickOptions } from './types.js';
import { pointClipped } from './scene-raycaster.js';
import { CornerMarkerChannel } from './screen-corner-markers.js';
import { ScreenCornerIndex } from './snap-screen-corners.js';
import { visibilityProbe, withScreenCorner } from './raycast-screen-corner.js';
import type { SourceSnapCurve } from './source-curve-snap.js';
import { querySourceCurves } from './raycast-source-curve-query.js';
import type { CpuGeometryVisitor } from './cpu-geometry-visit.js';
import type { PointCloudRayProvider } from './raycast-point-cloud-query.js';
import { releasedEdgeLock } from './snap-magnetic.js';
import { withPointCloudSnap } from './raycast-point-cloud-snap.js';
import { RaycastInstancedIndex } from './raycast-instanced-pieces.js';
import { clearRaycasterTriangleCache, visitRaycasterTriangleCache } from './raycast-triangle-bvh.js';
export type { PointCloudRayProvider } from './raycast-point-cloud-query.js';
/** Below this many flat pieces a BVH costs more than testing them all. */
const BVH_THRESHOLD = 100;

export class RaycastEngine {
    private camera: Camera;
    private scene: RaycastScene;
    private canvas: HTMLCanvasElement;
    private raycaster: Raycaster;
    private snapDetector: SnapDetector;
    private flatIndex: RaycastFlatIndex;
    private instancedIndex: RaycastInstancedIndex;
    private lastRaycasterPickRevision: number | undefined;
    readonly cornerMarkers = new CornerMarkerChannel();
    private readonly unsubscribeEviction: (() => void) | void;
    private screenCorners = new ScreenCornerIndex();
    private pointCloudProvider: PointCloudRayProvider | null = null;
    private sourceSnapCurves: readonly SourceSnapCurve[] = [];
    /** Flat pieces read back for released geometry (#10264); empty when unused. */
    private readbackMeshes: readonly MeshData[] = [];
    private readonly readbackBvh = new BVH();
    private readbackBvhPieces: readonly MeshData[] | null = null;
    private cornerInventory: { resident: readonly MeshData[]; pieces: readonly MeshData[] } | null = null;
    /** The one ray they were prepared for: canvas point and view stamp at set time. */
    private readbackCoverage: { x: number; y: number; view: string } | null = null;
    /** Host state a ray's answer also depends on, folded into the view stamp (the renderer's pick-clip revision). */
    viewStampExtra: () => string = () => '';

    constructor(camera: Camera, scene: RaycastScene, canvas: HTMLCanvasElement) {
        this.camera = camera;
        this.scene = scene;
        this.canvas = canvas;
        this.raycaster = new Raycaster();
        this.snapDetector = new SnapDetector();
        this.flatIndex = new RaycastFlatIndex(scene, BVH_THRESHOLD);
        this.instancedIndex = new RaycastInstancedIndex(scene, BVH_THRESHOLD);
        this.unsubscribeEviction = scene.onHostEviction?.(() => this.clearCaches());
    }

    private visibilityFilter(options?: PickOptions): ((piece: MeshData) => boolean) | undefined {
        const hidden = options?.hiddenIds, isolated = options?.isolatedIds;
        if ((hidden == null || hidden.size === 0) && isolated == null) return undefined;
        return piece => isEntityVisible(piece.expressId, hidden, isolated);
    }

    /** Released geometry read back for an imminent raycast or snap (#10264), under the same visibility and clip
     *  rules as flat candidates; `null` clears. The host owns their lifetime and frame (`placeAppearanceSource`). */
    setReadbackMeshes(meshes: readonly MeshData[] | null, at?: { x: number; y: number }): void {
        const next = meshes ?? [];
        const unchanged = next.length === this.readbackMeshes.length
            && next.every((piece, i) => piece === this.readbackMeshes[i]);
        if (this.cornerInventory && !unchanged) {
            // Release the previous readback inventory and any pending idle build before its leases end.
            this.screenCorners.clear();
            this.cornerInventory = null;
            this.cornerMarkers.set(null);
        }
        if (!unchanged) {
            this.readbackBvh.clear();
            this.readbackBvhPieces = null;
            clearRaycasterTriangleCache(this.raycaster);
        }
        this.readbackMeshes = next;
        this.readbackCoverage = meshes && at ? { x: at.x, y: at.y, view: this.readbackViewKey() } : null;
    }

    /** Whether readback pieces (a neighbourhood only: another ray could pass an unfed front surface) answer (x, y):
     *  only the prepared ray, within a 1.5 CSS px radius, under the same view stamp. */
    readbackCovers(x: number, y: number): boolean {
        const at = this.readbackCoverage; // `<= 1.5`, so a NaN distance covers nothing; the view includes the viewport size
        return at !== null && Math.hypot(at.x - x, at.y - y) <= 1.5 && at.view === this.readbackViewKey();
    }

    /** Coverage's view stamp: the f64 ray inputs (pose, projection), the matrix, CSS viewport size and host extras. */
    readbackViewKey(): string {
        const v = this.cssViewport(), c = this.camera, at = (p: { x: number; y: number; z: number }) => `${p.x},${p.y},${p.z}`;
        return [at(c.getPosition()), at(c.getTarget()), at(c.getUp()), c.getProjectionMode(), c.getFOV(), c.getOrthoSize(),
            Array.from(c.getViewProjMatrix().m).join(','), `${v?.width ?? 0}x${v?.height ?? 0}`, this.viewStampExtra()].join('|');
    }

    private readbackForRay(at?: { x: number; y: number }): readonly MeshData[] {
        return this.readbackCoverage === null || (at && this.readbackCovers(at.x, at.y)) ? this.readbackMeshes : [];
    }

    private piecesForCorners(x: number, y: number): readonly MeshData[] {
        const resident = this.flatIndex.allPieces();
        const readback = this.readbackForRay({ x, y });
        if (!readback.length) return resident;
        if (this.cornerInventory?.resident !== resident) {
            const pieces = resident.length ? Array.from(new Set([...resident, ...readback])) : readback;
            this.cornerInventory = { resident, pieces };
        }
        return this.cornerInventory.pieces;
    }

    /** Flat candidates near the ray, plus ray-culled instanced occurrences. */
    private meshesForRay(options: PickOptions | undefined, ray: Ray, at?: { x: number; y: number }): MeshData[] {
        const pickRevision = this.scene.getPickGeometryRevision?.();
        if (pickRevision === undefined || pickRevision !== this.lastRaycasterPickRevision) {
            clearRaycasterTriangleCache(this.raycaster);
            this.lastRaycasterPickRevision = pickRevision;
        }
        const allMeshData = this.flatIndex.query(ray, this.visibilityFilter(options));
        const readback = this.readbackForRay(at);
        if (readback.length > BVH_THRESHOLD) {
            if (this.readbackBvhPieces !== readback) {
                this.readbackBvh.build(readback);
                this.readbackBvhPieces = readback;
            }
            for (const i of this.readbackBvh.getMeshesForRay(ray, readback)) {
                const piece = readback[i];
                if (isEntityVisible(piece.expressId, options?.hiddenIds, options?.isolatedIds)) allMeshData.push(piece);
            }
        } else {
            for (const piece of readback) {
                if (isEntityVisible(piece.expressId, options?.hiddenIds, options?.isolatedIds)) allMeshData.push(piece);
            }
        }
        this.instancedIndex.pushOnRay(ray, options, allMeshData);
        return allMeshData;
    }

    /**
     * The canvas's CSS-pixel size, the space the caller's x/y are in. Rays,
     * snap radii and point-snap tolerances are all authored in CSS pixels, so
     * everything here stays in that space rather than the drawing buffer's
     * device pixels (#5383). Null if the canvas rect has zero dimensions.
     */
    private cssViewport(): { width: number; height: number } | null {
        const rect = this.canvas.getBoundingClientRect();
        return rect.width === 0 || rect.height === 0 ? null : { width: rect.width, height: rect.height };
    }

    /**
     * Raycast into the scene to get precise 3D intersection point
     * This is more accurate than pick() as it returns the exact surface point
     *
     * Note: x, y are CSS pixel coordinates relative to the canvas element.
     * The ray is built in that same CSS space (see cssViewport).
     */
    raycastScene(
        x: number,
        y: number,
        options?: PickOptions & { snapOptions?: Partial<SnapOptions> },
        clip?: PickClipState | null,
    ): { intersection: Intersection; snap?: SnapTarget } | null {
        try {
            const viewport = this.cssViewport();
            if (!viewport) return null;

            // Create ray from screen coordinates
            const ray = this.camera.unprojectToRay(x, y, viewport.width, viewport.height);

            // Get all mesh data from scene
            const meshesToTest = this.meshesForRay(options, ray, { x, y });
            if (meshesToTest.length === 0) {
                return null;
            }

            // Perform raycasting
            const intersection = this.raycaster.raycast(ray, meshesToTest,
                hit => !pointClipped(entityClip(clip, hit.expressId), hit.point.x, hit.point.y, hit.point.z));

            if (!intersection) {
                return null;
            }

            // Detect snap targets if requested
            // Pass meshes near the ray to detect edges even when partially occluded
            let snapTarget: SnapTarget | undefined;
            if (options?.snapOptions) {
                const cameraPos = this.camera.getPosition();
                const cameraFov = this.camera.getFOV();

                // Pass meshes that are near the ray (from BVH or all meshes if BVH not used)
                // This allows detecting edges even when they're behind other objects
                snapTarget = this.snapDetector.detectSnapTarget(
                    ray,
                    meshesToTest, // Pass all meshes near the ray
                    intersection,
                    { position: cameraPos, fov: cameraFov },
                    viewport.height,
                    options.snapOptions, target => !pointClipped(entityClip(clip, target.expressId), target.position.x, target.position.y, target.position.z),
                ) || undefined;
            }

            return {
                intersection,
                snap: snapTarget,
            };
        } catch (error) {
            console.error('Raycast error:', error);
            return null;
        }
    }

    /**
     * Raycast with magnetic edge snapping behavior
     * This provides the "stick and slide along edges" experience
     *
     * Note: x, y are CSS pixel coordinates relative to the canvas element.
     * The ray is built in that same CSS space (see cssViewport).
     */
    raycastSceneMagnetic(
        x: number,
        y: number,
        currentEdgeLock: EdgeLockInput,
        options?: PickOptions & { snapOptions?: Partial<SnapOptions> },
        clip?: PickClipState | null,
    ): MagneticSnapResult & { intersection: Intersection | null } {
        try {
            const viewport = this.cssViewport();
            if (!viewport) {
                return {
                    intersection: null,
                    snapTarget: null,
                    edgeLock: releasedEdgeLock(),
                };
            }

            // Create ray from screen coordinates
            const ray = this.camera.unprojectToRay(x, y, viewport.width, viewport.height);

            // Get all mesh data from scene. Unlike before #1860, an empty
            // scene no longer short-circuits here — a point-cloud-only
            // model (no IFC mesh loaded at all) must still fall through
            // to the point-cloud query below instead of returning a hard
            // miss.
            const meshesToTest = this.meshesForRay(options, ray, { x, y });
            const unclipped = (hit: Intersection) => !pointClipped(entityClip(clip, hit.expressId), hit.point.x, hit.point.y, hit.point.z);

            const cameraPos = this.camera.getPosition();
            const cameraFov = this.camera.getFOV();

            let intersection: Intersection | null = null;
            let magneticResult: MagneticSnapResult = { snapTarget: null, edgeLock: releasedEdgeLock() };

            if (meshesToTest.length > 0) {
                // Same clip policy as raycastScene: what the section removed cannot be hit (#8659).
                intersection = this.raycaster.raycast(ray, meshesToTest, unclipped);

                // Use magnetic snap detection
                magneticResult = this.snapDetector.detectMagneticSnap(
                    ray,
                    meshesToTest,
                    intersection,
                    { position: cameraPos, fov: cameraFov },
                    viewport.height,
                    currentEdgeLock,
                    options?.snapOptions || {},
                    clip,
                );
            }

            const ordinaryTarget = magneticResult.snapTarget;
            magneticResult = withScreenCorner(this.screenCorners,
                { camera: this.camera, viewKey: () => [this.readbackViewKey(), this.scene.getPickGeometryRevision?.(), this.scene.getInstancedEntityRevision?.()].join('|'),
                  snapOccurrences: this.scene.snapOccurrences?.bind(this.scene), getPieces: () => this.piecesForCorners(x, y), snapDetector: this.snapDetector,
                  // Released geometry read back for the cursor ray alone cannot answer another ray: unknown, not a resident-only hit.
                  probe: visibilityProbe(this.camera, viewport, (probeRay, at) => this.readbackCoverage !== null && !this.readbackCovers(at.x, at.y) ? null
                      : this.raycaster.raycast(probeRay, this.meshesForRay(options, probeRay, at), unclipped)?.distance ?? null) },
                magneticResult, x, y, ray, viewport, options, clip, intersection);

            const source = querySourceCurves(this.sourceSnapCurves, magneticResult.snapTarget,
                this.camera, ray, x, y, viewport, options, clip);
            if (source) magneticResult = { snapTarget: source, edgeLock: releasedEdgeLock() };

            magneticResult = withPointCloudSnap(this.pointCloudProvider, magneticResult, {
                useTargetDepth: magneticResult.snapTarget !== ordinaryTarget || !!source,
                ray, intersection, options, clip, cameraFov, viewportHeight: viewport.height,
                orthoHalfHeight: this.camera.getProjectionMode() === 'orthographic' ? this.camera.getOrthoSize() : null,
            });

            const markers = options?.snapOptions?.screenCornerSnap;
            if (markers?.markers) this.cornerMarkers.publish(this.screenCorners, markers, x, y, this.readbackViewKey(), magneticResult.snapTarget);
            return {
                intersection,
                ...magneticResult,
            };
        } catch (error) {
            console.error('Magnetic raycast error:', error);
            return {
                intersection: null,
                snapTarget: null,
                edgeLock: releasedEdgeLock(),
            };
        }
    }

    /**
     * Invalidate BVH cache (call when geometry changes)
     */
    invalidateBVHCache(): void {
        this.invalidateRayIndex();
        this.screenCorners.clear();
        this.cornerMarkers.set(null);
    }

    /** A model was moved: the ray index and snap geometry are stale, the OTHER models' corner candidates are not. */
    modelMoved(modelIndex: number): void {
        this.invalidateRayIndex();
        this.snapDetector.clearCache();
        if (this.screenCorners.modelMoved(modelIndex)) this.cornerMarkers.set(null);
    }

    private invalidateRayIndex(): void {
        this.cornerInventory = null; this.readbackBvh.clear(); this.readbackBvhPieces = null;
        this.flatIndex.invalidate(); this.instancedIndex.invalidate();
        clearRaycasterTriangleCache(this.raycaster); this.lastRaycasterPickRevision = undefined;
    }

    /** Diagnostic (#10264): CPU geometry the raycast index and its BVH still reference. */
    visitCpuGeometry(visit: CpuGeometryVisitor): void {
        this.flatIndex.visitCpuGeometry(visit);
        this.instancedIndex.visitCpuGeometry(visit);
        visitRaycasterTriangleCache(this.raycaster, visit);
    }

    /** True when the flat index is warm; instances can still materialize per ray. */
    isCacheWarm(): boolean {
        return this.flatIndex.isWarm();
    }

    /** Release this engine before discarding it; create a new engine to resume picking. */
    dispose(): void {
        this.unsubscribeEviction?.();
        this.invalidateRayIndex();
        this.snapDetector.clearCache();
        this.screenCorners.clear();
        this.cornerMarkers.set(null);
        this.readbackMeshes = [];
        this.readbackBvh.clear();
        this.readbackBvhPieces = null;
        this.readbackCoverage = null;
        this.pointCloudProvider = null;
        this.sourceSnapCurves = [];
    }

    /** Get the raycaster for advanced usage. */
    getRaycaster(): Raycaster {
        return this.raycaster;
    }

    /** Get the snap detector for advanced usage. */
    getSnapDetector(): SnapDetector {
        return this.snapDetector;
    }

    /**
     * Renderer wires this once point clouds are initialised so the
     * measure tool can snap to scan points (#1860). Pass null to disable.
     */
    setPointCloudProvider(provider: PointCloudRayProvider | null): void {
        this.pointCloudProvider = provider;
    }

    /** Replace the selected, visible authored curves available to magnetic picking. */
    setSourceSnapCurves(curves: readonly SourceSnapCurve[]): void { this.sourceSnapCurves = [...curves]; }
    /**
     * Clear all caches (call when geometry changes)
     */
    clearCaches(): void {
        this.invalidateBVHCache();
        this.snapDetector.clearCache();
    }
}
