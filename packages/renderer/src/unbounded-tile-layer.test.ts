/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  UNBOUNDED_INSTANCE_STRIDE,
  UnboundedTileLayer,
  type UnboundedTilePayload,
} from './unbounded/index.js';
import {
  isPointClipped,
  packUnboundedClipUniforms,
  UNBOUNDED_UNIFORM_FLOATS,
  VIS_FLAG_HIDDEN,
  VIS_FLAG_SECTION_EXEMPT,
  VIS_FLAG_SELECTED,
} from './unbounded/unbounded-clip.js';
import { GPU_PAGE_BYTES, pageRoundedBytes, UnboundedGpuPagePool } from './unbounded/unbounded-gpu-pool.js';
import { tilePoolBytes } from './unbounded/unbounded-tile-room.js';
import type { ExternalTileEncodeInput, ExternalTileLayer } from './external-tile-layer.js';
import type { RelativeToEyeFrame, RelativeToEyeSnapshot } from './relative-to-eye.js';

const g = globalThis as Record<string, unknown>;
g.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };
g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 };
g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
g.GPUMapMode ??= { READ: 1, WRITE: 2 };

interface FakeBuffer extends GPUBuffer {
  readonly label: string;
  readonly bytes: Uint8Array;
  destroyed: boolean;
  writes: Array<{ offset: number; byteLength: number }>;
}

interface FakeTexture extends GPUTexture {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly format: GPUTextureFormat;
  readonly u32: Uint32Array;
  readonly f32: Float32Array;
  destroyed: boolean;
}

function attachmentView(label: string): GPUTextureView {
  return { __brand: 'GPUTextureView', label };
}

interface FakeTextureView {
  readonly label: string;
  readonly texture?: FakeTexture;
}

interface FakeBindGroup {
  readonly label: string;
  readonly entries: ReadonlyArray<GPUBindGroupEntry>;
}

interface FakeRenderPassRecord {
  colorAttachments: ReadonlyArray<{ view: unknown; resolveTarget?: unknown; loadOp: string; storeOp: string }>;
  depthStoreOp?: string;
  depthLoadOp?: string;
  stencilLoadOp?: string;
  stencilStoreOp?: string;
  scissor?: { x: number; y: number; width: number; height: number };
  pipelines: string[];
  vertexBuffers: Array<{ slot: number; buffer: FakeBuffer; offset: number; size: number }>;
  draws: Array<{ indexCount: number; instanceCount: number }>;
  ended: boolean;
}

function projectRte(
  vp: Float32Array,
  eyePos: readonly [number, number, number],
): [number, number, number] | null {
  const x = eyePos[0], y = eyePos[1], z = eyePos[2];
  const cx = vp[0]! * x + vp[4]! * y + vp[8]! * z + vp[12]!;
  const cy = vp[1]! * x + vp[5]! * y + vp[9]! * z + vp[13]!;
  const cz = vp[2]! * x + vp[6]! * y + vp[10]! * z + vp[14]!;
  const cw = vp[3]! * x + vp[7]! * y + vp[11]! * z + vp[15]!;
  if (cw <= 1e-6) return null;
  return [cx / cw, cy / cw, cz / cw];
}

function rasterizePickTriangle(
  idTex: FakeTexture,
  zTex: FakeTexture,
  modelTex: FakeTexture | undefined,
  depthBuf: Float32Array,
  vp: Float32Array,
  uF32: Float32Array,
  uU32: Uint32Array,
  e0: readonly [number, number, number],
  e1: readonly [number, number, number],
  e2: readonly [number, number, number],
  expressId: number,
  modelIndex: number,
  sectionExempt: boolean,
): void {
  const n0 = projectRte(vp, e0), n1 = projectRte(vp, e1), n2 = projectRte(vp, e2);
  if (!n0 || !n1 || !n2) return;
  const w = idTex.width, h = idTex.height;
  const x0 = (n0[0] * 0.5 + 0.5) * w, y0 = (0.5 - n0[1] * 0.5) * h;
  const x1 = (n1[0] * 0.5 + 0.5) * w, y1 = (0.5 - n1[1] * 0.5) * h;
  const x2 = (n2[0] * 0.5 + 0.5) * w, y2 = (0.5 - n2[1] * 0.5) * h;
  const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
  if (Math.abs(area) < 1e-6) return;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
  const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1, y2)));
  const invA = 1 / area;
  for (let py = minY; py <= maxY; py++) {
    const sy = py + 0.5;
    for (let px = minX; px <= maxX; px++) {
      const sx = px + 0.5;
      const w0 = ((x1 - sx) * (y2 - sy) - (y1 - sy) * (x2 - sx)) * invA;
      const w1 = ((x2 - sx) * (y0 - sy) - (y2 - sy) * (x0 - sx)) * invA;
      const w2 = 1 - w0 - w1;
      if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
      const ndcZ = w0 * n0[2] + w1 * n1[2] + w2 * n2[2];
      if (ndcZ < 0 || ndcZ > 1) continue;
      const eye: [number, number, number] = [
        w0 * e0[0] + w1 * e1[0] + w2 * e2[0],
        w0 * e0[1] + w1 * e1[1] + w2 * e2[1],
        w0 * e0[2] + w1 * e1[2] + w2 * e2[2],
      ];
      if (isPointClipped(eye, uF32, uU32, sectionExempt)) continue;
      const idx = py * w + px;
      if (ndcZ > depthBuf[idx]!) {
        depthBuf[idx] = ndcZ;
        idTex.u32[idx] = expressId >>> 0;
        zTex.f32[idx] = ndcZ;
        if (modelTex) modelTex.u32[idx] = modelIndex >>> 0;
      }
    }
  }
}

function createFakeGpuDevice(opts?: {
  maxBufferSize?: number;
  deferredWorkDone?: boolean;
  onMapAsync?: () => Promise<void>;
}) {
  const buffers: FakeBuffer[] = [];
  const passes: FakeRenderPassRecord[] = [];
  const bindGroupLayouts: Array<{ label?: string; entries: GPUBindGroupLayoutEntry[] }> = [];
  const pipelineDescs: GPURenderPipelineDescriptor[] = [];
  const listeners = new Map<string, Set<EventListener>>();
  const workResolvers: Array<() => void> = [];

  const makeBuffer = (desc: GPUBufferDescriptor): FakeBuffer => {
    const bytes = new Uint8Array(desc.size);
    let mapped = false;
    const buf: FakeBuffer = {
      label: desc.label ?? '',
      size: desc.size,
      usage: desc.usage,
      mapState: 'unmapped',
      bytes,
      destroyed: false,
      writes: [],
      destroy() { buf.destroyed = true; },
      async mapAsync() {
        if (opts?.onMapAsync) await opts.onMapAsync();
        mapped = true;
      },
      getMappedRange(offset = 0, size = desc.size - offset) {
        if (!mapped) throw new Error('buffer not mapped');
        return bytes.buffer.slice(offset, offset + size);
      },
      unmap() { mapped = false; },
    } as unknown as FakeBuffer;
    buffers.push(buf);
    return buf;
  };

  const device = {
    limits: { maxBufferSize: opts?.maxBufferSize ?? 256 * 1024 * 1024 },
    createBuffer: makeBuffer,
    createTexture(desc: GPUTextureDescriptor) {
      const size = desc.size as GPUExtent3DDict;
      const w = size.width, h = size.height ?? 1;
      const backing = new ArrayBuffer(w * h * 4);
      const tex: FakeTexture = {
        label: desc.label ?? '',
        width: w,
        height: h,
        format: desc.format,
        u32: new Uint32Array(backing),
        f32: new Float32Array(backing),
        destroyed: false,
        createView(): FakeTextureView { return { label: desc.label ?? 'view', texture: tex }; },
        destroy() { tex.destroyed = true; },
      } as unknown as FakeTexture;
      return tex;
    },
    createShaderModule(desc: GPUShaderModuleDescriptor) { return { label: desc.label ?? '', code: desc.code }; },
    createBindGroupLayout(desc: GPUBindGroupLayoutDescriptor) {
      const entries = [...desc.entries];
      bindGroupLayouts.push({ label: desc.label, entries });
      return { label: desc.label ?? '', entries };
    },
    createPipelineLayout(desc: GPUPipelineLayoutDescriptor) { return { label: desc.label ?? '' }; },
    createRenderPipeline(desc: GPURenderPipelineDescriptor) {
      pipelineDescs.push(desc);
      return { label: desc.label ?? '', desc };
    },
    createBindGroup(desc: GPUBindGroupDescriptor): FakeBindGroup {
      return { label: desc.label ?? '', entries: [...desc.entries] };
    },
    createCommandEncoder() {
      return {
        beginRenderPass(desc: GPURenderPassDescriptor) {
          const atts = [...desc.colorAttachments];
          const rec: FakeRenderPassRecord = {
            colorAttachments: atts.map((c) => ({
              view: c?.view,
              resolveTarget: c?.resolveTarget,
              loadOp: c?.loadOp ?? '',
              storeOp: c?.storeOp ?? '',
            })),
            depthStoreOp: desc.depthStencilAttachment?.depthStoreOp,
            depthLoadOp: desc.depthStencilAttachment?.depthLoadOp,
            stencilLoadOp: desc.depthStencilAttachment?.stencilLoadOp,
            stencilStoreOp: desc.depthStencilAttachment?.stencilStoreOp,
            pipelines: [],
            vertexBuffers: [],
            draws: [],
            ended: false,
          };
          passes.push(rec);

          const idTex = (atts[0]?.view as FakeTextureView | undefined)?.texture;
          const zTex = (atts[1]?.view as FakeTextureView | undefined)?.texture;
          const modelTex = (atts[2]?.view as FakeTextureView | undefined)?.texture;
          const depthTex = (desc.depthStencilAttachment?.view as FakeTextureView | undefined)?.texture;
          const isPickPass = idTex?.format === 'r32uint' && zTex?.format === 'r32float' && depthTex?.format === 'depth32float';
          if (isPickPass) {
            if (atts[0]?.loadOp === 'clear') idTex.u32.fill(0);
            if (atts[1]?.loadOp === 'clear') zTex.f32.fill(0);
            if (atts[2]?.loadOp === 'clear' && modelTex) modelTex.u32.fill(0);
            if (desc.depthStencilAttachment?.depthLoadOp === 'clear') depthTex.f32.fill(desc.depthStencilAttachment.depthClearValue ?? 0);
          }

          let curPipe = '';
          let curBg: FakeBindGroup | null = null;
          let curDynOffset = 0;
          const curVbs = new Map<number, { buffer: FakeBuffer; offset: number; size: number }>();
          let curIb: { buffer: FakeBuffer; format: GPUIndexFormat; offset: number } | null = null;

          const readUniforms = () => {
            const b0 = curBg?.entries.find((e) => e.binding === 0)?.resource as { buffer: FakeBuffer } | undefined;
            if (!b0) return null;
            const uF32 = new Float32Array(b0.buffer.bytes.buffer, curDynOffset, UNBOUNDED_UNIFORM_FLOATS);
            const uU32 = new Uint32Array(b0.buffer.bytes.buffer, curDynOffset, UNBOUNDED_UNIFORM_FLOATS);
            const vp = uF32.subarray(0, 16);
            const dx = uF32[16]! + uF32[20]!, dy = uF32[17]! + uF32[21]!, dz = uF32[18]! + uF32[22]!;
            return { uF32, uU32, vp, delta: [dx, dy, dz] as const };
          };

          return {
            setScissorRect(x: number, y: number, width: number, height: number) { rec.scissor = { x, y, width, height }; },
            setPipeline(p: { label?: string }) { curPipe = p.label ?? ''; rec.pipelines.push(curPipe); },
            setBindGroup(_idx: number, bg: FakeBindGroup, dynOffsets?: number[]) {
              curBg = bg;
              curDynOffset = dynOffsets?.[0] ?? 0;
            },
            setVertexBuffer(slot: number, buffer: FakeBuffer, offset = 0, size = buffer.size - offset) {
              curVbs.set(slot, { buffer, offset, size });
              rec.vertexBuffers.push({ slot, buffer, offset, size });
            },
            setIndexBuffer(buffer: FakeBuffer, format: GPUIndexFormat, offset = 0) {
              curIb = { buffer, format, offset };
            },
            drawIndexed(indexCount: number, instanceCount = 1) {
              rec.draws.push({ indexCount, instanceCount });
              if (!isPickPass || !idTex || !zTex || !depthTex || !curIb) return;
              const u = readUniforms();
              if (!u) return;
              const readIdx = (k: number) => {
                const dv = new DataView(curIb!.buffer.bytes.buffer);
                return curIb!.format === 'uint16'
                  ? dv.getUint16(curIb!.offset + k * 2, true)
                  : dv.getUint32(curIb!.offset + k * 4, true);
              };

              if (curPipe === 'unbounded-pick-flat-pipe') {
                const vb = curVbs.get(0);
                const prodRes = curBg?.entries.find((e) => e.binding === 1)?.resource as { buffer: FakeBuffer } | undefined;
                if (!vb || !prodRes) return;
                const vDv = new DataView(vb.buffer.bytes.buffer);
                const pU32 = new Uint32Array(prodRes.buffer.bytes.buffer);
                for (let t = 0; t + 2 < indexCount; t += 3) {
                  const i0 = readIdx(t), i1 = readIdx(t + 1), i2 = readIdx(t + 2);
                  const prodIdx = vDv.getUint32(vb.offset + i0 * 20 + 16, true);
                  const expressId = pU32[prodIdx * 4]! >>> 0;
                  const flags = pU32[prodIdx * 4 + 2]! >>> 0;
                  if ((flags & 1) !== 0) continue;
                  const vtx = (vi: number): [number, number, number] => [
                    vDv.getFloat32(vb.offset + vi * 20 + 0, true) + u.delta[0],
                    vDv.getFloat32(vb.offset + vi * 20 + 4, true) + u.delta[1],
                    vDv.getFloat32(vb.offset + vi * 20 + 8, true) + u.delta[2],
                  ];
                  rasterizePickTriangle(idTex, zTex, modelTex, depthTex.f32, u.vp, u.uF32, u.uU32, vtx(i0), vtx(i1), vtx(i2), expressId, u.uU32[27]! >>> 0, (flags & 4) !== 0);
                }
              } else if (curPipe === 'unbounded-pick-inst-pipe') {
                const vb0 = curVbs.get(0), vb1 = curVbs.get(1), vb2 = curVbs.get(2);
                if (!vb0 || !vb1 || !vb2) return;
                const pDv = new DataView(vb0.buffer.bytes.buffer);
                const iDv = new DataView(vb1.buffer.bytes.buffer);
                const fDv = new DataView(vb2.buffer.bytes.buffer);
                for (let inst = 0; inst < instanceCount; inst++) {
                  const flags = fDv.getUint32(vb2.offset + inst * 4, true);
                  if ((flags & 1) !== 0) continue;
                  const base = vb1.offset + inst * UNBOUNDED_INSTANCE_STRIDE;
                  const r0 = [iDv.getFloat32(base + 0, true), iDv.getFloat32(base + 4, true), iDv.getFloat32(base + 8, true), iDv.getFloat32(base + 12, true)];
                  const r1 = [iDv.getFloat32(base + 16, true), iDv.getFloat32(base + 20, true), iDv.getFloat32(base + 24, true), iDv.getFloat32(base + 28, true)];
                  const r2 = [iDv.getFloat32(base + 32, true), iDv.getFloat32(base + 36, true), iDv.getFloat32(base + 40, true), iDv.getFloat32(base + 44, true)];
                  const expressId = iDv.getUint32(base + 52, true);
                  const vtx = (vi: number): [number, number, number] => {
                    const px = pDv.getFloat32(vb0.offset + vi * 16 + 0, true);
                    const py = pDv.getFloat32(vb0.offset + vi * 16 + 4, true);
                    const pz = pDv.getFloat32(vb0.offset + vi * 16 + 8, true);
                    return [
                      r0[0]! * px + r0[1]! * py + r0[2]! * pz + r0[3]! + u.delta[0],
                      r1[0]! * px + r1[1]! * py + r1[2]! * pz + r1[3]! + u.delta[1],
                      r2[0]! * px + r2[1]! * py + r2[2]! * pz + r2[3]! + u.delta[2],
                    ];
                  };
                  for (let t = 0; t + 2 < indexCount; t += 3) {
                    rasterizePickTriangle(idTex, zTex, modelTex, depthTex.f32, u.vp, u.uF32, u.uU32, vtx(readIdx(t)), vtx(readIdx(t + 1)), vtx(readIdx(t + 2)), expressId, u.uU32[27]! >>> 0, (flags & 4) !== 0);
                  }
                }
              } else if (curPipe === 'unbounded-pick-hlod-pipe') {
                const vb0 = curVbs.get(0), vb1 = curVbs.get(1);
                if (!vb0 || !vb1) return;
                const uDv = new DataView(vb0.buffer.bytes.buffer);
                const bDv = new DataView(vb1.buffer.bytes.buffer);
                for (let inst = 0; inst < instanceCount; inst++) {
                  const base = vb1.offset + inst * 32;
                  const mn = [bDv.getFloat32(base + 0, true), bDv.getFloat32(base + 4, true), bDv.getFloat32(base + 8, true)];
                  const mx = [bDv.getFloat32(base + 12, true), bDv.getFloat32(base + 16, true), bDv.getFloat32(base + 20, true)];
                  const sampleId = bDv.getUint32(base + 28, true);
                  const vtx = (vi: number): [number, number, number] => {
                    const ux = uDv.getFloat32(vb0.offset + vi * 24 + 0, true);
                    const uy = uDv.getFloat32(vb0.offset + vi * 24 + 4, true);
                    const uz = uDv.getFloat32(vb0.offset + vi * 24 + 8, true);
                    return [
                      mn[0]! + (mx[0]! - mn[0]!) * ux + u.delta[0],
                      mn[1]! + (mx[1]! - mn[1]!) * uy + u.delta[1],
                      mn[2]! + (mx[2]! - mn[2]!) * uz + u.delta[2],
                    ];
                  };
                  const boxModel = (u.uU32[27]! >>> 0) === 0xffffffff ? bDv.getUint32(base + 24, true) : (u.uU32[27]! >>> 0);
                  for (let t = 0; t + 2 < indexCount; t += 3) {
                    rasterizePickTriangle(idTex, zTex, modelTex, depthTex.f32, u.vp, u.uF32, u.uU32, vtx(readIdx(t)), vtx(readIdx(t + 1)), vtx(readIdx(t + 2)), sampleId, boxModel, false);
                  }
                }
              }
            },
            end() { rec.ended = true; },
          };
        },
        copyTextureToBuffer(
          src: { texture: FakeTexture; origin?: { x?: number; y?: number } },
          dst: { buffer: FakeBuffer; offset?: number; bytesPerRow?: number },
          extent: { width: number; height: number },
        ) {
          const tex = src.texture;
          const ox = src.origin?.x ?? 0, oy = src.origin?.y ?? 0;
          const bpr = dst.bytesPerRow ?? 256;
          const baseOff = dst.offset ?? 0;
          const srcBytes = new Uint8Array(tex.u32.buffer);
          for (let row = 0; row < extent.height; row++) {
            const srcStart = ((oy + row) * tex.width + ox) * 4;
            dst.buffer.bytes.set(srcBytes.subarray(srcStart, srcStart + extent.width * 4), baseOff + row * bpr);
          }
        },
        finish() { return {}; },
      };
    },
    queue: {
      writeBuffer(buffer: FakeBuffer, bufferOffset: number, data: ArrayBufferView | ArrayBuffer, dataOffset = 0, size?: number) {
        const src = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset + dataOffset, size ?? (data.byteLength - dataOffset))
          : new Uint8Array(data, dataOffset, size ?? (data.byteLength - dataOffset));
        buffer.bytes.set(src, bufferOffset);
        buffer.writes.push({ offset: bufferOffset, byteLength: src.byteLength });
      },
      submit() {},
      onSubmittedWorkDone() {
        if (!opts?.deferredWorkDone) return Promise.resolve();
        return new Promise<void>((res) => { workResolvers.push(res); });
      },
    },
    addEventListener(type: string, fn: EventListener) {
      const set = listeners.get(type) ?? new Set<EventListener>();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
  } as unknown as GPUDevice;

  return {
    device,
    buffers,
    passes,
    bindGroupLayouts,
    pipelineDescs,
    listeners,
    flushWorkDone() {
      const copy = workResolvers.splice(0, workResolvers.length);
      for (const fn of copy) fn();
    },
  };
}

/** Build a screen-covering flat 20 B/vertex triangle at local Z = `z` bound to `prodIdx`. */
function makeFlatTriangleBytes(z: number, prodIdx: number): Uint8Array {
  const buf = new ArrayBuffer(60);
  const dv = new DataView(buf);
  const verts: Array<[number, number, number]> = [[-2, -2, z], [2, -2, z], [0, 2, z]];
  for (let i = 0; i < 3; i++) {
    dv.setFloat32(i * 20 + 0, verts[i]![0], true);
    dv.setFloat32(i * 20 + 4, verts[i]![1], true);
    dv.setFloat32(i * 20 + 8, verts[i]![2], true);
    dv.setUint32(i * 20 + 16, prodIdx >>> 0, true);
  }
  return new Uint8Array(buf);
}

/** Build a 16 B/vertex instanced prototype triangle at local Z = 0, optionally shifted in X. */
function makeProtoTriangleBytes(offsetX = 0): Uint8Array {
  const buf = new ArrayBuffer(48);
  const dv = new DataView(buf);
  const verts: Array<[number, number, number]> = [[-2 + offsetX, -2, 0], [2 + offsetX, -2, 0], [offsetX, 2, 0]];
  for (let i = 0; i < 3; i++) {
    dv.setFloat32(i * 16 + 0, verts[i]![0], true);
    dv.setFloat32(i * 16 + 4, verts[i]![1], true);
    dv.setFloat32(i * 16 + 8, verts[i]![2], true);
  }
  return new Uint8Array(buf);
}

function makeInstanceBytes(expressIds: number[], zOffsets?: number[], rgba8s?: number[]): Uint8Array {
  const buf = new ArrayBuffer(expressIds.length * UNBOUNDED_INSTANCE_STRIDE);
  const f32 = new Float32Array(buf);
  const dv = new DataView(buf);
  for (let i = 0; i < expressIds.length; i++) {
    const baseF = i * (UNBOUNDED_INSTANCE_STRIDE / 4);
    f32[baseF + 0] = 1;
    f32[baseF + 5] = 1;
    f32[baseF + 10] = 1;
    f32[baseF + 11] = zOffsets?.[i] ?? 0;
    dv.setUint32(i * UNBOUNDED_INSTANCE_STRIDE + 48, (rgba8s?.[i] ?? 0xff4488cc) >>> 0, true);
    dv.setUint32(i * UNBOUNDED_INSTANCE_STRIDE + 52, expressIds[i]! >>> 0, true);
  }
  return new Uint8Array(buf);
}

function makeTilePayload(tileId: number, opts?: {
  originYup?: [number, number, number];
  productIds?: number[];
  instExpressIds?: number[];
  instZOffsets?: number[];
  flatVertices?: Uint8Array;
  protoRepMapId?: number;
  protoHash?: [number, number];
  protoVertexFill?: number;
  protoVertices?: Uint8Array;
  omitGroupHash?: boolean;
  groupProtoKey?: number;
  omitPrototypes?: boolean;
  vertBytes?: number;
  emptyFlat?: boolean;
}): UnboundedTilePayload {
  const origin = opts?.originYup ?? [tileId * 10, 0, 0];
  const productIds = opts?.productIds ?? [tileId * 100 + 1, tileId * 100 + 2];
  const productColors = productIds.map((_, i) => (0xff112233 + i * 0x101010) >>> 0);
  const protoRepMapId = opts?.protoRepMapId ?? 47;
  const [hashLo, hashHi] = opts?.protoHash ?? [0x11223344, 0x55667788];
  const instIds = opts?.instExpressIds ?? [];
  const protoVerts = opts?.protoVertices ?? new Uint8Array(48).fill(opts?.protoVertexFill ?? (tileId & 0xff));
  return {
    tileId,
    originYup: origin,
    boundsMin: [origin[0], origin[1], origin[2]],
    boundsMax: [origin[0] + 5, origin[1] + 5, origin[2] + 5],
    opaquePages: opts?.emptyFlat ? [] : [{
      vertices: opts?.flatVertices ?? new Uint8Array(opts?.vertBytes ?? 60),
      indices: Uint16Array.from([0, 1, 2]),
      vertexCount: 3,
    }],
    transparentPages: [],
    productIds: Uint32Array.from(productIds),
    productColors: Uint32Array.from(productColors),
    prototypes: instIds.length > 0 && !opts?.omitPrototypes ? [{
      repMapId: protoRepMapId,
      hashLo,
      hashHi,
      vertices: protoVerts,
      indices: Uint32Array.from([0, 1, 2]),
      localBounds: Float32Array.from([0, 0, 0, 1, 1, 1]),
    }] : [],
    instancedGroups: instIds.length > 0 ? [{
      repMapId: protoRepMapId,
      protoKey: opts?.groupProtoKey ?? protoRepMapId,
      ...(opts?.omitGroupHash ? {} : { hashLo, hashHi }),
      instances: makeInstanceBytes(instIds, opts?.instZOffsets),
    }] : [],
    flatTriangles: opts?.emptyFlat ? 0 : 1,
    instanceCount: instIds.length,
  };
}

/** Reverse-Z orthographic camera frame looking down -Z (`eyeZ` in `[-100, 0]` maps to `ndcZ = 1 + eyeZ / 100`). */
function makeCameraFrame(eye: readonly [number, number, number]): RelativeToEyeFrame & RelativeToEyeSnapshot {
  const vp = new Float32Array(16);
  // Column-major ortho: ndcX = eyeX / 2, ndcY = eyeY / 2, ndcZ = 1 + eyeZ / 100 (reverse-Z: z=0 -> 1, z=-100 -> 0).
  vp[0] = 0.5;
  vp[5] = 0.5;
  vp[10] = 0.01;
  vp[14] = 1.0;
  vp[15] = 1.0;
  return {
    getCameraWorld: () => [eye[0], eye[1], eye[2]],
    getViewProjection: () => ({ m: vp }),
  } as unknown as RelativeToEyeFrame & RelativeToEyeSnapshot;
}

describe('UnboundedTileLayer & @ifc-lite/renderer/unbounded', () => {
  it('UnboundedGpuPagePool enforces budget cap, 4 MiB chunked uploads, queue credits, and retiring page reuse', async () => {
    const fake = createFakeGpuDevice({ deferredWorkDone: true });
    const pool = new UnboundedGpuPagePool(fake.device, 2 * GPU_PAGE_BYTES, GPUBufferUsage.VERTEX, 'test-pool');

    const s1 = pool.allocate(GPU_PAGE_BYTES);
    const s2 = pool.allocate(GPU_PAGE_BYTES);
    assert.ok(s1 && s2);
    assert.equal(pool.capacityBytes, 2 * GPU_PAGE_BYTES);
    assert.equal(pool.allocate(16), null, 'allocation past hard budget cap must return null');
    assert.throws(() => pool.upload(s1, new Uint8Array(GPU_PAGE_BYTES + 8)), RangeError);

    pool.upload(s1, new Uint8Array(10));
    assert.equal(pool.pendingUploadBytes, 12);
    assert.equal(pool.canAcceptUpload(32 * 1024 * 1024), false, '32 MiB credit cap applies while uploads are in flight');

    pool.release(s1);
    assert.equal(pool.usedBytes, GPU_PAGE_BYTES);
    assert.equal(pool.allocate(16), null, 'retiring page must not be reused before onSubmittedWorkDone');

    fake.flushWorkDone();
    await Promise.resolve();
    assert.equal(pool.pendingUploadBytes, 0);
    assert.equal(pool.canAcceptUpload(4 * 1024 * 1024), true);
    const reused = pool.allocate(16);
    assert.ok(reused);
    assert.equal(reused.startPage, s1.startPage);

    const bigPool = new UnboundedGpuPagePool(fake.device, 48 * 1024 * 1024, GPUBufferUsage.VERTEX, 'big-pool');
    const bigSliceA = bigPool.allocate(20 * 1024 * 1024)!;
    const bigSliceB = bigPool.allocate(20 * 1024 * 1024)!;
    const bigBuf = bigSliceA.buffer as FakeBuffer;
    bigBuf.writes.length = 0;
    bigPool.upload(bigSliceA, new Uint8Array(20 * 1024 * 1024));
    bigPool.upload(bigSliceB, new Uint8Array(20 * 1024 * 1024));
    assert.equal(bigPool.pendingUploadBytes, 32 * 1024 * 1024);
    assert.equal(bigPool.queuedUploadBytes, 8 * 1024 * 1024);
    assert.ok(bigBuf.writes.every((w) => w.byteLength <= 4 * 1024 * 1024));
    fake.flushWorkDone();
    await Promise.resolve();
    assert.equal(bigPool.queuedUploadBytes, 0);
    assert.equal(bigPool.pendingUploadBytes, 8 * 1024 * 1024);
    fake.flushWorkDone();
    await Promise.resolve();
    assert.equal(bigPool.pendingUploadBytes, 0);

    pool.destroy();
    bigPool.destroy();
  });

  it('packUnboundedClipUniforms preserves f64 RTE precision at 5,000 km for primary, extra planes, flipped planes, and clip box', () => {
    const f32 = new Float32Array(UNBOUNDED_UNIFORM_FLOATS);
    const u32 = new Uint32Array(f32.buffer);
    const cam: [number, number, number] = [5_000_005, 1_200_000, 0];

    const res = packUnboundedClipUniforms({
      sectionPlane: { normal: [1, 0, 0], distance: 5_000_006, flipped: false },
      extraPlanes: [
        { normal: [0, 1, 0], distance: 1_200_002, flipped: true },
        { normal: [0, 0, 1], distance: 10, flipped: false },
        { normal: [0, 0, -1], distance: 10, flipped: false },
        { normal: [0, 1, 0], distance: 1_200_010, flipped: false },
        { normal: [1, 0, 0], distance: -100, flipped: false },
      ],
      clipBox: { enabled: true, min: [5_000_000, 1_199_990, -10], max: [5_000_010, 1_200_020, 10] },
    }, cam, f32, u32);

    assert.equal(res.planeCount, 5);
    assert.equal(res.clipBoxEnabled, true);
    assert.equal(isPointClipped([0.999, 3, 0], f32, u32), false);
    assert.equal(isPointClipped([1.001, 3, 0], f32, u32), true);
    assert.equal(isPointClipped([0.5, 1.999, 0], f32, u32), true);
    assert.equal(isPointClipped([0.5, 2.001, 0], f32, u32), false);
    assert.equal(isPointClipped([-5.01, 3, 0], f32, u32), true);
    assert.equal(isPointClipped([1.001, 3, 0], f32, u32, true), false);
    assert.equal(isPointClipped([-5.01, 3, 0], f32, u32, true), true);
  });

  it('resolves the original colour attachment and preserves depth and stencil without tile draws (#13378)', () => {
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    const input: ExternalTileEncodeInput = {
      device: fake.device, encoder: fake.device.createCommandEncoder(),
      colorView: attachmentView('msaa'), depthView: attachmentView('depth'),
      colorFormat: 'bgra8unorm', depthFormat: 'depth24plus-stencil8', sampleCount: 4,
      width: 800, height: 600, frame: makeCameraFrame([0, 0, 10]),
      fovYRadians: 1, ortho: false, orthoHalfHeight: 10, selectedExpressId: null,
    };
    const target = attachmentView('resolve');
    function checkResolve(format: GPUTextureFormat) {
      const before = fake.passes.length;
      assert.equal(layer.encode(input).resolved, false);
      assert.equal(fake.passes.length, before, 'no pass needed without a resolve');
      const result = layer.encode({ ...input, depthFormat: format, resolveTarget: target });
      assert.deepEqual(result, { drawCalls: 0, triangles: 0, resolved: true });
      assert.equal(fake.passes.length, before + 1);
      const pass = fake.passes[before]!;
      const color = pass.colorAttachments[0]!;
      assert.equal(color.view, input.colorView);
      assert.equal(color.resolveTarget, target);
      assert.equal(color.loadOp, 'load');
      assert.equal(color.storeOp, 'discard');
      assert.equal(pass.depthLoadOp, 'load');
      assert.equal(pass.depthStoreOp, 'store');
      assert.equal(pass.stencilLoadOp, format === 'depth32float' ? undefined : 'load');
      assert.equal(pass.stencilStoreOp, format === 'depth32float' ? undefined : 'store');
      assert.equal(pass.ended, true);
    }
    checkResolve('depth24plus-stencil8');
    layer.destroy();
    checkResolve('depth32float');
  });

  it('deduplicates prototypes by 64-bit content hash, enforces proactive LRU eviction with GPU retirement, and resolves MSAA on empty frames', async () => {
    const fake = createFakeGpuDevice({ deferredWorkDone: true });
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 10 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    assert.equal(fake.listeners.get('uncapturederror')?.size, 1);

    const emptyEnc = fake.device.createCommandEncoder();
    const emptyDraw = layer.encode({
      device: fake.device,
      encoder: emptyEnc,
      colorView: attachmentView('msaa'),
      resolveTarget: attachmentView('resolve'),
      depthView: attachmentView('depth'),
      colorFormat: 'bgra8unorm',
      depthFormat: 'depth32float',
      sampleCount: 4,
      width: 800,
      height: 600,
      frame: makeCameraFrame([0, 0, 10]),
      fovYRadians: 1.0,
      ortho: false,
      orthoHalfHeight: 10,
      selectedExpressId: null,
    });
    assert.equal(emptyDraw.drawCalls, 0);
    assert.equal(emptyDraw.resolved, true);
    assert.equal(fake.passes.length, 1);
    assert.equal(fake.passes[0]?.colorAttachments[0]?.storeOp, 'discard');
    assert.equal(fake.passes[0]?.ended, true);

    const t1 = makeTilePayload(1, { instExpressIds: [1001], protoRepMapId: 47, protoHash: [0xaaa1, 0xbbb1], protoVertexFill: 0x11 });
    const t2 = makeTilePayload(2, { instExpressIds: [2001], protoRepMapId: 47, protoHash: [0xccc2, 0xddd2], protoVertexFill: 0x22 });
    assert.equal(layer.uploadTile(t1), true);
    assert.equal(layer.uploadTile(t2), true);
    assert.equal(layer.getStats().protoCount, 2);
    assert.deepEqual(Array.from(layer.getBuiltProtoHashes()), [0xaaa1, 0xbbb1, 0xccc2, 0xddd2]);
    assert.equal(layer.getStats().evictions, 1);
    assert.equal(layer.hasTile(1), false);
    assert.equal(layer.hasTile(2), true);

    const t3 = makeTilePayload(3, { instExpressIds: [3001], protoRepMapId: 99, protoHash: [0xaaa1, 0xbbb1], protoVertexFill: 0x11 });
    assert.equal(layer.uploadTile(t3), false);
    assert.equal(layer.hasTile(2), true);

    fake.flushWorkDone();
    await Promise.resolve();
    assert.equal(layer.uploadTile(t3), true);
    assert.equal(layer.getStats().protoCount, 2);

    assert.throws(() => layer.uploadTile({ ...makeTilePayload(4), productColors: Uint32Array.from([0xff000000]) }), RangeError);
    layer.destroy();
    assert.equal(fake.listeners.get('uncapturederror')?.size, 0);
  });

  it('takes more than 512 small shapes, over many tiles and in a single one', () => {
    const { device } = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(device);
    const own = (id: number) => makeTilePayload(id, { emptyFlat: true, productIds: [], instExpressIds: [id], protoRepMapId: id, protoHash: [id, 1] });
    const refused = Array.from({ length: 1000 }, (_, i) => i + 1).filter((id) => !layer.uploadTile(own(id)));
    assert.deepEqual(refused, []);
    assert.equal(layer.getStats().protoCount, 1000);
    layer.destroy();

    const single = new UnboundedTileLayer(device);
    const parts = Array.from({ length: 513 }, (_, i) => own(i + 1));
    assert.equal(single.uploadTile({
      ...parts[0]!, instanceCount: parts.length,
      prototypes: parts.flatMap((part) => part.prototypes), instancedGroups: parts.flatMap((part) => part.instancedGroups),
    }), true);
    single.destroy();
  });

  it('makes room for new shapes with the tiles the caller can spare, and only as many as needed', async () => {
    const { device } = createFakeGpuDevice();
    // A shape takes two pages, so four tiles fill the pool with shapes that are all in use.
    const layer = new UnboundedTileLayer(device, { protoPoolBytes: 8 * GPU_PAGE_BYTES });
    const own = (id: number) => makeTilePayload(id, { instExpressIds: [id], protoRepMapId: id, protoHash: [id, 1] });
    const resident = () => [1, 2, 3, 4, 5].filter((id) => layer.hasTile(id));
    assert.equal(layer.isFull(), false);
    for (const id of [1, 2, 3, 4]) assert.equal(layer.uploadTile(own(id)), true);
    assert.equal(layer.isFull(), true, 'the memory for shapes counts, too');
    assert.equal(layer.uploadTile(own(5)), false);
    assert.equal(layer.uploadTile(own(5), { spare: [], maxTiles: 9 }), false);
    assert.equal(await layer.memoryFreed(), false, 'nothing to wait for');
    assert.deepEqual(resident(), [1, 2, 3, 4], 'none is dropped by age');
    const room = { spare: [3, 1], maxTiles: 9 };
    assert.equal(layer.uploadTile(own(5), room), false);
    assert.deepEqual(resident(), [1, 2, 4]);
    assert.equal(await layer.memoryFreed(), true);
    assert.equal(layer.uploadTile(own(5), room), true);
    assert.deepEqual(resident(), [1, 2, 4, 5]);
    layer.destroy();
  });

  it('counts a tile once that the caller names twice', async () => {
    const { device } = createFakeGpuDevice();
    const products = (id: number, count: number) => makeTilePayload(id, { productIds: Array.from({ length: count }, (_, i) => id * 1000 + i) });
    const layer = new UnboundedTileLayer(device, { productBudgetBytes: 100 * 16 });
    for (const id of [1, 2, 3]) assert.equal(layer.uploadTile(products(id, 25), { spare: [], maxTiles: 9 }), true);
    // Without tile 3 there are 50 of 80. The new one needs 40.
    assert.equal(layer.uploadTile(products(4, 40), { spare: [3, 3, 3], maxTiles: 9 }), false);
    assert.deepEqual([1, 2, 3, 4].filter((id) => layer.hasTile(id)), [1, 2, 3], 'none leaves in vain');
    const room = { spare: [3, 3, 2, 3, 2], maxTiles: 9 };
    assert.equal(layer.uploadTile(products(4, 40), room), false);
    assert.equal(await layer.memoryFreed(), true);
    assert.equal(layer.uploadTile(products(4, 40), room), true);
    assert.deepEqual([1, 2, 3, 4].filter((id) => layer.hasTile(id)), [1, 4]);
    layer.destroy();
  });

  it('never expects more memory for a tile than it takes, and tells whether it fits beside others', () => {
    const { device } = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(device, { tilePoolBytes: 100 * GPU_PAGE_BYTES });
    const tile = makeTilePayload(1, { vertBytes: 3 * GPU_PAGE_BYTES, instExpressIds: [1, 2, 3], protoRepMapId: 1, protoHash: [1, 1] });
    assert.equal(layer.uploadTile(tile), true);
    assert.equal(tilePoolBytes(tile), layer.getStats().tilePoolUsedBytes);
    const pages = (count: number) => count * GPU_PAGE_BYTES;
    assert.deepEqual([layer.fitsBeside(pages(60), pages(19)), layer.fitsBeside(pages(60), pages(20)), layer.fitsBeside(0, pages(100)), layer.fitsBeside(0, pages(101))], [true, false, true, false]);
    layer.destroy();
  });

  it('lets no tile leave for a new version of a resident one', () => {
    const { device } = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(device);
    const room = { spare: [2, 1], maxTiles: 2 };
    for (const id of [1, 2, 1, 2]) {
      assert.equal(layer.uploadTile(makeTilePayload(id), room), true);
      assert.ok(layer.hasTile(1) && (id === 1 || layer.hasTile(2)));
    }
    assert.ok(layer.hasTile(1) && layer.hasTile(2));
    assert.equal(layer.uploadTile(makeTilePayload(3), room), false, 'a further tile has to wait until one has left');
    assert.equal(layer.uploadTile(makeTilePayload(3), room), true);
    assert.deepEqual([1, 2, 3].filter((id) => layer.hasTile(id)), [1, 3]);
    layer.destroy();
  });

  it('lets no further tile leave when the free memory for shapes is not in one piece', async () => {
    const { device } = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(device, { protoPoolBytes: 8 * GPU_PAGE_BYTES });
    const own = (id: number, pages = 1) => makeTilePayload(id, { instExpressIds: [id], protoRepMapId: id, protoHash: [id, 1], protoVertices: new Uint8Array(pages * GPU_PAGE_BYTES) });
    for (const id of [1, 2, 3, 4]) assert.equal(layer.uploadTile(own(id)), true);
    assert.equal(layer.uploadTile(makeTilePayload(5)), true);
    // Tiles 1 and 3 free four pages, but tile 2 lies between them and the new shape needs three in a row.
    assert.equal(layer.uploadTile(own(6, 3), { spare: [5, 1, 3], maxTiles: 9 }), false);
    assert.deepEqual([1, 2, 3, 4, 5, 6].filter((id) => layer.hasTile(id)), [1, 2, 3, 4, 5]);
    // With tile 2 they are in one piece. Tile 3 need not leave then.
    const room = { spare: [5, 1, 3, 2], maxTiles: 9 };
    assert.equal(layer.uploadTile(own(6, 3), room), false);
    assert.equal(await layer.memoryFreed(), true);
    assert.equal(layer.uploadTile(own(6, 3), room), true);
    assert.deepEqual([1, 2, 3, 4, 5, 6].filter((id) => layer.hasTile(id)), [3, 4, 5, 6]);
    layer.destroy();
  });

  it('keeps an unused shape that the new tile needs while others make room', async () => {
    const { device } = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(device, { protoPoolBytes: 10 * GPU_PAGE_BYTES });
    const using = (id: number, shape: number, omitPrototypes = false, pages = 1) => makeTilePayload(id, { instExpressIds: [id], protoRepMapId: shape, protoHash: [shape, 1], omitPrototypes, protoVertices: new Uint8Array(pages * GPU_PAGE_BYTES) });
    const old = layer.registerPrototype(using(1, 1).prototypes[0]!), room = { spare: [2], maxTiles: 9 };
    assert.ok(old !== null);
    for (const id of [2, 3]) assert.equal(layer.uploadTile(using(id, id)), true);
    // Six of ten pages are in use. Tile 4 brings a shape of five and relies on the oldest unused one.
    const large = using(4, 4, false, 4), both = { ...large, instancedGroups: [...large.instancedGroups, ...using(4, 1, true).instancedGroups], instanceCount: 2 };
    assert.equal(layer.uploadTile(both, room), false);
    assert.equal(await layer.memoryFreed(), true);
    assert.equal(layer.uploadTile(both, room), true);
    assert.deepEqual([2, 3, 4].filter((id) => layer.hasTile(id)), [3, 4]);
    layer.destroy();
  });

  describe('a tile whose own shape lies in the middle of nearly full memory (#14890)', () => {
    /** A tile with these shapes, each given by its id and the pages it takes. */
    const using = (id: number, shapes: ReadonlyArray<readonly [id: number, pages: number]>, hashless = false): UnboundedTilePayload => {
      const parts = shapes.map(([shape, pages], i) => makeTilePayload(id, {
        instExpressIds: [id * 10 + i], protoRepMapId: shape, protoHash: [shape, 1], protoVertices: new Uint8Array((pages - 1) * GPU_PAGE_BYTES),
      }));
      const groups = parts.flatMap((part) => part.instancedGroups);
      return {
        ...parts[0]!, instanceCount: parts.length, prototypes: parts.flatMap((part) => part.prototypes),
        instancedGroups: hashless ? groups.map(({ hashLo: _lo, hashHi: _hi, ...group }) => group) : groups,
      };
    };
    /** Tile 1 takes all eight pages. Shape 2 lies on the third and fourth, and tile 2 needs it and six pages in one piece. */
    const full = () => {
      const layer = new UnboundedTileLayer(createFakeGpuDevice().device, { protoPoolBytes: 8 * GPU_PAGE_BYTES });
      assert.equal(layer.uploadTile(using(1, [[1, 2], [2, 2], [3, 4]])), true);
      return layer;
    };
    const next = using(2, [[2, 2], [4, 6]]);

    it('is shown, and its shape moves', async () => {
      const layer = full(), room = { spare: [1], maxTiles: 9 };
      assert.equal(layer.uploadTile(next, room), false, 'the GPU has to free the memory first');
      assert.equal(await layer.memoryFreed(), true);
      assert.equal(layer.uploadTile(next, room), true);
      assert.deepEqual([layer.hasTile(1), layer.hasTile(2), layer.getStats().protoCount], [false, true, 2]);
      layer.destroy();
    });

    it('is shown when the tile before it has already left', async () => {
      const layer = full(), room = { spare: [], maxTiles: 9 };
      layer.evictTile(1);
      await layer.memoryFreed();
      const tries: boolean[] = [];
      do tries.push(layer.uploadTile(next, room)); while (!tries.at(-1) && await layer.memoryFreed());
      assert.equal(tries.at(-1), true);
      layer.destroy();
    });

    it('waits when another visible tile uses the shape, and nothing leaves for it', () => {
      const layer = full();
      assert.equal(layer.uploadTile(using(3, [[2, 2]])), true);
      assert.equal(layer.uploadTile(next, { spare: [1], maxTiles: 9 }), false);
      assert.deepEqual([layer.hasTile(1), layer.hasTile(3), layer.getStats().protoCount], [true, true, 3]);
      layer.destroy();
    });

    it('lets the other tile leave, too, when the view needs it less', async () => {
      const layer = full(), room = { spare: [1, 3], maxTiles: 9 };
      assert.equal(layer.uploadTile(using(3, [[2, 2]])), true);
      assert.equal(layer.uploadTile(next, room), false);
      assert.equal(await layer.memoryFreed(), true);
      assert.equal(layer.uploadTile(next, room), true);
      assert.deepEqual([1, 2, 3].filter((id) => layer.hasTile(id)), [2]);
      layer.destroy();
    });

    it('never drops a shape that a tile names without its hash', () => {
      const layer = full();
      assert.equal(layer.uploadTile(using(2, [[2, 2], [4, 6]], true), { spare: [1], maxTiles: 9 }), false);
      assert.deepEqual([layer.hasTile(1), layer.getStats().protoCount], [true, 3]);
      layer.destroy();
    });
  });

  it('lets a tile leave when a new version has no room next to the old one', async () => {
    const { device } = createFakeGpuDevice();
    const products = (id: number, count: number) => makeTilePayload(id, { productIds: Array.from({ length: count }, (_, i) => id * 1000 + i) });
    const layer = new UnboundedTileLayer(device, { productBudgetBytes: 100 * 16 });
    const room = { spare: [2], maxTiles: 9 };
    assert.equal(layer.uploadTile(products(1, 40), room), true);
    assert.equal(layer.uploadTile(products(2, 30), room), true);
    // 30 and 40 of 100 could stay, but until the new version is in place the old one takes 40 more.
    assert.equal(layer.uploadTile(products(1, 40), room), false);
    assert.deepEqual([layer.hasTile(1), layer.hasTile(2)], [true, false]);
    assert.equal(await layer.memoryFreed(), true);
    assert.equal(layer.uploadTile(products(1, 40), room), true);
    layer.destroy();
  });

  it('takes a smaller version of a tile next to its old one, and judges only what stays', async () => {
    const { device } = createFakeGpuDevice();
    const products = (id: number, count: number) => makeTilePayload(id, { productIds: Array.from({ length: count }, (_, i) => id * 1000 + i) });
    const layer = new UnboundedTileLayer(device, { productBudgetBytes: 100 * 16 });
    const room = { spare: [], maxTiles: 9 };
    assert.equal(layer.uploadTile(products(1, 50), room), true);
    assert.equal(layer.uploadTile(products(1, 30), room), true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(layer.uploadTile(products(2, 49), room), true, '30 and 49 of 100 stay');
    assert.equal(layer.uploadTile(products(2, 25), room), false, 'both versions together do not fit');
    assert.ok(layer.hasTile(1) && layer.hasTile(2));
    layer.destroy();
  });

  it('goes on taking tiles when the tile pool is full, and the oldest leave', async () => {
    const { device } = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(device, { tilePoolBytes: 20 * GPU_PAGE_BYTES });
    for (let id = 1; id <= 60; id++) {
      const tile = makeTilePayload(id, { vertBytes: (1 + id % 3) * GPU_PAGE_BYTES });
      const taken = layer.uploadTile(tile);
      await new Promise((resolve) => setImmediate(resolve));
      assert.ok(taken || layer.uploadTile(tile), `tile ${id} finds no room`);
      const resident = Array.from({ length: id }, (_, i) => i + 1).filter((other) => layer.hasTile(other));
      assert.deepEqual(resident, Array.from({ length: resident.length }, (_, i) => id - resident.length + 1 + i));
      assert.ok(id < 3 || resident.length >= 3, `only ${resident.length} tiles left at ${id}`);
    }
    layer.destroy();
  });

  it('fits the many small instance groups of a tile into the space of their data', () => {
    const { device } = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(device);
    const one = makeTilePayload(1, { emptyFlat: true, productIds: [], instExpressIds: [1] });
    assert.equal(layer.uploadTile({ ...one, instanceCount: 4000, instancedGroups: Array.from({ length: 4000 }, () => one.instancedGroups[0]!) }), true);
    assert.ok(layer.getStats().tilePoolUsedBytes <= 8 * 1024 * 1024);
    layer.destroy();
  });

  it('prunes all aliased repMapIds on prototype reclamation, rejects failed registration, retains replaced tiles, and bounds product buffers', async () => {
    const fake = createFakeGpuDevice({ deferredWorkDone: true });
    // 1. Colliding repMapId #47 prototypes stay distinct in draw bindings.
    const drawLayer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 24 * GPU_PAGE_BYTES, protoPoolBytes: 12 * GPU_PAGE_BYTES });
    const k1 = drawLayer.registerPrototype({
      repMapId: 47, hashLo: 1, hashHi: 1, vertices: new Uint8Array(48).fill(0x3a),
      indices: Uint32Array.from([0, 1, 2]), localBounds: Float32Array.from([0, 0, 0, 1, 1, 1]),
    })!;
    const k2 = drawLayer.registerPrototype({
      repMapId: 47, hashLo: 2, hashHi: 2, vertices: new Uint8Array(48).fill(0x7c),
      indices: Uint32Array.from([0, 1, 2]), localBounds: Float32Array.from([0, 0, 0, 1, 1, 1]),
    })!;
    assert.notEqual(k1, k2);
    assert.equal(drawLayer.uploadTile(makeTilePayload(1, { instExpressIds: [11], protoRepMapId: 47, omitPrototypes: true, omitGroupHash: true, groupProtoKey: k1 })), true);
    assert.equal(drawLayer.uploadTile(makeTilePayload(2, { instExpressIds: [22], protoRepMapId: 47, protoHash: [2, 2], omitPrototypes: true })), true);
    fake.passes.length = 0;
    drawLayer.encode({
      device: fake.device, encoder: fake.device.createCommandEncoder(),
      colorView: attachmentView('c'), depthView: attachmentView('d'),
      colorFormat: 'bgra8unorm', depthFormat: 'depth32float', sampleCount: 1, width: 800, height: 600,
      frame: makeCameraFrame([0, 0, 20]), fovYRadians: 1, ortho: false, orthoHalfHeight: 10, selectedExpressId: null,
    });
    const instSlot0 = fake.passes[0]!.vertexBuffers.filter((vb) => vb.slot === 0 && vb.buffer.label.startsWith('unbounded-protos'));
    assert.equal(instSlot0.length, 2);
    assert.equal(instSlot0[0]!.buffer.bytes[instSlot0[0]!.offset], 0x3a);
    assert.equal(instSlot0[1]!.buffer.bytes[instSlot0[1]!.offset], 0x7c);
    assert.deepEqual(drawLayer.getBounds(), { min: [10, 0, 0], max: [25, 5, 5] });
    drawLayer.destroy();

    // 2. Same hash registered under BOTH repMapId 47 and alias 99: reclaiming prototype must clear BOTH 47 and 99 (#13178).
    const protoLayer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 16 * GPU_PAGE_BYTES, protoPoolBytes: 2 * GPU_PAGE_BYTES });
    assert.equal(protoLayer.uploadTile(makeTilePayload(1, { instExpressIds: [101], protoRepMapId: 47, protoHash: [10, 10], protoVertexFill: 0xaa })), true);
    assert.ok(protoLayer.registerPrototype({
      repMapId: 99, hashLo: 10, hashHi: 10, vertices: new Uint8Array(48).fill(0xaa),
      indices: Uint32Array.from([0, 1, 2]), localBounds: Float32Array.from([0, 0, 0, 1, 1, 1]),
    }));
    assert.equal(protoLayer.hasRepMapPrototype(47), true);
    assert.equal(protoLayer.hasRepMapPrototype(99), true);
    // Pool full with live prototype: new distinct prototype fails cleanly.
    assert.equal(protoLayer.uploadTile(makeTilePayload(2, { instExpressIds: [202], protoRepMapId: 99, protoHash: [20, 20], protoVertexFill: 0xbb })), false);
    // Evict tile 1 -> reclaim unused prototype -> BOTH repMapId 47 and alias 99 are pruned!
    protoLayer.evictTile(1);
    assert.equal(protoLayer.uploadTile(makeTilePayload(2, { instExpressIds: [202], protoRepMapId: 99, protoHash: [20, 20], protoVertexFill: 0xbb })), false);
    assert.equal(protoLayer.hasPrototypeHash(10, 10), false);
    assert.equal(protoLayer.hasRepMapPrototype(47), false, 'primary repMapId 47 must be cleared on reclamation');
    assert.equal(protoLayer.hasRepMapPrototype(99), false, 'aliased repMapId 99 must be cleared on reclamation');
    fake.flushWorkDone();
    await Promise.resolve();
    // Registering new prototype under repMapId 99 and uploading a hash-less group using repMapId 99 resolves cleanly!
    const liveKey = protoLayer.registerPrototype({
      repMapId: 99, hashLo: 20, hashHi: 20, vertices: new Uint8Array(48).fill(0xbb),
      indices: Uint32Array.from([0, 1, 2]), localBounds: Float32Array.from([0, 0, 0, 1, 1, 1]),
    });
    assert.ok(liveKey !== null);
    assert.equal(protoLayer.uploadTile(makeTilePayload(2, { instExpressIds: [202], protoRepMapId: 99, omitPrototypes: true, omitGroupHash: true, groupProtoKey: 99999 })), true);
    assert.deepEqual(Array.from(protoLayer.getBuiltProtoHashes()), [20, 20]);
    protoLayer.destroy();

    // 3. Replacement retains old tile on failure; productBudgetBytes bounds live + retiring product buffers.
    const replaceLayer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 2 * GPU_PAGE_BYTES, protoPoolBytes: 2 * GPU_PAGE_BYTES });
    assert.equal(replaceLayer.uploadTile(makeTilePayload(1, { productIds: [1, 2] })), true);
    assert.equal(replaceLayer.uploadTile(makeTilePayload(1, { productIds: [3, 4] })), false);
    assert.equal(replaceLayer.hasTile(1), true);
    replaceLayer.destroy();

    const prodBudgetLayer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 2 * GPU_PAGE_BYTES, productBudgetBytes: 2048 });
    const ids64 = Array.from({ length: 64 }, (_, i) => i + 1);
    assert.equal(prodBudgetLayer.uploadTile(makeTilePayload(1, { emptyFlat: true, productIds: ids64 })), true);
    assert.equal(prodBudgetLayer.uploadTile(makeTilePayload(2, { emptyFlat: true, productIds: ids64 })), true);
    assert.equal(prodBudgetLayer.uploadTile(makeTilePayload(3, { emptyFlat: true, productIds: ids64 })), false);
    fake.flushWorkDone();
    await Promise.resolve();
    assert.equal(prodBudgetLayer.uploadTile(makeTilePayload(3, { emptyFlat: true, productIds: ids64 })), true);
    prodBudgetLayer.destroy();
  });

  it('has the box of the whole model, also where no HLOD box and no tile stands (#14545)', () => {
    const layer = new UnboundedTileLayer(createFakeGpuDevice().device, { tilePoolBytes: 16 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    const model = { min: [-6000, 0, -9000], max: [9000, 540, 6000] } as const;
    const box = { tileId: 7, min: [9000, 0, 0], max: [9010, 10, 10], rgba8: 0, sampleProductId: 7 } as const;
    layer.setHlodBoxes([], [0, 0, 0]);
    assert.equal(layer.getBounds(), null);
    layer.setHlodBoxes([], [0, 0, 0], model);
    assert.deepEqual(layer.getBounds(), model);
    layer.setHlodBoxes([box], [0, 0, 0], model);
    assert.deepEqual(layer.getBounds(), { min: model.min, max: [9010, 540, 6000] });
    layer.setHlodBoxes([box], [0, 0, 0]);
    assert.deepEqual(layer.getBounds(), { min: box.min, max: box.max }, 'the box of an earlier index is gone');
    layer.destroy();
  });

  it('patches visibility without re-meshing, preserves direct setVisibilityState, and clears omitted filters through encodeExternalTileLayer', async () => {
    const { Camera } = await import('./camera.js');
    const { encodeExternalTileLayer } = await import('./external-tile-layer.js');
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 16 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    layer.setHlodBoxes([
      { tileId: 99, min: [100, 0, 0], max: [110, 10, 10], rgba8: 0xff8899aa, sampleProductId: 9901 },
    ], [0, 0, 0]);
    assert.equal(layer.uploadTile(makeTilePayload(1, { productIds: [101, 102], instExpressIds: [201, 202] })), true);

    const runDirectEncode = (opts: { hiddenIds?: Set<number> | null; isolatedIds?: Set<number> | null; selectedIds?: Set<number> | null }) =>
      layer.encode({
        device: fake.device,
        encoder: fake.device.createCommandEncoder(),
        colorView: attachmentView('color'),
        depthView: attachmentView('depth'),
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth32float',
        sampleCount: 1,
        width: 800,
        height: 600,
        frame: makeCameraFrame([0, 0, 20]),
        fovYRadians: 1.0,
        ortho: false,
        orthoHalfHeight: 10,
        selectedExpressId: null,
        ...opts,
      });

    const prodBuf = fake.buffers.find((b) => b.label === 'unbounded-prod-1')!;
    const r1 = runDirectEncode({ hiddenIds: new Set([101, 201]) });
    assert.equal(r1.drawCalls, 3);
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[2], VIS_FLAG_HIDDEN);
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[6], 0);
    const slot2Bind = fake.passes.at(-1)!.vertexBuffers.find((vb) => vb.slot === 2)!;
    assert.deepEqual(Array.from(new Uint32Array(slot2Bind.buffer.bytes.buffer, slot2Bind.offset, 2)), [VIS_FLAG_HIDDEN, 0]);

    const writesBefore = prodBuf.writes.length;
    runDirectEncode({ hiddenIds: new Set([101, 201]) });
    assert.equal(prodBuf.writes.length, writesBefore);

    const r3 = runDirectEncode({ isolatedIds: new Set([102, 202]), selectedIds: new Set([102, 202]) });
    assert.equal(r3.drawCalls, 2, 'HLOD omitted during isolation');
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[2], VIS_FLAG_HIDDEN);
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[6], VIS_FLAG_SELECTED);

    runDirectEncode({ isolatedIds: new Set() });
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[2], VIS_FLAG_HIDDEN);
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[6], VIS_FLAG_HIDDEN);

    // Direct setVisibilityState survives direct encode({}) with omitted fields.
    layer.setVisibilityState(new Set([101]), null, null, new Set([102]));
    runDirectEncode({});
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[2], VIS_FLAG_HIDDEN);
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[6], VIS_FLAG_SECTION_EXEMPT);

    // Renderer.render bridge (encodeExternalTileLayer) clears omitted visibility sets so external tiles mirror the native pass (#13178).
    const camera = new Camera();
    const fakePipe = {
      getDepthTextureView: () => attachmentView('d'),
      getDepthFormat: () => 'depth32float' as GPUTextureFormat,
      getSampleCount: () => 4,
    };
    const fakeCanvas = { width: 800, height: 600 } as HTMLCanvasElement;
    const msaaView = attachmentView('msaa');
    const resolveView = attachmentView('resolve');
    encodeExternalTileLayer(
      layer, fake.device, fake.device.createCommandEncoder(), msaaView, resolveView,
      fakePipe as never, 'bgra8unorm', fakeCanvas, camera, makeCameraFrame([0, 0, 20]),
      {}, { hiddenIds: new Set([101]), isolatedIds: new Set([102]), selectedIds: new Set([102]) },
    );
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[2], VIS_FLAG_HIDDEN);
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[6], VIS_FLAG_SELECTED);

    fake.passes.length = 0;
    encodeExternalTileLayer(
      layer, fake.device, fake.device.createCommandEncoder(), msaaView, resolveView,
      fakePipe as never, 'bgra8unorm', fakeCanvas, camera, makeCameraFrame([0, 0, 20]),
      {}, {},
    );
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[2], 0, 'omitted hiddenIds/isolatedIds in Renderer.render must clear previous tile filter');
    assert.equal(new Uint32Array(prodBuf.bytes.buffer)[6], 0, 'omitted selectedIds in Renderer.render must clear previous selection');
    assert.equal(fake.passes.length, 1, 'UnboundedTileLayer resolves MSAA once without a duplicate fallback pass');

    // Stub ExternalTileLayer that draws nothing and opens no pass STILL gets MSAA resolved by encodeExternalTileLayer (#13178).
    fake.passes.length = 0;
    const noopStub = {
      encode: () => ({ drawCalls: 0, triangles: 0 }),
      pick: async () => null,
      getResidentGpuBytes: () => 0,
      getTriangleCount: () => 0,
      destroy: () => {},
    };
    encodeExternalTileLayer(
      noopStub, fake.device, fake.device.createCommandEncoder(), msaaView, resolveView,
      fakePipe as never, 'bgra8unorm', fakeCanvas, camera, makeCameraFrame([0, 0, 20]),
      {}, {},
    );
    assert.equal(fake.passes.length, 1, 'no-op ExternalTileLayer must trigger MSAA fallback resolve pass');
    assert.equal(fake.passes[0]?.colorAttachments[0]?.resolveTarget, resolveView);
    assert.equal(fake.passes[0]?.colorAttachments[0]?.loadOp, 'load');
    assert.equal(fake.passes[0]?.colorAttachments[0]?.storeOp, 'discard');
    assert.equal(fake.passes[0]?.ended, true);

    for (const bgl of fake.bindGroupLayouts) {
      const b0 = bgl.entries.find((e) => e.binding === 0);
      assert.equal(b0?.visibility, GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT);
    }
    layer.destroy();
  });

  it('UnboundedTilePicker rasterizes full 32-bit IDs & depth from real GPU buffers, respects clip/hide/occlusion, and rejects stale epochs', async () => {
    let midPickHook: (() => Promise<void> | void) | null = null;
    const fake = createFakeGpuDevice({
      onMapAsync: async () => { await midPickHook?.(); },
    });
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 16 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    assert.ok(layer.getResidentGpuBytes() >= 10 * 256, 'picker readbackBuf (2560 B) must be accounted in resident GPU bytes');

    // Verify all 3 pick pipelines target untagged r32uint + r32float depth with reverse-Z greater depth compare.
    const pickPipes = fake.pipelineDescs.filter((d) => d.label?.startsWith('unbounded-pick-'));
    assert.equal(pickPipes.length, 3);
    for (const p of pickPipes) {
      const targets = [...(p.fragment?.targets ?? [])];
      assert.equal(targets[0]?.format, 'r32uint');
      assert.equal(targets[1]?.format, 'r32float');
      assert.equal(p.depthStencil?.depthCompare, 'greater');
    }

    const snap = makeCameraFrame([0, 0, 20]);
    const clip = {
      sectionPlane: { normal: [0, 1, 0] as const, distance: 5, flipped: false },
      extraPlanes: null,
      clipBox: { enabled: true, min: [-20, -20, -20] as [number, number, number], max: [20, 20, 20] as [number, number, number] },
    };

    // Out-of-bounds checks with pickable geometry covering the full viewport edge (#13178):
    // inside edge hits, while adjacent out-of-bounds coordinates return null and open zero pick passes.
    const fullScreenVerts = new Uint8Array(60);
    const fsDv = new DataView(fullScreenVerts.buffer);
    const fsPts: Array<[number, number, number]> = [[-30, -30, 0], [30, -30, 0], [0, 30, 0]];
    for (let i = 0; i < 3; i++) {
      fsDv.setFloat32(i * 20 + 0, fsPts[i]![0], true);
      fsDv.setFloat32(i * 20 + 4, fsPts[i]![1], true);
      fsDv.setFloat32(i * 20 + 8, fsPts[i]![2], true);
      fsDv.setUint32(i * 20 + 16, 0, true);
    }
    assert.equal(layer.uploadTile(makeTilePayload(99, { originYup: [0, 0, 10], productIds: [77001], flatVertices: fullScreenVerts })), true);
    assert.equal((await layer.pick({ device: fake.device, x: 0, y: 24, width: 64, height: 48, snapshot: snap, clip }))?.expressId, 77001);
    assert.equal((await layer.pick({ device: fake.device, x: 63, y: 24, width: 64, height: 48, snapshot: snap, clip }))?.expressId, 77001);
    const passesBeforeOob = fake.passes.length;
    assert.equal(await layer.pick({ device: fake.device, x: -1, y: 24, width: 64, height: 48, snapshot: snap, clip }), null);
    assert.equal(await layer.pick({ device: fake.device, x: 64, y: 24, width: 64, height: 48, snapshot: snap, clip }), null);
    assert.equal(await layer.pick({ device: fake.device, x: 32, y: -1, width: 64, height: 48, snapshot: snap, clip }), null);
    assert.equal(await layer.pick({ device: fake.device, x: 32, y: 48, width: 64, height: 48, snapshot: snap, clip }), null);
    assert.equal(fake.passes.length, passesBeforeOob, 'out-of-bounds picks must not open any pick render pass');
    layer.evictTile(99);

    // 1. Flat pick: verify full 32-bit boundary IDs (2^24, 0xFFFFFFFF) drawn from real productBuffer + vertexBuffer,
    //    real worldXYZ unprojection, hiddenIds filtering, and non-leaking restoration!
    for (const flatId of [0x0100_0000, 0xffff_ffff]) {
      assert.equal(layer.uploadTile(makeTilePayload(1, {
        originYup: [0, 0, 10], // eyeZ = -10 (10 m in front of camera at z=20)
        productIds: [flatId],
        flatVertices: makeFlatTriangleBytes(0, 0),
      })), true);
      const hit = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, clip });
      assert.equal(hit?.expressId, flatId, `flat pick must rasterize full 32-bit ID 0x${flatId.toString(16)} from GPU buffers`);
      assert.ok(hit?.worldXYZ && Math.abs(hit.worldXYZ.z - 10) < 0.05, `flat pick must unproject worldXYZ.z ≈ 10 (got ${hit?.worldXYZ?.z})`);

      // Hiding flatId suppresses it in pick without leaking to the next pick call.
      assert.equal(
        await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, clip, hiddenIds: new Set([flatId]) }),
        null,
      );
      const restored = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, clip });
      assert.equal(restored?.expressId, flatId);
    }

    // 2. Instanced pick: nearer instanced occurrence (z=14 -> 6 m from camera) occludes farther flat tile (z=10 -> 10 m)
    //    AND preserves high-bit 32-bit IDs (2^30, 2^31) from real instance buffer bytes!
    for (const instId of [0x4000_0000, 0x8000_0000]) {
      assert.equal(layer.uploadTile(makeTilePayload(2, {
        originYup: [0, 0, 14], // eyeZ = -6 (nearer than flat tile at eyeZ = -10)
        emptyFlat: true,
        productIds: [],
        instExpressIds: [instId],
        protoRepMapId: 47,
        protoHash: [0x1234, 0x5678],
        protoVertices: makeProtoTriangleBytes(),
      })), true);
      const hit = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, clip });
      assert.equal(hit?.expressId, instId, `nearer instanced occurrence must occlude farther flat tile and preserve 0x${instId.toString(16)}`);
      assert.ok(hit?.worldXYZ && Math.abs(hit.worldXYZ.z - 14) < 0.05);
    }

    // Section plane cutting at y = -1 clips the instanced triangle (y=0) unless its ID is section-exempt!
    const cutClip = { ...clip, sectionPlane: { normal: [0, 1, 0] as const, distance: -5, flipped: false } };
    assert.equal(await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, clip: cutClip }), null);
    const exemptHit = await layer.pick({
      device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap,
      clip: { ...cutClip, sectionExcludedIds: new Set([0x8000_0000]) },
    });
    assert.equal(exemptHit?.expressId, 0x8000_0000, 'sectionExcludedIds must exempt instanced pick from section plane');

    // 3. HLOD pick: hidden sampleProductId excluded from pick while color HLOD box stays intact.
    layer.evictTile(1);
    layer.evictTile(2);
    layer.setHlodBoxes([{ tileId: 77, min: [-2, -2, 11], max: [2, 2, 13], rgba8: 0xff112233, sampleProductId: 9901 }], [0, 0, 0]);
    const hlodHit = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, clip });
    assert.equal(hlodHit?.expressId, 9901);
    assert.equal(
      await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, clip, hiddenIds: new Set([9901]) }),
      null,
    );
    assert.equal(layer.getStats().hlodBoxCount, 1);

    // 4. Queued pick behind an in-flight pick bails if tileEpoch changes while waiting.
    assert.equal(layer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 15], productIds: [0xffff_ffff], flatVertices: makeFlatTriangleBytes(0, 0) })), true);
    let releaseFirstPick!: () => void;
    const firstPickGate = new Promise<void>((res) => { releaseFirstPick = res; });
    midPickHook = () => firstPickGate;
    const p1 = layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, clip });
    const p2 = layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, clip });
    const passesBeforeEvict = fake.passes.length;
    layer.evictTile(1);
    releaseFirstPick();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, null);
    assert.equal(r2, null);
    assert.equal(fake.passes.length, passesBeforeEvict);
    layer.destroy();
  });

  it('pickWithExternalTileLayer compares depths against native hits and guards far/moved RTE cameras (#13178)', async () => {
    const { Camera } = await import('./camera.js');
    const { pickExternalTileLayer, pickWithExternalTileLayer } = await import('./external-tile-layer.js');
    const camera = new Camera();
    const fakeCanvas = {
      width: 800,
      height: 600,
      getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }),
    } as unknown as HTMLCanvasElement;
    const fakeDevice = {} as GPUDevice;

    let layerCalls = 0;
    let onPick: (() => void) | null = null;
    let extHitResult: { expressId: number; modelIndex: number; worldXYZ?: { x: number; y: number; z: number } } | null = {
      expressId: 42, modelIndex: 0, worldXYZ: { x: 0, y: 0, z: 10 },
    };
    const layer = {
      encode: () => ({ drawCalls: 0, triangles: 0 }),
      pick: async (input: { clip?: { sectionExcludedIds?: ReadonlySet<number> | null } }) => {
        layerCalls++;
        onPick?.();
        if (input.clip?.sectionExcludedIds?.has(101)) return { expressId: 101, modelIndex: 0, worldXYZ: { x: 0, y: 0, z: 10 } };
        return extHitResult;
      },
      getResidentGpuBytes: () => 0,
      getTriangleCount: () => 0,
      destroy: () => {},
    };

    // Far camera (>1e9 m): RTE unavailable -> returns null without invoking layer.
    camera.setPosition(1_000_000_001, 2, 10);
    assert.equal(await pickExternalTileLayer(layer, fakeDevice, fakeCanvas, camera, 100, 100), null);
    assert.equal(layerCalls, 0);

    // Camera at (0, 0, 20): nearer native mesh (z=15, d=5 m) MUST beat farther external tile (z=10, d=10 m).
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    const nativeCloser = await pickWithExternalTileLayer(
      layer, fakeDevice, fakeCanvas, camera, 100, 100, {}, undefined,
      async () => ({ expressId: 777, modelIndex: 1, worldXYZ: { x: 0, y: 0, z: 15 } }),
    );
    assert.equal(nativeCloser?.expressId, 777, 'nearer native mesh must beat farther external tile');

    // Nearer external tile (z=17, d=3 m) MUST beat farther native mesh (z=15, d=5 m).
    extHitResult = { expressId: 42, modelIndex: 0, worldXYZ: { x: 0, y: 0, z: 17 } };
    const extCloser = await pickWithExternalTileLayer(
      layer, fakeDevice, fakeCanvas, camera, 100, 100, {}, undefined,
      async () => ({ expressId: 777, modelIndex: 1, worldXYZ: { x: 0, y: 0, z: 15 } }),
    );
    assert.equal(extCloser?.expressId, 42, 'nearer external tile must beat farther native mesh');

    // External miss falls through to native hit; sectionExcludedIds forwards cleanly.
    extHitResult = null;
    const nativeOnly = await pickWithExternalTileLayer(
      layer, fakeDevice, fakeCanvas, camera, 100, 100, {}, undefined,
      async () => ({ expressId: 777, modelIndex: 1, worldXYZ: { x: 0, y: 0, z: 15 } }),
    );
    assert.equal(nativeOnly?.expressId, 777);

    assert.equal(
      (await pickExternalTileLayer(layer, fakeDevice, fakeCanvas, camera, 100, 100, { sectionExcludedIds: new Set([101]) }))?.expressId,
      101,
    );

    // Camera movement during pick invalidates readback.
    extHitResult = { expressId: 42, modelIndex: 0, worldXYZ: { x: 0, y: 0, z: 10 } };
    onPick = () => { camera.setPosition(50, 20, 30); };
    assert.equal(await pickExternalTileLayer(layer, fakeDevice, fakeCanvas, camera, 100, 100), null);
  });

  it('skips drawing and picking >32 MiB tiles until queued upload chunks drain onSubmittedWorkDone (#13178)', async () => {
    const fake = createFakeGpuDevice({ deferredWorkDone: true });
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 64 * 1024 * 1024, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    layer.setHlodBoxes([{ tileId: 1, min: [-2, -2, 11], max: [2, 2, 13], rgba8: 0xff112233, sampleProductId: 9901 }], [0, 0, 0]);

    // 36 MiB vertex buffer exceeds the 32 MiB immediate queue credit cap, so 4 MiB stays queued until onSubmittedWorkDone.
    const bigVerts = new Uint8Array(36 * 1024 * 1024);
    bigVerts.set(makeFlatTriangleBytes(0, 0), 0);
    assert.equal(layer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 15], productIds: [555], flatVertices: bigVerts })), true);

    const runEncode = () => {
      fake.passes.length = 0;
      return layer.encode({
        device: fake.device,
        encoder: fake.device.createCommandEncoder(),
        colorView: attachmentView('c'),
        depthView: attachmentView('d'),
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth32float',
        sampleCount: 1,
        width: 64,
        height: 48,
        frame: makeCameraFrame([0, 0, 20]),
        fovYRadians: 1,
        ortho: false,
        orthoHalfHeight: 10,
        selectedExpressId: null,
      });
    };

    // Before onSubmittedWorkDone drains the queued 4 MiB chunk: must NOT bind/draw the partially populated flat tile!
    // Its HLOD proxy stays active instead so there is neither partial-buffer UB nor a visual hole.
    const pendingRes = runEncode();
    assert.equal(pendingRes.drawCalls, 1);
    assert.deepEqual(fake.passes[0]!.draws, [{ indexCount: 36, instanceCount: 1 }], 'incomplete tile must draw HLOD proxy only');
    const pendingPick = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: makeCameraFrame([0, 0, 20]) });
    assert.equal(pendingPick?.expressId, 9901, 'incomplete tile must not be picked before queued chunks drain');

    // Once onSubmittedWorkDone drains the remaining 4 MiB, the complete flat tile draws and replaces its HLOD proxy!
    fake.flushWorkDone();
    await Promise.resolve();
    const readyRes = runEncode();
    assert.equal(readyRes.drawCalls, 1);
    assert.deepEqual(fake.passes[0]!.draws, [{ indexCount: 3, instanceCount: 1 }], 'completed tile must draw full flat geometry');
    const readyPick = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: makeCameraFrame([0, 0, 20]) });
    assert.equal(readyPick?.expressId, 555, 'completed tile must be pickable once all chunks drain');
    layer.destroy();
  });

  it('pickRect selects visible external flat/instanced entities and merges with native pickRect (#13178)', async () => {
    const { Camera } = await import('./camera.js');
    const { pickRectWithExternalTileLayer } = await import('./external-tile-layer.js');
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 16 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    const snap = makeCameraFrame([0, 0, 20]);

    // Tile 1: flat triangle on left side of viewport (x = -1). Tile 2: instanced triangle on right side (x = +1).
    const leftVerts = new Uint8Array(60);
    const lDv = new DataView(leftVerts.buffer);
    const lPts: Array<[number, number, number]> = [[-1.6, -1, 0], [-0.2, -1, 0], [-0.9, 1, 0]];
    for (let i = 0; i < 3; i++) {
      lDv.setFloat32(i * 20 + 0, lPts[i]![0], true);
      lDv.setFloat32(i * 20 + 4, lPts[i]![1], true);
      lDv.setFloat32(i * 20 + 8, lPts[i]![2], true);
      lDv.setUint32(i * 20 + 16, 0, true);
    }
    const rightProto = new Uint8Array(48);
    const rDv = new DataView(rightProto.buffer);
    const rPts: Array<[number, number, number]> = [[0.2, -1, 0], [1.6, -1, 0], [0.9, 1, 0]];
    for (let i = 0; i < 3; i++) {
      rDv.setFloat32(i * 16 + 0, rPts[i]![0], true);
      rDv.setFloat32(i * 16 + 4, rPts[i]![1], true);
      rDv.setFloat32(i * 16 + 8, rPts[i]![2], true);
    }

    assert.equal(layer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 12], productIds: [0x0100_0000], flatVertices: leftVerts })), true);
    assert.equal(layer.uploadTile(makeTilePayload(2, {
      originYup: [0, 0, 12], emptyFlat: true, productIds: [], instExpressIds: [0x8000_0000],
      protoRepMapId: 55, protoHash: [0x77, 0x88], protoVertices: rightProto,
    })), true);

    // Full-viewport marquee catches both untagged 32-bit IDs; left-half marquee catches only the flat tile.
    const both = await layer.pickRect({ device: fake.device, x0: 0, y0: 0, x1: 63, y1: 47, width: 64, height: 48, snapshot: snap });
    assert.deepEqual([...both].sort((a, b) => a - b), [0x0100_0000, 0x8000_0000]);

    const leftOnly = await layer.pickRect({ device: fake.device, x0: 0, y0: 0, x1: 30, y1: 47, width: 64, height: 48, snapshot: snap });
    assert.deepEqual([...leftOnly], [0x0100_0000]);

    const filtered = await layer.pickRect({
      device: fake.device, x0: 0, y0: 0, x1: 63, y1: 47, width: 64, height: 48, snapshot: snap, hiddenIds: new Set([0x0100_0000]),
    });
    assert.deepEqual([...filtered], [0x8000_0000]);

    // Renderer.pickRect bridge merges external hits with native hits and discards stale hits on camera move.
    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    const fakeCanvas = { width: 64, height: 48, getBoundingClientRect: () => ({ width: 64, height: 48, left: 0, top: 0 }) } as unknown as HTMLCanvasElement;
    let moveCamera = false;
    const stubExt = {
      encode: () => ({ drawCalls: 0, triangles: 0 }),
      pick: async () => null,
      pickRect: async () => {
        if (moveCamera) camera.setPosition(99, 0, 20);
        return new Set([0x0100_0000, 0x8000_0000]);
      },
      getResidentGpuBytes: () => 0,
      getTriangleCount: () => 0,
      destroy: () => {},
    };
    const merged = await pickRectWithExternalTileLayer(
      stubExt, fake.device, fakeCanvas, camera, 0, 0, 63, 47, {}, undefined, async () => new Set([777]),
    );
    assert.deepEqual([...merged].sort((a, b) => a - b), [777, 0x0100_0000, 0x8000_0000]);

    const extOnly = await pickRectWithExternalTileLayer(
      stubExt, fake.device, fakeCanvas, camera, 0, 0, 63, 47, {}, undefined, async () => new Set(),
    );
    assert.deepEqual([...extOnly].sort((a, b) => a - b), [0x0100_0000, 0x8000_0000]);

    moveCamera = true;
    const stale = await pickRectWithExternalTileLayer(
      stubExt, fake.device, fakeCanvas, camera, 0, 0, 63, 47, {}, undefined, async () => new Set([777]),
    );
    assert.deepEqual([...stale], [], 'camera movement during fallback pickRect must discard both stale external and native hits');
    layer.destroy();
  });

  it('short-circuits external pick/pickRect on isStreaming, invalidates in-flight picks on setHlodBoxes/setVisibilityState, and propagates mapAsync errors (#13178)', async () => {
    const { Camera } = await import('./camera.js');
    const { pickExternalTileLayer, pickRectWithExternalTileLayer, pickWithExternalTileLayer } = await import('./external-tile-layer.js');

    // 1. { isStreaming: true } short-circuits external pick and pickRect without calling layer.
    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    const fakeCanvas = { width: 64, height: 48, getBoundingClientRect: () => ({ width: 64, height: 48, left: 0, top: 0 }) } as unknown as HTMLCanvasElement;
    let extCalls = 0;
    const spyLayer = {
      encode: () => ({ drawCalls: 0, triangles: 0 }),
      pick: async () => { extCalls++; return { expressId: 42, modelIndex: 0 }; },
      pickRect: async () => { extCalls++; return new Set([42]); },
      getResidentGpuBytes: () => 0,
      getTriangleCount: () => 0,
      destroy: () => {},
    };
    assert.equal(await pickExternalTileLayer(spyLayer, {} as GPUDevice, fakeCanvas, camera, 10, 10, {}, { isStreaming: true }), null);
    assert.equal(await pickWithExternalTileLayer(spyLayer, {} as GPUDevice, fakeCanvas, camera, 10, 10, {}, { isStreaming: true }, async () => ({ expressId: 7, modelIndex: 0 })), null);
    assert.equal((await pickRectWithExternalTileLayer(spyLayer, {} as GPUDevice, fakeCanvas, camera, 0, 0, 63, 47, {}, { isStreaming: true }, async () => new Set([7]))).size, 0);
    assert.equal(extCalls, 0, 'isStreaming: true must skip external pick and pickRect completely');

    // 2. setHlodBoxes([]) and setVisibilityState() bump tileEpoch to invalidate in-flight picks.
    let midPickHook: (() => Promise<void> | void) | null = null;
    const fake = createFakeGpuDevice({ onMapAsync: async () => { await midPickHook?.(); } });
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 16 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    const snap = makeCameraFrame([0, 0, 20]);

    layer.setHlodBoxes([{ tileId: 77, min: [-2, -2, 11], max: [2, 2, 13], rgba8: 0xff112233, sampleProductId: 9901 }], [0, 0, 0]);
    midPickHook = () => { layer.setHlodBoxes([], [0, 0, 0]); };
    assert.equal(
      await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }),
      null,
      'removing HLOD boxes during pick readback must invalidate the stale HLOD hit',
    );

    assert.equal(layer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 12], productIds: [321], flatVertices: makeFlatTriangleBytes(0, 0) })), true);
    midPickHook = () => { layer.setVisibilityState(new Set([321])); };
    assert.equal(
      await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }),
      null,
      'hiding an entity via setVisibilityState during pick readback must invalidate the stale hit',
    );
    layer.setVisibilityState(null);

    // 3. mapAsync failure propagates out of pick(), pickRect(), and pickWithExternalTileLayer() while releasing busy state!
    let shouldFailMap = true;
    midPickHook = () => { if (shouldFailMap) throw new Error('GPU mapAsync device fault'); };
    await assert.rejects(
      () => layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }),
      /GPU mapAsync device fault/,
    );
    await assert.rejects(
      () => layer.pickRect({ device: fake.device, x0: 0, y0: 0, x1: 63, y1: 47, width: 64, height: 48, snapshot: snap }),
      /GPU mapAsync device fault/,
    );
    await assert.rejects(
      () => pickWithExternalTileLayer(
        layer, fake.device, fakeCanvas, camera, 32, 24, {}, undefined,
        async () => ({ expressId: 777, modelIndex: 1, worldXYZ: { x: 0, y: 0, z: 5 } }),
      ),
      /GPU mapAsync device fault/,
      'failed external readback must reject rather than returning a farther native hit',
    );

    // After a rejected mapAsync, inFlight lock and temp rect readback bytes are released cleanly so subsequent picks succeed.
    shouldFailMap = false;
    const recovered = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap });
    assert.equal(recovered?.expressId, 321);
    layer.destroy();
  });

  it('strictly enforces the 64 MiB slab cap even when device.limits.maxBufferSize is larger (#13178)', () => {
    const fake = createFakeGpuDevice({ maxBufferSize: 256 * 1024 * 1024 });
    const pool = new UnboundedGpuPagePool(fake.device, 256 * 1024 * 1024, GPUBufferUsage.VERTEX, 'slab-cap-test');
    const oversized = pool.allocate(72 * 1024 * 1024);
    assert.equal(oversized, null, '72 MiB single allocation must be rejected rather than creating a >64 MiB slab');
    assert.equal(pool.capacityBytes, 0, 'no oversized slab buffer may be allocated');

    const atCap = pool.allocate(64 * 1024 * 1024);
    assert.ok(atCap, '64 MiB allocation at the slab cap succeeds');
    assert.equal(pool.capacityBytes, 64 * 1024 * 1024);
    pool.destroy();
  });

  it('splices external opaque tiles before native transparent draws and defers external transparents (#13178)', async () => {
    const { spliceExternalOpaqueBeforeTransparent } = await import('./external-tile-layer.js');
    const { Camera } = await import('./camera.js');
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 16 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });

    const payload: UnboundedTilePayload = {
      ...makeTilePayload(1, { originYup: [0, 0, 12], productIds: [501, 502], flatVertices: makeFlatTriangleBytes(0, 0) }),
      transparentPages: [{ vertices: makeFlatTriangleBytes(1, 0), indices: new Uint16Array([0, 1, 2]), vertexCount: 3 }],
    };
    assert.equal(layer.uploadTile(payload), true);

    const events: string[] = [];
    const encoder = fake.device.createCommandEncoder();
    const initialPass = { end: () => { events.push('native-opaque-end'); } } as unknown as GPURenderPassEncoder;
    const resumedCalls: string[] = [];
    const resumedPass = {
      setPipeline: () => { resumedCalls.push('setPipeline'); },
      setBindGroup: (idx: number) => { resumedCalls.push(`setBindGroup:${idx}`); },
    } as unknown as GPURenderPassEncoder;
    let resumedDesc: GPURenderPassDescriptor | null = null;
    const fakePipeline = {
      getDepthTextureView: () => attachmentView('scene-depth'),
      getDepthFormat: () => 'depth32float' as GPUTextureFormat,
      getSampleCount: () => 4,
      getEnvironmentBindGroup: () => ({ label: 'env-bg' }) as unknown as GPUBindGroup,
      visibility: {
        resume: (_enc: GPUCommandEncoder, desc: GPURenderPassDescriptor) => {
          events.push('native-transparent-resume');
          resumedDesc = desc;
          return resumedPass;
        },
      },
    };
    const origEncode = layer.encode.bind(layer);
    layer.encode = (input) => {
      events.push(`external:${input.stage ?? 'all'}:resolve=${Boolean(input.resolveTarget)}`);
      return origEncode(input);
    };

    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    camera.setAspect(64 / 48);
    const frame = makeCameraFrame([0, 0, 20]);
    const colorView = attachmentView('msaa-color');
    const resolveView = attachmentView('scene-resolve');
    const colorAttachments: GPURenderPassColorAttachment[] = [
      { view: colorView, loadOp: 'clear', storeOp: 'store' },
      { view: attachmentView('obj-id'), loadOp: 'clear', storeOp: 'discard' },
    ];

    const spliced = spliceExternalOpaqueBeforeTransparent(
      initialPass, layer, fake.device, encoder, colorView, colorAttachments,
      { label: 'bound-pipe' } as unknown as GPURenderPipeline,
      fakePipeline as never, 'bgra8unorm', { width: 64, height: 48 } as HTMLCanvasElement,
      camera, frame, {}, {},
    );
    assert.equal(layer.supportsStageSplit, true);
    assert.equal(spliced.spliced, true);
    assert.equal(spliced.pass, resumedPass);
    assert.equal(spliced.drawCalls, 1, 'opaque stage draws only the opaque tile page');
    assert.deepEqual(events, ['native-opaque-end', 'external:opaque:resolve=false', 'native-transparent-resume']);

    // A conforming layer that omits supportsStageSplit must NOT be spliced (avoids double-drawing on transparent native draws).
    let stageIgnorerCalls = 0;
    const stageIgnorerLayer: ExternalTileLayer = {
      encode: () => { stageIgnorerCalls++; return { drawCalls: 1, triangles: 1 }; },
      pick: async () => null,
      getResidentGpuBytes: () => 0,
      getTriangleCount: () => 1,
      destroy: () => {},
    };
    const unspliced = spliceExternalOpaqueBeforeTransparent(
      initialPass, stageIgnorerLayer, fake.device, encoder, colorView, colorAttachments,
      { label: 'bound-pipe' } as unknown as GPURenderPipeline,
      fakePipeline as never, 'bgra8unorm', { width: 64, height: 48 } as HTMLCanvasElement,
      camera, frame, {}, {},
    );
    assert.equal(unspliced.spliced, false);
    assert.equal(unspliced.pass, initialPass, 'non-stage-splitting layer must leave native pass untouched');
    assert.equal(stageIgnorerCalls, 0, 'non-stage-splitting layer must not be invoked during opaque splice');
    assert.equal((resumedDesc as GPURenderPassDescriptor | null)?.depthStencilAttachment?.depthLoadOp, 'load');
    assert.deepEqual(resumedCalls, ['setPipeline', 'setBindGroup:1', 'setBindGroup:2', 'setBindGroup:3']);
    assert.ok(fake.passes[0]!.pipelines.includes('unbounded-flat-opaque'));
    assert.ok(!fake.passes[0]!.pipelines.includes('unbounded-flat-transparent'), 'opaque splice must not draw transparent external pages');

    // Transparent follow-up stage draws only transparent external pages and resolves MSAA without clobbering opaque draw counts.
    const transRes = layer.encode({
      device: fake.device, encoder, colorView, resolveTarget: resolveView,
      depthView: attachmentView('scene-depth'),
      colorFormat: 'bgra8unorm', depthFormat: 'depth32float', sampleCount: 4,
      width: 64, height: 48, frame, fovYRadians: Math.PI / 4, ortho: false, orthoHalfHeight: 10,
      selectedExpressId: null, stage: 'transparent',
    });
    assert.equal(transRes.drawCalls, 1, 'transparent stage draws only the transparent tile page');
    assert.equal(transRes.resolved, true);
    assert.ok(fake.passes[1]!.pipelines.includes('unbounded-flat-transparent'));
    assert.ok(!fake.passes[1]!.pipelines.includes('unbounded-flat-opaque'));
    assert.equal(layer.getStats().visibleDrawCalls, 2, 'split opaque + transparent stages sum visible draw calls');
    layer.destroy();
  });

  it('excludes external tiles occluded by closer native geometry during pickRect via shared depth (#13178)', async () => {
    const { mergePickRectSamples, pickRectWithExternalTileLayer } = await import('./external-tile-layer.js');
    const { Camera } = await import('./camera.js');

    // 1. Pixel-level depth merge: native sample != 0 beat external depth on shared depth32float -> occluded external ID excluded.
    const nativePixels = new Uint32Array([
      1, 1, 0, 0,
      1, 1, 0, 0,
    ]);
    const externalPixels = new Uint32Array([
      9001, 9001, 9002, 0,
      9001, 9001, 0,    0,
    ]);
    const fullyOccluded = mergePickRectSamples(
      new Uint32Array([1, 1, 1, 1]), 2,
      new Uint32Array([9001, 9001, 9001, 9001]), 2,
      2, 2, (s) => (s === 1 ? 42 : null),
    );
    assert.deepEqual([...fullyOccluded], [42], 'external tile completely covered by closer native wall must not be selected');

    const partial = mergePickRectSamples(nativePixels, 4, externalPixels, 4, 4, 2, (s) => (s === 1 ? 42 : null));
    assert.deepEqual([...partial].sort((a, b) => a - b), [42, 9002], 'only visible external pixels (where nativeSample === 0) are included');

    // 2. End-to-end UnboundedTileLayer.preparePickRectPass + pickRectWithExternalTileLayer writes shared depth with storeOp='store' & cleans up.
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 16 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    assert.equal(layer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 12], productIds: [9001], flatVertices: makeFlatTriangleBytes(0, 0) })), true);

    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    camera.setAspect(64 / 48);
    const fakeCanvas = { getBoundingClientRect: () => ({ width: 64, height: 48 }) } as unknown as HTMLCanvasElement;
    const sharedDepth = fake.device.createTexture({ label: 'native-pick-depth', size: { width: 64, height: 48 }, format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });

    const occludedResult = await pickRectWithExternalTileLayer(
      layer, fake.device, fakeCanvas, camera, 16, 12, 48, 36, {}, undefined,
      async (prePass) => {
        assert.ok(prePass, 'UnboundedTileLayer must supply shared-depth prePass');
        const enc = fake.device.createCommandEncoder();
        const rect = { x: 16, y: 12, width: 32, height: 24 };
        const rb = prePass.encode(enc, sharedDepth.createView(), 64, 48, rect);
        assert.ok(rb, 'prePass must encode external pick pass into shared depth');
        assert.equal(fake.passes[0]!.depthStoreOp, 'store', 'external pick pre-pass must preserve depth for native pass');
        assert.deepEqual(fake.passes[0]!.scissor, rect);
        fake.device.queue.submit([enc.finish()]);
        const extIds = await rb.mapIds();
        assert.ok(extIds && extIds.some((v) => v === 9001), 'external pre-pass rasterized tile 9001 into its ID buffer');
        // Simulate closer native wall covering every pixel in the rect (nativeSample = 1 -> expressId 42).
        const nativeCovered = new Uint32Array((rb.rowStride / 4) * rect.height).fill(1);
        return mergePickRectSamples(nativeCovered, rb.rowStride / 4, extIds, rb.rowStride / 4, rect.width, rect.height, (s) => (s === 1 ? 42 : null));
      },
    );
    assert.deepEqual([...occludedResult], [42], 'shared-depth pickRect must exclude occluded external tile 9001');
    assert.equal(layer.getResidentGpuBytes() > 0, true);

    // Verify cleanup released the inFlight lock so a subsequent standalone pick succeeds immediately.
    const nextHit = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: makeCameraFrame([0, 0, 20]) });
    assert.equal(nextHit?.expressId, 9001);
    layer.destroy();
    assert.equal(layer.getResidentGpuBytes(), 0, 'destroy() must release HLOD unit buffers and report 0 resident GPU bytes');
  });

  it('reports 0 resident GPU bytes after UnboundedTileLayer.destroy() even with synced HLOD boxes (#13178)', () => {
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    layer.setHlodBoxes([
      { tileId: 1, min: [0, 0, 0], max: [2, 2, 2], rgba8: 0xff808080, sampleProductId: 501 },
      { tileId: 2, min: [3, 0, 0], max: [5, 2, 2], rgba8: 0xff808080, sampleProductId: 502 },
    ], [0, 0, 0]);
    layer.setVisibilityState(new Set([501]), null);
    const enc = fake.device.createCommandEncoder();
    layer.encode({
      device: fake.device, encoder: enc,
      colorView: attachmentView('c'),
      depthView: attachmentView('d'),
      colorFormat: 'bgra8unorm', depthFormat: 'depth32float', sampleCount: 1,
      width: 64, height: 48, frame: makeCameraFrame([0, 0, 20]),
      fovYRadians: Math.PI / 4, ortho: false, orthoHalfHeight: 10, selectedExpressId: null,
    });
    assert.ok(layer.getResidentGpuBytes() > 0, 'resident bytes positive while HLOD boxes and pick buffers live');
    layer.destroy();
    assert.equal(layer.getResidentGpuBytes(), 0, 'destroyed layer must report 0 resident GPU bytes including HLOD unitVb/unitIb');
    assert.equal(layer.getStats().residentGpuBytes, 0);
  });

  it('aborts stale shared-depth Picker.pickRect and retries cleanly in pickRectWithExternalTileLayer when a tile evicts mid-readback (#13178)', async () => {
    const { Picker } = await import('./picker.js');
    const { pickRectWithExternalTileLayer } = await import('./external-tile-layer.js');
    const { Camera } = await import('./camera.js');

    // 1. Direct Picker.pickRect: when external pre-pass wrote shared depth and mapIds() returns null (stale epoch),
    // Picker.pickRect must NOT treat null as an empty external image and return a depth-occluded native set.
    const fake = createFakeGpuDevice();
    const pickerDev = new Proxy(fake.device as unknown as Record<string, unknown>, {
      get(target, prop, receiver) {
        if (prop === 'createComputePipeline') return () => ({ getBindGroupLayout: () => ({}) });
        if (prop === 'createRenderPipeline') return (d: GPURenderPipelineDescriptor) => ({ ...fake.device.createRenderPipeline(d), getBindGroupLayout: () => ({}) });
        if (prop === 'pushErrorScope') return () => {};
        if (prop === 'popErrorScope') return async () => null;
        if (prop === 'limits') return { maxBufferSize: 256 * 1024 * 1024, minUniformBufferOffsetAlignment: 256 };
        if (prop === 'createCommandEncoder') {
          return () => {
            const enc = fake.device.createCommandEncoder();
            const baseCopy = enc.copyTextureToBuffer.bind(enc);
            enc.copyTextureToBuffer = (src, dst, size) => {
              baseCopy(src, dst, size);
              const dstBuf = dst.buffer as FakeBuffer;
              // Native color readback buffer has no label -> fill texel 0 with native mesh index 1 (expressId 42).
              if (!dstBuf.label) {
                new Uint32Array(dstBuf.bytes.buffer, dstBuf.bytes.byteOffset, 4).fill(1);
              }
            };
            return enc;
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as unknown as GPUDevice;
    const picker = new Picker({ getDevice: () => pickerDev } as never, 16, 16);
    const nativeMesh = {
      expressId: 42,
      vertexBuffer: pickerDev.createBuffer({ size: 64, usage: GPUBufferUsage.VERTEX }),
      indexBuffer: pickerDev.createBuffer({ size: 12, usage: GPUBufferUsage.INDEX }),
      indexCount: 3,
      color: [1, 1, 1, 1],
    };
    let cleanedUp = false;
    const stalePrePass = {
      consumed: true,
      stale: true,
      encode: () => ({
        rowStride: 256,
        mapIds: async () => null,
        cleanup: () => { cleanedUp = true; },
      }),
      cleanup: () => { cleanedUp = true; },
    };
    const staleRes = await picker.pickRect(
      0, 0, 3, 3, 16, 16, [nativeMesh as never], new Float32Array(16),
      undefined, undefined, undefined, null, undefined, undefined, stalePrePass,
    );
    assert.equal(staleRes.size, 0, 'Picker.pickRect must abort stale external readback instead of returning depth-occluded native IDs');
    assert.equal(cleanedUp, true);
    picker.destroy();

    // 2. End-to-end pickRectWithExternalTileLayer: tile 1 is evicted during attempt 0's readback ->
    // prePass.stale triggers one clean retry against the post-eviction scene, exposing native mesh 42.
    const fake2 = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake2.device, { tilePoolBytes: 16 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    assert.equal(layer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 12], productIds: [9001], flatVertices: makeFlatTriangleBytes(0, 0) })), true);
    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    camera.setAspect(64 / 48);
    const fakeCanvas = { getBoundingClientRect: () => ({ width: 64, height: 48 }) } as unknown as HTMLCanvasElement;
    const sharedDepth = fake2.device.createTexture({ label: 'native-pick-depth', size: { width: 64, height: 48 }, format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });

    let attempts = 0;
    const retried = await pickRectWithExternalTileLayer(
      layer, fake2.device, fakeCanvas, camera, 16, 12, 48, 36, {}, undefined,
      async (prePass) => {
        attempts++;
        assert.ok(prePass);
        const enc = fake2.device.createCommandEncoder();
        const rb = prePass.encode(enc, sharedDepth.createView(), 64, 48, { x: 16, y: 12, width: 32, height: 24 });
        if (attempts === 1) {
          assert.ok(rb, 'attempt 1 encodes resident tile 1');
          fake2.device.queue.submit([enc.finish()]);
          // Evict tile 1 while external readback is mapping -> mapIds() returns null and marks prePass.stale = true.
          layer.evictTile(1);
          const extIds = await rb.mapIds();
          assert.equal(extIds, null);
          assert.equal(prePass.stale, true);
          return new Set<number>();
        }
        // Attempt 2 runs after eviction: no resident tiles left, so native mesh 42 behind the evicted tile is picked cleanly.
        assert.equal(rb, null, 'attempt 2 has no external tiles after eviction');
        return new Set<number>([42]);
      },
    );
    assert.equal(attempts, 2, 'pickRectWithExternalTileLayer must retry once on stale external prePass');
    assert.deepEqual([...retried], [42], 'retry recovers native mesh 42 that was occluded by the evicted tile');
    layer.destroy();
    assert.equal(layer.getResidentGpuBytes(), 0);
  });

  it('forwards externalPrePass through PickingManager CPU-route point-only pickRect (#13178)', async () => {
    const { PickingManager } = await import('./picking-manager.js');
    const { Camera } = await import('./camera.js');
    const { Scene } = await import('./scene.js');

    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    camera.setAspect(64 / 48);
    const scene = new Scene();
    // Add a GPU batched mesh without CPU pieces so PickingManager takes the `!plan` CPU box-select + point-only GPU route.
    scene.addGpuTessellatedBatch({
      colorKey: 'opaque',
      vertexBuffer: {} as GPUBuffer,
      indexBuffer: {} as GPUBuffer,
      indexCount: 3,
      color: [1, 1, 1, 1],
      expressIds: [10],
    } as never);

    let forwardedPrePass: unknown = null;
    const stubPicker = {
      canPickLanes: () => false,
      pickRect: async (
        _x0: number, _y0: number, _x1: number, _y1: number,
        _w: number, _h: number, _meshes: unknown, _vp: unknown,
        _pts: unknown, _sz: unknown, _inst: unknown, _clip: unknown,
        _rte: unknown, _lanes: unknown, extPrePass: unknown,
      ) => {
        forwardedPrePass = extPrePass;
        return new Set<number>([777]);
      },
    };
    const fakeCanvas = { getBoundingClientRect: () => ({ width: 64, height: 48 }) } as unknown as HTMLCanvasElement;
    const pm = new PickingManager(camera, scene, stubPicker as never, fakeCanvas, () => ({ ok: true, value: undefined }));
    pm.setPointPickProvider(() => ({
      nodes: [{ expressId: 777 } as never],
      sizing: { pointSize: 4, minSize: 1, maxSize: 16, mode: 'fixed' } as never,
    }));

    const prePass = { consumed: false, encode: () => null, cleanup: () => {} };
    const hits = await pm.pickRect(0, 0, 64, 48, undefined, undefined, prePass);
    assert.equal(forwardedPrePass, prePass, '!plan CPU route point-only pickRect must forward externalPrePass for shared depth');
    assert.ok(hits.has(777));
  });

  it('destroys active pickRect readback buffers and zeroes getResidentGpuBytes() when destroyed mid-mapAsync (#13178)', async () => {
    // 1. Standalone layer.pickRect() destroyed while mapAsync is still pending.
    let resolvePendingMap!: () => void;
    const createdRectBufs: FakeBuffer[] = [];
    const makeDeferredDevice = () => {
      const fake = createFakeGpuDevice();
      const baseCreateBuffer = fake.device.createBuffer.bind(fake.device);
      fake.device.createBuffer = (desc) => {
        const buf = baseCreateBuffer(desc) as FakeBuffer;
        if (desc.label === 'unbounded-pick-rect-readback' || desc.label === 'unbounded-pick-rect-shared-readback') {
          createdRectBufs.push(buf);
          buf.mapAsync = () => new Promise<undefined>((res) => { resolvePendingMap = () => res(undefined); });
        }
        return buf;
      };
      return fake;
    };

    const fake1 = makeDeferredDevice();
    const layer1 = new UnboundedTileLayer(fake1.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    assert.equal(layer1.uploadTile(makeTilePayload(1, { originYup: [0, 0, 12], productIds: [9001], flatVertices: makeFlatTriangleBytes(0, 0) })), true);
    const snap = makeCameraFrame([0, 0, 20]);

    const pendingPick = layer1.pickRect({
      device: fake1.device, x0: 10, y0: 10, x1: 40, y1: 30, width: 64, height: 48, snapshot: snap,
    });
    await Promise.resolve();
    assert.equal(createdRectBufs.length, 1);
    assert.equal(createdRectBufs[0]!.destroyed, false);
    assert.ok(layer1.getResidentGpuBytes() > 0);

    // Destroy WHILE mapAsync is still unresolved -> buffer must be destroyed & resident bytes 0 immediately.
    layer1.destroy();
    assert.equal(createdRectBufs[0]!.destroyed, true, 'destroy() must destroy in-flight pickRect readback buffer');
    assert.equal(layer1.getResidentGpuBytes(), 0, 'destroy() must zero activeRectReadbackBytes immediately');

    resolvePendingMap();
    const res1 = await pendingPick;
    assert.equal(res1.size, 0, 'destroyed pickRect settles cleanly to empty Set');
    assert.equal(layer1.getResidentGpuBytes(), 0, 'settling after destroy must not underflow or leak bytes');

    // 2. Shared-depth preparePickRectPass destroyed while mapIds() is pending.
    const fake2 = makeDeferredDevice();
    const layer2 = new UnboundedTileLayer(fake2.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    assert.equal(layer2.uploadTile(makeTilePayload(1, { originYup: [0, 0, 12], productIds: [9001], flatVertices: makeFlatTriangleBytes(0, 0) })), true);
    const prePass = await layer2.preparePickRectPass({ device: fake2.device, snapshot: snap });
    assert.ok(prePass);
    const enc = fake2.device.createCommandEncoder();
    const depthTex = fake2.device.createTexture({ label: 'd', size: { width: 64, height: 48 }, format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const rb = prePass.encode(enc, depthTex.createView(), 64, 48, { x: 10, y: 10, width: 30, height: 20 });
    assert.ok(rb);
    fake2.device.queue.submit([enc.finish()]);
    const pendingMapIds = rb.mapIds();
    await Promise.resolve();
    assert.equal(createdRectBufs.length, 2);
    assert.equal(createdRectBufs[1]!.destroyed, false);

    layer2.destroy();
    assert.equal(createdRectBufs[1]!.destroyed, true, 'destroy() must destroy in-flight shared pickRect readback buffer');
    assert.equal(layer2.getResidentGpuBytes(), 0, 'destroy() must zero shared activeRectReadbackBytes immediately');

    resolvePendingMap();
    assert.equal(await pendingMapIds, null);
    rb.cleanup();
    assert.equal(layer2.getResidentGpuBytes(), 0);
  });

  it('rejects malformed instance records / partial pages and never leaks prototypes on budget rejection (#13178)', () => {
    const fake = createFakeGpuDevice();
    // 1. Truncated 55-byte instance record, non-multiple 57-byte instance record,
    //    and pages with indices-but-zero-vertices or vertices-but-zero-indices must all fail uploadTile().
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    const baseInstTile = makeTilePayload(1, { instExpressIds: [101], protoRepMapId: 47, protoHash: [1, 1] });
    assert.equal(layer.uploadTile({
      ...baseInstTile,
      instancedGroups: [{ ...baseInstTile.instancedGroups[0]!, instances: new Uint8Array(55) }],
    }), false, 'truncated 55-byte instance record must fail uploadTile');
    assert.equal(layer.hasTile(1), false);
    assert.equal(layer.hasPrototypeHash(1, 1), false, 'failed truncated-instance upload must not register prototype');

    assert.equal(layer.uploadTile({
      ...baseInstTile,
      instancedGroups: [{ ...baseInstTile.instancedGroups[0]!, instances: new Uint8Array(57) }],
    }), false, 'non-multiple 57-byte instance buffer must fail uploadTile');

    const baseFlat = makeTilePayload(2, { productIds: [201] });
    assert.equal(layer.uploadTile({
      ...baseFlat,
      opaquePages: [{ vertices: new Uint8Array(0), indices: Uint16Array.from([0, 1, 2]), vertexCount: 3 }],
    }), false, 'page with indices and zero vertex bytes must fail uploadTile');
    assert.equal(layer.uploadTile({
      ...baseFlat,
      transparentPages: [{ vertices: new Uint8Array(60), indices: new Uint16Array(0), vertexCount: 3 }],
    }), false, 'page with vertex bytes and zero indices must fail uploadTile');
    assert.equal(layer.hasTile(2), false);
    assert.equal(layer.getStats().protoCount, 0);
    assert.equal(
      fake.buffers.filter(
        (b) => b.writes.length > 0 && (b.label.startsWith('unbounded-tiles') || b.label.startsWith('unbounded-protos') || b.label.startsWith('unbounded-prod-')),
      ).length,
      0,
      'no tile/proto/product GPU writes on rejected payloads',
    );
    layer.destroy();

    // 2. Product-budget rejection must happen BEFORE prototype registration / GPU upload (no leaked prototype bytes).
    const fakeBudget = createFakeGpuDevice();
    const tightProd = new UnboundedTileLayer(fakeBudget.device, {
      tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES, productBudgetBytes: 1024,
    });
    const tooManyProducts = Array.from({ length: 128 }, (_, i) => i + 1); // 128 * 16 = 2048 B > 1024 B budget
    const overBudgetTile = makeTilePayload(10, {
      productIds: tooManyProducts, instExpressIds: [901], protoRepMapId: 88, protoHash: [88, 99],
    });
    assert.equal(tightProd.uploadTile(overBudgetTile), false, 'tile exceeding productBudgetBytes must return false');
    assert.equal(tightProd.hasTile(10), false);
    assert.equal(tightProd.hasPrototypeHash(88, 99), false, 'product-budget failure must not register prototype');
    assert.equal(tightProd.getStats().protoCount, 0);
    assert.equal(tightProd.getStats().tilePoolAllocatedBytes, 0);
    assert.equal(
      fakeBudget.buffers.filter((b) => b.label.startsWith('unbounded-protos')).length,
      0,
      'product-budget rejection must not allocate any prototype pool slab',
    );
    tightProd.destroy();

    // 3. Tile-pool exhaustion must also leave prototypes unregistered and unallocated.
    const fakePool = createFakeGpuDevice();
    const tightPool = new UnboundedTileLayer(fakePool.device, {
      tilePoolBytes: GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES,
    });
    const tooBigFlat = makeTilePayload(11, {
      vertBytes: 2 * GPU_PAGE_BYTES, instExpressIds: [902], protoRepMapId: 89, protoHash: [89, 100],
    });
    assert.equal(tightPool.uploadTile(tooBigFlat), false);
    assert.equal(tightPool.hasPrototypeHash(89, 100), false, 'tile-pool failure must not register prototype');
    assert.equal(tightPool.getStats().protoCount, 0);
    assert.equal(fakePool.buffers.filter((b) => b.label.startsWith('unbounded-protos')).length, 0);
    tightPool.destroy();
  });

  it('pins referenced resident prototype A while registering B at high-water mark and discards picks when layer is removed (#13178)', async () => {
    const { Camera } = await import('./camera.js');
    const { pickRectWithExternalTileLayer, pickWithExternalTileLayer } = await import('./external-tile-layer.js');

    // 1. 4-page proto pool: register unreferenced prototype A (2 pages), then upload a tile whose
    //    instance group references A while its payload registers B (2 pages -> 4/4 >= 80% high-water).
    //    Committing B must NOT reclaim A, and the uploaded tile must draw & pick A's instance cleanly.
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    const vertsA = makeProtoTriangleBytes(0);
    const vertsB = makeProtoTriangleBytes(50); // Distinct off-screen geometry so binding B misses center pixel & differs in bytes (#13178).
    const keyA = layer.registerPrototype({
      repMapId: 47, hashLo: 0x1111, hashHi: 0x2222,
      vertices: vertsA, indices: Uint32Array.from([0, 1, 2]),
      localBounds: Float32Array.from([-2, -2, 0, 2, 2, 0]),
    });
    assert.ok(keyA !== null);
    const tileWithARefAndBProto: UnboundedTilePayload = {
      ...makeTilePayload(1, { originYup: [0, 0, 12], emptyFlat: true, productIds: [] }),
      prototypes: [{
        repMapId: 99, hashLo: 0x3333, hashHi: 0x4444,
        vertices: vertsB, indices: Uint32Array.from([0, 1, 2]),
        localBounds: Float32Array.from([48, -2, 0, 52, 2, 0]),
      }],
      instancedGroups: [{
        repMapId: 47, protoKey: keyA, hashLo: 0x1111, hashHi: 0x2222,
        instances: makeInstanceBytes([7777], [0]),
      }],
      instanceCount: 1,
    };
    assert.equal(layer.uploadTile(tileWithARefAndBProto), true);
    assert.equal(layer.hasPrototypeHash(0x1111, 0x2222), true, 'referenced prototype A must stay pinned across B commit');
    assert.equal(layer.getTriangleCount(), 1, 'tile instance group referencing A must not be silently dropped');
    const snap = makeCameraFrame([0, 0, 20]);
    const hit = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap });
    assert.equal(hit?.expressId, 7777, 'instance referencing pinned prototype A must pick A at center (not off-screen B)');
    const lastPass = fake.passes.at(-1)!;
    const boundProtoVb = lastPass.vertexBuffers.find((v) => v.slot === 0)!;
    const boundSlice = boundProtoVb.buffer.bytes.subarray(boundProtoVb.offset, boundProtoVb.offset + vertsA.byteLength);
    assert.deepEqual(Array.from(boundSlice), Array.from(vertsA), 'bound vertex slice must match prototype A bytes, not B');
    layer.destroy();

    // 2. Removing the external layer (isLayerActive -> false) while pick() or pickRect() is pending
    //    must discard the removed layer's hit instead of returning its entity ID (#13178).
    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    camera.setAspect(64 / 48);
    const fakeCanvas = { getBoundingClientRect: () => ({ width: 64, height: 48 }) } as unknown as HTMLCanvasElement;

    let installed = true;
    let resolveExtPick!: (v: { expressId: number; worldXYZ: { x: number; y: number; z: number } } | null) => void;
    let resolveExtRect!: (v: Set<number>) => void;
    const pendingLayer: ExternalTileLayer = {
      encode: () => ({ drawCalls: 0, triangles: 0 }),
      pick: () => new Promise((res) => { resolveExtPick = res; }),
      pickRect: () => new Promise((res) => { resolveExtRect = res; }),
      getResidentGpuBytes: () => 0,
      getTriangleCount: () => 0,
      destroy: () => {},
    };
    const pickPromise = pickWithExternalTileLayer(
      pendingLayer, fake.device, fakeCanvas, camera, 32, 24, {}, undefined,
      async () => ({ expressId: 42, modelIndex: 0, worldXYZ: { x: 0, y: 0, z: 5 } }),
      () => installed,
    );
    // Simulate Renderer.setExternalTileLayer(null) before the async pick resolves.
    installed = false;
    resolveExtPick({ expressId: 9999, worldXYZ: { x: 0, y: 0, z: 18 } });
    const picked = await pickPromise;
    assert.equal(picked?.expressId, 42, 'removed external layer hit must be discarded in favor of native hit');

    installed = true;
    const rectPromise = pickRectWithExternalTileLayer(
      pendingLayer, fake.device, fakeCanvas, camera, 0, 0, 63, 47, {}, undefined,
      async () => new Set<number>([42]),
      () => installed,
    );
    await Promise.resolve();
    installed = false;
    resolveExtRect(new Set<number>([9999]));
    const rectPicked = await rectPromise;
    assert.deepEqual([...rectPicked], [42], 'removed external layer rect hit must be discarded');
  });

  it('conditions resumed pass stencil ops on depth format, compares view depth in ortho pick, and revalidates after Promise.all (#13178)', async () => {
    const { Camera } = await import('./camera.js');
    const {
      chooseCloserPick,
      pickWithExternalTileLayer,
      spliceExternalOpaqueBeforeTransparent,
    } = await import('./external-tile-layer.js');

    // 1. depth32float resumed pass must omit stencilLoadOp/stencilStoreOp (#13178).
    const fake = createFakeGpuDevice();
    const resumedDescs: GPURenderPassDescriptor[] = [];
    for (const depthFormat of ['depth32float', 'depth24plus-stencil8'] as const) {
      const dummyPass = { end: () => {}, setPipeline: () => {}, setBindGroup: () => {} } as unknown as GPURenderPassEncoder;
      const fakePipe = {
        getDepthFormat: () => depthFormat,
        getDepthTextureView: () => attachmentView('depth-view'),
        getSampleCount: () => 1,
        getEnvironmentBindGroup: () => ({}) as unknown as GPUBindGroup,
        visibility: {
          resume: (_enc: GPUCommandEncoder, desc: GPURenderPassDescriptor) => {
            resumedDescs.push(desc);
            return dummyPass;
          },
        },
      };
      const stageLayer: ExternalTileLayer = {
        supportsStageSplit: true,
        encode: () => ({ drawCalls: 1, triangles: 1 }),
        pick: async () => null,
        getResidentGpuBytes: () => 0,
        getTriangleCount: () => 1,
        destroy: () => {},
      };
      const cam = new Camera();
      cam.setPosition(0, 0, 20);
      cam.setTarget(0, 0, 0);
      spliceExternalOpaqueBeforeTransparent(
        dummyPass, stageLayer, fake.device, fake.device.createCommandEncoder(),
        attachmentView('color'),
        [{ view: attachmentView('color'), loadOp: 'load', storeOp: 'store' }],
        ({}) as unknown as GPURenderPipeline, fakePipe as never, 'bgra8unorm',
        ({ width: 64, height: 48 }) as unknown as HTMLCanvasElement, cam, makeCameraFrame([0, 0, 20]), {}, {},
      );
    }
    assert.equal(resumedDescs[0]!.depthStencilAttachment?.stencilLoadOp, undefined, 'depth32float must omit stencilLoadOp');
    assert.equal(resumedDescs[0]!.depthStencilAttachment?.stencilStoreOp, undefined, 'depth32float must omit stencilStoreOp');
    assert.equal(resumedDescs[1]!.depthStencilAttachment?.stencilLoadOp, 'load', 'depth24plus-stencil8 keeps stencilLoadOp');

    // 2. Ortho view depth beats radial distance (#13178): looking down -Z from [0,0,20],
    //    native [10,0,10] (view depth 10, dist^2=200) is in front of external [9.9,0,9.95] (view depth 10.05, dist^2=199.0125).
    const pickedOrtho = chooseCloserPick(
      { expressId: 200, modelIndex: 0, worldXYZ: { x: 9.9, y: 0, z: 9.95 } },
      { expressId: 100, modelIndex: 0, worldXYZ: { x: 10, y: 0, z: 10 } },
      { x: 0, y: 0, z: 20 },
      { x: 0, y: 0, z: -1 },
    );
    assert.equal(pickedOrtho?.expressId, 100, 'closer view depth along camera axis must beat shorter radial distance');

    // 3. Revalidate after Promise.all when external pick resolves before native pick (#13178).
    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    camera.setAspect(64 / 48);
    const fakeCanvas = { getBoundingClientRect: () => ({ width: 64, height: 48 }) } as unknown as HTMLCanvasElement;
    let resolveNative!: (v: { expressId: number; modelIndex: number; worldXYZ: { x: number; y: number; z: number } } | null) => void;
    let active = true;
    const fastExtLayer: ExternalTileLayer = {
      encode: () => ({ drawCalls: 0, triangles: 0 }),
      pick: async () => ({ expressId: 888, modelIndex: 0, worldXYZ: { x: 0, y: 0, z: 15 } }),
      getResidentGpuBytes: () => 0,
      getTriangleCount: () => 0,
      destroy: () => {},
    };
    const movePromise = pickWithExternalTileLayer(
      fastExtLayer, fake.device, fakeCanvas, camera, 32, 24, {}, undefined,
      () => new Promise((res) => { resolveNative = res; }), () => active,
    );
    await Promise.resolve();
    await Promise.resolve();
    // Camera moves while native pick is still pending -> both hits discarded.
    camera.setPosition(5, 0, 20);
    resolveNative(null);
    assert.equal(await movePromise, null, 'camera move during native pick wait must invalidate earlier external hit');

    // Layer removed while native pick is pending (camera unchanged) -> native hit preserved, external hit discarded.
    const removePromise = pickWithExternalTileLayer(
      fastExtLayer, fake.device, fakeCanvas, camera, 32, 24, {}, undefined,
      () => new Promise((res) => { resolveNative = res; }), () => active,
    );
    await Promise.resolve();
    await Promise.resolve();
    active = false;
    resolveNative({ expressId: 42, modelIndex: 0, worldXYZ: { x: 0, y: 0, z: 5 } });
    assert.equal((await removePromise)?.expressId, 42, 'removing layer while native pick waits must fall back to native hit');
  });

  it('occludes external tiles behind native walls on CPU-route pickRect without point clouds and keeps boxHits fallback on empty prepass (#13178)', async () => {
    const { Camera } = await import('./camera.js');
    const { PickingManager } = await import('./picking-manager.js');
    const { Picker } = await import('./picker.js');
    const { Scene } = await import('./scene.js');
    const { pickRectWithExternalTileLayer } = await import('./external-tile-layer.js');

    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    // Upload external tile at z=10 (10 m from camera at z=20).
    assert.equal(layer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 10], productIds: [5555], flatVertices: makeFlatTriangleBytes(0, 0) })), true);

    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    camera.setAspect(64 / 48);
    const canvas = { width: 64, height: 48, getBoundingClientRect: () => ({ width: 64, height: 48 }) } as unknown as HTMLCanvasElement;

    const scene = new Scene();
    // Force !plan CPU route: batched mesh + released geometry triggers route='lanes', where picker lacks lane pipelines -> plan=null.
    (scene as unknown as { getBatchedMeshes: () => unknown[] }).getBatchedMeshes = () => [{}];
    (scene as unknown as { isGeometryDataReleased: () => boolean }).isGeometryDataReleased = () => true;
    (scene as unknown as { selectRect: () => Set<number> }).selectRect = () => new Set([101]);
    // Native wall sits at distance 5 m from camera (z=15), completely covering external tile at distance 10 m (z=10).
    let nativeWallDistance = 5;
    (scene as unknown as { raycast: () => { expressId: number; modelIndex: number; distance: number } | null }).raycast = () => ({
      expressId: 101, modelIndex: 0, distance: nativeWallDistance,
    });

    const pickerDev = Object.assign(Object.create(fake.device), {
      createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => ({
        ...fake.device.createRenderPipeline(desc),
        getBindGroupLayout: () => ({}),
      }),
      pushErrorScope: () => {},
      popErrorScope: async () => null,
    }) as GPUDevice;
    const picker = new Picker({ getDevice: () => pickerDev } as never, 64, 48);
    (picker as unknown as { canPickLanes: () => boolean }).canPickLanes = () => false;
    const pm = new PickingManager(camera, scene, picker, canvas, () => ({ ok: true, value: undefined }));
    const occluded = await pickRectWithExternalTileLayer(
      layer, fake.device, canvas, camera, 0, 0, 63, 47, {}, undefined,
      (prePass) => pm.pickRect(0, 0, 63, 47, undefined, undefined, prePass),
    );
    assert.deepEqual([...occluded], [101], 'external tile fully behind closer native wall must be excluded on CPU pickRect route');

    // Move native wall behind external tile (distance 15 m > 10 m) -> both native wall and visible external tile selected.
    nativeWallDistance = 15;
    const unoccluded = await pickRectWithExternalTileLayer(
      layer, fake.device, canvas, camera, 0, 0, 63, 47, {}, undefined,
      (prePass) => pm.pickRect(0, 0, 63, 47, undefined, undefined, prePass),
    );
    assert.deepEqual([...unoccluded].sort((a, b) => a - b), [101, 5555], 'external tile in front of native wall must remain selected');

    // Empty external layer (consumed=true, wroteDepth=false) on CPU route WITH point cloud: readback error keeps boxHits fallback (#13178).
    layer.evictTile(1);
    pm.setPointPickProvider(() => ({
      nodes: [{ id: 1 } as never],
      sizing: { pointSize: 2, minPointSize: 1, maxPointSize: 4 } as never,
    }));
    const throwingPicker = {
      canPickLanes: () => false,
      pickRect: async () => { throw new Error('simulated point readback failure'); },
    } as unknown as InstanceType<typeof Picker>;
    pm.setPicker(throwingPicker);
    const prePass = await layer.preparePickRectPass({ device: fake.device, snapshot: makeCameraFrame([0, 0, 20]) });
    assert.equal(prePass?.consumed, true);
    assert.equal(prePass?.wroteDepth, false);
    const fallbackHits = await pm.pickRect(0, 0, 63, 47, undefined, undefined, prePass ?? undefined);
    assert.deepEqual([...fallbackHits], [101], 'empty no-op external prepass must preserve boxHits fallback on point readback failure');
    layer.destroy();
  });

  it('stages queued/OOM same-ID replacements, withholds deferred visibility flags, serializes concurrent pick filters, and keeps unsampled HLOD boxes out of pick depth (#13178)', async () => {
    // 1. Staged same-ID replacement (>32 MiB queued writes) keeps old tile drawable & pickable until drain (#13178).
    const fake = createFakeGpuDevice({ deferredWorkDone: true });
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 128 * 1024 * 1024, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    const snap = makeCameraFrame([0, 0, 20]);
    const colorView = attachmentView('c');
    const depthView = attachmentView('d');
    const encInput = () => ({
      device: fake.device, encoder: fake.device.createCommandEncoder(), colorView, depthView,
      colorFormat: 'bgra8unorm' as GPUTextureFormat, depthFormat: 'depth32float' as GPUTextureFormat,
      sampleCount: 1, width: 64, height: 48, frame: snap, fovYRadians: Math.PI / 3, ortho: false, orthoHalfHeight: 10,
      selectedExpressId: null,
    });
    assert.equal(layer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 10], productIds: [1111], flatVertices: makeFlatTriangleBytes(0, 0) })), true);
    fake.flushWorkDone();
    await Promise.resolve();
    assert.equal((await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }))?.expressId, 1111);

    // Upload 36 MiB replacement for same tileId 1 -> queues chunks > 32 MiB; old tile 1111 MUST remain drawable & pickable!
    const bigVerts = new Uint8Array(36 * 1024 * 1024);
    bigVerts.set(makeFlatTriangleBytes(0, 0), 0);
    assert.equal(layer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 10], productIds: [2222], flatVertices: bigVerts })), true);
    assert.equal(layer.encode(encInput()).drawCalls > 0, true, 'old working tile must stay drawable while replacement drains');
    assert.equal((await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }))?.expressId, 1111);
    for (let i = 0; i < 4; i++) { fake.flushWorkDone(); await Promise.resolve(); }
    assert.equal((await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }))?.expressId, 2222, 'replacement promotes once writes drain');
    layer.destroy();

    // 2. WebGPU OOM error scope on replacement productBuffer discards staged tile and retains working tile (#13178).
    let failNextScope = false;
    const oomFake = createFakeGpuDevice();
    const scopes: string[] = [];
    (oomFake.device as unknown as { pushErrorScope: (f: string) => void; popErrorScope: () => Promise<{ message: string } | null> }).pushErrorScope = (f) => { scopes.push(f); };
    (oomFake.device as unknown as { popErrorScope: () => Promise<{ message: string } | null> }).popErrorScope = async () => {
      const f = scopes.pop();
      return failNextScope && f === 'out-of-memory' ? { message: 'simulated OOM' } : null;
    };
    const oomLayer = new UnboundedTileLayer(oomFake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    assert.equal(oomLayer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 10], productIds: [3111], flatVertices: makeFlatTriangleBytes(0, 0) })), true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal((await oomLayer.pick({ device: oomFake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }))?.expressId, 3111);
    failNextScope = true;
    assert.equal(oomLayer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 10], productIds: [3222], flatVertices: makeFlatTriangleBytes(0, 0) })), true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal((await oomLayer.pick({ device: oomFake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }))?.expressId, 3111, 'OOM replacement must not retire working tile');
    oomLayer.destroy();

    // 3. Deferred visibility flags when tilePool credits are exhausted: withhold tile + restore HLOD coverage immediately (#13178).
    const visFake = createFakeGpuDevice({ deferredWorkDone: true });
    const visLayer = new UnboundedTileLayer(visFake.device, { tilePoolBytes: 128 * 1024 * 1024, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    visLayer.setHlodBoxes([{ tileId: 10, min: [-2, -2, 9], max: [2, 2, 11], rgba8: 0xff224466, sampleProductId: 5002 }], [0, 0, 0]);
    assert.equal(visLayer.uploadTile(makeTilePayload(10, {
      originYup: [0, 0, 10], emptyFlat: true, productIds: [], instExpressIds: [5001, 5002],
      protoRepMapId: 47, protoHash: [1, 2], protoVertices: makeProtoTriangleBytes(0),
    })), true);
    visFake.flushWorkDone();
    await Promise.resolve();
    // Initial encode marks tile 10 ready -> HLOD box 10 suppressed (0 drawn HLOD boxes).
    visLayer.encode({ ...encInput(), device: visFake.device, encoder: visFake.device.createCommandEncoder() });
    assert.equal(visLayer.getTriangleCount(), 2, 'only tile 10 instanced triangles counted when HLOD box is covered');
    // Exhaust 32 MiB credits via tile 11 (34 MiB) so tile 10's visibility patch queues.
    assert.equal(visLayer.uploadTile(makeTilePayload(11, { originYup: [100, 0, 10], productIds: [6001], flatVertices: new Uint8Array(34 * 1024 * 1024) })), true);
    // Change visibility (hide 5001) -> tile 10's flag write queues, so tile 10 must be withheld AND HLOD coverage must update immediately!
    const encAfterHide = visLayer.encode({
      ...encInput(), device: visFake.device, encoder: visFake.device.createCommandEncoder(),
      hiddenIds: new Set([5001]),
    });
    assert.equal(encAfterHide.triangles, 12, 'withheld tile 10 must immediately fall back to its 12-triangle HLOD box');
    // Pick under isolation [5002] while credits are still exhausted must NOT return foreground 5001 with stale flags.
    assert.equal(await visLayer.pick({
      device: visFake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, isolatedIds: new Set([5002]),
    }), null);
    for (let i = 0; i < 4; i++) { visFake.flushWorkDone(); await Promise.resolve(); }
    assert.equal((await visLayer.pick({
      device: visFake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, isolatedIds: new Set([5002]),
    }))?.expressId, 5002, 'once flag write drains, isolated rear instance picks cleanly');
    visLayer.destroy();

    // 4. Concurrent picks with distinct isolation filters apply each filter under the picker lock (#13178).
    let gateFirst: (() => Promise<void>) | null = null;
    const concFake = createFakeGpuDevice({ onMapAsync: () => gateFirst ? gateFirst() : Promise.resolve() });
    const concLayer = new UnboundedTileLayer(concFake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    const dualInst = makeInstanceBytes([7001, 7002], [2, 0]); // 7001 at z=12 (front), 7002 at z=10 (rear).
    assert.equal(concLayer.uploadTile({
      ...makeTilePayload(1, { originYup: [0, 0, 10], emptyFlat: true, productIds: [] }),
      prototypes: [{
        repMapId: 47, hashLo: 7, hashHi: 8,
        vertices: makeProtoTriangleBytes(0), indices: Uint32Array.from([0, 1, 2]),
        localBounds: Float32Array.from([-2, -2, 0, 2, 2, 0]),
      }],
      instancedGroups: [{ repMapId: 47, protoKey: 1, hashLo: 7, hashHi: 8, instances: dualInst }],
      instanceCount: 2,
    }), true);
    let releaseBlocker!: () => void;
    const blockerP = new Promise<void>((res) => { releaseBlocker = res; });
    let calls = 0;
    gateFirst = () => (++calls === 1 ? blockerP : Promise.resolve());
    const pBlocker = concLayer.pick({ device: concFake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap });
    const pIsolated = concLayer.pick({ device: concFake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, isolatedIds: new Set([7002]) });
    const pCleared = concLayer.pick({ device: concFake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, isolatedIds: null });
    releaseBlocker();
    const [r0, rIso, rClr] = await Promise.all([pBlocker, pIsolated, pCleared]);
    assert.equal(r0?.expressId, 7001);
    assert.equal(rIso?.expressId, 7002, 'queued pick A must keep its isolation filter instead of being clobbered by queued pick B');
    assert.equal(rClr?.expressId, 7001, 'queued pick B must pick foreground instance after A completes');
    concLayer.destroy();

    // 5. Unsampled HLOD box (no sampleProductId) must NOT write pick depth in front of a pickable triangle (#13178).
    const hlodFake = createFakeGpuDevice();
    const hlodLayer = new UnboundedTileLayer(hlodFake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    assert.equal(hlodLayer.uploadTile(makeTilePayload(2, { originYup: [0, 0, 10], productIds: [8001], flatVertices: makeFlatTriangleBytes(0, 0) })), true);
    hlodLayer.setHlodBoxes([{ tileId: 99, min: [-3, -3, 13], max: [3, 3, 15], rgba8: 0xffaabbcc }], [0, 0, 0]); // closer z=15, no sampleProductId!
    const colorDrawn = hlodLayer.encode({ ...encInput(), device: hlodFake.device, encoder: hlodFake.device.createCommandEncoder() });
    assert.equal(colorDrawn.triangles, 13, 'color pass still draws the 12-triangle unsampled HLOD box + 1 flat triangle');
    const behindHit = await hlodLayer.pick({ device: hlodFake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap });
    assert.equal(behindHit?.expressId, 8001, 'unsampled HLOD box must not mask pick depth of triangle behind it');
    hlodLayer.destroy();
  });

  it('uses preflight prototype identity, rejects impossible budgets before evicting, and sorts transparent tiles back-to-front (#13178)', async () => {
    // 1. Preflight prototype identity: A registered as key 1 (repMap 47), group has protoKey: 2 + repMap 47 alongside incoming B (repMap 99 -> key 2).
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 8 * GPU_PAGE_BYTES });
    const keyA = layer.registerPrototype({
      repMapId: 47, hashLo: 0xaa, hashHi: 0xbb,
      vertices: makeProtoTriangleBytes(0), indices: Uint32Array.from([0, 1, 2]),
      localBounds: Float32Array.from([-2, -2, 0, 2, 2, 0]),
    });
    assert.equal(keyA, 1);
    assert.equal(layer.uploadTile({
      ...makeTilePayload(1, { originYup: [0, 0, 12], emptyFlat: true, productIds: [] }),
      prototypes: [{
        repMapId: 99, hashLo: 0xcc, hashHi: 0xdd,
        vertices: makeProtoTriangleBytes(50), indices: Uint32Array.from([0, 1, 2]), // off-screen!
        localBounds: Float32Array.from([48, -2, 0, 52, 2, 0]),
      }],
      instancedGroups: [{ repMapId: 47, protoKey: 2, instances: makeInstanceBytes([9001], [0]) }], // hash-less, protoKey 2 doesn't exist at preflight!
      instanceCount: 1,
    }), true);
    const snap = makeCameraFrame([0, 0, 20]);
    const hitA = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap });
    assert.equal(hitA?.expressId, 9001, 'hash-less group must bind preflight-resolved prototype A (key 1), not newly assigned B (key 2)');
    layer.destroy();

    // 2. Proto registry rejects impossible batch (> pool budget) before retiring cached prototype A (#13178).
    const pFake = createFakeGpuDevice();
    const pLayer = new UnboundedTileLayer(pFake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 3 * GPU_PAGE_BYTES });
    assert.ok(pLayer.registerPrototype({
      repMapId: 1, hashLo: 10, hashHi: 20,
      vertices: makeProtoTriangleBytes(0), indices: Uint32Array.from([0, 1, 2]),
      localBounds: Float32Array.from([-1, -1, 0, 1, 1, 0]),
    }) !== null);
    // Request B needing 2 vertex pages + 2 index pages = 4 pages > 3-page pool budget.
    const bigProto = pLayer.registerPrototype({
      repMapId: 2, hashLo: 30, hashHi: 40,
      vertices: new Uint8Array(GPU_PAGE_BYTES + 16), indices: new Uint32Array((GPU_PAGE_BYTES / 4) + 4),
      localBounds: Float32Array.from([-1, -1, 0, 1, 1, 0]),
    });
    assert.equal(bigProto, null);
    assert.equal(pLayer.hasPrototypeHash(10, 20), true, 'impossible prototype batch must not retire cached prototype A');
    pLayer.destroy();

    // 3. Impossible product table (> productBudgetBytes) and impossible slice (> slabCap) must NOT evict resident tile (#13178).
    const bFake = createFakeGpuDevice();
    const bLayer = new UnboundedTileLayer(bFake.device, {
      tilePoolBytes: 128 * 1024 * 1024, protoPoolBytes: 4 * GPU_PAGE_BYTES, productBudgetBytes: 1024,
    });
    assert.equal(bLayer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 10], productIds: [1], flatVertices: makeFlatTriangleBytes(0, 0) })), true);
    // 128 products = 2048 B > 1024 B productBudgetBytes.
    assert.equal(bLayer.uploadTile(makeTilePayload(2, {
      originYup: [0, 0, 10], productIds: Array.from({ length: 128 }, (_, i) => i + 10), flatVertices: makeFlatTriangleBytes(0, 0),
    })), false);
    assert.equal(bLayer.hasTile(1), true, 'oversized product table must not evict resident tile 1');
    // 65 MiB vertex page > 64 MiB slab cap.
    assert.equal(bLayer.uploadTile(makeTilePayload(3, {
      originYup: [0, 0, 10], productIds: [3], flatVertices: new Uint8Array(65 * 1024 * 1024),
    })), false);
    assert.equal(bLayer.hasTile(1), true, 'slice exceeding 64 MiB slab cap must not evict resident tile 1');
    bLayer.destroy();

    // 4. Transparent tiles draw back-to-front regardless of upload order (#13178).
    const tFake = createFakeGpuDevice();
    const tLayer = new UnboundedTileLayer(tFake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    const makeTransTile = (tileId: number, z: number): UnboundedTilePayload => ({
      tileId,
      originYup: [0, 0, z],
      boundsMin: [-2, -2, z - 1],
      boundsMax: [2, 2, z + 1],
      opaquePages: [],
      transparentPages: [{ vertices: makeFlatTriangleBytes(0, 0), indices: Uint16Array.from([0, 1, 2]), vertexCount: 3 }],
      productIds: Uint32Array.from([tileId]),
      productColors: Uint32Array.from([0x80ff0000]),
      prototypes: [],
      instancedGroups: [],
      flatTriangles: 1,
      instanceCount: 0,
    });
    // Upload NEAR tile (tile 1 at z=15, 5 m from camera) BEFORE FAR tile (tile 2 at z=5, 15 m from camera).
    assert.equal(tLayer.uploadTile(makeTransTile(1, 15)), true);
    assert.equal(tLayer.uploadTile(makeTransTile(2, 5)), true);
    const passesBefore = tFake.passes.length;
    tLayer.encode({
      device: tFake.device, encoder: tFake.device.createCommandEncoder(),
      colorView: attachmentView('c'),
      depthView: attachmentView('d'),
      colorFormat: 'bgra8unorm', depthFormat: 'depth32float',
      sampleCount: 1, width: 64, height: 48, frame: snap, fovYRadians: Math.PI / 3, ortho: false, orthoHalfHeight: 10,
      selectedExpressId: null,
    });
    const tPass = tFake.passes[passesBefore]!;
    assert.equal(tPass.draws.length, 2);
    // Tile 2 (far) was uploaded second so its vb offset is larger than tile 1 (near); back-to-front draws tile 2 FIRST!
    const firstDrawnOffset = tPass.vertexBuffers[0]!.offset;
    const secondDrawnOffset = tPass.vertexBuffers[1]!.offset;
    assert.ok(firstDrawnOffset > secondDrawnOffset, 'far transparent tile (2) must draw before near transparent tile (1) regardless of upload order');
    tLayer.destroy();
  });

  it('preserves persistent layer visibility on pick and pickRect when PickOptions are omitted (#13178)', async () => {
    const { Camera } = await import('./camera.js');
    const { mergePickRectSamples, pickRectWithExternalTileLayer, pickWithExternalTileLayer } = await import('./external-tile-layer.js');
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    assert.equal(layer.uploadTile(makeTilePayload(1, { originYup: [0, 0, 12], productIds: [42], flatVertices: makeFlatTriangleBytes(0, 0) })), true);

    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    camera.setAspect(64 / 48);
    const fakeCanvas = { getBoundingClientRect: () => ({ width: 64, height: 48 }) } as unknown as HTMLCanvasElement;
    const sharedDepth = fake.device.createTexture({ label: 'vis-pick-depth', size: { width: 64, height: 48 }, format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });

    // Hide entity 42 persistently on the layer; omitting PickOptions must preserve hiddenIds rather than overriding with null.
    layer.setVisibilityState(new Set([42]));

    const hiddenPointHit = await pickWithExternalTileLayer(layer, fake.device, fakeCanvas, camera, 32, 24, {}, undefined, async () => null);
    assert.equal(hiddenPointHit, null, 'point pick without PickOptions must honor persistent hiddenIds');

    const runSharedRect = (options: Parameters<typeof pickRectWithExternalTileLayer>[9]) => pickRectWithExternalTileLayer(
      layer, fake.device, fakeCanvas, camera, 16, 12, 48, 36, {}, options,
      async (prePass) => {
        if (!prePass) return new Set();
        const enc = fake.device.createCommandEncoder();
        const rect = { x: 16, y: 12, width: 32, height: 24 };
        const rb = prePass.encode(enc, sharedDepth.createView(), 64, 48, rect);
        if (!rb) return new Set();
        fake.device.queue.submit([enc.finish()]);
        const extIds = await rb.mapIds();
        const emptyNative = new Uint32Array((rb.rowStride / 4) * rect.height);
        return mergePickRectSamples(emptyNative, rb.rowStride / 4, extIds, rb.rowStride / 4, rect.width, rect.height, () => null);
      },
    );
    assert.deepEqual([...await runSharedRect(undefined)], [], 'shared-depth pickRect without PickOptions must honor persistent hiddenIds');

    // Fallback layer.pickRect path (when preparePickRectPass is not provided) must also preserve persistent hiddenIds.
    const fallbackOnlyLayer: ExternalTileLayer = {
      encode: (i) => layer.encode(i),
      pick: (i) => layer.pick(i),
      pickRect: (i) => layer.pickRect(i),
      getResidentGpuBytes: () => layer.getResidentGpuBytes(),
      getTriangleCount: () => layer.getTriangleCount(),
      destroy: () => layer.destroy(),
    };
    const hiddenFallbackRect = await pickRectWithExternalTileLayer(
      fallbackOnlyLayer, fake.device, fakeCanvas, camera, 16, 12, 48, 36, {}, undefined, async () => new Set(),
    );
    assert.deepEqual([...hiddenFallbackRect], [], 'fallback pickRect without PickOptions must honor persistent hiddenIds');

    // Explicit empty hiddenIds override still reveals entity 42 across point and rect picks.
    const overridePointHit = await pickWithExternalTileLayer(layer, fake.device, fakeCanvas, camera, 32, 24, {}, { hiddenIds: new Set() }, async () => null);
    assert.equal(overridePointHit?.expressId, 42);
    assert.deepEqual([...await runSharedRect({ hiddenIds: new Set() })], [42]);

    // Persistent isolatedIds (excluding 42) must likewise be honored when PickOptions are omitted.
    layer.setVisibilityState(null, new Set([999]));
    assert.equal(await pickWithExternalTileLayer(layer, fake.device, fakeCanvas, camera, 32, 24, {}, undefined, async () => null), null);
    assert.deepEqual([...await runSharedRect(undefined)], []);

    layer.destroy();
  });

  it('routes translucent instanced records to alpha-blended instancedTransparent without depth writes (#13178)', async () => {
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    const proto = {
      repMapId: 77, hashLo: 0x11, hashHi: 0x22,
      vertices: makeProtoTriangleBytes(0), indices: Uint32Array.from([0, 1, 2]),
      localBounds: Float32Array.from([-2, -2, 0, 2, 2, 0]),
    };
    // Tile 1 mixes an opaque instance (alpha=255) and a translucent instance (alpha=128) in the same group;
    // Tile 2 carries ONLY a translucent instance (no transparentPages) at a nearer z=15.
    assert.equal(layer.uploadTile({
      ...makeTilePayload(1, { originYup: [0, 0, 5], emptyFlat: true, productIds: [] }),
      prototypes: [proto],
      instancedGroups: [{
        repMapId: 77, protoKey: 0, hashLo: 0x11, hashHi: 0x22,
        instances: makeInstanceBytes([101, 102], [0, 0], [0xff336699, 0x80aabbcc]),
      }],
      instanceCount: 2,
    }), true);
    assert.equal(layer.uploadTile({
      ...makeTilePayload(2, { originYup: [0, 0, 15], emptyFlat: true, productIds: [] }),
      prototypes: [],
      instancedGroups: [{
        repMapId: 77, protoKey: 0, hashLo: 0x11, hashHi: 0x22,
        instances: makeInstanceBytes([201], [0], [0x80ddeeff]),
      }],
      instanceCount: 1,
    }), true);

    const snap = makeCameraFrame([0, 0, 20]);
    const baseEnc = (stage: 'opaque' | 'transparent' | 'all') => ({
      device: fake.device, encoder: fake.device.createCommandEncoder(),
      colorView: attachmentView('c'),
      depthView: attachmentView('d'),
      colorFormat: 'bgra8unorm' as GPUTextureFormat, depthFormat: 'depth32float' as GPUTextureFormat,
      sampleCount: 1, width: 64, height: 48, frame: snap, fovYRadians: Math.PI / 3, ortho: false, orthoHalfHeight: 10,
      selectedExpressId: null, stage,
    });

    // Opaque stage draws ONLY the opaque instance (1 instance) via depth-writing `unbounded-instanced`.
    const opStart = fake.passes.length;
    const opRes = layer.encode(baseEnc('opaque'));
    assert.equal(opRes.drawCalls, 1);
    assert.deepEqual(fake.passes[opStart]!.draws, [{ indexCount: 3, instanceCount: 1 }]);
    assert.ok(fake.passes[opStart]!.pipelines.includes('unbounded-instanced'));
    assert.ok(!fake.passes[opStart]!.pipelines.includes('unbounded-instanced-transparent'));

    // Verify pipeline states directly: opaque writes depth without blend; transparent blends without depth write.
    const opaquePipeDesc = fake.pipelineDescs.find((p) => p.label === 'unbounded-instanced');
    const transPipeDesc = fake.pipelineDescs.find((p) => p.label === 'unbounded-instanced-transparent');
    assert.ok(opaquePipeDesc && transPipeDesc);
    const opaqueTargets = opaquePipeDesc.fragment?.targets as GPUColorTargetState[] | undefined;
    const transTargets = transPipeDesc.fragment?.targets as GPUColorTargetState[] | undefined;
    assert.equal(opaquePipeDesc.depthStencil?.depthWriteEnabled, true);
    assert.equal(opaqueTargets?.[0]?.blend, undefined);
    assert.equal(transPipeDesc.depthStencil?.depthWriteEnabled, false);
    assert.equal(transTargets?.[0]?.blend?.color?.srcFactor, 'src-alpha');

    // Transparent stage draws BOTH translucent instances (tile 1 far first, then tile 2 near) via `unbounded-instanced-transparent`.
    const trStart = fake.passes.length;
    const trRes = layer.encode(baseEnc('transparent'));
    assert.equal(trRes.drawCalls, 2);
    assert.deepEqual(fake.passes[trStart]!.pipelines, ['unbounded-instanced-transparent']);
    assert.deepEqual(fake.passes[trStart]!.draws, [
      { indexCount: 3, instanceCount: 1 },
      { indexCount: 3, instanceCount: 1 },
    ]);
    // Far tile 1's instance slice was allocated BEFORE near tile 2's instance slice, so back-to-front draws smaller offset first.
    const slot1Vbs = fake.passes[trStart]!.vertexBuffers.filter((v) => v.slot === 1);
    assert.ok(slot1Vbs[0]!.offset < slot1Vbs[1]!.offset, 'far translucent instanced tile (1) must draw before near tile (2)');

    // Translucent instances remain pickable (nearer tile 2 wins at center pixel).
    const hit = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap });
    assert.equal(hit?.expressId, 201);
    layer.destroy();
  });

  it('preserves per-tile and per-HLOD modelIndex across federated picks (#13178)', async () => {
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    const snap = makeCameraFrame([0, 0, 20]);

    // 1. Flat tiles from model 0 (farther z=8, globalId 42) and model 1 (nearer z=12, globalId 10_042): nearer model 1 wins with modelIndex=1!
    assert.equal(layer.uploadTile({
      ...makeTilePayload(1, { originYup: [0, 0, 8], productIds: [42], flatVertices: makeFlatTriangleBytes(0, 0) }),
      modelIndex: 0,
    }), true);
    assert.equal(layer.uploadTile({
      ...makeTilePayload(2, { originYup: [0, 0, 12], productIds: [10_042], flatVertices: makeFlatTriangleBytes(0, 0) }),
      modelIndex: 1,
    }), true);
    const flatHit = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap });
    assert.equal(flatHit?.expressId, 10_042);
    assert.equal(flatHit?.modelIndex, 1, 'pick must report owning modelIndex=1 instead of hardcoding 0');

    // Evict tile 2 -> model 0's tile 1 is exposed and reports modelIndex=0.
    layer.evictTile(2);
    const model0Hit = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap });
    assert.equal(model0Hit?.expressId, 42);
    assert.equal(model0Hit?.modelIndex, 0);

    // 2. Instanced tile from model 2 in front of model 0 reports modelIndex=2.
    assert.equal(layer.uploadTile({
      ...makeTilePayload(3, { originYup: [0, 0, 14], emptyFlat: true, productIds: [] }),
      modelIndex: 2,
      prototypes: [{
        repMapId: 55, hashLo: 0x33, hashHi: 0x44,
        vertices: makeProtoTriangleBytes(0), indices: Uint32Array.from([0, 1, 2]),
        localBounds: Float32Array.from([-2, -2, 0, 2, 2, 0]),
      }],
      instancedGroups: [{ repMapId: 55, protoKey: 0, hashLo: 0x33, hashHi: 0x44, instances: makeInstanceBytes([777], [0]) }],
      instanceCount: 1,
    }), true);
    const instHit = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap });
    assert.equal(instHit?.expressId, 777);
    assert.equal(instHit?.modelIndex, 2);
    layer.evictTile(1);
    layer.evictTile(3);

    // 3. Federated HLOD boxes from model 0 (farther) and model 3 (nearer) preserve per-box modelIndex in one draw call.
    layer.setHlodBoxes([
      { tileId: 10, modelIndex: 0, min: [-3, -3, 6], max: [3, 3, 8], rgba8: 0xff888888, sampleProductId: 501 },
      { tileId: 11, modelIndex: 3, min: [-3, -3, 12], max: [3, 3, 14], rgba8: 0xff888888, sampleProductId: 502 },
    ], [0, 0, 0]);
    const hlodHit3 = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap });
    assert.equal(hlodHit3?.expressId, 502);
    assert.equal(hlodHit3?.modelIndex, 3);
    // Hide box 502 -> exposes box 501 from model 0.
    const hlodHit0 = await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, hiddenIds: new Set([502]) });
    assert.equal(hlodHit0?.expressId, 501);
    assert.equal(hlodHit0?.modelIndex, 0);
    layer.destroy();

    // 4. Layer-level default `modelIndex` applies when payloads omit `modelIndex`.
    const layerM4 = new UnboundedTileLayer(fake.device, { tilePoolBytes: 4 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES, modelIndex: 4 });
    assert.equal(layerM4.uploadTile(makeTilePayload(1, { originYup: [0, 0, 12], productIds: [88], flatVertices: makeFlatTriangleBytes(0, 0) })), true);
    const defHit = await layerM4.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap });
    assert.equal(defHit?.expressId, 88);
    assert.equal(defHit?.modelIndex, 4);
    layerM4.destroy();
  });

  it('orders rear external transparent tiles before native glass and near external transparent tiles after (#13178)', async () => {
    const {
      computeNativeTransparentSplitDepth,
      encodeExternalTileLayer,
      spliceExternalOpaqueBeforeTransparent,
    } = await import('./external-tile-layer.js');
    const { Camera } = await import('./camera.js');
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    const makeTransTile = (tileId: number, z: number): UnboundedTilePayload => ({
      tileId, originYup: [0, 0, z], boundsMin: [-2, -2, z - 1], boundsMax: [2, 2, z + 1],
      opaquePages: [],
      transparentPages: [{ vertices: makeFlatTriangleBytes(0, 0), indices: Uint16Array.from([0, 1, 2]), vertexCount: 3 }],
      productIds: Uint32Array.from([tileId]), productColors: Uint32Array.from([0x803388ff]),
      prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
    });
    // Tile 1 = rear transparent (z=5, behind native glass at z=12); Tile 2 = near transparent (z=16, in front of native glass);
    // Tile 3 = opaque wall (z=8).
    assert.equal(layer.uploadTile(makeTransTile(1, 5)), true);
    assert.equal(layer.uploadTile(makeTransTile(2, 16)), true);
    assert.equal(layer.uploadTile(makeTilePayload(3, { originYup: [0, 0, 8], productIds: [3], flatVertices: makeFlatTriangleBytes(0, 0) })), true);

    const snap = makeCameraFrame([0, 0, 20]);
    const splitNdcZ = computeNativeTransparentSplitDepth(snap, [{ bounds: { min: [-2, -2, 11.5], max: [2, 2, 12.5] } }]);
    assert.ok(splitNdcZ !== undefined && Number.isFinite(splitNdcZ), 'native glass bounds must yield a finite reverse-Z split depth');

    const camera = new Camera();
    camera.setPosition(0, 0, 20); camera.setTarget(0, 0, 0); camera.setAspect(64 / 48);
    const enc = fake.device.createCommandEncoder();
    const order: string[] = [];
    const mainPass = { end() { order.push('native-opaque-end'); } } as unknown as GPURenderPassEncoder;
    const resumedPass = {
      setPipeline() {}, setBindGroup() {},
      end() { order.push('native-glass-end'); },
    } as unknown as GPURenderPassEncoder;
    const fakePipeline = {
      getDepthTextureView: () => ({ label: 'd' }),
      getDepthFormat: () => 'depth32float' as GPUTextureFormat,
      getSampleCount: () => 1,
      getEnvironmentBindGroup: () => ({ label: 'env' }),
      visibility: { resume: () => { order.push('native-glass-resume'); return resumedPass; } },
    } as unknown as Parameters<typeof spliceExternalOpaqueBeforeTransparent>[7];
    const fakeCanvas = { width: 64, height: 48 } as unknown as HTMLCanvasElement;
    const colorView = attachmentView('c');

    const passesBefore = fake.passes.length;
    const spliced = spliceExternalOpaqueBeforeTransparent(
      mainPass, layer, fake.device, enc, colorView,
      [{ view: colorView, loadOp: 'clear', storeOp: 'store' }],
      {} as GPURenderPipeline, fakePipeline, 'bgra8unorm', fakeCanvas, camera, snap, {}, {}, splitNdcZ,
    );
    assert.equal(spliced.spliced, true);
    // Before native glass resumes: pass 0 draws opaque tile 3, pass 1 draws ONLY rear transparent tile 1 (1 draw call).
    const prePasses = fake.passes.slice(passesBefore);
    assert.equal(prePasses.length, 2, 'splice must run external opaque + rear external transparent before native glass');
    assert.ok(prePasses[0]!.pipelines.includes('unbounded-flat-opaque') && !prePasses[0]!.pipelines.includes('unbounded-flat-transparent'));
    assert.equal(prePasses[0]!.draws.length, 1);
    assert.deepEqual(prePasses[1]!.pipelines, ['unbounded-flat-transparent']);
    assert.equal(prePasses[1]!.draws.length, 1, 'only rear transparent tile 1 (behind native glass) draws before native glass');
    const rearVbOffset = prePasses[1]!.vertexBuffers[0]!.offset;

    spliced.pass.end();
    const postPassesBefore = fake.passes.length;
    const postRes = encodeExternalTileLayer(
      layer, fake.device, enc, colorView, undefined, fakePipeline, 'bgra8unorm', fakeCanvas,
      camera, snap, {}, {}, 'transparent', { minNdcZ: splitNdcZ },
    );
    assert.equal(postRes.drawCalls, 1, 'only near transparent tile 2 (in front of native glass) draws after native glass');
    const postPass = fake.passes[postPassesBefore]!;
    assert.deepEqual(postPass.pipelines, ['unbounded-flat-transparent']);
    const nearVbOffset = postPass.vertexBuffers[0]!.offset;
    assert.ok(nearVbOffset > rearVbOffset, 'near tile 2 (uploaded second) must draw after native glass while rear tile 1 drew before');
    assert.deepEqual(order, ['native-opaque-end', 'native-glass-resume', 'native-glass-end']);
    assert.equal(layer.getStats().visibleDrawCalls, 3, 'total frame draw calls sum opaque + rear transparent + near transparent once each');

    // A custom ExternalTileLayer without supportsTransparentDepthSplit must NOT receive a pre-native transparent call.
    const customStages: string[] = [];
    const customLayer: ExternalTileLayer = {
      supportsStageSplit: true,
      encode(input) { customStages.push(input.stage ?? 'all'); return { drawCalls: 1, triangles: 1 }; },
      async pick() { return null; },
      getResidentGpuBytes() { return 0; },
      getTriangleCount() { return 0; },
      destroy() {},
    };
    spliceExternalOpaqueBeforeTransparent(
      mainPass, customLayer, fake.device, enc, colorView,
      [{ view: colorView, loadOp: 'clear', storeOp: 'store' }],
      {} as GPURenderPipeline, fakePipeline, 'bgra8unorm', fakeCanvas, camera, snap, {}, {}, splitNdcZ,
    );
    assert.deepEqual(customStages, ['opaque'], 'layer without supportsTransparentDepthSplit must only receive opaque pre-splice');
    layer.destroy();
  });

  it('keeps HLOD color and pick visibility in parity for hiddenIds and isolatedIds (#13178)', async () => {
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 4 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    const snap = makeCameraFrame([0, 0, 20]);
    layer.setHlodBoxes([
      { tileId: 10, min: [-2, -2, 11], max: [2, 2, 13], rgba8: 0xff224466, sampleProductId: 901 },
    ], [0, 0, 0]);
    const runColor = (hiddenIds?: Set<number> | null, isolatedIds?: Set<number> | null) => layer.encode({
      device: fake.device, encoder: fake.device.createCommandEncoder(),
      colorView: attachmentView('c'),
      depthView: attachmentView('d'),
      colorFormat: 'bgra8unorm', depthFormat: 'depth32float',
      sampleCount: 1, width: 64, height: 48, frame: snap, fovYRadians: Math.PI / 3, ortho: false, orthoHalfHeight: 10,
      selectedExpressId: null,
      ...(hiddenIds !== undefined ? { hiddenIds } : {}),
      ...(isolatedIds !== undefined ? { isolatedIds } : {}),
    });

    // Baseline visible: color draws 12 triangles (1 box) and pick hits 901.
    assert.equal(runColor(null, null).triangles, 12);
    assert.equal((await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }))?.expressId, 901);

    // One-off pick override hides 901 for that pick WITHOUT mutating color HLOD draw state.
    assert.equal(await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap, hiddenIds: new Set([901]) }), null);
    assert.equal(layer.getTriangleCount(), 12, 'temporary pick hiddenIds override must not clobber color HLOD buffer');

    // Persistent hide of 901 suppresses BOTH color HLOD box and pick hit.
    assert.equal(runColor(new Set([901]), null).triangles, 0, 'hiding sampleProductId must also hide the nonresident HLOD color box');
    assert.equal(await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }), null);

    // Clearing hiddenIds restores both color and pick; setting isolatedIds suppresses both color and pick.
    assert.equal(runColor(null, null).triangles, 12);
    assert.equal((await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }))?.expressId, 901);
    assert.equal(runColor(null, new Set([999])).triangles, 0);
    assert.equal(await layer.pick({ device: fake.device, x: 32, y: 24, width: 64, height: 48, snapshot: snap }), null);
    layer.destroy();
  });

  it('rejects colliding entity IDs across federated models so pickRect never collapses distinct models (#13178)', async () => {
    const { UnboundedHlodBoxes } = await import('./unbounded/unbounded-hlod-boxes.js');
    const { UnboundedTilePicker } = await import('./unbounded/unbounded-picker.js');
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 8 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    const snap = makeCameraFrame([0, 0, 20]);

    // Upload model 0 tile with globalId 42 on the left half of the viewport.
    assert.equal(layer.uploadTile({
      ...makeTilePayload(1, { originYup: [-2, 0, 12], productIds: [42], flatVertices: makeFlatTriangleBytes(0, 0) }),
      modelIndex: 0,
    }), true);
    const usedAfterTile1 = layer.getStats().tilePoolUsedBytes;

    // Attempting to upload a flat tile for model 1 reusing local expressId 42 throws RangeError without leaking GPU bytes.
    assert.throws(() => layer.uploadTile({
      ...makeTilePayload(2, { originYup: [2, 0, 12], productIds: [42], flatVertices: makeFlatTriangleBytes(0, 0) }),
      modelIndex: 1,
    }), RangeError);
    assert.equal(layer.hasTile(2), false);
    assert.equal(layer.getStats().tilePoolUsedBytes, usedAfterTile1, 'rejected federated collision must not leak pool pages');

    // Instanced tile for model 1 reusing expressId 42 also throws RangeError without registering prototypes.
    assert.throws(() => layer.uploadTile({
      ...makeTilePayload(3, { originYup: [2, 0, 12], emptyFlat: true, productIds: [] }),
      modelIndex: 1,
      prototypes: [{
        repMapId: 91, hashLo: 0xaa, hashHi: 0xbb,
        vertices: makeProtoTriangleBytes(0), indices: Uint32Array.from([0, 1, 2]),
        localBounds: Float32Array.from([-1, -1, 0, 1, 1, 0]),
      }],
      instancedGroups: [{ repMapId: 91, protoKey: 0, hashLo: 0xaa, hashHi: 0xbb, instances: makeInstanceBytes([42], [0]) }],
      instanceCount: 1,
    }), RangeError);
    assert.equal(layer.hasPrototypeHash(0xaa, 0xbb), false, 'rejected instanced collision must not commit prototypes');

    // HLOD boxes colliding with resident tile's model or with each other across models throw RangeError atomically.
    assert.throws(() => layer.setHlodBoxes([
      { tileId: 10, modelIndex: 1, min: [1, -1, 11], max: [3, 1, 13], rgba8: 0xff888888, sampleProductId: 42 },
    ], [0, 0, 0]), RangeError);
    assert.throws(() => layer.setHlodBoxes([
      { tileId: 10, modelIndex: 0, min: [-3, -1, 11], max: [-1, 1, 13], rgba8: 0xff888888, sampleProductId: 77 },
      { tileId: 11, modelIndex: 2, min: [1, -1, 11], max: [3, 1, 13], rgba8: 0xff888888, sampleProductId: 77 },
    ], [0, 0, 0]), RangeError);
    assert.equal(layer.getStats().hlodBoxCount, 0, 'rejected setHlodBoxes must leave prior HLOD state intact');

    // Same-model tiles sharing expressId 42 (e.g., long wall spanning two spatial tiles) remain allowed.
    assert.equal(layer.uploadTile({
      ...makeTilePayload(4, { originYup: [-2, 0, 10], productIds: [42], flatVertices: makeFlatTriangleBytes(0, 0) }),
      modelIndex: 0,
    }), true);

    // Distinct globally offset IDs across model 0 (42) and model 1 (10_042) succeed and preserve both entries in marquee pickRect.
    assert.equal(layer.uploadTile({
      ...makeTilePayload(5, { originYup: [2, 0, 12], productIds: [10_042], flatVertices: makeFlatTriangleBytes(0, 0) }),
      modelIndex: 1,
    }), true);
    const rectHits = await layer.pickRect({
      device: fake.device, x0: 0, y0: 0, x1: 63, y1: 47, width: 64, height: 48, snapshot: snap,
    });
    assert.deepEqual([...rectHits].sort((a, b) => a - b), [42, 10_042]);

    // Defense-in-depth: direct UnboundedTilePicker.pickRect rejects colliding IDs across models instead of collapsing to `{42}`.
    const directPicker = new UnboundedTilePicker(fake.device);
    const emptyHlod = new UnboundedHlodBoxes(fake.device);
    const stubTile = (tileId: number, modelIndex: number) => ({
      tileId, modelIndex, originYup: [0, 0, 12] as const, boundsMin: [-1, -1, 11] as const, boundsMax: [1, 1, 13] as const,
      opaquePages: [], transparentPages: [], productBuffer: null,
      productIds: Uint32Array.from([42]), productColors: Uint32Array.from([0xffffffff]), productCount: 1,
      instancedGroups: [], flatTriangles: 0, instanceCount: 0, totalTriangles: 0, gpuBytes: 0, lastUsedFrame: 0, appliedVisVersion: 0,
    });
    await assert.rejects(() => directPicker.pickRect(
      0, 0, 63, 47, 64, 48, snap,
      () => ({ readyTiles: [stubTile(1, 0), stubTile(2, 1)], allowHlod: false, hiddenIds: null, isolatedIds: null }),
      new Map(), emptyHlod, () => 0,
    ), RangeError);
    directPicker.destroy();
    emptyHlod.destroy();
    layer.destroy();
  });

  it('UnboundedGpuPagePool rejects NaN and non-finite byte lengths without allocating slabs or corrupting usedBytes (#13178)', () => {
    const fake = createFakeGpuDevice();
    const pool = new UnboundedGpuPagePool(fake.device, 4 * GPU_PAGE_BYTES, GPUBufferUsage.VERTEX, 'nonfinite-pool');

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -64]) {
      assert.equal(pool.allocate(bad), null, `allocate(${String(bad)}) must return null`);
    }
    assert.equal(pool.capacityBytes, 0, 'invalid allocate calls must not create any slab');
    assert.equal(pool.usedBytes, 0, 'usedBytes must remain 0, never NaN');
    assert.equal(fake.buffers.length, 0, 'device.createBuffer must not be called for non-finite sizes');

    assert.equal(pool.canAcceptUpload(Number.NaN), false);
    assert.equal(pool.canAcceptUpload(Number.POSITIVE_INFINITY), false);
    assert.equal(pool.canAcceptUpload(Number.NEGATIVE_INFINITY), false);
    assert.equal(pageRoundedBytes(Number.NaN), Number.POSITIVE_INFINITY);
    assert.equal(pageRoundedBytes(Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
    assert.equal(pageRoundedBytes(Number.NEGATIVE_INFINITY), Number.POSITIVE_INFINITY);

    const nanBudgetPool = new UnboundedGpuPagePool(fake.device, Number.NaN, GPUBufferUsage.VERTEX, 'nan-budget');
    assert.equal(nanBudgetPool.budgetBytes, GPU_PAGE_BYTES);
    nanBudgetPool.destroy();

    const valid = pool.allocate(1024);
    assert.ok(valid !== null, 'valid allocation must still succeed after rejected non-finite calls');
    assert.equal(valid.pageCount, 1);
    assert.equal(pool.usedBytes, GPU_PAGE_BYTES);
    assert.throws(() => pool.upload(valid, new Uint8Array(16), Number.NaN), RangeError);
    assert.throws(() => pool.upload(valid, new Uint8Array(16), Number.POSITIVE_INFINITY), RangeError);
    pool.destroy();
  });

  it('preserves native hit when native worldXYZ is omitted and discards stale nativeIds on fallback pickRect camera move (#13178)', async () => {
    const { Camera } = await import('./camera.js');
    const { chooseCloserPick, pickRectWithExternalTileLayer } = await import('./external-tile-layer.js');
    const fake = createFakeGpuDevice();
    const eye = { x: 0, y: 0, z: 20 };
    const viewDir = { x: 0, y: 0, z: -1 };

    // 1. A valid native PickResult without optional worldXYZ must not be overridden by a rear external hit.
    const nativeNoDepth = { expressId: 100, modelIndex: 0 };
    const extWithDepth = { expressId: 200, modelIndex: 1, worldXYZ: { x: 0, y: 0, z: 5 } };
    assert.equal(chooseCloserPick(extWithDepth, nativeNoDepth, eye, viewDir)?.expressId, 100);
    // When both have finite depths, the closer hit still wins as before.
    assert.equal(
      chooseCloserPick(extWithDepth, { expressId: 100, modelIndex: 0, worldXYZ: { x: 0, y: 0, z: 2 } }, eye, viewDir)?.expressId,
      200,
    );
    assert.equal(
      chooseCloserPick(extWithDepth, { expressId: 100, modelIndex: 0, worldXYZ: { x: 0, y: 0, z: 10 } }, eye, viewDir)?.expressId,
      100,
    );

    // 2. Fallback pickRect (no preparePickRectPass): moving the camera during external readback discards stale nativeIds too.
    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    camera.setAspect(64 / 48);
    const fakeCanvas = { getBoundingClientRect: () => ({ width: 64, height: 48 }) } as unknown as HTMLCanvasElement;
    let resolveExt!: (ids: Set<number>) => void;
    const fallbackOnlyLayer: ExternalTileLayer = {
      encode: () => ({ drawCalls: 0, triangles: 0 }),
      pick: async () => null,
      pickRect: () => new Promise<Set<number>>((res) => { resolveExt = res; }),
      getResidentGpuBytes: () => 0,
      getTriangleCount: () => 0,
      destroy: () => {},
    };
    const pending = pickRectWithExternalTileLayer(
      fallbackOnlyLayer, fake.device, fakeCanvas, camera, 0, 0, 63, 47, {}, undefined,
      async () => new Set([77]),
    );
    await new Promise((res) => setTimeout(res, 0));
    camera.setPosition(5, 0, 20); // Move camera mid-readback
    resolveExt(new Set([88]));
    assert.deepEqual([...await pending], [], 'moving camera during fallback pickRect must return empty set, not stale nativeIds');
  });

  it('collapses distant leaf tiles into multi-level octree HLOD proxies while descending around resident and hidden tiles (#13627)', async () => {
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, {
      tilePoolBytes: 8 * GPU_PAGE_BYTES,
      protoPoolBytes: 4 * GPU_PAGE_BYTES,
    });
    try {
      // Build a 4x4x4 spatial grid (64 leaf boxes, each 10m cube spaced 20m apart across 0..70m).
      const boxes: Array<{ tileId: number; min: [number, number, number]; max: [number, number, number]; rgba8: number; sampleProductId: number }> = [];
      let tileId = 1;
      for (let gx = 0; gx < 4; gx++) {
        for (let gy = 0; gy < 4; gy++) {
          for (let gz = 0; gz < 4; gz++) {
            boxes.push({
              tileId,
              min: [gx * 20, gy * 20, gz * 20],
              max: [gx * 20 + 10, gy * 20 + 10, gz * 20 + 10],
              rgba8: 0x8090a0ff,
              sampleProductId: 10_000 + tileId,
            });
            tileId++;
          }
        }
      }
      layer.setHlodBoxes(boxes, [35, 35, 35]);

      const makePerspectiveRteFrame = (
        eye: readonly [number, number, number],
        target: readonly [number, number, number],
        fovY = Math.PI / 4,
        aspect = 800 / 600,
        near = 0.1,
      ): RelativeToEyeFrame & RelativeToEyeSnapshot => {
        let fx = target[0] - eye[0], fy = target[1] - eye[1], fz = target[2] - eye[2];
        const fl = Math.hypot(fx, fy, fz) || 1;
        fx /= fl; fy /= fl; fz /= fl;
        const upX = 0, upY = Math.abs(fy) > 0.99 ? 0 : 1, upZ = Math.abs(fy) > 0.99 ? 1 : 0;
        let rx = fy * upZ - fz * upY, ry = fz * upX - fx * upZ, rz = fx * upY - fy * upX;
        const rl = Math.hypot(rx, ry, rz) || 1;
        rx /= rl; ry /= rl; rz /= rl;
        const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
        const f = 1 / Math.tan(fovY * 0.5);
        // Column-major WebGPU reverse-Z infinite-far RTE view-projection: clipZ = near, clipW = -eyeZ.
        const vp = new Float32Array([
          (f / aspect) * rx, f * ux, 0, fx,
          (f / aspect) * ry, f * uy, 0, fy,
          (f / aspect) * rz, f * uz, 0, fz,
          0, 0, near, 0,
        ]);
        return {
          getCameraWorld: () => [eye[0], eye[1], eye[2]],
          getViewProjection: () => ({ m: vp }),
        } as unknown as RelativeToEyeFrame & RelativeToEyeSnapshot;
      };
      const makeOrthoRteFrame = (
        eye: readonly [number, number, number],
        orthoHalfHeight: number,
        aspect = 800 / 600,
        near = 0.1,
        far = 20_000,
      ): RelativeToEyeFrame & RelativeToEyeSnapshot => {
        // Looking down -Z with reverse-Z [near, far] -> [1, 0]: ndcZ = (far + eyeZ) / (far - near).
        const invSpan = 1 / (far - near);
        const vp = new Float32Array([
          1 / (orthoHalfHeight * aspect), 0, 0, 0,
          0, 1 / orthoHalfHeight, 0, 0,
          0, 0, invSpan, 0,
          0, 0, far * invSpan, 1,
        ]);
        return {
          getCameraWorld: () => [eye[0], eye[1], eye[2]],
          getViewProjection: () => ({ m: vp }),
        } as unknown as RelativeToEyeFrame & RelativeToEyeSnapshot;
      };

      const colorTex = fake.device.createTexture({ size: { width: 800, height: 600 }, format: 'bgra8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
      const depthTex = fake.device.createTexture({ size: { width: 800, height: 600 }, format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });
      const runEncode = (
        eye: readonly [number, number, number],
        opts: { hiddenIds?: ReadonlySet<number> | null; isolatedIds?: ReadonlySet<number> | null; ortho?: boolean; orthoHalfHeight?: number; target?: readonly [number, number, number] } = {},
      ) => {
        const ortho = opts.ortho ?? false;
        const orthoHalfHeight = opts.orthoHalfHeight ?? 1;
        const frame = ortho
          ? makeOrthoRteFrame(eye, orthoHalfHeight)
          : makePerspectiveRteFrame(eye, opts.target ?? [35, 35, 35]);
        return layer.encode({
          device: fake.device,
          encoder: fake.device.createCommandEncoder(),
          colorView: colorTex.createView(),
          depthView: depthTex.createView(),
          colorFormat: 'bgra8unorm',
          depthFormat: 'depth32float',
          sampleCount: 1,
          width: 800,
          height: 600,
          fovYRadians: Math.PI / 4,
          ortho,
          orthoHalfHeight,
          selectedExpressId: null,
          frame,
          ...(opts.hiddenIds !== undefined ? { hiddenIds: opts.hiddenIds } : {}),
          ...(opts.isolatedIds !== undefined ? { isolatedIds: opts.isolatedIds } : {}),
        });
      };

      // 1. Far overview camera (8 km away): all 64 boxes collapse to coarse octree proxies (<< 64).
      const farDraw = runEncode([35, 35, 8_000]);
      const farStats = layer.getStats();
      assert.equal(farStats.hlodBoxCount, 64);
      assert.ok((farStats.hlodOctreeLevels ?? 0) >= 3, `expected >= 3 octree levels, got ${farStats.hlodOctreeLevels}`);
      assert.ok(
        (farStats.hlodDrawnBoxes ?? 64) < 16,
        `far camera should collapse 64 leaves to coarse octree nodes, drew ${farStats.hlodDrawnBoxes}`,
      );
      assert.equal(farDraw.triangles, (farStats.hlodDrawnBoxes ?? 0) * 12);

      // 2. Orthographic camera at the same 8 km distance: wide orthoHalfHeight collapses,
      //    tight orthoHalfHeight subdivides to full leaf resolution and invalidates hysteresis.
      runEncode([35, 35, 8_000], { ortho: true, orthoHalfHeight: 5_000 });
      const orthoFarStats = layer.getStats();
      assert.ok(
        (orthoFarStats.hlodDrawnBoxes ?? 64) < 16,
        `wide orthographic view should collapse distant clusters, drew ${orthoFarStats.hlodDrawnBoxes}`,
      );
      runEncode([35, 35, 8_000], { ortho: true, orthoHalfHeight: 15 });
      const orthoZoomStats = layer.getStats();
      assert.equal(
        orthoZoomStats.hlodDrawnBoxes,
        64,
        'tight orthographic zoom at far eye distance must subdivide to full leaves',
      );

      // 3. Close perspective camera inside the campus: high projected screen bounds subdivide to full leaf resolution (64 boxes).
      runEncode([35, 35, 100]);
      const nearStats = layer.getStats();
      assert.equal(nearStats.hlodDrawnBoxes, 64);

      // 4. Making leaf tile #1 resident forces descent along its ancestor chain so no collapsed box overlaps its 3D AABB.
      assert.equal(layer.uploadTile(makeTilePayload(1, { originYup: [5, 5, 5], productIds: [10_001] })), true);
      runEncode([35, 35, 8_000]);
      const resStats = layer.getStats();
      assert.ok(
        (resStats.hlodDrawnBoxes ?? 0) > (farStats.hlodDrawnBoxes ?? 0) && (resStats.hlodDrawnBoxes ?? 64) < 63,
        `resident leaf #1 must descend only its branch while keeping sibling octants collapsed (drawn=${resStats.hlodDrawnBoxes})`,
      );

      // 5. Hiding leaf #64's sampleProductId forces descent along its branch without hiding sibling octants.
      runEncode([35, 35, 8_000], { hiddenIds: new Set([10_064]) });
      const hiddenStats = layer.getStats();
      assert.ok(
        (hiddenStats.hlodDrawnBoxes ?? 0) > (resStats.hlodDrawnBoxes ?? 0) && (hiddenStats.hlodDrawnBoxes ?? 64) < 62,
        `hidden leaf #64 must descend only its branch (drawn=${hiddenStats.hlodDrawnBoxes})`,
      );

      // 6. Isolation suppresses HLOD drawing and updates hlodDrawnBoxes telemetry to 0 (no stale count).
      runEncode([35, 35, 8_000], { hiddenIds: null, isolatedIds: new Set([10_001]) });
      assert.equal(layer.getStats().hlodDrawnBoxes, 0, 'isolation must report 0 drawn HLOD boxes');
      runEncode([35, 35, 8_000], { hiddenIds: null, isolatedIds: null });
      assert.ok((layer.getStats().hlodDrawnBoxes ?? 0) > 0, 'clearing isolation restores HLOD drawing telemetry');

      // 7. Infinite bounds are rejected, duplicate tileIds all suppress when resident,
      //    and replacing boxes with mixed models invalidates cached color/pick cuts cleanly.
      layer.setHlodBoxes([
        { tileId: 1, min: [0, 0, 0], max: [10, 10, 10], rgba8: 0x8090a0ff, sampleProductId: 20_001, modelIndex: 0 },
        { tileId: 1, min: [20, 0, 0], max: [30, 10, 10], rgba8: 0x8090a0ff, sampleProductId: 20_002, modelIndex: 1 },
        { tileId: 2, min: [40, 0, 0], max: [50, 10, 10], rgba8: 0x8090a0ff, sampleProductId: 20_003, modelIndex: 1 },
        { tileId: 3, min: [0, 0, 0], max: [Infinity, 10, 10], rgba8: 0x8090a0ff, sampleProductId: 20_004, modelIndex: 0 },
      ], [25, 5, 5]);
      runEncode([25, 5, 500], { hiddenIds: null, isolatedIds: null });
      // Tile #1 is still resident so BOTH duplicate tileId=1 leaves are suppressed, leaving only finite tile #2.
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, 'infinite box rejected and both duplicate resident tile #1 leaves suppressed');
    } finally {
      layer.destroy();
    }
  });

  it('descends collapsed HLOD clusters to individual leaf proxies for point & rect picks without mutating high-DPI color state (#13627)', async () => {
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 4 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    const colorTex = fake.device.createTexture({ size: { width: 1600, height: 1200 }, format: 'bgra8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const depthTex = fake.device.createTexture({ size: { width: 1600, height: 1200 }, format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    try {
      // 5 spatially distinct tiles inside the [-2, +2] ortho view with empty gaps and distinct product IDs on the same model (> MIN_SPLIT_LEAVES so color collapses).
      layer.setHlodBoxes([
        { tileId: 1, min: [-1.75, -0.2, 11], max: [-1.45, 0.2, 13], rgba8: 0xff224466, sampleProductId: 501, modelIndex: 0 },
        { tileId: 2, min: [-0.95, -0.2, 11], max: [-0.65, 0.2, 13], rgba8: 0xff224466, sampleProductId: 502, modelIndex: 0 },
        { tileId: 3, min: [0.35, -0.2, 11], max: [0.65, 0.2, 13], rgba8: 0xff224466, sampleProductId: 503, modelIndex: 0 },
        { tileId: 4, min: [0.95, -0.2, 11], max: [1.25, 0.2, 13], rgba8: 0xff224466, sampleProductId: 504, modelIndex: 0 },
        { tileId: 5, min: [1.45, -0.2, 11], max: [1.75, 0.2, 13], rgba8: 0xff224466, sampleProductId: 505, modelIndex: 0 },
      ], [0, 0, 0]);

      // Render at high-DPI drawing-buffer height (1200 px) where a far camera collapses all 5 leaves into 1 coarse color box.
      const farSnap = {
        getCameraWorld: () => [0, 0, 2_000] as [number, number, number],
        getViewProjection: () => ({ m: new Float32Array([1.81066, 0, 0, 0, 0, 2.41421, 0, 0, 0, 0, 0, -1, 0, 0, 0.1, 0]) }),
      } as unknown as RelativeToEyeFrame & RelativeToEyeSnapshot;
      layer.encode({
        device: fake.device,
        encoder: fake.device.createCommandEncoder(),
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth32float',
        sampleCount: 1,
        width: 1600,
        height: 1200,
        fovYRadians: Math.PI / 4,
        ortho: false,
        orthoHalfHeight: 1,
        selectedExpressId: null,
        frame: farSnap,
      });
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, 'far color pass must collapse the 5-leaf cluster to 1 coarse box');
      const colorTrisBeforePick = layer.getTriangleCount();

      // Close pick snapshot at CSS viewport height (600 px, simulating DPR=2 vs 1200 px drawing buffer):
      // center (x=0 -> px=400) lies inside the empty gap between tile #2 (x=-0.65) and tile #3 (x=+0.35).
      const closeSnap = makeCameraFrame([0, 0, 20]);
      const gapHit = await layer.pick({ device: fake.device, x: 400, y: 300, width: 800, height: 600, snapshot: closeSnap });
      assert.equal(gapHit, null, 'point pick in empty gap between collapsed tiles must miss instead of returning surrogate ID');

      // Point pick over tile #3 (x=+0.5 -> ndcX=+0.25 -> px=500) must return #503, NOT first-descendant #501.
      const rightHit = await layer.pick({ device: fake.device, x: 500, y: 300, width: 800, height: 600, snapshot: closeSnap });
      assert.equal(rightHit?.expressId, 503, 'point pick on individual leaf must return that leaf product ID');

      // Rectangle pick across the whole view must return all 5 distinct leaf product IDs (never collapsed to 1 surrogate ID).
      const rectHits = await layer.pickRect({ device: fake.device, x0: 0, y0: 0, x1: 800, y1: 600, width: 800, height: 600, snapshot: closeSnap });
      assert.deepEqual([...rectHits].sort((a, b) => a - b), [501, 502, 503, 504, 505], 'rect pick must return every distinct leaf product ID');

      // Neither DPR=2 CSS-height pick nor rect pick may overwrite the cached collapsed color HLOD cut.
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, 'picking must preserve collapsed color HLOD draw telemetry');
      assert.equal(layer.getTriangleCount(), colorTrisBeforePick, 'picking must not mutate cached color HLOD drawCount');
    } finally {
      layer.destroy();
    }
  });

  it('blends collapsed octree RGBA8 channels in little-endian r|g<<8|b<<16|a<<24 order and keeps >131,072-leaf color/pick coverage consistent (#13627)', async () => {
    const fake = createFakeGpuDevice();
    const layer = new UnboundedTileLayer(fake.device, { tilePoolBytes: 28 * GPU_PAGE_BYTES, protoPoolBytes: 4 * GPU_PAGE_BYTES });
    const colorTex = fake.device.createTexture({ size: { width: 800, height: 600 }, format: 'bgra8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const depthTex = fake.device.createTexture({ size: { width: 800, height: 600 }, format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    try {
      // 1. Mixed colors in little-endian RGBA8 (r | g<<8 | b<<16 | a<<24):
      //    3 red leaves (R=255, G=0, B=0, A=128 -> 0x800000ff) + 2 blue leaves (R=0, G=0, B=255, A=192 -> 0xc0ff0000).
      //    Expected blended coarse color: R=153, G=0, B=102, A=192 (max alpha, NOT max red!).
      layer.setHlodBoxes([
        { tileId: 1, min: [-1.75, -0.2, 11], max: [-1.45, 0.2, 13], rgba8: 0x800000ff, sampleProductId: 601, modelIndex: 0 },
        { tileId: 2, min: [-0.95, -0.2, 11], max: [-0.65, 0.2, 13], rgba8: 0x800000ff, sampleProductId: 602, modelIndex: 0 },
        { tileId: 3, min: [-0.15, -0.2, 11], max: [0.15, 0.2, 13], rgba8: 0x800000ff, sampleProductId: 603, modelIndex: 0 },
        { tileId: 4, min: [0.65, -0.2, 11], max: [0.95, 0.2, 13], rgba8: 0xc0ff0000, sampleProductId: 604, modelIndex: 0 },
        { tileId: 5, min: [1.45, -0.2, 11], max: [1.75, 0.2, 13], rgba8: 0xc0ff0000, sampleProductId: 605, modelIndex: 0 },
      ], [0, 0, 0]);
      layer.encode({
        device: fake.device,
        encoder: fake.device.createCommandEncoder(),
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth32float',
        sampleCount: 1,
        width: 800,
        height: 600,
        fovYRadians: Math.PI / 4,
        ortho: false,
        orthoHalfHeight: 1,
        selectedExpressId: null,
        frame: {
          getCameraWorld: () => [0, 0, 2_000] as [number, number, number],
          getViewProjection: () => ({ m: new Float32Array([1.81066, 0, 0, 0, 0, 2.41421, 0, 0, 0, 0, 0, -1, 0, 0, 0.1, 0]) }),
        } as unknown as RelativeToEyeFrame & RelativeToEyeSnapshot,
      });
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, '5 mixed-color leaves must collapse to 1 coarse box');
      const hlodBuf = fake.buffers.find((b) => b.label === 'unbounded-hlod-boxes');
      assert.ok(hlodBuf, 'expected unbounded-hlod-boxes GPU buffer');
      const packed = new DataView(hlodBuf.bytes.buffer, hlodBuf.bytes.byteOffset, 32).getUint32(24, true);
      assert.equal(packed & 0xff, 153, 'red channel (low byte) must be weighted average 153, not max');
      assert.equal((packed >>> 8) & 0xff, 0, 'green channel must be 0');
      assert.equal((packed >>> 16) & 0xff, 102, 'blue channel must be weighted average 102');
      assert.equal((packed >>> 24) & 0xff, 192, 'alpha channel (high byte) must be max(128, 192) = 192');

      // 2. Over-limit (> MAX_HLOD_BOXES = 131,072) leaves: admitted set is capped identically for color and pick,
      //    so the last admitted leaf (#131,072) remains pickable while overflow leaves (#131,073+) are excluded from both.
      const totalOver = 131_075;
      const huge = new Array(totalOver);
      for (let i = 0; i < totalOver - 4; i++) {
        huge[i] = {
          tileId: i + 1,
          min: [-500 - (i % 100), -500, -50],
          max: [-499 - (i % 100), -499, -49],
          rgba8: 0xff808080,
          sampleProductId: 10_000 + i,
          modelIndex: 0,
        };
      }
      // Last admitted leaf (index 131,071 -> tileId 131,072) sits at center (0, 0, 12); overflow leaves (131,072..131,074) sit beside it at x=+1.
      huge[131_071] = { tileId: 131_072, min: [-0.3, -0.3, 11], max: [0.3, 0.3, 13], rgba8: 0xff808080, sampleProductId: 900_000, modelIndex: 0 };
      huge[131_072] = { tileId: 131_073, min: [0.8, -0.3, 11], max: [1.4, 0.3, 13], rgba8: 0xff808080, sampleProductId: 900_001, modelIndex: 0 };
      huge[131_073] = { tileId: 131_074, min: [0.8, -0.3, 11], max: [1.4, 0.3, 13], rgba8: 0xff808080, sampleProductId: 900_002, modelIndex: 0 };
      huge[131_074] = { tileId: 131_075, min: [0.8, -0.3, 11], max: [1.4, 0.3, 13], rgba8: 0xff808080, sampleProductId: 900_003, modelIndex: 0 };
      layer.setHlodBoxes(huge, [0, 0, 0]);
      assert.equal(layer.getStats().hlodBoxCount, 131_072, 'admitted HLOD leaves must be capped at MAX_HLOD_BOXES');

      const snap = makeCameraFrame([0, 0, 20]);
      const lastAdmittedHit = await layer.pick({ device: fake.device, x: 400, y: 300, width: 800, height: 600, snapshot: snap });
      assert.equal(lastAdmittedHit?.expressId, 900_000, 'last admitted leaf (#131,072) must remain pickable');
      const overflowHit = await layer.pick({ device: fake.device, x: 620, y: 300, width: 800, height: 600, snapshot: snap });
      assert.equal(overflowHit, null, 'overflow leaves past MAX_HLOD_BOXES must be excluded consistently from color and pick');

      // 3. Sparse multi-kilometer distribution: 5 leaves in a 1 m cluster + 1 outlier 10 km away.
      //    Moving from 40 m to 2 m (38 m << 0.5% of 10 km = 50 m) must immediately subdivide the 1 m cluster instead of retaining an oversized collapsed proxy.
      layer.setHlodBoxes([
        { tileId: 1, min: [0.0, 0.0, 0.0], max: [0.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 701, modelIndex: 0 },
        { tileId: 2, min: [0.2, 0.0, 0.0], max: [0.4, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 702, modelIndex: 0 },
        { tileId: 3, min: [0.4, 0.0, 0.0], max: [0.6, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 703, modelIndex: 0 },
        { tileId: 4, min: [0.6, 0.0, 0.0], max: [0.8, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 704, modelIndex: 0 },
        { tileId: 5, min: [0.8, 0.0, 0.0], max: [1.0, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 705, modelIndex: 0 },
        { tileId: 6, min: [10_000, 0, 0], max: [10_001, 1, 1], rgba8: 0xff808080, sampleProductId: 706, modelIndex: 0 },
      ], [0, 0, 0]);
      const makePerspFrame = (
        eye: readonly [number, number, number],
        target: readonly [number, number, number],
        near = 0.1,
      ): RelativeToEyeFrame & RelativeToEyeSnapshot => {
        let fx = target[0] - eye[0], fy = target[1] - eye[1], fz = target[2] - eye[2];
        const fl = Math.hypot(fx, fy, fz) || 1;
        fx /= fl; fy /= fl; fz /= fl;
        const upX = 0, upY = Math.abs(fy) > 0.99 ? 0 : 1, upZ = Math.abs(fy) > 0.99 ? 1 : 0;
        let rx = fy * upZ - fz * upY, ry = fz * upX - fx * upZ, rz = fx * upY - fy * upX;
        const rl = Math.hypot(rx, ry, rz) || 1;
        rx /= rl; ry /= rl; rz /= rl;
        const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
        const f = 1 / Math.tan(Math.PI / 8);
        const aspect = 800 / 600;
        const vp = new Float32Array([
          (f / aspect) * rx, f * ux, 0, fx,
          (f / aspect) * ry, f * uy, 0, fy,
          (f / aspect) * rz, f * uz, 0, fz,
          0, 0, near, 0,
        ]);
        return {
          getCameraWorld: () => [eye[0], eye[1], eye[2]],
          getViewProjection: () => ({ m: vp }),
        } as unknown as RelativeToEyeFrame & RelativeToEyeSnapshot;
      };
      const encodePersp = (eye: readonly [number, number, number], target: readonly [number, number, number], near = 0.1) => layer.encode({
        device: fake.device,
        encoder: fake.device.createCommandEncoder(),
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth32float',
        sampleCount: 1,
        width: 800,
        height: 600,
        fovYRadians: Math.PI / 4,
        ortho: false,
        orthoHalfHeight: 1,
        selectedExpressId: null,
        frame: makePerspFrame(eye, target, near),
      });
      const encodeAt = (z: number) => encodePersp([0.5, 0.1, z], [0.5, 0.1, 0]);
      encodeAt(40);
      assert.equal(layer.getStats().hlodDrawnBoxes, 2, 'at 40 m, the 1 m cluster collapses to 1 box plus the 10 km outlier');
      const writesAt40 = fake.buffers.find((b) => b.label === 'unbounded-hlod-boxes')?.writes.length ?? 0;
      encodeAt(40.5);
      assert.equal(layer.getStats().hlodDrawnBoxes, 2, 'tiny move with unchanged cut keeps 2 boxes');
      assert.equal(
        fake.buffers.find((b) => b.label === 'unbounded-hlod-boxes')?.writes.length ?? 0,
        writesAt40,
        'unchanged octree cut after camera movement must not re-upload GPU buffer',
      );
      encodeAt(2);
      assert.equal(layer.getStats().hlodDrawnBoxes, 6, 'moving from 40 m to 2 m must immediately subdivide the 1 m cluster to all 5 leaves + outlier');

      // 4. Cross-subtree / gap overlap guard (PR #14039 review):
      layer.setHlodBoxes([
        { tileId: 11, min: [16.0, 0, 0], max: [16.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 801, modelIndex: 0 },
        { tileId: 12, min: [17.0, 0, 0], max: [17.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 802, modelIndex: 0 },
        { tileId: 13, min: [18.0, 0, 0], max: [18.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 803, modelIndex: 0 },
        { tileId: 14, min: [19.0, 0, 0], max: [19.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 804, modelIndex: 0 },
        { tileId: 15, min: [20.0, 0, 0], max: [20.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 805, modelIndex: 0 },
        { tileId: 21, min: [200.0, 0, 0], max: [200.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 811, modelIndex: 0 },
        { tileId: 22, min: [201.0, 0, 0], max: [201.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 812, modelIndex: 0 },
        { tileId: 23, min: [202.0, 0, 0], max: [202.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 813, modelIndex: 0 },
        { tileId: 24, min: [203.0, 0, 0], max: [203.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 814, modelIndex: 0 },
        { tileId: 25, min: [204.0, 0, 0], max: [204.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 815, modelIndex: 0 },
      ], [0, 0, 0]);
      const encodeGapOverview = () => encodePersp([100, 0, 1_500], [100, 0, 0]);
      encodeGapOverview();
      assert.equal(layer.getStats().hlodDrawnBoxes, 2, 'without resident geometry, both distant clusters collapse to 1 box each');

      // Upload a resident tile whose geometry sits in the gap at x=16.5 (bounds [16.4, 16.6]), not matching any HLOD tileId in [11..15].
      assert.equal(layer.uploadTile({
        ...makeTilePayload(99, { originYup: [16.5, 0.1, 0.1], productIds: [899] }),
        boundsMin: [16.4, 0, 0],
        boundsMax: [16.6, 0.2, 0.2],
      }), true);
      encodeGapOverview();
      assert.equal(
        layer.getStats().hlodDrawnBoxes,
        6,
        'resident geometry at x=16.5 must subdivide the [16..20] cluster into 5 leaves so no collapsed box overlaps its 3D AABB, while [200..204] stays collapsed',
      );

      // Also verify a resident HLOD leaf in a DIFFERENT octree subtree (centroid at x=-40, AABB reaching x=16.5) prevents [16..20] from collapsing.
      layer.evictTile(99);
      layer.setHlodBoxes([
        { tileId: 10, min: [-96.5, 0, 0], max: [16.5, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 800, modelIndex: 0 },
        { tileId: 11, min: [16.0, 0, 0], max: [16.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 801, modelIndex: 0 },
        { tileId: 12, min: [17.0, 0, 0], max: [17.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 802, modelIndex: 0 },
        { tileId: 13, min: [18.0, 0, 0], max: [18.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 803, modelIndex: 0 },
        { tileId: 14, min: [19.0, 0, 0], max: [19.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 804, modelIndex: 0 },
        { tileId: 15, min: [20.0, 0, 0], max: [20.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 805, modelIndex: 0 },
        { tileId: 21, min: [200.0, 0, 0], max: [200.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 811, modelIndex: 0 },
        { tileId: 22, min: [201.0, 0, 0], max: [201.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 812, modelIndex: 0 },
        { tileId: 23, min: [202.0, 0, 0], max: [202.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 813, modelIndex: 0 },
        { tileId: 24, min: [203.0, 0, 0], max: [203.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 814, modelIndex: 0 },
        { tileId: 25, min: [204.0, 0, 0], max: [204.2, 0.2, 0.2], rgba8: 0xff808080, sampleProductId: 815, modelIndex: 0 },
      ], [0, 0, 0]);
      assert.equal(layer.uploadTile({
        ...makeTilePayload(10, { originYup: [-40, 0.1, 0.1], productIds: [800] }),
        boundsMin: [-96.5, 0, 0],
        boundsMax: [16.5, 0.2, 0.2],
      }), true);
      encodeGapOverview();
      assert.equal(
        layer.getStats().hlodDrawnBoxes,
        6,
        'resident HLOD leaf #10 in another octree subtree reaching x=16.5 must subdivide [16..20] into 5 leaves while [200..204] stays collapsed',
      );

      // 5. Camera-ray projected-footprint + depth occlusion guard without 3D AABB intersection (PR #14039 CodeRabbit #1):
      //    Camera at z=1000 looking at origin; resident geometry at x=y=z=0;
      //    foreground cluster at z=10..11 spanning x/y=-1..1 with gap at x=y=0 (disjoint 3D AABB from resident);
      //    background cluster at z=-20..-19 (behind resident) and side cluster at x=200 (disjoint screen footprint).
      layer.evictTile(10);
      layer.setHlodBoxes([
        // Foreground cluster (z=10..11) in front of origin with a gap at (0,0)
        { tileId: 31, min: [-1.0, -1.0, 10], max: [-0.6, -0.6, 11], rgba8: 0xff808080, sampleProductId: 931, modelIndex: 0 },
        { tileId: 32, min: [0.6, -1.0, 10], max: [1.0, -0.6, 11], rgba8: 0xff808080, sampleProductId: 932, modelIndex: 0 },
        { tileId: 33, min: [-1.0, 0.6, 10], max: [-0.6, 1.0, 11], rgba8: 0xff808080, sampleProductId: 933, modelIndex: 0 },
        { tileId: 34, min: [0.6, 0.6, 10], max: [1.0, 1.0, 11], rgba8: 0xff808080, sampleProductId: 934, modelIndex: 0 },
        { tileId: 35, min: [0.7, 0.7, 10], max: [0.95, 0.95, 11], rgba8: 0xff808080, sampleProductId: 935, modelIndex: 0 },
        // Background cluster (z=-20..-19) behind origin
        { tileId: 41, min: [-1.0, -1.0, -20], max: [-0.6, -0.6, -19], rgba8: 0xff808080, sampleProductId: 941, modelIndex: 0 },
        { tileId: 42, min: [0.6, -1.0, -20], max: [1.0, -0.6, -19], rgba8: 0xff808080, sampleProductId: 942, modelIndex: 0 },
        { tileId: 43, min: [-1.0, 0.6, -20], max: [-0.6, 1.0, -19], rgba8: 0xff808080, sampleProductId: 943, modelIndex: 0 },
        { tileId: 44, min: [0.6, 0.6, -20], max: [1.0, 1.0, -19], rgba8: 0xff808080, sampleProductId: 944, modelIndex: 0 },
        { tileId: 45, min: [0.7, 0.7, -20], max: [0.95, 0.95, -19], rgba8: 0xff808080, sampleProductId: 945, modelIndex: 0 },
        // Side cluster (x=200..202, y=100..102) disjoint on screen & keeps midY=50 so foreground/background stay intact 5-leaf octants
        { tileId: 51, min: [200.0, 100.0, 10], max: [200.4, 100.4, 11], rgba8: 0xff808080, sampleProductId: 951, modelIndex: 0 },
        { tileId: 52, min: [201.6, 100.0, 10], max: [202.0, 100.4, 11], rgba8: 0xff808080, sampleProductId: 952, modelIndex: 0 },
        { tileId: 53, min: [200.0, 101.6, 10], max: [200.4, 102.0, 11], rgba8: 0xff808080, sampleProductId: 953, modelIndex: 0 },
        { tileId: 54, min: [201.6, 101.6, 10], max: [202.0, 102.0, 11], rgba8: 0xff808080, sampleProductId: 954, modelIndex: 0 },
        { tileId: 55, min: [201.7, 101.7, 10], max: [201.95, 101.95, 11], rgba8: 0xff808080, sampleProductId: 955, modelIndex: 0 },
      ], [0, 0, 0]);
      encodePersp([0, 0, 1_000], [0, 0, 0]);
      assert.ok((layer.getStats().hlodDrawnBoxes ?? 15) <= 3, 'without resident tile, all 3 distant clusters collapse');
      assert.equal(layer.uploadTile({
        ...makeTilePayload(98, { originYup: [0, 0, 0], productIds: [998] }),
        boundsMin: [-0.2, -0.2, -0.2],
        boundsMax: [0.2, 0.2, 0.2],
      }), true);
      encodePersp([0, 0, 1_000], [0, 0, 0]);
      assert.equal(
        layer.getStats().hlodDrawnBoxes,
        7,
        'foreground z=10..11 cluster must descend to 5 leaves to avoid hiding resident origin through gap, while behind & side clusters stay collapsed (5+1+1=7)',
      );

      // 6. Near-plane crossing & in-place camera rotation invalidation (PR #14039 CodeRabbit #2):
      layer.evictTile(98);
      layer.setHlodBoxes([
        { tileId: 61, min: [-2, -2, -20], max: [-1, -1, -18], rgba8: 0xff808080, sampleProductId: 961, modelIndex: 0 },
        { tileId: 62, min: [1, -2, -20], max: [2, -1, -18], rgba8: 0xff808080, sampleProductId: 962, modelIndex: 0 },
        { tileId: 63, min: [-2, 1, -20], max: [-1, 2, -18], rgba8: 0xff808080, sampleProductId: 963, modelIndex: 0 },
        { tileId: 64, min: [1, 1, -20], max: [2, 2, -18], rgba8: 0xff808080, sampleProductId: 964, modelIndex: 0 },
        { tileId: 65, min: [-0.2, -0.2, -0.05], max: [0.2, 0.2, 0.05], rgba8: 0xff808080, sampleProductId: 965, modelIndex: 0 },
      ], [0, 0, -10]);
      // Cluster spans z=-20..+0.05 across near plane z=-0.1 from eye=(0,0,0) looking down -Z -> MUST descend to all 5 leaves!
      encodePersp([0, 0, 0], [0, 0, -10], 0.1);
      assert.equal(layer.getStats().hlodDrawnBoxes, 5, 'cluster crossing the near plane must descend to leaves');

      // In-place rotation at fixed eye=(0,0,60): looking away (+Z) collapses off-screen cluster to 1 box;
      // rotating in place to look at the cluster (-Z) without moving eye must invalidate cache and subdivide to 5 leaves.
      encodePersp([0, 0, 60], [0, 0, 120]);
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, 'off-screen cluster behind rotated camera collapses to 1 box');
      encodePersp([0, 0, 60], [0, 0, -10]);
      assert.equal(layer.getStats().hlodDrawnBoxes, 5, 'in-place camera rotation toward cluster must invalidate cached cut and subdivide to 5 leaves');

      // 7. Reverse-Z depth32float tie under orthographic near/far -8192/+8192:
      //    resident surface at z=-128 vs proxy front at z=-128.0001220703125 round to the same f32 GPU depth,
      //    so the collapsed proxy must descend instead of winning the strict `greater` depth test.
      layer.setHlodBoxes([
        { tileId: 71, min: [-1.0, -1.0, -129], max: [-0.6, -0.6, -128.0001220703125], rgba8: 0xff808080, sampleProductId: 971, modelIndex: 0 },
        { tileId: 72, min: [0.6, -1.0, -129], max: [1.0, -0.6, -128.0001220703125], rgba8: 0xff808080, sampleProductId: 972, modelIndex: 0 },
        { tileId: 73, min: [-1.0, 0.6, -129], max: [-0.6, 1.0, -128.0001220703125], rgba8: 0xff808080, sampleProductId: 973, modelIndex: 0 },
        { tileId: 74, min: [0.6, 0.6, -129], max: [1.0, 1.0, -128.0001220703125], rgba8: 0xff808080, sampleProductId: 974, modelIndex: 0 },
        { tileId: 75, min: [0.7, 0.7, -129], max: [0.95, 0.95, -128.0001220703125], rgba8: 0xff808080, sampleProductId: 975, modelIndex: 0 },
      ], [0, 0, -128]);
      assert.equal(layer.uploadTile({
        ...makeTilePayload(97, { originYup: [0, 0, -128], productIds: [997] }),
        boundsMin: [-0.2, -0.2, -128],
        boundsMax: [0.2, 0.2, -128],
      }), true);
      const orthoTieHalf = 200;
      const orthoTieSpan = 16_384; // near=-8192, far=+8192 -> reverse-Z ndcZ = (8192 + eyeZ) / 16384
      const orthoTieFrame = {
        getCameraWorld: () => [0, 0, 0] as [number, number, number],
        getViewProjection: () => ({
          m: new Float32Array([
            1 / (orthoTieHalf * (800 / 600)), 0, 0, 0,
            0, 1 / orthoTieHalf, 0, 0,
            0, 0, 1 / orthoTieSpan, 0,
            0, 0, 8192 / orthoTieSpan, 1,
          ]),
        }),
      } as unknown as RelativeToEyeFrame & RelativeToEyeSnapshot;
      layer.encode({
        device: fake.device,
        encoder: fake.device.createCommandEncoder(),
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth32float',
        sampleCount: 1,
        width: 800,
        height: 600,
        fovYRadians: Math.PI / 4,
        ortho: true,
        orthoHalfHeight: orthoTieHalf,
        selectedExpressId: null,
        frame: orthoTieFrame,
      });
      assert.equal(
        layer.getStats().hlodDrawnBoxes,
        5,
        'collapsed proxy tying resident surface in depth32float must descend to 5 leaves',
      );

      // 8. Origin-relative f32 vertex packing tie (proxy side) with STRICTLY DISJOINT packed 3D AABBs (overlaps3D === false):
      //    Sheared ortho `clipX = x - (z + 1)`, `clipY = y`, `clipZ = 0.5 + 0.05 * z` (near=+10, far=-10).
      //    Proxy X in [-0.005, +0.005] and resident X in [+0.006, +0.008] never touch in 3D, while overlapping in clipX ([-0.005, +0.015] vs +0.006).
      //    Unpacked Δz = 0.0001220703125 -> ΔclipZ = 6.1e-6 (>> 24-bit depth pad), while HLOD origin Z=4096 packs proxy front to Z=-1, tying resident depth.
      layer.evictTile(97);
      const shearedOrthoFrame = {
        getCameraWorld: () => [0, 0, 0] as [number, number, number],
        getViewProjection: () => ({
          m: new Float32Array([
            1, 0, 0, 0,
            0, 1, 0, 0,
            -1, 0, 0.05, 0,
            -1, 0, 0.5, 1,
          ]),
        }),
      } as unknown as RelativeToEyeFrame & RelativeToEyeSnapshot;
      const encodeShearedOrtho = () => layer.encode({
        device: fake.device,
        encoder: fake.device.createCommandEncoder(),
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth32float',
        sampleCount: 1,
        width: 800,
        height: 600,
        fovYRadians: Math.PI / 4,
        ortho: true,
        orthoHalfHeight: 1,
        selectedExpressId: null,
        frame: shearedOrthoFrame,
      });
      layer.setHlodBoxes([
        { tileId: 81, min: [-0.005, -0.005, -1.01], max: [-0.003, -0.003, -1.0001220703125], rgba8: 0xff808080, sampleProductId: 981, modelIndex: 0 },
        { tileId: 82, min: [0.003, -0.005, -1.01], max: [0.005, -0.003, -1.0001220703125], rgba8: 0xff808080, sampleProductId: 982, modelIndex: 0 },
        { tileId: 83, min: [-0.005, 0.003, -1.01], max: [-0.003, 0.005, -1.0001220703125], rgba8: 0xff808080, sampleProductId: 983, modelIndex: 0 },
        { tileId: 84, min: [0.003, 0.003, -1.01], max: [0.005, 0.005, -1.0001220703125], rgba8: 0xff808080, sampleProductId: 984, modelIndex: 0 },
        { tileId: 85, min: [0.0035, 0.0035, -1.01], max: [0.0045, 0.0045, -1.0001220703125], rgba8: 0xff808080, sampleProductId: 985, modelIndex: 0 },
      ], [0, 0, 4096]);
      encodeShearedOrtho();
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, '0.01 m cluster (~8.5 px diagonal) must collapse to 1 box before uploading resident tile');
      assert.equal(layer.uploadTile({
        ...makeTilePayload(96, { originYup: [0, 0, -1], productIds: [996] }),
        boundsMin: [0.006, -0.002, -1],
        boundsMax: [0.008, 0.002, -1],
      }), true);
      encodeShearedOrtho();
      assert.equal(
        layer.getStats().hlodDrawnBoxes,
        5,
        'origin-relative f32 vertex quantization rounding proxy front onto resident Z=-1 (with disjoint 3D X) must descend to 5 leaves',
      );

      // 9. Origin-relative RTE projection tie (resident side) with STRICTLY DISJOINT packed 3D AABBs (overlaps3D === false):
      //    HLOD origin Z=0, proxy front Z=-1, resident X in [+0.006, +0.008], Z=-0.9998779296875 with resident tile origin Z=4096+2^-13:
      //    local v = -4097 exact (so addWorldBox keeps qMinZ = -0.9998779296875, ΔclipZ = 6.1e-6), while projectRteAabb reassociation maps it to -1.0, tying proxy front.
      layer.evictTile(96);
      layer.setHlodBoxes([
        { tileId: 86, min: [-0.005, -0.005, -1.01], max: [-0.003, -0.003, -1], rgba8: 0xff808080, sampleProductId: 986, modelIndex: 0 },
        { tileId: 87, min: [0.003, -0.005, -1.01], max: [0.005, -0.003, -1], rgba8: 0xff808080, sampleProductId: 987, modelIndex: 0 },
        { tileId: 88, min: [-0.005, 0.003, -1.01], max: [-0.003, 0.005, -1], rgba8: 0xff808080, sampleProductId: 988, modelIndex: 0 },
        { tileId: 89, min: [0.003, 0.003, -1.01], max: [0.005, 0.005, -1], rgba8: 0xff808080, sampleProductId: 989, modelIndex: 0 },
        { tileId: 90, min: [0.0035, 0.0035, -1.01], max: [0.0045, 0.0045, -1], rgba8: 0xff808080, sampleProductId: 990, modelIndex: 0 },
      ], [0, 0, 0]);
      encodeShearedOrtho();
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, '0.01 m cluster must collapse to 1 box before uploading resident tile');
      assert.equal(layer.uploadTile({
        ...makeTilePayload(95, { originYup: [0, 0, 4096.0001220703125], productIds: [995] }),
        boundsMin: [0.006, -0.002, -0.9998779296875],
        boundsMax: [0.008, 0.002, -0.9998779296875],
      }), true);
      encodeShearedOrtho();
      assert.equal(
        layer.getStats().hlodDrawnBoxes,
        5,
        'resident origin-aware projectRteAabb rounding resident Z onto proxy front Z=-1 (with disjoint 3D X) must descend to 5 leaves',
      );

      // 10. Uncertain near-plane boundary under orthographic near/far -500/+500:
      //     box spanning eye-space Z [500, 501] has min CPU clip Z ~ 1.00000002375 which rounds to 1.0 on GPU;
      //     conservative near-plane tolerance must treat it as straddling and descend to 5 leaves instead of collapsing as clipped.
      layer.evictTile(95);
      layer.setHlodBoxes([
        { tileId: 91, min: [-1.0, -1.0, 500], max: [-0.6, -0.6, 501], rgba8: 0xff808080, sampleProductId: 991, modelIndex: 0 },
        { tileId: 92, min: [0.6, -1.0, 500], max: [1.0, -0.6, 501], rgba8: 0xff808080, sampleProductId: 992, modelIndex: 0 },
        { tileId: 93, min: [-1.0, 0.6, 500], max: [-0.6, 1.0, 501], rgba8: 0xff808080, sampleProductId: 993, modelIndex: 0 },
        { tileId: 94, min: [0.6, 0.6, 500], max: [1.0, 1.0, 501], rgba8: 0xff808080, sampleProductId: 994, modelIndex: 0 },
        { tileId: 95, min: [0.7, 0.7, 500], max: [0.95, 0.95, 501], rgba8: 0xff808080, sampleProductId: 995, modelIndex: 0 },
      ], [0, 0, 0]);
      const orthoNearFrame = {
        getCameraWorld: () => [0, 0, 0] as [number, number, number],
        getViewProjection: () => ({
          m: new Float32Array([
            1 / (200 * (800 / 600)), 0, 0, 0,
            0, 1 / 200, 0, 0,
            0, 0, 1 / 1000, 0,
            0, 0, 0.5, 1,
          ]),
        }),
      } as unknown as RelativeToEyeFrame & RelativeToEyeSnapshot;
      layer.encode({
        device: fake.device,
        encoder: fake.device.createCommandEncoder(),
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth32float',
        sampleCount: 1,
        width: 800,
        height: 600,
        fovYRadians: Math.PI / 4,
        ortho: true,
        orthoHalfHeight: 200,
        selectedExpressId: null,
        frame: orthoNearFrame,
      });
      assert.equal(
        layer.getStats().hlodDrawnBoxes,
        5,
        'box within f32 rounding tolerance of near plane (clip Z ~ 1.00000002375) must descend to 5 leaves instead of collapsing as clipped',
      );

      // 11. GPU f32 matrix-multiply cancellation in projected XY bounds (rotated orthographic clipX = 2.5x - 2.5z):
      //     resident at (-7000.00244140625, 0, -7000.0029296875) has CPU f64 clipX = 0.001220703125 but GPU f32 clipX = 0.001953125;
      //     foreground cluster starting at clipX = 0.00128 (~4.8 px diagonal at width 2240) must collapse before resident upload and descend to 5 leaves after.
      layer.setHlodBoxes([
        { tileId: 101, min: [-99.999488, -0.002, -100.0001], max: [-99.9991, -0.001, -100], rgba8: 0xff808080, sampleProductId: 1001, modelIndex: 0 },
        { tileId: 102, min: [-99.9989, -0.002, -100.0001], max: [-99.9985, -0.001, -100], rgba8: 0xff808080, sampleProductId: 1002, modelIndex: 0 },
        { tileId: 103, min: [-99.999488, 0.001, -100.0001], max: [-99.9991, 0.002, -100], rgba8: 0xff808080, sampleProductId: 1003, modelIndex: 0 },
        { tileId: 104, min: [-99.9989, 0.001, -100.0001], max: [-99.9985, 0.002, -100], rgba8: 0xff808080, sampleProductId: 1004, modelIndex: 0 },
        { tileId: 105, min: [-99.9988, 0.0012, -100.0001], max: [-99.9986, 0.0018, -100], rgba8: 0xff808080, sampleProductId: 1005, modelIndex: 0 },
      ], [-100, 0, -100]);
      const rotOrthoFrame = {
        getCameraWorld: () => [0, 0, 0] as [number, number, number],
        getViewProjection: () => ({
          m: new Float32Array([
            2.5, 0, 0.00005, 0,
            0, 2.5, 0, 0,
            -2.5, 0, 0.00005, 0,
            0, 0, 1, 1,
          ]),
        }),
      } as unknown as RelativeToEyeFrame & RelativeToEyeSnapshot;
      const encodeRotOrtho = () => layer.encode({
        device: fake.device,
        encoder: fake.device.createCommandEncoder(),
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth32float',
        sampleCount: 1,
        width: 2240,
        height: 600,
        fovYRadians: Math.PI / 4,
        ortho: true,
        orthoHalfHeight: 0.4,
        selectedExpressId: null,
        frame: rotOrthoFrame,
      });
      encodeRotOrtho();
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, 'rotated-ortho foreground cluster must collapse to 1 box before uploading resident tile');
      assert.equal(layer.uploadTile({
        ...makeTilePayload(94, { originYup: [-7000.00244140625, 0, -7000.0029296875], productIds: [994] }),
        boundsMin: [-7000.00244140625, 0, -7000.0029296875],
        boundsMax: [-7000.00244140625, 0, -7000.0029296875],
      }), true);
      encodeRotOrtho();
      assert.equal(
        layer.getStats().hlodDrawnBoxes,
        5,
        'magnitude-aware f32 matrix-multiply rounding allowance must catch resident GPU clipX=0.001953125 overlapping foreground proxy at clipX>=0.00128',
      );

      // 12. Instanced resident FMA vs separate f32 transform rounding (PR #14039 review):
      //     a = f32(sqrt(0.5)), depth row [a, 0, a, -0.02], prototype vertex [4096, 0, -4096.00048828125].
      //     Separate f32 rounding gives z ≈ -0.02024414 (in front of proxy front -0.02030 from eye +Z),
      //     while GPU FMA can give z ≈ -0.02034527 (behind proxy front -0.02030). Conservative instanced bounds must catch it.
      layer.evictTile(94);
      layer.setHlodBoxes([
        { tileId: 111, min: [-0.05, -0.05, -0.021], max: [-0.03, -0.03, -0.0203], rgba8: 0xff808080, sampleProductId: 1011, modelIndex: 0 },
        { tileId: 112, min: [0.03, -0.05, -0.021], max: [0.05, -0.03, -0.0203], rgba8: 0xff808080, sampleProductId: 1012, modelIndex: 0 },
        { tileId: 113, min: [-0.05, 0.03, -0.021], max: [-0.03, 0.05, -0.0203], rgba8: 0xff808080, sampleProductId: 1013, modelIndex: 0 },
        { tileId: 114, min: [0.03, 0.03, -0.021], max: [0.05, 0.05, -0.0203], rgba8: 0xff808080, sampleProductId: 1014, modelIndex: 0 },
        { tileId: 115, min: [0.035, 0.035, -0.021], max: [0.045, 0.045, -0.0203], rgba8: 0xff808080, sampleProductId: 1015, modelIndex: 0 },
      ], [0, 0, 0]);
      encodePersp([0, 0, 5], [0, 0, 0], 1);
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, '0.1 m cluster at 5 m (~14 px) must collapse to 1 box before uploading instanced resident tile');
      const fmaA = Math.fround(Math.SQRT1_2);
      const sepZ = Math.fround(Math.fround(Math.fround(fmaA * 4096) + Math.fround(fmaA * -4096.00048828125)) + Math.fround(-0.02));
      const protoVerts = new Uint8Array(16 * 3);
      const pv = new DataView(protoVerts.buffer);
      for (let v = 0; v < 3; v++) {
        pv.setFloat32(v * 16, 4096, true);
        pv.setFloat32(v * 16 + 4, 0, true);
        pv.setFloat32(v * 16 + 8, -4096.00048828125, true);
        pv.setUint32(v * 16 + 12, 0, true);
      }
      const instBytes = new Uint8Array(56);
      const iv = new DataView(instBytes.buffer);
      // row0 = [0,0,0,0], row1 = [0,0,0,0], row2 = [fmaA, 0, fmaA, -0.02], rgba8 = opaque white, expressId = 993
      iv.setFloat32(32, fmaA, true);
      iv.setFloat32(40, fmaA, true);
      iv.setFloat32(44, -0.02, true);
      iv.setUint32(48, 0xffffffff, true);
      iv.setUint32(52, 993, true);
      assert.equal(layer.uploadTile({
        tileId: 93,
        originYup: [0, 0, 0],
        boundsMin: [0, 0, sepZ],
        boundsMax: [0, 0, sepZ],
        opaquePages: [],
        transparentPages: [],
        productIds: new Uint32Array(0),
        productColors: new Uint32Array(0),
        prototypes: [{
          repMapId: 777,
          hashLo: 0x77770001,
          hashHi: 0x77770002,
          vertices: protoVerts,
          indices: new Uint32Array([0, 1, 2]),
          localBounds: new Float32Array([4096, 0, -4096.00048828125, 4096, 0, -4096.00048828125]),
        }],
        instancedGroups: [{
          repMapId: 777,
          protoKey: 0,
          hashLo: 0x77770001,
          hashHi: 0x77770002,
          instances: instBytes,
        }],
        flatTriangles: 0,
        instanceCount: 1,
      }), true);
      encodePersp([0, 0, 5], [0, 0, 0], 1);
      assert.equal(
        layer.getStats().hlodDrawnBoxes,
        5,
        'conservative instanced bounds must catch GPU FMA z ≈ -0.02034527 behind proxy front -0.02030 despite separate f32 bounds z ≈ -0.02024414',
      );

      // 13. 24-bit UNORM depth quantization (depth24plus-stencil8, step ~5.96e-8 NDC):
      //     eye Z=100, near=0.1 -> resident at Z=0 has ndcZ=0.00100000, proxy front at Z=-0.004 has ndcZ=0.00099996 (Δ=4.0e-8 < 1 LSB of 24-bit UNORM).
      layer.evictTile(93);
      layer.setHlodBoxes([
        { tileId: 121, min: [-0.5, -0.5, -0.5], max: [-0.3, -0.3, -0.004], rgba8: 0xff808080, sampleProductId: 1021, modelIndex: 0 },
        { tileId: 122, min: [0.3, -0.5, -0.5], max: [0.5, -0.3, -0.004], rgba8: 0xff808080, sampleProductId: 1022, modelIndex: 0 },
        { tileId: 123, min: [-0.5, 0.3, -0.5], max: [-0.3, 0.5, -0.004], rgba8: 0xff808080, sampleProductId: 1023, modelIndex: 0 },
        { tileId: 124, min: [0.3, 0.3, -0.5], max: [0.5, 0.5, -0.004], rgba8: 0xff808080, sampleProductId: 1024, modelIndex: 0 },
        { tileId: 125, min: [0.35, 0.35, -0.5], max: [0.45, 0.45, -0.004], rgba8: 0xff808080, sampleProductId: 1025, modelIndex: 0 },
      ], [0, 0, 0]);
      encodePersp([0, 0, 100], [0, 0, 0], 0.1);
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, '1 m cluster at 100 m must collapse to 1 box before resident upload');
      assert.equal(layer.uploadTile({
        ...makeTilePayload(92, { originYup: [0, 0, 0], productIds: [992] }),
        boundsMin: [-0.2, -0.2, 0],
        boundsMax: [0.2, 0.2, 0],
      }), true);
      encodePersp([0, 0, 100], [0, 0, 0], 0.1);
      assert.equal(
        layer.getStats().hlodDrawnBoxes,
        5,
        '24-bit UNORM depth quantization tie (ΔndcZ = 4.0e-8 < 5.96e-8) must descend to 5 leaves',
      );

      // 14. WGSL RTE floating-point reassociation: `(v.pos + dHi) + dLo` vs `v.pos + (dHi + dLo)`:
      //     origin Z = 4095.9998779296875 -> dHi = 4096, dLo = -2^-13; proxy maxZ = -1.0001220703125 -> v = -4097 exact.
      //     Sequential eyeZ = -1.0001220703125 (ΔclipZ = 6.1e-6 behind resident), while reassociated v + (dHi + dLo) = -1.0 ties resident at Z=-1.
      layer.evictTile(92);
      layer.setHlodBoxes([
        { tileId: 131, min: [-0.005, -0.005, -1.01], max: [-0.003, -0.003, -1.0001220703125], rgba8: 0xff808080, sampleProductId: 1031, modelIndex: 0 },
        { tileId: 132, min: [0.003, -0.005, -1.01], max: [0.005, -0.003, -1.0001220703125], rgba8: 0xff808080, sampleProductId: 1032, modelIndex: 0 },
        { tileId: 133, min: [-0.005, 0.003, -1.01], max: [-0.003, 0.005, -1.0001220703125], rgba8: 0xff808080, sampleProductId: 1033, modelIndex: 0 },
        { tileId: 134, min: [0.003, 0.003, -1.01], max: [0.005, 0.005, -1.0001220703125], rgba8: 0xff808080, sampleProductId: 1034, modelIndex: 0 },
        { tileId: 135, min: [0.0035, 0.0035, -1.01], max: [0.0045, 0.0045, -1.0001220703125], rgba8: 0xff808080, sampleProductId: 1035, modelIndex: 0 },
      ], [0, 0, 4095.9998779296875]);
      encodeShearedOrtho();
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, 'reassociation fixture must collapse to 1 box before resident upload');
      assert.equal(layer.uploadTile({
        ...makeTilePayload(91, { originYup: [0, 0, -1], productIds: [991] }),
        boundsMin: [0.006, -0.002, -1],
        boundsMax: [0.008, 0.002, -1],
      }), true);
      encodeShearedOrtho();
      assert.equal(
        layer.getStats().hlodDrawnBoxes,
        5,
        'WGSL reassociation of `(v + dHi) + dLo` into `v + (dHi + dLo)` must be enclosed so proxy descends to 5 leaves',
      );

      // 15. Active clip box disables coarse color collapse and invalidates cached color cut when toggled:
      //     A clip box [0..1]^3 inside a [-10..10]^3 cluster would clip all 6 faces of a collapsed box while keeping an interior leaf visible.
      layer.evictTile(91);
      layer.setHlodBoxes([
        { tileId: 141, min: [0.2, 0.2, 0.2], max: [0.8, 0.8, 0.8], rgba8: 0xff808080, sampleProductId: 1041, modelIndex: 0 },
        { tileId: 142, min: [-10, -10, -10], max: [-9, -9, -9], rgba8: 0xff808080, sampleProductId: 1042, modelIndex: 0 },
        { tileId: 143, min: [9, -10, -10], max: [10, -9, -9], rgba8: 0xff808080, sampleProductId: 1043, modelIndex: 0 },
        { tileId: 144, min: [-10, 9, 9], max: [-9, 10, 10], rgba8: 0xff808080, sampleProductId: 1044, modelIndex: 0 },
        { tileId: 145, min: [9, 9, 9], max: [10, 10, 10], rgba8: 0xff808080, sampleProductId: 1045, modelIndex: 0 },
      ], [0, 0, 0]);
      const encodeClipBox = (clipBox?: { enabled: boolean; min: [number, number, number]; max: [number, number, number] }) => layer.encode({
        device: fake.device,
        encoder: fake.device.createCommandEncoder(),
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        colorFormat: 'bgra8unorm',
        depthFormat: 'depth24plus-stencil8',
        sampleCount: 1,
        width: 800,
        height: 600,
        fovYRadians: Math.PI / 4,
        ortho: false,
        orthoHalfHeight: 1,
        selectedExpressId: null,
        clip: clipBox ? { sectionPlane: null, extraPlanes: [], clipBox } : undefined,
        frame: makePerspFrame([0, 0, 2_000], [0, 0, 0]),
      });
      encodeClipBox(undefined);
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, 'distant [-10..10] cluster collapses to 1 box when clip box is inactive');
      encodeClipBox({ enabled: true, min: [0, 0, 0], max: [1, 1, 1] });
      assert.equal(layer.getStats().hlodDrawnBoxes, 5, 'enabling clip box at fixed camera must invalidate cache and descend to 5 leaves');
      encodeClipBox({ enabled: false, min: [0, 0, 0], max: [1, 1, 1] });
      assert.equal(layer.getStats().hlodDrawnBoxes, 1, 'disabling clip box at fixed camera must invalidate cache and re-collapse to 1 box');
    } finally {
      layer.destroy();
    }
  });

  it('invokes onTilesChanged on async verification/drain, guards callback throws, and suppresses after destroy', async () => {
    const fake = createFakeGpuDevice();
    const scopeResolvers: Array<(err: GPUError | null) => void> = [];
    const devWithScope = Object.assign(Object.create(fake.device), {
      pushErrorScope: () => {},
      popErrorScope: () => new Promise<GPUError | null>((resolve) => { scopeResolvers.push(resolve); }),
    }) as GPUDevice;
    let notifications = 0;
    let shouldThrow = false;
    const errors: unknown[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => { errors.push(args); };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    const layer = new UnboundedTileLayer(devWithScope, {
      onTilesChanged: () => {
        notifications++;
        if (shouldThrow) throw new Error('host redraw failed');
      },
    });
    try {
      // 1. Positive verification notifies once resolved.
      assert.equal(layer.uploadTile(makeTilePayload(42, { originYup: [0, 0, 0], productIds: [1001] })), true);
      assert.equal(notifications, 0, 'not notified before async popErrorScope resolves');
      assert.ok(scopeResolvers.length >= 1, 'uploadTile must register at least one async error scope');
      for (const resolve of scopeResolvers.splice(0)) resolve(null);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(notifications >= 1, `onTilesChanged must fire once async verification finishes (got ${notifications})`);

      // 2. Throwing host callback must be caught and never create an unhandledRejection.
      shouldThrow = true;
      const beforeThrow = notifications;
      assert.equal(layer.uploadTile(makeTilePayload(43, { originYup: [0, 0, 0], productIds: [1002] })), true);
      for (const resolve of scopeResolvers.splice(0)) resolve(null);
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(notifications > beforeThrow);
      assert.equal(unhandled.length, 0, 'throwing onTilesChanged must not trigger unhandledRejection');
      assert.ok(errors.length >= 1, 'callback failure should be logged');
      shouldThrow = false;

      // 3. Failed verification evicts the live tile and notifies host to redraw.
      const beforeFail = notifications;
      assert.equal(layer.uploadTile(makeTilePayload(44, { originYup: [0, 0, 0], productIds: [1003] })), true);
      assert.equal(layer.hasTile(44), true);
      for (const resolve of scopeResolvers.splice(0)) resolve({ message: 'oom' } as GPUError);
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(layer.hasTile(44), false, 'failed verification must evict tile');
      assert.ok(notifications > beforeFail, 'live eviction on failed verification must notify host');

      // 4. Destroyed layer suppresses late async verification callbacks.
      assert.equal(layer.uploadTile(makeTilePayload(45, { originYup: [0, 0, 0], productIds: [1004] })), true);
      const pendingAfterDestroy = scopeResolvers.splice(0);
      const beforeDestroy = notifications;
      layer.destroy();
      for (const resolve of pendingAfterDestroy) resolve(null);
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(notifications, beforeDestroy, 'destroyed layer must never invoke onTilesChanged');
    } finally {
      layer.destroy();
      console.error = origError;
      process.off('unhandledRejection', onUnhandled);
    }

    // 5. Queued multi-chunk drain notifies host when large tile finishes draining via onSubmittedWorkDone.
    const drainFake = createFakeGpuDevice();
    let drainResolve!: () => void;
    const origQueue = drainFake.device.queue;
    const gatedQueue = Object.assign(Object.create(origQueue), {
      onSubmittedWorkDone: () => new Promise<void>((r) => { drainResolve = r; }),
    });
    const drainDev = Object.assign(Object.create(drainFake.device), { queue: gatedQueue }) as GPUDevice;
    let drainNotifies = 0;
    const drainLayer = new UnboundedTileLayer(drainDev, {
      tilePoolBytes: 64 * 1024 * 1024,
      onTilesChanged: () => { drainNotifies++; },
    });
    try {
      // >32 MiB vertex payload forces multi-chunk queued upload that drains via onSubmittedWorkDone.
      const bigVerts = new Uint8Array(36 * 1024 * 1024);
      const bigIdx = new Uint16Array([0, 1, 2]);
      assert.equal(drainLayer.uploadTile({
        tileId: 99, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1],
        opaquePages: [{ vertices: bigVerts, indices: bigIdx, vertexCount: 3 }],
        transparentPages: [], productIds: Uint32Array.of(9001), productColors: Uint32Array.of(0xffffffff),
        prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
      }), true);
      assert.equal(drainNotifies, 0, 'queued drain must not notify before onSubmittedWorkDone');
      drainResolve();
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(drainNotifies >= 1, `queued drain must invoke onTilesChanged (got ${drainNotifies})`);
    } finally {
      drainLayer.destroy();
    }
  });
});
