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
import { inferWasmRtcApplied, localMeshMajority } from './coordinate-rtc-policy.js';
import { scanInstancedShard } from './instanced-shard-bounds.js';
import { shiftGpuParametricBlob, shiftInstancedShard } from './encoded-geometry-shift.js';
import {
    MAX_REASONABLE_COORD,
    NORMAL_COORD_THRESHOLD_M,
    RTC_LOCAL_LIMIT_M,
    boundsNeedsShift,
    boundsRequireIncrementalShift,
    boundsWithin,
    buildCoordinateInfo,
    calculateBoundsCentroid,
    createEmptyBounds,
    createZeroBounds,
    expandBoundsInPlace,
    hasValidBounds,
    offsetVec3,
    scanBounds,
    shiftBoundsBy,
    shiftMeshInPlace,
    shiftPositionsInPlace,
    type BoundsScan,
} from './coordinate-bounds.js';
export type { AABB, CoordinateInfo, Vec3 } from './coordinate-types.js';
export { NORMAL_COORD_THRESHOLD_M } from './coordinate-bounds.js';

export class CoordinateHandler {
    private originShift: Vec3 = { x: 0, y: 0, z: 0 };
    // Maximum reasonable coordinate - 10,000 km covers any georeferenced building on Earth
    // Values beyond this are garbage/corrupted data (safety net)
    private readonly MAX_REASONABLE_COORD = MAX_REASONABLE_COORD;

    // For incremental processing
    // Two boxes over the same geometry: everything but garbage, and only what
    // lies within RTC_LOCAL_LIMIT_M. Both grow by plain unions, so neither
    // depends on batch order; `modelBounds` picks one of them (#14443).
    private allBounds: AABB = createEmptyBounds();
    private localBounds: AABB = createEmptyBounds();
    private shiftCalculated: boolean = false;

    // Count of flat batches and instanced shards that held a vertex outside MAX_REASONABLE_COORD
    // (#5210). The vertex is filtered out, not reported to the caller, so this
    // is the only signal that the mesher emitted one. Surfaced on `CoordinateInfo`.
    private boundsRecoveryFallbackCount: number = 0;

    // Authoritative pre-pass state. Undefined is reserved for native producers
    // that cannot report their coordinate frame and therefore need inference.
    private wasmRtcApplied: boolean | undefined = undefined;
    // The trusted native path: no reported frame, but known to be local already.
    private trustedLocal: boolean = false;
    // Meshes within NORMAL_COORD_THRESHOLD_M minus meshes at or beyond it, over all
    // batches of a producer that reports no frame. It chooses the box, not the shift.
    private localMeshLead: number = 0;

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
     * Calculate the bounding box over every vertex of all meshes (filtering out corrupted values)
     * @param meshes - Meshes to calculate bounds from
     * @param maxCoord - Max coordinate threshold (default: MAX_REASONABLE_COORD)
     */
    calculateBounds(meshes: MeshData[], maxCoord: number = this.MAX_REASONABLE_COORD): AABB {
        return scanBounds(meshes, maxCoord).bounds;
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

    /** The limits the next batch is scanned with: a model known not to be moved never reports the local box. */
    boundsLimits(): readonly number[] {
        return this.wasmRtcApplied === false
            ? [this.MAX_REASONABLE_COORD]
            : [this.MAX_REASONABLE_COORD, RTC_LOCAL_LIMIT_M];
    }

    /**
     * Grow both boxes by one scan and return its box. A model known not to be
     * moved never reports the local box, so nothing is read for it.
     */
    private accumulate(scan: (limit: number) => BoundsScan): AABB {
        const { bounds, dropped } = scan(this.MAX_REASONABLE_COORD);
        if (dropped) this.boundsRecoveryFallbackCount++;
        expandBoundsInPlace(this.allBounds, bounds);
        if (this.wasmRtcApplied === false) return bounds;
        // Only a batch that reaches past the limit needs a second pass.
        const local = !hasValidBounds(bounds) || boundsWithin(bounds, RTC_LOCAL_LIMIT_M)
            ? bounds
            : scan(RTC_LOCAL_LIMIT_M).bounds;
        expandBoundsInPlace(this.localBounds, local);
        return bounds;
    }

    /**
     * The model's box. A model that lies at the origin leaves out what lies at
     * or beyond RTC_LOCAL_LIMIT_M, unless all its geometry lies out there. That
     * is a model the WASM moved, trusted native output, or, where the producer
     * reports no frame, one with most of its meshes within
     * NORMAL_COORD_THRESHOLD_M, the threshold of the shift decision. After a
     * known move the box stays empty until local geometry or the end of the
     * load, so no camera is framed on a stray that arrived before the building.
     */
    private modelBounds(loadEnded: boolean): AABB {
        if (this.wasmRtcApplied === true && !loadEnded) return this.localBounds;
        const local = this.wasmRtcApplied === true || this.trustedLocal
            || (this.wasmRtcApplied === undefined && this.localMeshLead > 0);
        return local && hasValidBounds(this.localBounds) ? this.localBounds : this.allBounds;
    }

    /** Move a mesh by `-shift`, in place: in its `origin` when it has one, else in its vertices. */
    shiftMesh(mesh: MeshData, shift: Vec3): void {
        shiftMeshInPlace(mesh, shift, (positions, by) => this.shiftPositions(positions, by));
    }

    private shiftBatch(meshes: MeshData[], shift: Vec3): void {
        for (const mesh of meshes) this.shiftMesh(mesh, shift);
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
            this.shiftBatch(meshes, zeroShift);
            return this.buildInfo(zeroShift, originalBounds, originalBounds, false);
        }

        // Calculate centroid as origin shift
        const centroid = this.calculateCentroid(originalBounds);
        this.originShift = centroid;
        this.shiftBatch(meshes, centroid);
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
        const batchBounds = this.accumulate((limit) => scanBounds(batch, limit));
        if (this.wasmRtcApplied === undefined) this.localMeshLead += localMeshMajority(batch, NORMAL_COORD_THRESHOLD_M);

        // Decide the shift on the first batch that has usable flat geometry
        if (!this.shiftCalculated && hasValidBounds(batchBounds)) {
            const centroid = this.calculateCentroid(batchBounds);
            const looksLocal = this.wasmRtcApplied === undefined
                && inferWasmRtcApplied(batch, NORMAL_COORD_THRESHOLD_M);
            // Shift only when far from the origin AND WASM didn't already apply RTC
            if (!looksLocal && this.wasmRtcApplied !== true
                && boundsRequireIncrementalShift(batchBounds, centroid)) {
                this.originShift = centroid;
            }
            this.shiftCalculated = true;
        }

        if (this.isShifted()) this.shiftBatch(batch, this.originShift);
    }

    private isShifted(): boolean {
        return this.originShift.x !== 0 || this.originShift.y !== 0 || this.originShift.z !== 0;
    }

    /**
     * Grow the model's box by GPU-instanced occurrences, and shift them in
     * place like the flat meshes. They never become flat meshes, so without
     * this an element drawn only as instances is missing from the bounds.
     * They never cause a shift. Occurrences that come before the decision keep
     * the model where it is: nothing may move away from them later (#14861).
     */
    processInstancedShards(shards: readonly ArrayBuffer[]): void {
        // What an occurrence can lie inside without being read. The local box, where there is
        // one: with a stray in it, every later shard would need the second pass too.
        const known = this.wasmRtcApplied === false ? this.allBounds : this.localBounds;
        for (const shard of shards) {
            try {
                if (hasValidBounds(this.accumulate((limit) => scanInstancedShard(shard, limit, known)))) this.shiftCalculated = true;
                if (this.isShifted()) shiftInstancedShard(shard, this.originShift);
            } catch (err) {
                // The renderer skips an unreadable shard; it must not cost the batch its flat meshes.
                console.warn('[CoordinateHandler] unreadable instanced shard left out of the bounds:', err);
            }
        }
    }

    /** Shift GPU-parametric items in place like the occurrences above. The bounds do not cover them. */
    processGpuParametricBlobs(blobs: readonly ArrayBuffer[]): void {
        if (blobs.length === 0) return; // nothing has gone out, so the shift stays open
        this.shiftCalculated = true;
        if (this.isShifted()) for (const blob of blobs) shiftGpuParametricBlob(blob, this.originShift);
    }

    /**
     * Fast incremental path for trusted native batches.
     *
     * Desktop native streaming already emits site-local coordinates, so the JS
     * layer does not need to re-run RTC detection or position shifting. We only
     * need the bounds, so the viewport can fit the camera while streaming.
     */
    processTrustedMeshesIncremental(batch: MeshData[]): void {
        if (!hasValidBounds(this.accumulate((limit) => scanBounds(batch, limit)))) {
            return;
        }

        this.originShift = { x: 0, y: 0, z: 0 };
        this.trustedLocal = true;
        this.shiftCalculated = true;
    }

    /** Get current coordinate info (for incremental updates) */
    getCurrentCoordinateInfo(): CoordinateInfo | null {
        return this.coordinateInfo(false);
    }

    private coordinateInfo(loadEnded: boolean): CoordinateInfo | null {
        const bounds = this.modelBounds(loadEnded);
        if (!hasValidBounds(bounds)) return null;

        return this.buildInfo(
            this.originShift,
            // Copied: the accumulated boxes keep growing after this snapshot
            { min: { ...bounds.min }, max: { ...bounds.max } },
            this.shiftBounds(bounds, this.originShift),
            this.isShifted(),
        );
    }

    /**
     * Get final coordinate info after incremental processing
     */
    getFinalCoordinateInfo(): CoordinateInfo {
        const current = this.coordinateInfo(true);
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
        this.allBounds = createEmptyBounds();
        this.localBounds = createEmptyBounds();
        this.shiftCalculated = false;
        this.originShift = { x: 0, y: 0, z: 0 };
        this.wasmRtcApplied = undefined;
        this.trustedLocal = false;
        this.localMeshLead = 0;
        this.appliedWasmRtcOffset = null;
        this.wasmRtcFrame = undefined;
        this.lengthUnitScale = undefined;
        this.siteOrigin = undefined;
        this.boundsRecoveryFallbackCount = 0;
    }
}
