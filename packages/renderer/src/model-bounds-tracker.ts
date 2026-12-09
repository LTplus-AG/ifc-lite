/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single owner of the scene AABB that `Renderer` calls `modelBounds`
 * (issue #2425).
 *
 * The value was written from four unrelated concerns — point-cloud upload,
 * mesh load, annotation/alignment overlay upload, and the public
 * `setModelBounds` — and read by fit-to-view, `getDiagnostics()` and the
 * section-plane range. That co-ownership is what blocked the point-cloud and
 * 3D-overlay facades from moving out of `index.ts`: every bounds-mutating
 * method reached into a `Renderer` private field.
 *
 * What this class deliberately does NOT do is notify the camera. Every
 * mutating call site in `Renderer` follows the mutation with
 * `camera.setSceneBounds(...)`, but under three different policies:
 *
 *  - the point-cloud paths push unconditionally, so a scene that empties out
 *    clears the camera's bounds to `null`;
 *  - the overlay paths push only when the value is non-null, so an empty
 *    upload leaves the camera's previous bounds in place;
 *  - the public `setModelBounds()` does not push at all. Section rendering
 *    uses transient bounds and never writes to this tracker.
 *
 * Folding the notification in here would have to pick one of those, which is a
 * behaviour change. The pairing therefore stays at the call site, and callers
 * keep it atomic themselves.
 *
 * The tracked value is handed out by reference, not copied: `getModelBounds()`
 * is a live view (`apps/viewer` holds onto it across frames) and
 * `Camera.setSceneBounds` stores the reference it is given, so in-place
 * expansion is already visible to the camera without a fresh push. Copying
 * defensively here would change what both observers see.
 */

import { isUsableBounds } from './camera-guards.js';
import { drawableOrigin } from './renderable-coordinates.js';

/** World-space axis-aligned box, in the object shape `Renderer` exposes. */
export interface ModelBoundsBox {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
}

/** Tuple-shaped AABB, as produced by `PointCloudRenderer.getBounds()`. */
export interface TupleBounds {
    min: [number, number, number];
    max: [number, number, number];
}

/** Exact symmetric fallback box pre-seeded for zero-mesh renders. */
function isPlaceholderBounds(b: ModelBoundsBox): boolean {
    return b.min.x === -100 && b.min.y === -100 && b.min.z === -100
        && b.max.x === 100 && b.max.y === 100 && b.max.z === 100;
}

/**
 * Expand `current` to enclose `incoming`, or return `null` when `current`
 * already contains `incoming` on all three axes (or `incoming` is non-finite /
 * inverted). Replaces a missing or non-finite `current` box with `incoming`
 * rather than letting `Math.min`/`Math.max` perpetuate `NaN` (#12878).
 */
function expandBoundsIfNeeded(current: ModelBoundsBox | null, incoming: ModelBoundsBox): ModelBoundsBox | null {
    if (!isUsableBounds(incoming.min, incoming.max)) return null;
    if (!current || !isUsableBounds(current.min, current.max)) return incoming;
    if (
        current.min.x <= incoming.min.x && current.min.y <= incoming.min.y && current.min.z <= incoming.min.z
        && current.max.x >= incoming.max.x && current.max.y >= incoming.max.y && current.max.z >= incoming.max.z
    ) {
        return null;
    }
    return {
        min: {
            x: Math.min(current.min.x, incoming.min.x),
            y: Math.min(current.min.y, incoming.min.y),
            z: Math.min(current.min.z, incoming.min.z),
        },
        max: {
            x: Math.max(current.max.x, incoming.max.x),
            y: Math.max(current.max.y, incoming.max.y),
            z: Math.max(current.max.z, incoming.max.z),
        },
    };
}

/**
 * Where the tracker reads the scene from. Both are pulled lazily on every
 * call so the tracker can be constructed before the collaborators it reads
 * (`pointCloudRenderer` only exists after `init()`).
 */
export interface ModelBoundsSources {
    /** Aggregate AABB over batched mesh geometry, or null when there is none. */
    meshBounds(): ModelBoundsBox | null;
    /** Aggregate AABB over loaded point clouds, or null when there is none. */
    pointCloudBounds(): TupleBounds | null;
}

export class ModelBoundsTracker {
    private bounds: ModelBoundsBox | null = null;
    /** Tracks whether an overlay expand mutated `this.bounds` since the last camera sync. */
    private overlayExpandedSinceSync = false;

    constructor(private readonly sources: ModelBoundsSources) {}

    /** The live tracked AABB (not a copy), or null when nothing is loaded. */
    get(): ModelBoundsBox | null {
        return this.bounds;
    }

    /**
     * Decide what bounds (if any) an overlay sync must push to `Camera.setSceneBounds`.
     * Handles both aliased in-place mutation (`current === this.bounds`), placeholder
     * cube replacement, and distinct snapshot-seeded camera bounds without shrinking
     * them or firing redundant `Camera.setSceneBounds` invalidations (#12878).
     */
    resolveOverlayCameraBounds(current: ModelBoundsBox | null): ModelBoundsBox | null {
        const expanded = this.overlayExpandedSinceSync;
        this.overlayExpandedSinceSync = false;
        if (!this.bounds || !isUsableBounds(this.bounds.min, this.bounds.max)) return null;
        if (current === this.bounds) return expanded ? this.bounds : null;
        if (!current || !isUsableBounds(current.min, current.max) || isPlaceholderBounds(current)) return this.bounds;
        return expandBoundsIfNeeded(current, this.bounds);
    }

    /** Fold one finite point. The box exists only once a point has: a load
     * whose meshes were all skipped leaves no bounds, never a +/-Infinity box
     * that fit-to-view turns into a NaN camera (#12668). Returns true when the
     * box was created or grew on any axis. */
    private fold(x: number, y: number, z: number): boolean {
        const b = this.bounds;
        if (!b) { this.bounds = { min: { x, y, z }, max: { x, y, z } }; return true; }
        let grew = false;
        if (x < b.min.x) { b.min.x = x; grew = true; }
        if (y < b.min.y) { b.min.y = y; grew = true; }
        if (z < b.min.z) { b.min.z = z; grew = true; }
        if (x > b.max.x) { b.max.x = x; grew = true; }
        if (y > b.max.y) { b.max.y = y; grew = true; }
        if (z > b.max.z) { b.max.z = z; grew = true; }
        return grew;
    }

    /** Replace the tracked AABB outright. */
    set(bounds: ModelBoundsBox): void {
        this.bounds = bounds;
        this.overlayExpandedSinceSync = false;
    }

    /**
     * Recompute from scratch: mesh bounds as the baseline, then fold the
     * CURRENT point-cloud bounds on top.
     *
     * Folding only-up via {@link expandForPointClouds} is correct when point
     * cloud bounds grow but never shrinks them when an asset is removed,
     * leaving stale oversized extents until every point cloud is gone. Call
     * this from the remove / clear paths so bounds shrink correctly.
     */
    recompute(): void {
        const meshBounds = this.sources.meshBounds();
        const pcBounds = this.sources.pointCloudBounds();
        this.overlayExpandedSinceSync = false;

        if (!meshBounds && !pcBounds) {
            this.bounds = null;
            return;
        }
        this.bounds = meshBounds ?? {
            min: { x: pcBounds!.min[0], y: pcBounds!.min[1], z: pcBounds!.min[2] },
            max: { x: pcBounds!.max[0], y: pcBounds!.max[1], z: pcBounds!.max[2] },
        };
        if (meshBounds && pcBounds) {
            this.expandForPointClouds();
        }
    }

    /** Grow (never shrink) the tracked AABB to cover the loaded point clouds. */
    expandForPointClouds(): void {
        const pcBounds = this.sources.pointCloudBounds();
        if (!pcBounds) return;
        if (!this.bounds) {
            this.bounds = {
                min: { x: pcBounds.min[0], y: pcBounds.min[1], z: pcBounds.min[2] },
                max: { x: pcBounds.max[0], y: pcBounds.max[1], z: pcBounds.max[2] },
            };
            return;
        }
        const m = this.bounds;
        m.min.x = Math.min(m.min.x, pcBounds.min[0]);
        m.min.y = Math.min(m.min.y, pcBounds.min[1]);
        m.min.z = Math.min(m.min.z, pcBounds.min[2]);
        m.max.x = Math.max(m.max.x, pcBounds.max[0]);
        m.max.y = Math.max(m.max.y, pcBounds.max[1]);
        m.max.z = Math.max(m.max.z, pcBounds.max[2]);
    }

    /** Fold newly loaded mesh geometry into the tracked AABB. */
    updateFromMeshes(meshes: import('@ifc-lite/geometry').MeshData[], translationForModel?: (modelIndex: number) => readonly [number, number, number]): void {
        for (const mesh of meshes) {
            const positions = mesh.positions;
            // Positions are in the element's local frame (world = origin + position).
            // Model bounds are world-space, so fold the per-mesh origin. No-op when
            // origin is absent/[0,0,0]. Mirrors coordinate-handler.ts.
            const o = mesh.origin;
            const delta = translationForModel?.(mesh.modelIndex ?? 0);
            const ox = (o?.[0] ?? 0) + (delta?.[0] ?? 0), oy = (o?.[1] ?? 0) + (delta?.[1] ?? 0), oz = (o?.[2] ?? 0) + (delta?.[2] ?? 0);
            // The scene draws no mesh whose placed origin fails this rule (#12668).
            if (!drawableOrigin(ox, oy, oz)) continue;
            for (let i = 0; i < positions.length; i += 3) {
                const x = positions[i] + ox;
                const y = positions[i + 1] + oy;
                const z = positions[i + 2] + oz;
                if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) this.fold(x, y, z);
            }
        }
    }

    /** Walks a flat `[x,y,z,x,y,z,...]` vertex buffer and either initialises
     *  or expands the tracked AABB. Used by the annotation overlay upload
     *  paths so symbolic-only models can still be framed.
     *
     *  The geometry pipeline pre-seeds a placeholder `[-100, 100]` cube on
     *  every render when there are 0 meshes (so the section-plane slider
     *  always has a workable range). For an annotation-only model that
     *  fallback drowns out the much-smaller annotation cluster and a plain
     *  "expand" would no-op. We detect the placeholder by its exact symmetric
     *  signature and replace it with the actual annotation AABB instead. */
    expandWithFlatVertices(positions: Float32Array, stride: number): void {
        this.expandWithVertices(positions.length, stride, (index, axis) => positions[index + axis]);
    }

    /**
     * Fold one f32-local drawable through its f64 source anchor. Overlay
     * vertices must never be widened to absolute f32 just to update the scene
     * bounds: that would make camera framing disagree with the RTE draw.
     */
    expandWithAnchoredVertices(
        positions: Float32Array,
        origin: readonly [number, number, number],
        stride: number,
    ): void {
        this.expandWithVertices(positions.length, stride, (index, axis) => positions[index + axis] + origin[axis]);
    }

    private expandWithVertices(
        length: number,
        stride: number,
        coordinateAt: (index: number, axis: 0 | 1 | 2) => number,
    ): void {
        if (length === 0) return;
        // The placeholder (or any poisoned non-finite box) gives way at the first finite vertex.
        let replace = this.bounds !== null && (isPlaceholderBounds(this.bounds) || !isUsableBounds(this.bounds.min, this.bounds.max));
        let expanded = false;
        for (let i = 0; i + 2 < length; i += stride) {
            const x = coordinateAt(i, 0);
            const y = coordinateAt(i, 1);
            const z = coordinateAt(i, 2);
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
            if (replace) { this.bounds = null; replace = false; this.overlayExpandedSinceSync = true; }
            if (this.fold(x, y, z)) this.overlayExpandedSinceSync = true;
            expanded = true;
        }
        if (!expanded || !this.bounds) return;
        // Guarantee non-degenerate extent on every axis so camera frustums
        // don't collapse. 0.5 m margin matches what the section-plane fallback
        // uses in `Renderer`.
        for (const axis of ['x', 'y', 'z'] as const) {
            if (this.bounds.max[axis] - this.bounds.min[axis] < 1e-3) {
                this.bounds.max[axis] += 0.5;
                this.bounds.min[axis] -= 0.5;
                this.overlayExpandedSinceSync = true;
            }
        }
    }
}
