/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU compute tessellation engine (`GpuTessellator`) and shared compute
 * dispatch helpers. Output buffers carry `STORAGE | VERTEX | COPY_SRC` and
 * `STORAGE | INDEX | COPY_SRC | COPY_DST` for zero-readback rendering and
 * in-place per-entity index retirement.
 */

import {
  extrusionArbitraryMedWgsl,
  extrusionArbitrarySmallWgsl,
  extrusionArbitraryTinyWgsl,
  extrusionArbitraryWgsl,
} from './extrusion-arbitrary.wgsl.js';
import { extrusionFastWgsl } from './extrusion-fast.wgsl.js';
import { extrusionParametricWgsl } from './extrusion-parametric.wgsl.js';
import {
  GPU_TESS_WORKGROUP,
  GPU_VERTEX_BYTES,
  MAX_WG_X,
  type GpuTessellationResult,
  type PackedArbitraryExtrusionBatch,
  type PackedParametricExtrusionBatch,
} from './types.js';

export function dispatchGrid(items: number): [number, number] {
  const groups = Math.ceil(Math.max(items, 1) / GPU_TESS_WORKGROUP);
  const wx = Math.min(groups, MAX_WG_X);
  return [wx, Math.ceil(groups / wx)];
}

export function createGpuDataBuffer(device: GPUDevice, data: ArrayBufferView | ArrayBuffer, usage: GPUBufferUsageFlags, label: string): GPUBuffer {
  const size = Math.max(16, Math.ceil(data.byteLength / 4) * 4);
  const buf = device.createBuffer({ label, size, usage: usage | GPUBufferUsage.COPY_DST });
  try {
    if (data.byteLength > 0) {
      const src = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (src.byteLength % 4 === 0) device.queue.writeBuffer(buf, 0, src);
      else { const padded = new Uint8Array(Math.ceil(src.byteLength / 4) * 4); padded.set(src); device.queue.writeBuffer(buf, 0, padded); }
    }
    return buf;
  } catch (error) { buf.destroy(); throw error; }
}

export function createGpuTimestampPair(device: GPUDevice, enabled?: boolean): { querySet: GPUQuerySet; resolveBuf: GPUBuffer; readBuf: GPUBuffer } | null {
  if (!enabled || !device.features?.has('timestamp-query')) return null;
  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
  let resolveBuf: GPUBuffer | undefined;
  try {
    resolveBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    const readBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    return { querySet, resolveBuf, readBuf };
  } catch (error) { resolveBuf?.destroy(); querySet.destroy(); throw error; }
}

export function destroyGpuTimestampPair(ts: { querySet: GPUQuerySet; resolveBuf: GPUBuffer; readBuf: GPUBuffer } | null | undefined): void {
  if (!ts) return; ts.querySet.destroy(); ts.resolveBuf.destroy(); ts.readBuf.destroy();
}

export async function readGpuTimestampMs(ts: { querySet: GPUQuerySet; resolveBuf: GPUBuffer; readBuf: GPUBuffer } | null): Promise<number | null> {
  if (!ts) return null;
  try {
    await ts.readBuf.mapAsync(GPUMapMode.READ);
    const big = new BigUint64Array(ts.readBuf.getMappedRange().slice(0));
    ts.readBuf.unmap();
    return big[1]! >= big[0]! ? Number(big[1]! - big[0]!) / 1e6 : 0;
  } catch (error) {
    // swallow-ok: device loss or destroyed timestamp readback buffer returns null instead of an unhandled rejection
    void error; return null;
  } finally { destroyGpuTimestampPair(ts); }
}

export function assertStorageBindingLimit(device: GPUDevice, bytes: number, label: string): void {
  const maxBind = device.limits?.maxStorageBufferBindingSize;
  if (typeof maxBind === 'number' && maxBind > 0 && bytes > maxBind) throw new RangeError(`${label} (${bytes} B) exceeds device maxStorageBufferBindingSize (${maxBind} B)`);
}

/**
 * Wrap GPU resource creation + submit in `out-of-memory`, `internal`, and `validation` error scopes.
 * On async WebGPU error, `onAsyncError` runs automatically before `ready` resolves with the error.
 */
export function withGpuErrorScopes<T>(
  device: GPUDevice,
  work: () => T,
  onAsyncError?: (value: T) => void,
): { value: T; ready: Promise<GPUError | null> } {
  const hasScopes = typeof device.pushErrorScope === 'function' && typeof device.popErrorScope === 'function';
  if (hasScopes) {
    device.pushErrorScope('out-of-memory');
    device.pushErrorScope('internal');
    device.pushErrorScope('validation');
  }
  let value: T;
  try {
    value = work();
  } catch (error) {
    if (hasScopes) {
      const drop = (err: unknown) => { /* swallow-ok: synchronous dispatch error takes precedence */ void err; return null; };
      void device.popErrorScope().catch(drop);
      void device.popErrorScope().catch(drop);
      void device.popErrorScope().catch(drop);
    }
    throw error;
  }
  if (!hasScopes) return { value, ready: Promise.resolve(null) };
  const toGpuErr = (err: unknown): GPUError => ({ message: err instanceof Error ? err.message : String(err) });
  const valP = device.popErrorScope().catch(toGpuErr);
  const intP = device.popErrorScope().catch(toGpuErr);
  const oomP = device.popErrorScope().catch(toGpuErr);
  const ready = Promise.all([oomP, intP, valP]).then(([oom, internal, val]) => {
    const err = oom ?? internal ?? val ?? null;
    if (err) onAsyncError?.(value);
    return err;
  });
  return { value, ready };
}

export interface GpuReadbackBuffers { vertexBytes: ArrayBuffer; indices: Uint32Array; fallbackFlags: Uint32Array; gpuTimeMs: number | null; }
export interface GpuDispatchHandle {
  result: GpuTessellationResult;
  fallbackBuffer: GPUBuffer | null;
  gpuTimePromise: Promise<number | null>;
  /** Resolves to the first WebGPU `out-of-memory`, `internal`, or `validation` error from this dispatch, or `null` if valid. */
  ready: Promise<GPUError | null>;
}

type PipeKey = 'fast' | 'complex' | 'arbTiny' | 'arbSmall' | 'arbMed' | 'arbGeneral';

const PIPE_CODE: Record<PipeKey, { label: string; code: string }> = {
  fast: { label: 'gpu-tess-param-fast', code: extrusionFastWgsl },
  complex: { label: 'gpu-tess-param-complex', code: extrusionParametricWgsl },
  arbTiny: { label: 'gpu-tess-arb-tiny', code: extrusionArbitraryTinyWgsl },
  arbSmall: { label: 'gpu-tess-arb-small', code: extrusionArbitrarySmallWgsl },
  arbMed: { label: 'gpu-tess-arb-med', code: extrusionArbitraryMedWgsl },
  arbGeneral: { label: 'gpu-tess-arb-general', code: extrusionArbitraryWgsl },
};

export class GpuTessellator {
  private readonly device: GPUDevice;
  private readonly pipes = new Map<PipeKey, GPUComputePipeline>();

  constructor(device: GPUDevice) { this.device = device; }

  private getPipe(key: PipeKey, created: PipeKey[]): GPUComputePipeline {
    let pipe = this.pipes.get(key);
    if (!pipe) {
      const { label, code } = PIPE_CODE[key];
      const module = this.device.createShaderModule({ label, code });
      pipe = this.device.createComputePipeline({ label, layout: 'auto', compute: { module, entryPoint: 'main' } });
      this.pipes.set(key, pipe);
      created.push(key);
    }
    return pipe;
  }

  private allocOutputs(vBytes: number, iBytes: number, fBytes: number): { vOut: GPUBuffer; iOut: GPUBuffer; fOut: GPUBuffer } {
    let vOut: GPUBuffer | undefined, iOut: GPUBuffer | undefined;
    try {
      vOut = this.device.createBuffer({ label: 'gpu-tess-vertices', size: vBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_SRC });
      iOut = this.device.createBuffer({ label: 'gpu-tess-indices', size: iBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      const fOut = this.device.createBuffer({ label: 'gpu-tess-fallback', size: fBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      return { vOut, iOut, fOut };
    } catch (error) { iOut?.destroy(); vOut?.destroy(); throw error; }
  }

  dispatchParametricExtrusions(batch: PackedParametricExtrusionBatch, options?: { measureGpuTime?: boolean }): GpuDispatchHandle {
    const vBytes = Math.max(GPU_VERTEX_BYTES, batch.totalVertices * GPU_VERTEX_BYTES);
    const iBytes = Math.max(16, batch.totalIndices * 4);
    const fBytes = Math.max(16, Math.max(batch.count, 1) * 4);
    assertStorageBindingLimit(this.device, vBytes, 'gpu-tess-vertices');
    assertStorageBindingLimit(this.device, iBytes, 'gpu-tess-indices');
    assertStorageBindingLimit(this.device, Math.max(16, batch.descriptors.byteLength), 'gpu-tess-param-in');

    const createdPipes: PipeKey[] = [];
    const { value, ready } = withGpuErrorScopes(
      this.device,
      () => {
        const temps: GPUBuffer[] = [];
        let outs: { vOut: GPUBuffer; iOut: GPUBuffer; fOut: GPUBuffer } | undefined;
        let ts: ReturnType<typeof createGpuTimestampPair> = null;
        try {
          outs = this.allocOutputs(vBytes, iBytes, fBytes);
          const dBuf = createGpuDataBuffer(this.device, batch.descriptors, GPUBufferUsage.STORAGE, 'gpu-tess-param-in');
          temps.push(dBuf);
          ts = createGpuTimestampPair(this.device, options?.measureGpuTime);
          const enc = this.device.createCommandEncoder({ label: 'gpu-tess-param' });
          const pass = enc.beginComputePass(ts ? { timestampWrites: { querySet: ts.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined);

          const dispatchTier = (key: PipeKey, start: number, count: number) => {
            if (count <= 0) return;
            const [wx, wy] = dispatchGrid(count);
            const uBuf = createGpuDataBuffer(this.device, new Uint32Array([count, wx, start, 0]), GPUBufferUsage.UNIFORM, `gpu-tess-${key}-u`);
            temps.push(uBuf);
            const pipe = this.getPipe(key, createdPipes);
            const bg = this.device.createBindGroup({
              layout: pipe.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } },
                { binding: 2, resource: { buffer: outs!.vOut } }, { binding: 3, resource: { buffer: outs!.iOut } },
                { binding: 4, resource: { buffer: outs!.fOut } },
              ],
            });
            pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(wx, wy);
          };

          const fastCount = Math.min(Math.max(batch.fastCount, 0), batch.count);
          dispatchTier('fast', 0, fastCount);
          dispatchTier('complex', fastCount, batch.count - fastCount);

          pass.end();
          if (ts) { enc.resolveQuerySet(ts.querySet, 0, 2, ts.resolveBuf, 0); enc.copyBufferToBuffer(ts.resolveBuf, 0, ts.readBuf, 0, 16); }
          this.device.queue.submit([enc.finish()]);
          return { ...outs, ts };
        } catch (error) {
          destroyGpuTimestampPair(ts);
          outs?.fOut.destroy(); outs?.iOut.destroy(); outs?.vOut.destroy();
          for (const k of createdPipes) this.pipes.delete(k);
          throw error;
        } finally {
          for (const b of temps) b.destroy();
        }
      },
      ({ vOut, iOut, fOut }) => {
        vOut.destroy(); iOut.destroy(); fOut.destroy();
        for (const k of createdPipes) this.pipes.delete(k);
      },
    );

    const { vOut, iOut, fOut, ts } = value;
    const result: GpuTessellationResult = {
      vertexBuffer: vOut, indexBuffer: iOut, vertexCount: batch.totalVertices, indexCount: batch.totalIndices,
      spans: batch.spans, fallbackIndices: [...batch.fallbackIndices], gpuTimeMs: null,
      destroy: () => { vOut.destroy(); iOut.destroy(); fOut.destroy(); },
    };
    const gpuTimePromise = readGpuTimestampMs(ts).then((ms) => { result.gpuTimeMs = ms; return ms; });
    return { result, fallbackBuffer: fOut, gpuTimePromise, ready };
  }

  dispatchArbitraryExtrusions(batch: PackedArbitraryExtrusionBatch, options?: { measureGpuTime?: boolean }): GpuDispatchHandle {
    const vBytes = Math.max(GPU_VERTEX_BYTES, batch.totalVertices * GPU_VERTEX_BYTES);
    const iBytes = Math.max(16, batch.totalIndices * 4);
    const fBytes = Math.max(16, Math.max(batch.count, 1) * 4);
    assertStorageBindingLimit(this.device, vBytes, 'gpu-tess-vertices');
    assertStorageBindingLimit(this.device, iBytes, 'gpu-tess-indices');
    assertStorageBindingLimit(this.device, Math.max(16, batch.descriptors.byteLength), 'gpu-tess-arb-in');
    assertStorageBindingLimit(this.device, Math.max(16, batch.points.byteLength), 'gpu-tess-arb-pts');
    assertStorageBindingLimit(this.device, Math.max(16, batch.holeMeta.byteLength), 'gpu-tess-arb-holes');

    const createdPipes: PipeKey[] = [];
    const { value, ready } = withGpuErrorScopes(
      this.device,
      () => {
        const temps: GPUBuffer[] = [];
        let outs: { vOut: GPUBuffer; iOut: GPUBuffer; fOut: GPUBuffer } | undefined;
        let ts: ReturnType<typeof createGpuTimestampPair> = null;
        try {
          outs = this.allocOutputs(vBytes, iBytes, fBytes);
          const dBuf = createGpuDataBuffer(this.device, batch.descriptors, GPUBufferUsage.STORAGE, 'gpu-tess-arb-in');
          temps.push(dBuf);
          const pBuf = createGpuDataBuffer(this.device, batch.points, GPUBufferUsage.STORAGE, 'gpu-tess-arb-pts');
          temps.push(pBuf);
          const hBuf = createGpuDataBuffer(this.device, batch.holeMeta, GPUBufferUsage.STORAGE, 'gpu-tess-arb-holes');
          temps.push(hBuf);
          ts = createGpuTimestampPair(this.device, options?.measureGpuTime);
          const enc = this.device.createCommandEncoder({ label: 'gpu-tess-arb' });
          const pass = enc.beginComputePass(ts ? { timestampWrites: { querySet: ts.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined);

          const dispatchTier = (key: PipeKey, start: number, count: number, withHoles: boolean) => {
            if (count <= 0) return;
            const [wx, wy] = dispatchGrid(count);
            const uBuf = createGpuDataBuffer(this.device, new Uint32Array([count, wx, start, 0]), GPUBufferUsage.UNIFORM, `gpu-tess-${key}-u`);
            temps.push(uBuf);
            const pipe = this.getPipe(key, createdPipes);
            const entries: GPUBindGroupEntry[] = withHoles
              ? [
                  { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } },
                  { binding: 2, resource: { buffer: pBuf } }, { binding: 3, resource: { buffer: hBuf } },
                  { binding: 4, resource: { buffer: outs!.vOut } }, { binding: 5, resource: { buffer: outs!.iOut } },
                  { binding: 6, resource: { buffer: outs!.fOut } },
                ]
              : [
                  { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } },
                  { binding: 2, resource: { buffer: pBuf } }, { binding: 3, resource: { buffer: outs!.vOut } },
                  { binding: 4, resource: { buffer: outs!.iOut } }, { binding: 5, resource: { buffer: outs!.fOut } },
                ];
            const bg = this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries });
            pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(wx, wy);
          };

          const tiny = Math.min(Math.max(batch.tinyCount, 0), batch.count);
          const small = Math.min(Math.max(batch.smallCount, tiny), batch.count);
          const med = Math.min(Math.max(batch.medCount, small), batch.count);
          dispatchTier('arbTiny', 0, tiny, false);
          dispatchTier('arbSmall', tiny, small - tiny, false);
          dispatchTier('arbMed', small, med - small, true);
          dispatchTier('arbGeneral', med, batch.count - med, true);

          pass.end();
          if (ts) { enc.resolveQuerySet(ts.querySet, 0, 2, ts.resolveBuf, 0); enc.copyBufferToBuffer(ts.resolveBuf, 0, ts.readBuf, 0, 16); }
          this.device.queue.submit([enc.finish()]);
          return { ...outs, ts };
        } catch (error) {
          destroyGpuTimestampPair(ts);
          outs?.fOut.destroy(); outs?.iOut.destroy(); outs?.vOut.destroy();
          for (const k of createdPipes) this.pipes.delete(k);
          throw error;
        } finally {
          for (const b of temps) b.destroy();
        }
      },
      ({ vOut, iOut, fOut }) => {
        vOut.destroy(); iOut.destroy(); fOut.destroy();
        for (const k of createdPipes) this.pipes.delete(k);
      },
    );

    const { vOut, iOut, fOut, ts } = value;
    const result: GpuTessellationResult = {
      vertexBuffer: vOut, indexBuffer: iOut, vertexCount: batch.totalVertices, indexCount: batch.totalIndices,
      spans: batch.spans, fallbackIndices: [...batch.fallbackIndices], gpuTimeMs: null,
      destroy: () => { vOut.destroy(); iOut.destroy(); fOut.destroy(); },
    };
    const gpuTimePromise = readGpuTimestampMs(ts).then((ms) => { result.gpuTimeMs = ms; return ms; });
    return { result, fallbackBuffer: fOut, gpuTimePromise, ready };
  }

  /** Read back vertex/index/fallback buffers; when `fallbackBuffer` is `null` (already destroyed on adoption), flags default to `0` (zero-filled degenerate spans are still caught by `readbackBatchAsMeshData`). */
  async readback(result: GpuTessellationResult, fallbackBuffer: GPUBuffer | null, gpuTimePromise?: Promise<number | null>): Promise<GpuReadbackBuffers> {
    const vBytes = Math.max(GPU_VERTEX_BYTES, result.vertexCount * GPU_VERTEX_BYTES);
    const iBytes = Math.max(16, result.indexCount * 4);
    const fBytes = Math.max(16, Math.max(result.spans.length, 1) * 4);
    let vRead: GPUBuffer | undefined, iRead: GPUBuffer | undefined, fRead: GPUBuffer | undefined;
    try {
      vRead = this.device.createBuffer({ size: vBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      iRead = this.device.createBuffer({ size: iBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      if (fallbackBuffer) fRead = this.device.createBuffer({ size: fBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = this.device.createCommandEncoder({ label: 'gpu-tess-readback' });
      enc.copyBufferToBuffer(result.vertexBuffer, 0, vRead, 0, vBytes);
      enc.copyBufferToBuffer(result.indexBuffer, 0, iRead, 0, iBytes);
      if (fallbackBuffer && fRead) enc.copyBufferToBuffer(fallbackBuffer, 0, fRead, 0, fBytes);
      this.device.queue.submit([enc.finish()]);
      await Promise.all([vRead.mapAsync(GPUMapMode.READ), iRead.mapAsync(GPUMapMode.READ), ...(fRead ? [fRead.mapAsync(GPUMapMode.READ)] : [])]);
      const vertexBytes = vRead.getMappedRange().slice(0, result.vertexCount * GPU_VERTEX_BYTES);
      const indices = new Uint32Array(iRead.getMappedRange().slice(0, result.indexCount * 4));
      const fallbackFlags = fRead ? new Uint32Array(fRead.getMappedRange().slice(0, result.spans.length * 4)) : new Uint32Array(result.spans.length);
      vRead.unmap(); iRead.unmap(); fRead?.unmap();
      return { vertexBytes, indices, fallbackFlags, gpuTimeMs: gpuTimePromise ? await gpuTimePromise : result.gpuTimeMs };
    } finally {
      vRead?.destroy(); iRead?.destroy(); fRead?.destroy();
    }
  }
}
