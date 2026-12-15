/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * On-demand CPU readback of live GPU-tessellated `BatchedMesh` buffers for
 * full-geometry consumers (GLB/IFCX/PDF export, Clash, Drawing2D, Measure).
 * Lives inside the lazy `@ifc-lite/renderer/gpu-tessellation` chunk (`+0 B` eager JS).
 */

import type { MeshData } from '@ifc-lite/geometry';
import { getGpuBatchSpanMeta } from '../scene-gpu-batches.js';
import type { BatchedMesh } from '../types.js';
import { GPU_VERTEX_BYTES, GPU_VERTEX_WORDS } from './types.js';

export interface ReadbackGpuBatchesOptions {
  /** Restrict readback to batches belonging to these renderer model indices. */
  readonly modelIndices?: ReadonlySet<number>;
  /** Optional entity-id filter (global express IDs). */
  readonly entityIds?: ReadonlySet<number>;
}

/**
 * Copy live GPU-tessellated `BatchedMesh` vertex/index buffers back to CPU `MeshData[]`
 * on demand. Each entity's non-degenerate triangles are compacted into dense 0-based
 * `positions`/`normals`/`indices` arrays carrying the batch's `color`, `modelIndex`,
 * and `origin` (including any applied model translation).
 */
export async function readbackGpuBatchesAsMeshData(
  device: GPUDevice,
  batches: readonly BatchedMesh[],
  options: ReadbackGpuBatchesOptions = {},
): Promise<MeshData[]> {
  const snapshot = [...batches];
  const out: MeshData[] = [];
  for (const batch of snapshot) {
    if (batch.indexCount === 0 || batch.expressIds.length === 0) continue;
    const modelIndex = batch.modelIndices?.[0];
    if (options.modelIndices && (modelIndex === undefined || !options.modelIndices.has(modelIndex))) continue;
    if (options.entityIds && !batch.expressIds.some((id) => options.entityIds!.has(id))) continue;
    const meta = getGpuBatchSpanMeta(batch);
    const vByteLen = batch.vertexBuffer.size & ~3;
    const iByteLen = Math.min(batch.indexCount * 4, batch.indexBuffer.size & ~3);
    if (vByteLen < GPU_VERTEX_BYTES || iByteLen < 12) continue;

    let vStage: GPUBuffer | null = null;
    let iStage: GPUBuffer | null = null;
    try {
      vStage = device.createBuffer({ size: vByteLen, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      iStage = device.createBuffer({ size: iByteLen, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(batch.vertexBuffer, 0, vStage, 0, vByteLen);
      enc.copyBufferToBuffer(batch.indexBuffer, 0, iStage, 0, iByteLen);
      device.queue.submit([enc.finish()]);
      await Promise.all([vStage.mapAsync(GPUMapMode.READ), iStage.mapAsync(GPUMapMode.READ)]);
      const vf = new Float32Array(vStage.getMappedRange().slice(0));
      const idxAll = new Uint32Array(iStage.getMappedRange().slice(0));
      const totalVerts = Math.floor(vf.length / GPU_VERTEX_WORDS);
      const color: [number, number, number, number] = [batch.color[0], batch.color[1], batch.color[2], batch.color[3]];
      const origin: [number, number, number] | undefined = batch.origin
        ? [batch.origin[0], batch.origin[1], batch.origin[2]]
        : undefined;

      const entitySpans: Iterable<[number, readonly { indexOffset: number; indexCount: number }[]]> = meta
        ? meta.spans.entries()
        : [[batch.expressIds[0]!, [{ indexOffset: 0, indexCount: batch.indexCount }]]];

      for (const [entityId, spans] of entitySpans) {
        if (options.entityIds && !options.entityIds.has(entityId)) continue;
        const remap = new Map<number, number>();
        const pos: number[] = [];
        const nrm: number[] = [];
        const tri: number[] = [];
        const mapVert = (v: number): number => {
          const existing = remap.get(v);
          if (existing !== undefined) return existing;
          const next = remap.size;
          remap.set(v, next);
          const s = v * GPU_VERTEX_WORDS;
          pos.push(vf[s]!, vf[s + 1]!, vf[s + 2]!);
          nrm.push(vf[s + 3]!, vf[s + 4]!, vf[s + 5]!);
          return next;
        };
        for (const sp of spans) {
          const end = Math.min(sp.indexOffset + sp.indexCount, idxAll.length);
          for (let i = sp.indexOffset; i + 2 < end; i += 3) {
            const a = idxAll[i]!, b = idxAll[i + 1]!, c = idxAll[i + 2]!;
            if (a === b || b === c || a === c || a >= totalVerts || b >= totalVerts || c >= totalVerts) continue;
            tri.push(mapVert(a), mapVert(b), mapVert(c));
          }
        }
        if (tri.length === 0) continue;
        out.push({
          expressId: entityId,
          ...(modelIndex !== undefined ? { modelIndex } : {}),
          positions: new Float32Array(pos),
          normals: new Float32Array(nrm),
          indices: new Uint32Array(tri),
          color,
          ...(batch.finish ? { material: batch.finish } : {}),
          ...(origin ? { origin } : {}),
        });
      }
    } finally {
      if (vStage) {
        try { vStage.unmap(); } catch { /* swallow-ok: buffer may not be mapped on device loss */ }
        vStage.destroy();
      }
      if (iStage) {
        try { iStage.unmap(); } catch { /* swallow-ok: buffer may not be mapped on device loss */ }
        iStage.destroy();
      }
    }
  }
  return out;
}
