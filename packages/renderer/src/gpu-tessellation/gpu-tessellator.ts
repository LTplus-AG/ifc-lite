/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU compute tessellation engine (`GpuTessellator`) covering all 4 IFC
 * parametric solid classes: extrusions (parametric + arbitrary), swept disks,
 * revolved solids, and surface-curve sweeps.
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
  assertStorageBindingLimit,
  createGpuDataBuffer,
  createGpuTimestampPair,
  destroyGpuTimestampPair,
  dispatchGrid,
  readGpuTimestampMs,
  withGpuErrorScopes,
} from './gpu-dispatch-helpers.js';
import { revolvedWgsl } from './revolved.wgsl.js';
import { surfaceCurveSweepWgsl } from './surface-curve-sweep.wgsl.js';
import { retainGpuTessellatedSpans } from './retain-spans.js';
import { sweptDiskWgsl } from './swept-disk.wgsl.js';
import {
  GPU_VERTEX_BYTES,
  type GpuTessellationResult,
  type PackedArbitraryExtrusionBatch,
  type PackedParametricExtrusionBatch,
  type PackedRevolvedBatch,
  type PackedSurfaceSweepBatch,
  type PackedSweptDiskBatch,
} from './types.js';

export {
  assertStorageBindingLimit,
  createGpuDataBuffer,
  createGpuTimestampPair,
  destroyGpuTimestampPair,
  dispatchGrid,
  readGpuTimestampMs,
  withGpuErrorScopes,
};

export interface GpuReadbackBuffers { vertexBytes: ArrayBuffer; indices: Uint32Array; fallbackFlags: Uint32Array; gpuTimeMs: number | null; }
export interface GpuDispatchHandle {
  result: GpuTessellationResult;
  fallbackBuffer: GPUBuffer | null;
  /** Per packed span in shader order. Null means the staging copy could not be read. */
  fallbackFlags?: Promise<Uint32Array | null>;
  gpuTimePromise: Promise<number | null>;
  /** Resolves to the first WebGPU `out-of-memory`, `internal`, or `validation` error from this dispatch, or `null` if valid. */
  ready: Promise<GPUError | null>;
}

interface DispatchOptions { measureGpuTime?: boolean; readFallbackFlags?: boolean }

async function mapFallbackFlags(buffer: GPUBuffer, byteLength: number): Promise<Uint32Array | null> {
  try {
    await buffer.mapAsync(GPUMapMode.READ);
    return new Uint32Array(buffer.getMappedRange().slice(0, byteLength));
  } catch (error) {
    // swallow-ok: the caller treats an unreadable batch as a CPU fallback
    void error;
    return null;
  } finally {
    buffer.destroy();
  }
}

type PipeKey = 'fast' | 'complex' | 'arbTiny' | 'arbSmall' | 'arbMed' | 'arbGeneral' | 'diskFrames' | 'diskTube' | 'revolved' | 'surfaceSweep';

const PIPE_SPEC: Record<PipeKey, { label: string; code: string; entryPoint: string }> = {
  fast: { label: 'gpu-tess-param-fast', code: extrusionFastWgsl, entryPoint: 'main' },
  complex: { label: 'gpu-tess-param-complex', code: extrusionParametricWgsl, entryPoint: 'main' },
  arbTiny: { label: 'gpu-tess-arb-tiny', code: extrusionArbitraryTinyWgsl, entryPoint: 'main' },
  arbSmall: { label: 'gpu-tess-arb-small', code: extrusionArbitrarySmallWgsl, entryPoint: 'main' },
  arbMed: { label: 'gpu-tess-arb-med', code: extrusionArbitraryMedWgsl, entryPoint: 'main' },
  arbGeneral: { label: 'gpu-tess-arb-general', code: extrusionArbitraryWgsl, entryPoint: 'main' },
  diskFrames: { label: 'gpu-tess-disk-frames', code: sweptDiskWgsl, entryPoint: 'buildFrames' },
  diskTube: { label: 'gpu-tess-disk-tube', code: sweptDiskWgsl, entryPoint: 'tessellateTube' },
  revolved: { label: 'gpu-tess-revolved', code: revolvedWgsl, entryPoint: 'main' },
  surfaceSweep: { label: 'gpu-tess-surface-sweep', code: surfaceCurveSweepWgsl, entryPoint: 'main' },
};

export class GpuTessellator {
  private readonly device: GPUDevice;
  private readonly pipes = new Map<PipeKey, GPUComputePipeline>();

  constructor(device: GPUDevice) { this.device = device; }

  private getPipe(key: PipeKey, created: PipeKey[]): GPUComputePipeline {
    let pipe = this.pipes.get(key);
    if (!pipe) {
      const { label, code, entryPoint } = PIPE_SPEC[key];
      const module = this.device.createShaderModule({ label, code });
      pipe = this.device.createComputePipeline({ label, layout: 'auto', compute: { module, entryPoint } });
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

  private runDispatch(
    label: string,
    batch: { totalVertices: number; totalIndices: number; count: number; spans: GpuTessellationResult['spans']; fallbackIndices: number[] },
    options: DispatchOptions | undefined,
    extraChecks: [number, string][],
    record: (ctx: {
      pass: GPUComputePassEncoder;
      outs: { vOut: GPUBuffer; iOut: GPUBuffer; fOut: GPUBuffer };
      tempBuf: (data: ArrayBufferView | ArrayBuffer, usage: GPUBufferUsageFlags, lbl: string) => GPUBuffer;
      pipe: (key: PipeKey) => GPUComputePipeline;
    }) => void,
  ): GpuDispatchHandle {
    const vBytes = Math.max(GPU_VERTEX_BYTES, batch.totalVertices * GPU_VERTEX_BYTES);
    const iBytes = Math.max(16, batch.totalIndices * 4);
    const fBytes = Math.max(16, Math.max(batch.count, 1) * 4);
    assertStorageBindingLimit(this.device, vBytes, 'gpu-tess-vertices');
    assertStorageBindingLimit(this.device, iBytes, 'gpu-tess-indices');
    for (const [bytes, lbl] of extraChecks) assertStorageBindingLimit(this.device, Math.max(16, bytes), lbl);

    const createdPipes: PipeKey[] = [];
    const { value, ready } = withGpuErrorScopes(
      this.device,
      () => {
        const temps: GPUBuffer[] = [];
        const tempBuf = (data: ArrayBufferView | ArrayBuffer, usage: GPUBufferUsageFlags, lbl: string): GPUBuffer => {
          const b = createGpuDataBuffer(this.device, data, usage, lbl);
          temps.push(b);
          return b;
        };
        let outs: { vOut: GPUBuffer; iOut: GPUBuffer; fOut: GPUBuffer } | undefined;
        let ts: ReturnType<typeof createGpuTimestampPair> = null;
        let flagStage: GPUBuffer | undefined;
        try {
          outs = this.allocOutputs(vBytes, iBytes, fBytes);
          ts = createGpuTimestampPair(this.device, options?.measureGpuTime);
          const enc = this.device.createCommandEncoder({ label });
          const pass = enc.beginComputePass(ts ? { timestampWrites: { querySet: ts.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined);
          record({ pass, outs, tempBuf, pipe: (k) => this.getPipe(k, createdPipes) });
          pass.end();
          if (ts) { enc.resolveQuerySet(ts.querySet, 0, 2, ts.resolveBuf, 0); enc.copyBufferToBuffer(ts.resolveBuf, 0, ts.readBuf, 0, 16); }
          if (options?.readFallbackFlags) {
            flagStage = this.device.createBuffer({ label: 'gpu-tess-fallback-read', size: fBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
            enc.copyBufferToBuffer(outs.fOut, 0, flagStage, 0, fBytes);
          }
          this.device.queue.submit([enc.finish()]);
          return { ...outs, ts, flagStage };
        } catch (error) {
          flagStage?.destroy();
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

    const { vOut, iOut, fOut, ts, flagStage } = value;
    const result: GpuTessellationResult = {
      vertexBuffer: vOut, indexBuffer: iOut, vertexCount: batch.totalVertices, indexCount: batch.totalIndices,
      spans: batch.spans, fallbackIndices: [...batch.fallbackIndices], gpuTimeMs: null,
      destroy: () => { vOut.destroy(); iOut.destroy(); fOut.destroy(); },
    };
    const gpuTimePromise = readGpuTimestampMs(ts).then((ms) => { result.gpuTimeMs = ms; return ms; });
    const fallbackFlags = flagStage ? mapFallbackFlags(flagStage, batch.spans.length * 4) : undefined;
    return { result, fallbackBuffer: fOut, fallbackFlags, gpuTimePromise, ready };
  }

  dispatchParametricExtrusions(batch: PackedParametricExtrusionBatch, options?: DispatchOptions): GpuDispatchHandle {
    return this.runDispatch('gpu-tess-param', batch, options, [[batch.descriptors.byteLength, 'gpu-tess-param-in']], ({ pass, outs, tempBuf, pipe }) => {
      const dBuf = tempBuf(batch.descriptors, GPUBufferUsage.STORAGE, 'gpu-tess-param-in');
      const tier = (key: PipeKey, start: number, count: number) => {
        if (count <= 0) return;
        const [wx, wy] = dispatchGrid(count);
        const uBuf = tempBuf(new Uint32Array([count, wx, start, 0]), GPUBufferUsage.UNIFORM, `gpu-tess-${key}-u`);
        const p = pipe(key);
        const bg = this.device.createBindGroup({
          layout: p.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } },
            { binding: 2, resource: { buffer: outs.vOut } }, { binding: 3, resource: { buffer: outs.iOut } },
            { binding: 4, resource: { buffer: outs.fOut } },
          ],
        });
        pass.setPipeline(p); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(wx, wy);
      };
      const fastCount = Math.min(Math.max(batch.fastCount, 0), batch.count);
      tier('fast', 0, fastCount);
      tier('complex', fastCount, batch.count - fastCount);
    });
  }

  dispatchArbitraryExtrusions(batch: PackedArbitraryExtrusionBatch, options?: DispatchOptions): GpuDispatchHandle {
    return this.runDispatch('gpu-tess-arb', batch, options, [
      [batch.descriptors.byteLength, 'gpu-tess-arb-in'],
      [batch.points.byteLength, 'gpu-tess-arb-pts'],
      [batch.holeMeta.byteLength, 'gpu-tess-arb-holes'],
    ], ({ pass, outs, tempBuf, pipe }) => {
      const dBuf = tempBuf(batch.descriptors, GPUBufferUsage.STORAGE, 'gpu-tess-arb-in');
      const pBuf = tempBuf(batch.points, GPUBufferUsage.STORAGE, 'gpu-tess-arb-pts');
      const hBuf = tempBuf(batch.holeMeta, GPUBufferUsage.STORAGE, 'gpu-tess-arb-holes');
      const tier = (key: PipeKey, start: number, count: number, withHoles: boolean) => {
        if (count <= 0) return;
        const [wx, wy] = dispatchGrid(count);
        const uBuf = tempBuf(new Uint32Array([count, wx, start, 0]), GPUBufferUsage.UNIFORM, `gpu-tess-${key}-u`);
        const p = pipe(key);
        const entries: GPUBindGroupEntry[] = withHoles
          ? [
              { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } },
              { binding: 2, resource: { buffer: pBuf } }, { binding: 3, resource: { buffer: hBuf } },
              { binding: 4, resource: { buffer: outs.vOut } }, { binding: 5, resource: { buffer: outs.iOut } },
              { binding: 6, resource: { buffer: outs.fOut } },
            ]
          : [
              { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } },
              { binding: 2, resource: { buffer: pBuf } }, { binding: 3, resource: { buffer: outs.vOut } },
              { binding: 4, resource: { buffer: outs.iOut } }, { binding: 5, resource: { buffer: outs.fOut } },
            ];
        pass.setPipeline(p); pass.setBindGroup(0, this.device.createBindGroup({ layout: p.getBindGroupLayout(0), entries })); pass.dispatchWorkgroups(wx, wy);
      };
      const tiny = Math.min(Math.max(batch.tinyCount, 0), batch.count);
      const small = Math.min(Math.max(batch.smallCount, tiny), batch.count);
      const med = Math.min(Math.max(batch.medCount, small), batch.count);
      tier('arbTiny', 0, tiny, false);
      tier('arbSmall', tiny, small - tiny, false);
      tier('arbMed', small, med - small, true);
      tier('arbGeneral', med, batch.count - med, true);
    });
  }

  dispatchSweptDisks(batch: PackedSweptDiskBatch, options?: DispatchOptions): GpuDispatchHandle {
    return this.runDispatch('gpu-tess-disk', batch, options, [
      [batch.descriptors.byteLength, 'gpu-tess-disk-in'],
      [batch.stations.byteLength, 'gpu-tess-disk-stations'],
    ], ({ pass, outs, tempBuf, pipe }) => {
      if (batch.count <= 0 || batch.totalRingWork <= 0) return;
      const dBuf = tempBuf(batch.descriptors, GPUBufferUsage.STORAGE, 'gpu-tess-disk-in');
      const sBuf = tempBuf(batch.stations, GPUBufferUsage.STORAGE, 'gpu-tess-disk-stations');
      const [wxF, wyF] = dispatchGrid(batch.count);
      const [wxR, wyR] = dispatchGrid(batch.totalRingWork);
      const uBuf = tempBuf(new Uint32Array([batch.count, batch.totalRingWork, wxF, wxR]), GPUBufferUsage.UNIFORM, 'gpu-tess-disk-u');
      const pFrames = pipe('diskFrames');
      const bgFrames = this.device.createBindGroup({
        layout: pFrames.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } }, { binding: 2, resource: { buffer: sBuf } }],
      });
      pass.setPipeline(pFrames); pass.setBindGroup(0, bgFrames); pass.dispatchWorkgroups(wxF, wyF);
      const pTube = pipe('diskTube');
      const bgTube = this.device.createBindGroup({
        layout: pTube.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } },
          { binding: 2, resource: { buffer: sBuf } }, { binding: 3, resource: { buffer: outs.vOut } },
          { binding: 4, resource: { buffer: outs.iOut } },
        ],
      });
      pass.setPipeline(pTube); pass.setBindGroup(0, bgTube); pass.dispatchWorkgroups(wxR, wyR);
    });
  }

  dispatchRevolvedSolids(batch: PackedRevolvedBatch, options?: DispatchOptions): GpuDispatchHandle {
    return this.runDispatch('gpu-tess-revolved', batch, options, [
      [batch.descriptors.byteLength, 'gpu-tess-rev-in'],
      [batch.points.byteLength, 'gpu-tess-rev-pts'],
      [batch.holeMeta.byteLength, 'gpu-tess-rev-holes'],
    ], ({ pass, outs, tempBuf, pipe }) => {
      if (batch.count <= 0) return;
      const dBuf = tempBuf(batch.descriptors, GPUBufferUsage.STORAGE, 'gpu-tess-rev-in');
      const pBuf = tempBuf(batch.points, GPUBufferUsage.STORAGE, 'gpu-tess-rev-pts');
      const hBuf = tempBuf(batch.holeMeta, GPUBufferUsage.STORAGE, 'gpu-tess-rev-holes');
      const [wx, wy] = dispatchGrid(batch.count);
      const uBuf = tempBuf(new Uint32Array([batch.count, wx, 0, 0]), GPUBufferUsage.UNIFORM, 'gpu-tess-rev-u');
      const p = pipe('revolved');
      const bg = this.device.createBindGroup({
        layout: p.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } },
          { binding: 2, resource: { buffer: pBuf } }, { binding: 3, resource: { buffer: hBuf } },
          { binding: 4, resource: { buffer: outs.vOut } }, { binding: 5, resource: { buffer: outs.iOut } },
          { binding: 6, resource: { buffer: outs.fOut } },
        ],
      });
      pass.setPipeline(p); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(wx, wy);
    });
  }

  dispatchSurfaceCurveSweeps(batch: PackedSurfaceSweepBatch, options?: DispatchOptions): GpuDispatchHandle {
    return this.runDispatch('gpu-tess-surface-sweep', batch, options, [
      [batch.descriptors.byteLength, 'gpu-tess-surf-in'],
      [batch.points2d.byteLength, 'gpu-tess-surf-pts'],
      [batch.holeMeta.byteLength, 'gpu-tess-surf-holes'],
      [batch.frames3d.byteLength, 'gpu-tess-surf-frames'],
    ], ({ pass, outs, tempBuf, pipe }) => {
      if (batch.count <= 0) return;
      const dBuf = tempBuf(batch.descriptors, GPUBufferUsage.STORAGE, 'gpu-tess-surf-in');
      const pBuf = tempBuf(batch.points2d, GPUBufferUsage.STORAGE, 'gpu-tess-surf-pts');
      const hBuf = tempBuf(batch.holeMeta, GPUBufferUsage.STORAGE, 'gpu-tess-surf-holes');
      const fBuf = tempBuf(batch.frames3d, GPUBufferUsage.STORAGE, 'gpu-tess-surf-frames');
      const [wx, wy] = dispatchGrid(batch.count);
      const uBuf = tempBuf(new Uint32Array([batch.count, wx, 0, 0]), GPUBufferUsage.UNIFORM, 'gpu-tess-surf-u');
      const p = pipe('surfaceSweep');
      const bg = this.device.createBindGroup({
        layout: p.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: { buffer: dBuf } },
          { binding: 2, resource: { buffer: pBuf } }, { binding: 3, resource: { buffer: hBuf } },
          { binding: 4, resource: { buffer: fBuf } }, { binding: 5, resource: { buffer: outs.vOut } },
          { binding: 6, resource: { buffer: outs.iOut } }, { binding: 7, resource: { buffer: outs.fOut } },
        ],
      });
      pass.setPipeline(p); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(wx, wy);
    });
  }

  /** Keep only spans for accepted entities, compacting their indices on the GPU when needed. */
  retainSpans(result: GpuTessellationResult, rejected: ReadonlySet<number>): Promise<GpuTessellationResult | null> {
    return retainGpuTessellatedSpans(this.device, result, rejected);
  }

  /** Read back vertex/index/fallback buffers. Pass the live flag buffer to inspect rejected spans. */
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
