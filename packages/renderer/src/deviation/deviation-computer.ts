/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BIM ↔ scan deviation as a composed collaborator (issue #2425).
 *
 * Owns the whole deviation concern's state — the `DeviationPipeline`
 * and the BVH-reuse fingerprint — so the `Renderer` holds one field
 * instead of two and `computeDeviations` becomes a delegation. Nothing
 * outside this file reads either piece of state: the render loop, the
 * diagnostics counters and the bounds tracker are all untouched by it,
 * which is what makes this seam separable at all.
 *
 * The collaborator borrows (never owns) the device, the point-cloud
 * renderer and the scene — they arrive per call in `DeviationComputeContext`.
 */

import { DeviationPipeline } from './deviation-pipeline.js';
import { buildTriangleBVH } from './triangle-bvh.js';
import { exactPlacement } from '../pointcloud/point-cloud-placement.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { WebGPUDevice } from '../device.js';
import type { Scene } from '../scene.js';
import type { PointCloudRenderer } from '../pointcloud/point-cloud-renderer.js';
import type { PointCloudNode } from '../pointcloud/point-cloud-node.js';
import { readDeviationAssetStats, readDeviationDistances, type DeviationAssetStats } from './deviation-readback.js';
import type { DeviationDistances } from './deviation-statistics.js';

function hashWords(arr: Float32Array | Uint32Array | Uint16Array): string {
    let h = 0x811c9dc5;
    if (arr instanceof Float32Array) {
        const words = new Uint32Array(arr.buffer, arr.byteOffset, arr.length);
        for (let i = 0; i < words.length; i++) {
            h ^= words[i];
            h = Math.imul(h, 0x01000193);
        }
    } else {
        for (let i = 0; i < arr.length; i++) {
            h ^= arr[i];
            h = Math.imul(h, 0x01000193);
        }
    }
    return (h >>> 0).toString(16);
}

/**
 * Build a deterministic fingerprint of the BVH input mesh set so
 * `Renderer.computeDeviations` can skip the rebuild when the source
 * geometry hasn't changed. Hashes every vertex coordinate and index
 * alongside expressId / modelIndex / origin so remeshing a wall in place
 * (even keeping vertex 0, origin, IDs and buffer lengths identical)
 * always invalidates the cached BVH.
 */
function computeBvhFingerprint(meshes: ReadonlyArray<MeshData>): string {
    const parts: string[] = [String(meshes.length)];
    for (const m of meshes) {
        const id = m.expressId ?? -1;
        const mi = m.modelIndex ?? -1;
        const posLen = m.positions?.length ?? 0;
        const idxLen = m.indices?.length ?? 0;
        const posHash = m.positions ? hashWords(m.positions) : '0';
        const idxHash = m.indices ? hashWords(m.indices) : '0';
        parts.push(`${id}:${mi}:${posLen}:${idxLen}:${m.origin?.join(',') ?? ''}:${posHash}:${idxHash}`);
    }
    return parts.join('|');
}

/**
 * Aggregate every triangle source the scene exposes — individual
 * meshes (created on demand by picking / highlights) AND batched
 * meshes (the streaming geometry path's compact GPU buffers).
 * Both formats arrive as `MeshData`; the BVH builder doesn't care
 * which source they came from.
 */
function collectAllSceneMeshes(scene: Scene): MeshData[] {
    // The Scene keeps every CPU-side MeshData regardless of which
    // ingest path produced it (STEP / IFCx / GLB). One iteration
    // covers individual + batched + multi-piece + multi-model.
    // `forEachMeshData` deduplicates by identity so a colour-merged
    // batch is only added once even if it's indexed under multiple
    // contributor expressIds.
    const out: MeshData[] = [];
    scene.forEachMeshData((md) => {
        if (md.positions && md.positions.length > 0) out.push(md);
    });
    return out;
}

/** Tuning knobs for a single `DeviationComputer.compute` run. */
export interface DeviationComputeOptions {
    /** Clip range applied during compute. 0 → no clip. Default 1m. */
    maxRange?: number;
    forceRebuild?: boolean;
    /**
     * Explicit triangle meshes to build the BVH from instead of scanning
     * `scene.forEachMeshData(...)` (#14770). Used when flat meshes live
     * outside the Scene CPU map (reopened OPFS models or released geometry).
     */
    meshes?: ReadonlyArray<MeshData>;
    /**
     * Reuse the already-uploaded GPU BVH and its anchor without re-collecting
     * scene meshes (used by COPC LOD chunk refreshes when only scan chunks
     * changed). Ignored when `forceRebuild` or `meshes` is passed or no BVH
     * has been uploaded yet.
     */
    reuseBvh?: boolean;
}

/**
 * Everything the compute pass borrows from the `Renderer` for the
 * duration of one call. None of it is retained.
 */
export interface DeviationComputeContext {
    device: WebGPUDevice;
    scene: Scene;
    pointCloudRenderer: PointCloudRenderer | null;
    requestRender: () => void;
}

/** Metadata a completed deviation pass reports back to the UI. */
export interface DeviationComputeResult {
    bvhTriangles: number;
    bvhNodes: number;
    chunksProcessed: number;
    pointsProcessed: number;
    bounds: { min: [number, number, number]; max: [number, number, number] } | null;
    suggestedHalfRange: number;
}

/**
 * Owns the deviation compute pipeline and its BVH cache.
 *
 * Lifecycle mirrors the `Renderer`'s: `init()` on device creation,
 * `destroy()` before the device goes away.
 */
export class DeviationComputer {
    private pipeline: DeviationPipeline | null = null;
    private computedBuffers: WeakSet<GPUBuffer> | null = null;
    /**
     * Cache of which mesh-set the BVH was built from. We rebuild on
     * `computeDeviations` only when the cached "fingerprint" misses,
     * so re-running deviation against the same model is a fast
     * dispatch — the BVH is multi-second on big BIMs and we don't
     * want to pay that on every slider drag.
     */
    private bvhFingerprint: string | null = null;
    private bvhAnchor: [number, number, number] = [0, 0, 0];
    /** Bumped exclusively by explicit model replacement (`loadGeometry(..., { replace: true })`). */
    private replaceGeneration = 0;

    /**
     * Create the compute pipeline for the BIM↔scan deviation heatmap.
     * Lazily owns the per-triangle BVH GPU buffers; idle until the
     * first `compute` call.
     *
     * Idempotent: a second `init()` without an intervening `destroy()`
     * tears down the previous pipeline (releasing its GPU buffers
     * instead of orphaning them) and clears `bvhFingerprint`. Without
     * this, the stale fingerprint would match the next `compute()`
     * call's input, skip re-uploading the BVH into the NEW pipeline,
     * and `dispatch()` would silently no-op every chunk (no BVH
     * uploaded) — reporting a plausible-looking deviation of zero
     * instead of failing loudly.
     */
    init(device: GPUDevice): void {
        this.pipeline?.destroy();
        this.pipeline = new DeviationPipeline(device);
        this.bvhFingerprint = null;
        this.bvhAnchor = [0, 0, 0];
        this.computedBuffers = null;
    }

    /** On-demand GPU readback; each row belongs to one scan asset. */
    async readAssetStats(ctx: DeviationComputeContext): Promise<DeviationAssetStats[]> {
        return this.readComputed(ctx, readDeviationAssetStats);
    }

    /** Every computed point's signed distance, grouped by scan asset (#6872). */
    async readDistances(ctx: DeviationComputeContext): Promise<DeviationDistances> {
        return this.readComputed(ctx, readDeviationDistances);
    }

    private async readComputed<T>(
        ctx: DeviationComputeContext,
        read: (device: GPUDevice, nodes: Iterable<PointCloudNode>, wasComputed: (buffer: GPUBuffer) => boolean) => Promise<T>,
    ): Promise<T> {
        const computed = this.computedBuffers;
        if (!computed || !ctx.pointCloudRenderer) {
            throw new Error('No completed deviation run to read back.');
        }
        const result = await read(
            ctx.device.getDevice(), ctx.pointCloudRenderer.getInternalNodes(),
            (buffer) => computed.has(buffer),
        );
        if (this.computedBuffers !== computed) {
            throw new Error('Deviation results changed during readback. Recompute and try again.');
        }
        return result;
    }

    /**
     * Compute BIM ↔ scan deviation for every loaded point cloud asset.
     *
     * Walks every triangle in the scene (individual + batched meshes,
     * regardless of which IFC ingest path produced them — STEP, IFCx,
     * GLB, or federated combinations), builds a per-triangle BVH on
     * the GPU, then runs a closest-point compute pass per chunk that
     * writes signed distance into each chunk's deviation buffer.
     *
     * Returns metadata so the UI can populate a histogram + auto-range:
     * the per-asset point count, the suggested ±range from the 95th
     * percentile, and the bbox the BVH was built from.
     *
     * Idempotent: re-running with the same mesh set reuses the GPU
     * BVH (the BVH build dominates wall time on big BIMs). Pass
     * `forceRebuild: true` to invalidate.
     */
    async compute(
        opts: DeviationComputeOptions,
        ctx: DeviationComputeContext,
    ): Promise<DeviationComputeResult> {
        if (!this.pipeline || !ctx.pointCloudRenderer) {
            throw new Error('Renderer not initialised — call init() first.');
        }
        const replaceGen = this.replaceGeneration;
        this.computedBuffers = null;
        const nodes = Array.from(ctx.pointCloudRenderer.getInternalNodes());
        let anchor: [number, number, number];
        if (opts.reuseBvh && !opts.forceRebuild && !opts.meshes && this.bvhFingerprint !== null) {
            anchor = this.bvhAnchor;
        } else {
            const meshes = opts.meshes
                ? opts.meshes.filter((md) => md.positions && md.positions.length > 0)
                : collectAllSceneMeshes(ctx.scene);
            // One shared frame keeps both points and triangles small (#10094
            // item 1). It is anchored on the meshes, so it moves only with them
            // (and the BVH cache with it), not with cloud order or streaming: the
            // first mesh's f64 origin; a mesh without one is absolute already.
            const origin = meshes.find((mesh) => mesh.origin)?.origin;
            anchor = origin ? [origin[0], origin[1], origin[2]] : [0, 0, 0];
            // Fingerprint folds in per-mesh expressId / modelIndex /
            // positions length / triangle count, so two distinct meshes
            // that happen to share an aggregate position-length total
            // can't alias each other. A federation reload that swaps one
            // model for another with the same total triangle count would
            // otherwise reuse the previous BVH and report wrong distances.
            // The anchor is a mesh origin, which the fingerprint already covers.
            const fingerprint = computeBvhFingerprint(meshes);
            if (opts.forceRebuild || fingerprint !== this.bvhFingerprint) {
                const bvh = buildTriangleBVH(meshes, { anchor });
                this.pipeline.uploadBvh(bvh);
                this.bvhFingerprint = fingerprint;
                this.bvhAnchor = anchor;
            } else {
                anchor = this.bvhAnchor;
            }
        }
        const stats = this.pipeline.getBvhStats();
        const maxRange = opts.maxRange ?? 1.0;

        // Encode every chunk into a single command submit so the GPU
        // can pipeline the dispatches without a CPU round-trip per
        // chunk. Histogram readback is a follow-up — for v1 we emit
        // the deviation buffers and let the splat shader visualise.
        const encoder = ctx.device.getDevice().createCommandEncoder({ label: 'pointcloud-deviation' });
        let chunksProcessed = 0;
        let pointsProcessed = 0;
        const computedBuffers = new WeakSet<GPUBuffer>();
        for (const node of nodes) {
            const model = exactPlacement(node) ?? new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
            for (let axis = 0; axis < 3; axis++) model[12 + axis] -= anchor[axis];
            const relativeModel = new Float32Array(model);
            for (const chunk of node.chunks) {
                const ok = this.pipeline.dispatch(encoder, {
                    positionsBuffer: chunk.vertexBuffer,
                    deviationsBuffer: chunk.deviationBuffer,
                    pointCount: chunk.pointCount,
                    maxRange,
                    // Preserve #1804 alignment, but in the BVH's shared local
                    // frame: never narrow a map-grid translation first.
                    model: relativeModel,
                });
                if (ok) {
                    chunksProcessed++;
                    pointsProcessed += chunk.pointCount;
                    computedBuffers.add(chunk.deviationBuffer);
                }
            }
        }
        ctx.device.getDevice().queue.submit([encoder.finish()]);
        try {
            // Wait until the GPU finishes the dispatches before resolving.
            // Otherwise the caller's "compute done" callback fires before
            // the deviation buffers are actually populated.
            await ctx.device.getDevice().queue.onSubmittedWorkDone();
        } finally {
            // The GPU is done reading each chunk's params uniform — free
            // them. Must run even when the await above rejects (e.g. the
            // device is lost mid-submit): the transient params buffers
            // were already created and pushed onto `transientParamsBuffers`
            // above, so skipping this on the rejection path would leak
            // them.
            this.pipeline.releaseTransientParams();
        }
        if (this.replaceGeneration !== replaceGen) {
            const abortError = new Error('Model was replaced while deviation calculation was running.');
            abortError.name = 'AbortError';
            throw abortError;
        }
        this.computedBuffers = computedBuffers;
        ctx.requestRender();

        // Suggest a default half-range = max(0.01m, max-extent / 1000).
        // Tighter than the maxRange clip; gives the user a reasonable
        // starting slider position without a histogram readback.
        const bb = stats.bounds;
        const suggestedHalfRange = bb
            ? Math.max(0.01, Math.max(
                bb.max[0] - bb.min[0],
                bb.max[1] - bb.min[1],
                bb.max[2] - bb.min[2],
              ) / 1000)
            : 0.05;

        return {
            bvhTriangles: stats.triangleCount,
            bvhNodes: stats.nodeCount,
            chunksProcessed,
            pointsProcessed,
            // Metadata remains in world/render coordinates for callers.
            bounds: bb && stats.triangleCount > 0 ? {
                min: [bb.min[0] + anchor[0], bb.min[1] + anchor[1], bb.min[2] + anchor[2]],
                max: [bb.max[0] + anchor[0], bb.max[1] + anchor[1], bb.max[2] + anchor[2]],
            } : bb,
            suggestedHalfRange,
        };
    }

    /**
     * Synchronously invalidate cached model-to-scan deviations and abort any
     * in-flight `compute()` when the model is explicitly replaced (#16138).
     * Never throws; GPU buffer release runs separately in `releaseGpuForReplace`.
     */
    invalidateLogicalForReplace(): void {
        this.replaceGeneration++;
        this.bvhFingerprint = null;
        this.bvhAnchor = [0, 0, 0];
        this.computedBuffers = null;
    }

    /**
     * Release the replaced model's BVH/triangle GPU buffers and zero every
     * surviving scan chunk's deviation buffer, guarding each GPU step so one
     * failure does not skip the rest.
     */
    releaseGpuForReplace(
        pointCloudRenderer: PointCloudRenderer | null,
        device: GPUDevice | null,
        onError?: (error: unknown) => void,
    ): void {
        try {
            this.pipeline?.disposeBvh();
        } catch (err) {
            onError?.(err);
        }
        if (!pointCloudRenderer || !device) return;
        for (const node of pointCloudRenderer.getInternalNodes()) {
            for (const chunk of node.chunks) {
                if (chunk.pointCount <= 0) continue;
                try {
                    device.queue.writeBuffer(chunk.deviationBuffer, 0, new Float32Array(chunk.pointCount));
                } catch (err) {
                    onError?.(err);
                }
            }
        }
    }

    /**
     * Release the compute pipeline + cached BVH GPU buffers and forget
     * the fingerprint, so a re-`init()` on a fresh device rebuilds.
     */
    destroy(): void {
        this.pipeline?.destroy();
        this.pipeline = null;
        this.bvhFingerprint = null;
        this.bvhAnchor = [0, 0, 0];
        this.computedBuffers = null;
    }
}
