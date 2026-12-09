/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU compute tessellation engine (`GpuTessellator`) and shared compute
 * dispatch helpers. Output buffers carry `STORAGE | VERTEX | COPY_SRC` and
 * `STORAGE | INDEX | COPY_SRC | COPY_DST` for zero-readback rendering and
 * in-place per-entity index retirement.
 */

import { extrusionFastWgsl } from './extrusion-fast.wgsl.js';
import {
  GPU_TESS_WORKGROUP,
  GPU_VERTEX_BYTES,
  MAX_WG_X,
  type GpuTessellationResult,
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

export class GpuTessellator {
  private readonly device: GPUDevice;
  private fastPipe: GPUComputePipeline | null = null;

  constructor(device: GPUDevice) { this.device = device; }

  private getFastPipe(): GPUComputePipeline {
    if (!this.fastPipe) {
      const module = this.device.createShaderModule({ label: 'gpu-tess-param-fast', code: extrusionFastWgsl });
      this.fastPipe = this.device.createComputePipeline({ label: 'gpu-tess-param-fast', layout: 'auto', compute: { module, entryPoint: 'main' } });
    }
    return this.fastPipe;
  }

  dispatchParametricExtrusions(batch: PackedParametricExtrusionBatch, options?: { measureGpuTime?: boolean }): GpuDispatchHandle {
    const vBytes = Math.max(GPU_VERTEX_BYTES, batch.totalVertices * GPU_VERTEX_BYTES);
    const iBytes = Math.max(16, batch.totalIndices * 4);
    const fBytes = Math.max(16, Math.max(batch.count, 1) * 4);
    assertStorageBindingLimit(this.device, vBytes, 'gpu-tess-vertices');
    assertStorageBindingLimit(this.device, iBytes, 'gpu-tess-indices');
    assertStorageBindingLimit(this.device, Math.max(16, batch.descriptors.byteLength), 'gpu-tess-param-in');

    const hadPipe = this.fastPipe !== null;
    const { value, ready } = withGpuErrorScopes(
      this.device,
      () => {
        let vertexBuffer: GPUBuffer | undefined, indexBuffer: GPUBuffer | undefined, fallbackBuffer: GPUBuffer | undefined;
        let dBuf: GPUBuffer | undefined, uBuf: GPUBuffer | undefined;
        let ts: ReturnType<typeof createGpuTimestampPair> = null;
        try {
          vertexBuffer = this.device.createBuffer({ label: 'gpu-tess-vertices', size: vBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_SRC });
          indexBuffer = this.device.createBuffer({ label: 'gpu-tess-indices', size: iBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
          fallbackBuffer = this.device.createBuffer({ label: 'gpu-tess-fallback', size: fBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });

          dBuf = createGpuDataBuffer(this.device, batch.descriptors, GPUBufferUsage.STORAGE, 'gpu-tess-param-in');
          const [wx, wy] = dispatchGrid(batch.count);
          uBuf = createGpuDataBuffer(this.device, new Uint32Array([batch.count, wx, 0, 0]), GPUBufferUsage.UNIFORM, 'gpu-tess-param-u');
          ts = createGpuTimestampPair(this.device, options?.measureGpuTime);
          const enc = this.device.createCommandEncoder({ label: 'gpu-tess-param' });
          const pass = enc.beginComputePass(ts ? { timestampWrites: { querySet: ts.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined);

          if (batch.count > 0) {
            const pipe = this.getFastPipe();
            const bg = this.device.createBindGroup({
              layout: pipe.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } },
                { binding: 2, resource: { buffer: vertexBuffer } }, { binding: 3, resource: { buffer: indexBuffer } },
                { binding: 4, resource: { buffer: fallbackBuffer } },
              ],
            });
            pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(wx, wy);
          }
          pass.end();
          if (ts) { enc.resolveQuerySet(ts.querySet, 0, 2, ts.resolveBuf, 0); enc.copyBufferToBuffer(ts.resolveBuf, 0, ts.readBuf, 0, 16); }
          this.device.queue.submit([enc.finish()]);
          return { vOut: vertexBuffer, iOut: indexBuffer, fOut: fallbackBuffer, ts };
        } catch (error) {
          destroyGpuTimestampPair(ts);
          fallbackBuffer?.destroy(); indexBuffer?.destroy(); vertexBuffer?.destroy();
          throw error;
        } finally {
          uBuf?.destroy(); dBuf?.destroy();
        }
      },
      ({ vOut, iOut, fOut }) => {
        vOut.destroy(); iOut.destroy(); fOut.destroy();
        if (!hadPipe) this.fastPipe = null;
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
