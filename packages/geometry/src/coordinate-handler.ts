/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Coordinate Handler - handles large coordinate systems by shifting to origin
 * 
 * AEC models often use real-world coordinates (UTM, survey coordinates) with
 * values like X: 500,000m, Y: 5,000,000m. This causes float precision issues.
 * 
 * Solution: Shift model to local origin (centroid) while preserving original
 * coordinates for export/queries.
 */

import type { MeshData } from './types.js';
import type { AABB, CoordinateInfo, Vec3 } from './coordinate-types.js';
import { finiteVec3, resolveWasmMetadataFrame, type RtcFrame } from './rtc-frame.js';
import { inferWasmRtcApplied } from './coordinate-rtc-policy.js';
import {
    MAX_REASONABLE_COORD,
    NORMAL_COORD_THRESHOLD_M,
    boundsNeedsShift,
    boundsRequireIncrementalShift,
    boundsWithinNormalThreshold,
    buildCoordinateInfo,
    calculateBoundsCentroid,
    calculateBoundsFast,
    calculateBoundsFiltered,
    createZeroBounds,
    expandBoundsInPlace,
    hasValidBounds,
    isBoundsPoisoned,
    offsetVec3,
    shiftBoundsBy,
    shiftPositionsInPlace,
} from './coordinate-bounds.js';
export type { AABB, CoordinateInfo, Vec3 } from './coordinate-types.js';
export { NORMAL_COORD_THRESHOLD_M } from './coordinate-bounds.js';

export class CoordinateHandler {
    private originShift: Vec3 = { x: 0, y: 0, z: 0 };
    // Maximum reasonable coordinate - 10,000 km covers any georeferenced building on Earth
    // Values beyond this are garbage/corrupted data (safety net)
    private readonly MAX_REASONABLE_COORD = MAX_REASONABLE_COORD;

    // For incremental processing
    private accumulatedBounds: AABB | null = null;
    private shiftCalculated: boolean = false;

    // Count of batches where the fast-path result failed `isBoundsPoisoned`
    // and `calculateBounds` fell back to the filtered slow path (#5210).
    // Recovery is silent by design — the corrupted vertex is filtered out,
    // not reported to the caller — so this is the only signal that the
    // mesher emitted a qualifying vertex at all. Surfaced on `CoordinateInfo`
    // via `getCurrentCoordinateInfo`/`getFinalCoordinateInfo`.
    private boundsRecoveryFallbackCount: number = 0;

    // Authoritative pre-pass state. Undefined is reserved for native producers
    // that cannot report their coordinate frame and therefore need inference.
    private wasmRtcApplied: boolean | undefined = undefined;
    // Sampling is a separate bounds policy: a validated near-origin WASM model
    // can use it even when the pre-pass authoritatively applied no RTC shift.
    private fastBoundsEligible: boolean = false;
    // Active threshold used by both bounds validation and position cleanup.
    private activeThreshold: number = MAX_REASONABLE_COORD;

    // World→render metadata supplied by the WASM pre-pass (issue #945). These
    // are reported on CoordinateInfo so external viewers can map externally-
    // resolved geometry (grids, survey points) into the render frame.
    //
    // `wasmRtcOffset` is the RTC offset (IFC Z-up, metres) the WASM mesh path
    // actually subtracted — `null` when no shift was applied (model within
    // Rust `LARGE_COORD_THRESHOLD_METERS`, 1km since #4934). Mirrors the value
    // the viewer captures from the `rtcOffset` streaming event, but populated
    // here without viewer-side patching. `lengthUnitScale` is the file-units→metres factor.
    private appliedWasmRtcOffset: Vec3 | null = null;
    private wasmRtcFrame: RtcFrame | undefined = undefined;
    private lengthUnitScale: number | undefined = undefined;
    private siteOrigin: Vec3 | undefined = undefined;

    /**
     * #5210: the fast path samples without the per-vertex filter, so its
     * per-batch result is checked once instead. A bound outside
     * MAX_REASONABLE_COORD (or non-finite) means a sampled vertex was garbage;
     * only a batch empty on EVERY axis is clean (a one-axis NaN is not empty).
     */
    private isBoundsPoisoned(b: AABB): boolean {
        return isBoundsPoisoned(b, this.MAX_REASONABLE_COORD);
    }

    /**
     * Calculate bounding box from all meshes (filtering out corrupted values)
     * @param meshes - Meshes to calculate bounds from
     * @param maxCoord - Optional max coordinate threshold (default: MAX_REASONABLE_COORD).
     *   NOTE: Not applied on the established sampling path (see below).
     */
    calculateBounds(meshes: MeshData[], maxCoord?: number): AABB {
        // PERF: Once the initial frame/bounds decision validates a producer,
        // sample instead of filtering every vertex (~380M Number.isFinite +
        // Math.abs calls avoided across 63.5M vertices). The sampled result is
        // checked once per batch (#5210): a poisoned batch is recomputed through
        // the filtered path and counted, so one garbage vertex costs one batch
        // instead of poisoning the accumulator for the rest of the load. The
        // recompute filters at MAX_REASONABLE_COORD, the criterion that tripped
        // it, so it drops only the garbage and keeps what the fast path keeps.
        if (this.fastBoundsEligible && this.shiftCalculated) {
            const sampled = this.calculateBoundsFast(meshes);
            if (!this.isBoundsPoisoned(sampled)) return sampled;
            this.boundsRecoveryFallbackCount++;
            maxCoord = this.MAX_REASONABLE_COORD;
        }

        return calculateBoundsFiltered(meshes, maxCoord ?? this.MAX_REASONABLE_COORD);
    }

    /**
     * Fast bounds calculation using vertex sampling.
     * Used after the initial coordinate-frame decision validates sampling.
     * Samples first and last vertex of each mesh instead of scanning all vertices.
     * For 208K meshes this is ~416K vertex checks vs 63.5M = ~150x faster.
     * Accuracy is excellent because meshes are localized objects.
     */
    private calculateBoundsFast(meshes: MeshData[]): AABB {
        return calculateBoundsFast(meshes);
    }

    /** Check if coordinate shift is needed */
    needsShift(bounds: AABB): boolean {
        return boundsNeedsShift(bounds);
    }

    /** Calculate centroid (center point) from bounds */
    calculateCentroid(bounds: AABB): Vec3 {
        return calculateBoundsCentroid(bounds);
    }

    /**
     * Shift positions in-place by subtracting origin shift
     * Corrupted values are set to 0 (center of shifted coordinate system)
     * @param positions - Position array to modify
     * @param shift - Origin shift to subtract
     * @param threshold - Optional threshold for valid coordinates (defaults to MAX_REASONABLE_COORD)
     */
    shiftPositions(positions: Float32Array, shift: Vec3, threshold?: number): void {
        shiftPositionsInPlace(positions, shift, threshold ?? this.MAX_REASONABLE_COORD);
    }

    /**
     * Shift bounds by subtracting origin shift
     */
    shiftBounds(bounds: AABB, shift: Vec3): AABB {
        return shiftBoundsBy(bounds, shift);
    }

    private buildInfo(originShift: Vec3, originalBounds: AABB, shiftedBounds: AABB, hasLargeCoordinates: boolean): CoordinateInfo {
        return buildCoordinateInfo(originShift, originalBounds, shiftedBounds, hasLargeCoordinates, this.boundsRecoveryFallbackCount, this.wasmMetadataProps());
    }

    private emptyCoordinateInfo(): CoordinateInfo {
        const zero = createZeroBounds();
        return this.buildInfo({ x: 0, y: 0, z: 0 }, zero, createZeroBounds(), false);
    }

    private accumulateBatchBounds(batchBounds: AABB): void {
        if (this.accumulatedBounds === null) {
            this.accumulatedBounds = batchBounds;
        } else {
            expandBoundsInPlace(this.accumulatedBounds, batchBounds);
        }
    }

    private shiftBatchPositions(meshes: MeshData[], shift: Vec3, threshold?: number): void {
        for (const mesh of meshes) {
            this.shiftPositions(mesh.positions, shift, threshold);
        }
    }

    /**
     * Process meshes: detect large coordinates and shift if needed
     */
    processMeshes(meshes: MeshData[]): CoordinateInfo {
        const emptyResult = this.emptyCoordinateInfo();

        if (meshes.length === 0) {
            return emptyResult;
        }

        // Calculate original bounds (filtering corrupted values)
        const originalBounds = this.calculateBounds(meshes);

        // Check if we got valid bounds
        if (!hasValidBounds(originalBounds)) {
            console.warn('[CoordinateHandler] No valid coordinates found in geometry');
            return emptyResult;
        }

        // Check if shift is needed (>10km from origin)
        if (!this.needsShift(originalBounds)) {
            // No shift needed - still shift by 0 to clean up corrupted vertices in-place
            const zeroShift = { x: 0, y: 0, z: 0 };
            this.shiftBatchPositions(meshes, zeroShift);
            return this.buildInfo(zeroShift, originalBounds, originalBounds, false);
        }

        // Calculate centroid as origin shift
        const centroid = this.calculateCentroid(originalBounds);
        this.originShift = centroid;
        this.shiftBatchPositions(meshes, centroid);
        return this.buildInfo(centroid, originalBounds, this.shiftBounds(originalBounds, centroid), true);
    }

    /**
     * World→render metadata for a returned {@link CoordinateInfo}: the
     * length-unit scale and the RTC offset the WASM mesh path actually
     * subtracted (see {@link setWasmMetadata}). `wasmRtcOffset` is attached
     * only when a shift was actually applied, so `wasmRtcOffset !== undefined`
     * keeps meaning "geometry re-based" for downstream federation / cache /
     * georeference consumers. The batch `processMeshes` path used to DROP
     * this metadata (only the incremental path attached it), so every sync
     * `process()` consumer read the re-based bounds as if they were absolute
     * — losing the site offset that georeferencing math needs (#2526).
     */
    private wasmMetadataProps(): Pick<CoordinateInfo, 'wasmRtcOffset' | 'wasmRtcFrame' | 'lengthUnitScale' | 'siteOrigin'> {
        return {
            ...(this.siteOrigin ? { siteOrigin: { ...this.siteOrigin } } : {}),
            ...(this.appliedWasmRtcOffset ? { wasmRtcOffset: { ...this.appliedWasmRtcOffset } } : {}),
            ...(this.wasmRtcFrame ? { wasmRtcFrame: { ...this.wasmRtcFrame } } : {}),
            ...(this.lengthUnitScale !== undefined ? { lengthUnitScale: this.lengthUnitScale } : {}),
        };
    }

    /** Convert local (shifted) coordinates back to world coordinates */
    toWorldCoordinates(localPos: Vec3): Vec3 { return offsetVec3(localPos, this.originShift, 1); }

    /** Convert world coordinates to local (shifted) coordinates */
    toLocalCoordinates(worldPos: Vec3): Vec3 { return offsetVec3(worldPos, this.originShift, -1); }

    /** Get current origin shift */
    getOriginShift(): Vec3 { return { ...this.originShift }; }

    /**
     * Process a batch using authoritative WASM metadata when available.
     *
     * Native buffer streaming and adaptive native processing have no pre-pass
     * decision and retain the legacy first-vertex vote. WASM callers set their
     * authoritative frame first through `setWasmMetadata`.
     */
    processMeshesIncremental(batch: MeshData[]): void {
        // Applied WASM RTC uses the stricter post-RTC validation threshold.
        // Known-not-applied and unknown native coordinates start broad.
        this.activeThreshold = this.wasmRtcApplied === true
            ? NORMAL_COORD_THRESHOLD_M
            : this.MAX_REASONABLE_COORD;
        this.accumulateBatchBounds(this.calculateBounds(batch, this.activeThreshold));

        // Calculate shift on first batch if needed
        if (!this.shiftCalculated && this.accumulatedBounds && hasValidBounds(this.accumulatedBounds)) {
            const centroid = this.calculateCentroid(this.accumulatedBounds);
            const requiresShift = boundsRequireIncrementalShift(this.accumulatedBounds, centroid);
            const withinThreshold = boundsWithinNormalThreshold(this.accumulatedBounds);
            const wasmRtcApplied = this.wasmRtcApplied
                ?? inferWasmRtcApplied(batch, NORMAL_COORD_THRESHOLD_M);

            if (wasmRtcApplied) {
                // Recalculate bounds excluding outliers (use stricter threshold)
                this.accumulatedBounds = this.calculateBounds(batch, NORMAL_COORD_THRESHOLD_M);
                this.activeThreshold = NORMAL_COORD_THRESHOLD_M;
            }

            // Check if shift is needed (>10km from origin) AND WASM didn't already apply RTC
            if (requiresShift && !wasmRtcApplied) {
                this.originShift = centroid;
            }

            // Keep the established WASM fast path independent of whether
            // RTC was actually needed. Unknown native producers retain the
            // legacy inference behavior; shifted data remains fully checked.
            this.fastBoundsEligible = wasmRtcApplied ||
                (this.wasmRtcApplied === false && !requiresShift && withinThreshold &&
                    this.originShift.x === 0 && this.originShift.y === 0 && this.originShift.z === 0);
            this.shiftCalculated = true;
        }

        // Apply shift to this batch (only if we determined shift is needed AND WASM didn't already apply)
        // Use the same threshold for vertex cleanup as was used for bounds calculation
        if (this.originShift.x !== 0 || this.originShift.y !== 0 || this.originShift.z !== 0) {
            this.shiftBatchPositions(batch, this.originShift, this.activeThreshold);
        }
    }

    /**
     * Fast incremental path for trusted native batches.
     *
     * Desktop native streaming already emits site-local coordinates, so the JS
     * layer does not need to re-run RTC detection, outlier filtering, or
     * position shifting for every vertex. We only need lightweight bounds
     * accumulation so the viewport can fit the camera while streaming.
     */
    processTrustedMeshesIncremental(batch: MeshData[]): void {
        const batchBounds = this.calculateBoundsFast(batch);
        if (!hasValidBounds(batchBounds)) {
            return;
        }

        this.accumulateBatchBounds(batchBounds);
        this.originShift = { x: 0, y: 0, z: 0 };
        this.fastBoundsEligible = true;
        this.shiftCalculated = true;
        this.activeThreshold = NORMAL_COORD_THRESHOLD_M;
    }

    /** Get current coordinate info (for incremental updates) */
    getCurrentCoordinateInfo(): CoordinateInfo | null {
        if (!this.accumulatedBounds || !hasValidBounds(this.accumulatedBounds)) {
            return null;
        }

        const hasLargeCoordinates =
            this.originShift.x !== 0 ||
            this.originShift.y !== 0 ||
            this.originShift.z !== 0;

        return this.buildInfo(
            this.originShift,
            this.accumulatedBounds,
            this.shiftBounds(this.accumulatedBounds, this.originShift),
            hasLargeCoordinates,
        );
    }

    /**
     * Get final coordinate info after incremental processing
     */
    getFinalCoordinateInfo(): CoordinateInfo {
        const current = this.getCurrentCoordinateInfo();
        if (current) {
            return current;
        }

        // Fallback to zero bounds if no valid bounds found
        return this.emptyCoordinateInfo();
    }

    /**
     * Record the world→render metadata the WASM pre-pass resolved for this
     * model (issue #945): the length-unit scale and the RTC offset the mesh
     * path actually subtracted. Pass `rtcOffset: null` when no shift was
     * applied. Surfaced on the returned {@link CoordinateInfo} so external
     * viewers can map externally-resolved geometry into the render frame.
     * Exact provenance is strict. For compatibility, a legacy two-argument
     * call with a non-finite offset remains non-throwing but publishes no
     * `wasmRtcFrame`.
     */
    setWasmMetadata(
        lengthUnitScale: number | undefined,
        rtcOffset: Vec3 | null,
        exactFrame?: RtcFrame,
        siteOrigin?: ArrayLike<number> | null,
    ): void {
        const frame = resolveWasmMetadataFrame(rtcOffset, exactFrame);
        this.lengthUnitScale = lengthUnitScale;
        this.siteOrigin = finiteVec3(siteOrigin);
        this.appliedWasmRtcOffset = rtcOffset ? { ...rtcOffset } : null;
        this.wasmRtcApplied = rtcOffset !== null;
        // Calling this setter explicitly asserts WASM provenance. Legacy
        // two-argument callers therefore get the deterministic frame implied
        // by a finite applied offset. Preserve the old non-throwing contract
        // for non-finite legacy input, but do not invent provenance for it.
        // Native/unknown paths never call the setter.
        this.wasmRtcFrame = frame;
    }

    /**
     * Reset incremental state (for new file)
     */
    reset(): void {
        this.accumulatedBounds = null;
        this.shiftCalculated = false;
        this.originShift = { x: 0, y: 0, z: 0 };
        this.wasmRtcApplied = undefined;
        this.fastBoundsEligible = false;
        this.activeThreshold = this.MAX_REASONABLE_COORD;
        this.appliedWasmRtcOffset = null;
        this.wasmRtcFrame = undefined;
        this.lengthUnitScale = undefined;
        this.siteOrigin = undefined;
        this.boundsRecoveryFallbackCount = 0;
    }
}
