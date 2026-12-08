/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU compute tessellation engine (`GpuTessellator`).
 *
 * Output buffers carry `STORAGE | VERTEX | COPY_SRC` and `STORAGE | INDEX | COPY_SRC`
 * so the renderer binds them directly for main, pick, selection, shadow, and
 * section passes with zero CPU readback. `readback()` supports equivalence
 * verification and source-free export.
 */

import {
  extrusionArbitraryMedWgsl,
  extrusionArbitrarySmallWgsl,
  extrusionArbitraryTinyWgsl,
  extrusionArbitraryWgsl,
} from './extrusion-arbitrary.wgsl.js';
import { extrusionFastWgsl } from './extrusion-fast.wgsl.js';
import { extrusionParametricWgsl } from './extrusion-parametric.wgsl.js';
import { revolvedWgsl } from './revolved.wgsl.js';
import { surfaceCurveSweepWgsl } from './surface-curve-sweep.wgsl.js';
import { sweptDiskWgsl } from './swept-disk.wgsl.js';
import {
  GPU_TESS_WORKGROUP,
  GPU_VERTEX_BYTES,
  MAX_WG_X,
  SWEPT_DISK_STRIDE_WORDS,
  type GpuMeshSpan,
  type GpuTessellationResult,
  type PackedArbitraryExtrusionBatch,
  type PackedParametricExtrusionBatch,
  type PackedRevolvedBatch,
  type PackedSurfaceSweepBatch,
  type PackedSweptDiskBatch,
} from './types.js';

function dispatchGrid(items: number): [number, number] {
  const groups = Math.ceil(Math.max(items, 1) / GPU_TESS_WORKGROUP);
  const wx = Math.min(groups, MAX_WG_X);
  return [wx, Math.ceil(groups / wx)];
}

function createStorage(device: GPUDevice, data: ArrayBufferView | ArrayBuffer, usage: GPUBufferUsageFlags, label: string): GPUBuffer {
  const byteLength = data.byteLength;
  const size = Math.max(16, Math.ceil(byteLength / 4) * 4);
  const buf = device.createBuffer({ label, size, usage: usage | GPUBufferUsage.COPY_DST });
  if (byteLength > 0) {
    device.queue.writeBuffer(buf, 0, data instanceof ArrayBuffer ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  return buf;
}

export interface GpuReadbackBuffers {
  vertexBytes: ArrayBuffer;
  indices: Uint32Array;
  fallbackFlags: Uint32Array;
  gpuTimeMs: number | null;
}

export interface GpuDispatchHandle {
  result: GpuTessellationResult;
  fallbackBuffer: GPUBuffer;
  gpuTimePromise: Promise<number | null>;
}

interface TimestampPair { querySet: GPUQuerySet; resolveBuf: GPUBuffer; readBuf: GPUBuffer; }
interface TierSpec { pipe: GPUComputePipeline; baseIdx: number; count: number; inputCount?: number; }

export class GpuTessellator {
  private readonly device: GPUDevice;
  private readonly supportsTimestamps: boolean;
  private pipes = new Map<string, GPUComputePipeline>();

  constructor(device: GPUDevice) {
    this.device = device;
    this.supportsTimestamps = device.features?.has('timestamp-query') ?? false;
  }

  private getPipe(key: string, code: string, entryPoint = 'main'): GPUComputePipeline {
    let p = this.pipes.get(key);
    if (!p) {
      const module = this.device.createShaderModule({ label: key, code });
      p = this.device.createComputePipeline({ label: key, layout: 'auto', compute: { module, entryPoint } });
      this.pipes.set(key, p);
    }
    return p;
  }

  private createTimestampPair(): TimestampPair | null {
    if (!this.supportsTimestamps) return null;
    const querySet = this.device.createQuerySet({ type: 'timestamp', count: 2 });
    const resolveBuf = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    const readBuf = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    return { querySet, resolveBuf, readBuf };
  }

  private async readTimestampMs(ts: TimestampPair | null): Promise<number | null> {
    if (!ts) return null;
    try {
      await ts.readBuf.mapAsync(GPUMapMode.READ);
      const big = new BigUint64Array(ts.readBuf.getMappedRange().slice(0));
      ts.readBuf.unmap();
      return big[1]! >= big[0]! ? Number(big[1]! - big[0]!) / 1e6 : 0;
    } finally {
      ts.querySet.destroy(); ts.resolveBuf.destroy(); ts.readBuf.destroy();
    }
  }

  private allocOutputs(vertexCount: number, indexCount: number, count: number) {
    const vertexBuffer = this.device.createBuffer({
      label: 'gpu-tess-vertices',
      size: Math.max(GPU_VERTEX_BYTES, vertexCount * GPU_VERTEX_BYTES),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_SRC,
    });
    const indexBuffer = this.device.createBuffer({
      label: 'gpu-tess-indices',
      size: Math.max(16, indexCount * 4),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_SRC,
    });
    const fallbackBuffer = this.device.createBuffer({
      label: 'gpu-tess-fallback',
      size: Math.max(16, Math.max(count, 1) * 4),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    return { vertexBuffer, indexBuffer, fallbackBuffer };
  }

  private runTieredPass(
    label: string,
    tiers: readonly TierSpec[],
    count: number,
    totalVertices: number,
    totalIndices: number,
    spans: GpuMeshSpan[],
    fallbackIndices: number[],
    readInputs: readonly (ArrayBufferView | ArrayBuffer)[],
    measureGpuTime?: boolean,
  ): GpuDispatchHandle {
    const { vertexBuffer, indexBuffer, fallbackBuffer } = this.allocOutputs(totalVertices, totalIndices, count);
    const inBufs = readInputs.map((d, i) => createStorage(this.device, d, GPUBufferUsage.STORAGE, `${label}-in-${i}`));
    const uBufs: GPUBuffer[] = [];
    const ts = measureGpuTime ? this.createTimestampPair() : null;
    const enc = this.device.createCommandEncoder({ label });
    const pass = enc.beginComputePass(ts ? { timestampWrites: { querySet: ts.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined);

    for (const tier of tiers) {
      if (tier.count <= 0) continue;
      const [wx, wy] = dispatchGrid(tier.count);
      const uBuf = createStorage(this.device, new Uint32Array([tier.count, wx, tier.baseIdx, 0]), GPUBufferUsage.UNIFORM, `${label}-u`);
      uBufs.push(uBuf);
      const entries: GPUBindGroupEntry[] = [{ binding: 0, resource: { buffer: uBuf } }];
      const nIn = tier.inputCount ?? inBufs.length;
      for (let i = 0; i < nIn; i++) entries.push({ binding: i + 1, resource: { buffer: inBufs[i]! } });
      const outBase = nIn + 1;
      entries.push(
        { binding: outBase, resource: { buffer: vertexBuffer } },
        { binding: outBase + 1, resource: { buffer: indexBuffer } },
        { binding: outBase + 2, resource: { buffer: fallbackBuffer } },
      );
      const bg = this.device.createBindGroup({ layout: tier.pipe.getBindGroupLayout(0), entries });
      pass.setPipeline(tier.pipe);
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(wx, wy);
    }
    pass.end();
    if (ts) { enc.resolveQuerySet(ts.querySet, 0, 2, ts.resolveBuf, 0); enc.copyBufferToBuffer(ts.resolveBuf, 0, ts.readBuf, 0, 16); }
    this.device.queue.submit([enc.finish()]);
    for (const b of uBufs) b.destroy();
    for (const b of inBufs) b.destroy();

    const result: GpuTessellationResult = {
      vertexBuffer, indexBuffer, vertexCount: totalVertices, indexCount: totalIndices,
      spans, fallbackIndices: [...fallbackIndices], gpuTimeMs: null,
      destroy: () => { vertexBuffer.destroy(); indexBuffer.destroy(); fallbackBuffer.destroy(); },
    };
    const gpuTimePromise = this.readTimestampMs(ts).then((ms) => { result.gpuTimeMs = ms; return ms; });
    return { result, fallbackBuffer, gpuTimePromise };
  }

  dispatchParametricExtrusions(batch: PackedParametricExtrusionBatch, options?: { measureGpuTime?: boolean }): GpuDispatchHandle {
    const tiers: TierSpec[] = [];
    if (batch.fastCount > 0) {
      tiers.push({ pipe: this.getPipe('gpu-tess-param-fast', extrusionFastWgsl), baseIdx: 0, count: batch.fastCount });
    }
    const complexCount = batch.count - batch.fastCount;
    if (complexCount > 0) {
      tiers.push({ pipe: this.getPipe('gpu-tess-param-complex', extrusionParametricWgsl), baseIdx: batch.fastCount, count: complexCount });
    }
    return this.runTieredPass('gpu-tess-param', tiers, batch.count, batch.totalVertices, batch.totalIndices, batch.spans, batch.fallbackIndices, [batch.descriptors], options?.measureGpuTime);
  }

  dispatchArbitraryExtrusions(batch: PackedArbitraryExtrusionBatch, options?: { measureGpuTime?: boolean }): GpuDispatchHandle {
    const tiers: TierSpec[] = [];
    if (batch.tinyCount > 0) {
      tiers.push({ pipe: this.getPipe('gpu-tess-arb-tiny', extrusionArbitraryTinyWgsl), baseIdx: 0, count: batch.tinyCount, inputCount: 2 });
    }
    const smallOnly = batch.smallCount - batch.tinyCount;
    if (smallOnly > 0) {
      tiers.push({ pipe: this.getPipe('gpu-tess-arb-small', extrusionArbitrarySmallWgsl), baseIdx: batch.tinyCount, count: smallOnly, inputCount: 2 });
    }
    const medOnly = batch.medCount - batch.smallCount;
    if (medOnly > 0) {
      tiers.push({ pipe: this.getPipe('gpu-tess-arb-med', extrusionArbitraryMedWgsl), baseIdx: batch.smallCount, count: medOnly });
    }
    const genCount = batch.count - batch.medCount;
    if (genCount > 0) {
      tiers.push({ pipe: this.getPipe('gpu-tess-arb-general', extrusionArbitraryWgsl), baseIdx: batch.medCount, count: genCount });
    }
    return this.runTieredPass('gpu-tess-arb', tiers, batch.count, batch.totalVertices, batch.totalIndices, batch.spans, batch.fallbackIndices, [batch.descriptors, batch.points, batch.holeMeta], options?.measureGpuTime);
  }

  dispatchRevolved(batch: PackedRevolvedBatch, options?: { measureGpuTime?: boolean }): GpuDispatchHandle {
    const pipe = this.getPipe('gpu-tess-revolved', revolvedWgsl);
    return this.runTieredPass('gpu-tess-rev', [{ pipe, baseIdx: 0, count: batch.count }], batch.count, batch.totalVertices, batch.totalIndices, batch.spans, batch.fallbackIndices, [batch.descriptors, batch.points, batch.holeMeta], options?.measureGpuTime);
  }

  dispatchSurfaceCurveSweeps(batch: PackedSurfaceSweepBatch, options?: { measureGpuTime?: boolean }): GpuDispatchHandle {
    const pipe = this.getPipe('gpu-tess-surface-sweep', surfaceCurveSweepWgsl);
    return this.runTieredPass('gpu-tess-surf', [{ pipe, baseIdx: 0, count: batch.count }], batch.count, batch.totalVertices, batch.totalIndices, batch.spans, batch.fallbackIndices, [batch.descriptors, batch.points2d, batch.holeMeta, batch.frames3d], options?.measureGpuTime);
  }

  dispatchSweptDisks(batch: PackedSweptDiskBatch, options?: { measureGpuTime?: boolean }): GpuDispatchHandle {
    const framePipe = this.getPipe('gpu-tess-swept-frames', sweptDiskWgsl, 'buildFrames');
    const tubePipe = this.getPipe('gpu-tess-swept-tube', sweptDiskWgsl, 'tessellateTube');
    const { vertexBuffer, indexBuffer, fallbackBuffer } = this.allocOutputs(batch.totalVertices, batch.totalIndices, batch.count);
    const u32 = new Uint32Array(batch.descriptors);
    const totalRingWork = batch.count > 0
      ? u32[(batch.count - 1) * SWEPT_DISK_STRIDE_WORDS + 9]! + u32[(batch.count - 1) * SWEPT_DISK_STRIDE_WORDS + 10]!
      : 0;
    const [wxF, wyF] = dispatchGrid(batch.count);
    const [wxR, wyR] = dispatchGrid(totalRingWork);
    const uBuf = createStorage(this.device, new Uint32Array([batch.count, totalRingWork, wxF, wxR]), GPUBufferUsage.UNIFORM, 'gpu-tess-swept-u');
    const dBuf = createStorage(this.device, batch.descriptors, GPUBufferUsage.STORAGE, 'gpu-tess-swept-d');
    const sBuf = createStorage(this.device, batch.stations, GPUBufferUsage.STORAGE, 'gpu-tess-swept-st');
    const bgF = this.device.createBindGroup({
      layout: framePipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } }, { binding: 2, resource: { buffer: sBuf } }],
    });
    const bgR = this.device.createBindGroup({
      layout: tubePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } },
        { binding: 2, resource: { buffer: sBuf } }, { binding: 3, resource: { buffer: vertexBuffer } },
        { binding: 4, resource: { buffer: indexBuffer } },
      ],
    });
    const ts = options?.measureGpuTime ? this.createTimestampPair() : null;
    const enc = this.device.createCommandEncoder({ label: 'gpu-tess-swept' });
    const pass = enc.beginComputePass(ts ? { timestampWrites: { querySet: ts.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined);
    if (batch.count > 0) {
      pass.setPipeline(framePipe); pass.setBindGroup(0, bgF); pass.dispatchWorkgroups(wxF, wyF);
      pass.setPipeline(tubePipe); pass.setBindGroup(0, bgR); pass.dispatchWorkgroups(wxR, wyR);
    }
    pass.end();
    if (ts) { enc.resolveQuerySet(ts.querySet, 0, 2, ts.resolveBuf, 0); enc.copyBufferToBuffer(ts.resolveBuf, 0, ts.readBuf, 0, 16); }
    this.device.queue.submit([enc.finish()]);
    uBuf.destroy(); dBuf.destroy(); sBuf.destroy();

    const result: GpuTessellationResult = {
      vertexBuffer, indexBuffer, vertexCount: batch.totalVertices, indexCount: batch.totalIndices,
      spans: batch.spans, fallbackIndices: [...batch.fallbackIndices], gpuTimeMs: null,
      destroy: () => { vertexBuffer.destroy(); indexBuffer.destroy(); fallbackBuffer.destroy(); },
    };
    const gpuTimePromise = this.readTimestampMs(ts).then((ms) => { result.gpuTimeMs = ms; return ms; });
    return { result, fallbackBuffer, gpuTimePromise };
  }

  async readback(result: GpuTessellationResult, fallbackBuffer: GPUBuffer, gpuTimePromise?: Promise<number | null>): Promise<GpuReadbackBuffers> {
    const vBytes = Math.max(GPU_VERTEX_BYTES, result.vertexCount * GPU_VERTEX_BYTES);
    const iBytes = Math.max(16, result.indexCount * 4);
    const fBytes = Math.max(16, Math.max(result.spans.length, 1) * 4);
    const vRead = this.device.createBuffer({ size: vBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const iRead = this.device.createBuffer({ size: iBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const fRead = this.device.createBuffer({ size: fBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      const enc = this.device.createCommandEncoder({ label: 'gpu-tess-readback' });
      enc.copyBufferToBuffer(result.vertexBuffer, 0, vRead, 0, vBytes);
      enc.copyBufferToBuffer(result.indexBuffer, 0, iRead, 0, iBytes);
      enc.copyBufferToBuffer(fallbackBuffer, 0, fRead, 0, fBytes);
      this.device.queue.submit([enc.finish()]);
      await Promise.all([vRead.mapAsync(GPUMapMode.READ), iRead.mapAsync(GPUMapMode.READ), fRead.mapAsync(GPUMapMode.READ)]);
      const vertexBytes = vRead.getMappedRange().slice(0, result.vertexCount * GPU_VERTEX_BYTES);
      const indices = new Uint32Array(iRead.getMappedRange().slice(0, result.indexCount * 4));
      const fallbackFlags = new Uint32Array(fRead.getMappedRange().slice(0, result.spans.length * 4));
      vRead.unmap(); iRead.unmap(); fRead.unmap();
      const gpuTimeMs = gpuTimePromise ? await gpuTimePromise : result.gpuTimeMs;
      return { vertexBytes, indices, fallbackFlags, gpuTimeMs };
    } finally {
      vRead.destroy(); iRead.destroy(); fRead.destroy();
    }
  }
}
