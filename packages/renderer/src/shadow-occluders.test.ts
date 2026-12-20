/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';

// WebGPU global enums exist in the browser, not in Node — polyfill the bits
// ShadowPass reads at construction (mirrors the other renderer tests).
(globalThis as Record<string, unknown>).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
(globalThis as Record<string, unknown>).GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };
(globalThis as Record<string, unknown>).GPUTextureUsage = { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4 };

import {
  collectShadowOccluders,
  originModelMatrix,
  type ShadowOccluderSources,
} from './shadow-occluders.js';
import { ShadowPass } from './shadow-pass.js';
import { INSTANCED_VERTEX_BUFFERS } from './instanced-vertex-layout.js';
import { INSTANCE_FLAGS_OFFSET } from './instanced-render.js';
import type { BatchedMesh, Mesh } from './types.js';
import type { InstancedTemplateGPU } from './scene.js';

/** A distinct buffer stand-in per call so occluders can be told apart. */
function buf(tag: string): GPUBuffer {
  return {
    __brand: 'GPUBuffer', label: tag, size: 0, usage: 0, mapState: 'unmapped',
    mapAsync() { throw new Error('Unexpected shadow buffer mapping'); },
    getMappedRange() { throw new Error('Unexpected shadow buffer readback'); },
    unmap() { throw new Error('Unexpected shadow buffer unmap'); },
    destroy() { return undefined; },
  };
}

function flatBatch(id: number): BatchedMesh {
  return {
    id,
    colorKey: `c${id}`,
    vertexBuffer: buf(`flat-v${id}`),
    indexBuffer: buf(`flat-i${id}`),
    indexCount: 36,
    color: [1, 1, 1, 1],
    expressIds: [100 + id],
    origin: [1, 2, 3],
  };
}

function quantBatch(id: number): BatchedMesh {
  return {
    ...flatBatch(id),
    vertexBuffer: buf(`quant-v${id}`),
    quantized: { min: [-1, -2, -3], step: 0.001 },
  };
}

function instancedTemplate(): InstancedTemplateGPU {
  return {
    modelIndex: 0,
    vertexBuffer: buf('inst-v'),
    indexBuffer: buf('inst-i'),
    indexCount: 24,
    instanceBuffer: buf('inst-inst'),
    instanceCount: 5,
    canonicalAnchors: new Float64Array(15),
    rteDeltas: { buffer: buf('inst-rte'), scratch: new Float32Array(40), camera: null, runs: [] },
    bounds: null,
    maxOccRadius: 1,
    selectedCount: 0,
  };
}

function texturedMesh(): ShadowOccluderSources['textured'][number] {
  const device = mockShadowDevice();
  return {
    expressId: 900,
    vertexBuffer: buf('tex-v'),
    indexBuffer: buf('tex-i'),
    indexCount: 12,
    uniformBuffer: buf('tex-u'),
    texture: device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING }),
    sampler: device.createSampler(),
    bindGroup: device.createBindGroup({ layout: device.createBindGroupLayout({ entries: [] }), entries: [] }),
    color: [1, 1, 1, 1],
    origin: [4, 5, 6],
  };
}

function allFourPaths(): ShadowOccluderSources {
  return {
    batches: [flatBatch(1), quantBatch(2)],
    instanced: [instancedTemplate()],
    textured: [texturedMesh()],
  };
}

describe('collectShadowOccluders', () => {
  it('emits one occluder per geometry path (the #2670 acceptance criterion)', () => {
    const draws = collectShadowOccluders(allFourPaths());
    const kinds = draws.map((d) => d.kind).sort();
    assert.deepEqual(kinds, ['flat', 'instanced', 'quantized', 'textured']);
  });

  it('carries dequant params only for the quantized path', () => {
    const draws = collectShadowOccluders(allFourPaths());
    const quant = draws.find((d) => d.kind === 'quantized');
    const flat = draws.find((d) => d.kind === 'flat');
    assert.deepEqual(quant?.quantParams, [-1, -2, -3, 0.001]);
    assert.equal(flat?.quantParams, undefined);
  });

  it('passes the instance buffer + count through for the instanced path', () => {
    const draws = collectShadowOccluders(allFourPaths());
    const inst = draws.find((d) => d.kind === 'instanced');
    assert.ok(inst?.instanceBuffer, 'instance buffer missing');
    assert.equal(inst?.instanceCount, 5);
    assert.equal(inst?.rteDeltas?.buffer.label, 'inst-rte', 'the template\'s own delta stream (#6393)');
  });

  it('skips an instanced occluder with no delta stream instead of drawing stale deltas (#6393)', () => {
    const rec = emptyRecord();
    const pass = new ShadowPass(mockShadowDevice(), 1024);
    const draws = collectShadowOccluders({ batches: [], instanced: [instancedTemplate()], textured: [] });
    delete draws[0]!.rteDeltas;
    pass.render(mockEncoder(rec), { m: new Float32Array(16) }, draws);
    assert.deepEqual(rec.drawPipelines, []);
  });

  it('skips an evicted (non-resident) batch', () => {
    const evicted: BatchedMesh = { ...flatBatch(1), gpuResident: false };
    const draws = collectShadowOccluders({ batches: [evicted], instanced: [], textured: [] });
    assert.equal(draws.length, 0);
  });

  it('skips a batch with no visible element under hide/isolate', () => {
    const draws = collectShadowOccluders(allFourPaths(), { hiddenIds: new Set([101, 102, 900]) });
    // flat id 101 and quant id 102 hidden, textured 900 hidden; instanced always casts.
    const kinds = draws.map((d) => d.kind).sort();
    assert.deepEqual(kinds, ['instanced']);
  });

  // Three-state check on `isolatedIds`, matching `entity-visibility.ts`'s documented
  // rule ("an EMPTY set means isolate nothing... do not collapse the two"):
  //   1. no isolation (undefined)        → everything casts.
  //   2. non-empty isolation             → only the matched subset casts.
  //   3. active-but-empty isolation      → NOTHING casts (the bug: `anyVisible`'s
  //      `hasIsolate = isolatedIds != null && isolatedIds.size > 0` collapsed this
  //      to "no isolation active" and let the whole batch cast a phantom shadow).
  it('casts nothing (not everything) for a textured/individual mesh under an active-but-empty isolate set', () => {
    const mesh: Mesh = {
      expressId: 900,
      vertexBuffer: buf('mesh-v'),
      indexBuffer: buf('mesh-i'),
      indexCount: 6,
      color: [1, 1, 1, 1],
      transform: { m: originModelMatrix(undefined) },
      hydrated: false,
    };
    const draws = collectShadowOccluders(
      { batches: [], instanced: [], textured: [texturedMesh()], meshes: [mesh] },
      { isolatedIds: new Set<number>() },
    );
    assert.deepEqual(draws, [], 'isolate-to-nothing must cast nothing, not the whole scene');
  });

  it('casts everything when isolatedIds is absent (no isolation active)', () => {
    const draws = collectShadowOccluders(
      { batches: [], instanced: [], textured: [texturedMesh()] },
      { isolatedIds: undefined },
    );
    assert.equal(draws.length, 1, 'no isolation active → the textured mesh still casts');
  });

  it('casts only the matched subset for a non-empty isolate set', () => {
    const draws = collectShadowOccluders(
      { batches: [], instanced: [], textured: [texturedMesh()] },
      { isolatedIds: new Set([900]) },
    );
    assert.equal(draws.length, 1, 'the isolated textured mesh still casts');
    const drawsExcluded = collectShadowOccluders(
      { batches: [], instanced: [], textured: [texturedMesh()] },
      { isolatedIds: new Set([12345]) },
    );
    assert.deepEqual(drawsExcluded, [], 'a non-matching isolate set excludes the textured mesh');
  });

  it('lets a transparent (glass) batch pass light — it does not cast', () => {
    const glass: BatchedMesh = { ...flatBatch(1), color: [0.6, 0.8, 1, 0.3] };
    const draws = collectShadowOccluders({ batches: [glass], instanced: [], textured: [] });
    assert.equal(draws.length, 0, 'glass should not cast a shadow');
  });

  it('still casts a near-opaque (>= threshold) batch', () => {
    const tinted: BatchedMesh = { ...flatBatch(1), color: [1, 1, 1, 0.95] };
    const draws = collectShadowOccluders({ batches: [tinted], instanced: [], textured: [] });
    assert.equal(draws.length, 1);
  });

  it('skips a transparent textured mesh', () => {
    const glassTex = { ...texturedMesh(), color: [1, 1, 1, 0.2] as [number, number, number, number] };
    const draws = collectShadowOccluders({ batches: [], instanced: [], textured: [glassTex] });
    assert.equal(draws.length, 0);
  });

  it('honours a custom minCastAlpha', () => {
    const semi: BatchedMesh = { ...flatBatch(1), color: [1, 1, 1, 0.6] };
    assert.equal(collectShadowOccluders({ batches: [semi], instanced: [], textured: [] }).length, 0);
    assert.equal(
      collectShadowOccluders({ batches: [semi], instanced: [], textured: [] }, undefined, { minCastAlpha: 0.5 }).length,
      1,
      'a lower floor lets the semi-transparent batch cast',
    );
  });

  it('builds an origin-translation model matrix', () => {
    const m = originModelMatrix([7, 8, 9]);
    assert.equal(m[12], 7);
    assert.equal(m[13], 8);
    assert.equal(m[14], 9);
    assert.equal(m[0], 1);
    assert.equal(m[5], 1);
    assert.equal(m[10], 1);
    assert.equal(m[15], 1);
  });

  it('casts individual meshes (the addMesh / no-batch fallback path)', () => {
    const mesh: Mesh = {
      expressId: 500,
      vertexBuffer: buf('mesh-v'),
      indexBuffer: buf('mesh-i'),
      indexCount: 18,
      transform: { m: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 3, 4, 1]) },
      color: [1, 1, 1, 1],
    };
    const draws = collectShadowOccluders({ batches: [], instanced: [], textured: [], meshes: [mesh] });
    assert.equal(draws.length, 1);
    assert.equal(draws[0].kind, 'flat');
    // the mesh's full transform is the model matrix (translation carried)
    assert.equal(draws[0].model?.[12], 2);
    assert.equal(draws[0].model?.[14], 4);
  });

  it('skips a hydrated mesh (selection copy) so it does not double-cast', () => {
    const hydrated: Mesh = {
      expressId: 500,
      vertexBuffer: buf('h-v'),
      indexBuffer: buf('h-i'),
      indexCount: 18,
      transform: { m: new Float32Array(16) },
      color: [1, 1, 1, 1],
      hydrated: true,
    };
    const draws = collectShadowOccluders({ batches: [], instanced: [], textured: [], meshes: [hydrated] });
    assert.equal(draws.length, 0);
  });

  it('skips a transparent individual mesh (glass)', () => {
    const glass: Mesh = {
      expressId: 500,
      vertexBuffer: buf('g-v'),
      indexBuffer: buf('g-i'),
      indexCount: 18,
      transform: { m: new Float32Array(16) },
      color: [0.6, 0.8, 1, 0.3],
    };
    const draws = collectShadowOccluders({ batches: [], instanced: [], textured: [], meshes: [glass] });
    assert.equal(draws.length, 0);
  });
});

// ---------------------------------------------------------------------------
// Drive the REAL ShadowPass with a mock GPU device, asserting every path
// issues a depth draw through its own pipeline — the boundary-level half of
// the acceptance criterion (collection alone can't prove the pass draws them).
// ---------------------------------------------------------------------------

interface MockRecord {
  drawPipelines: string[]; // pipeline label per drawIndexed, in order
  passesBegun: number;
  dynamicOffsets: number[];
}

/** What a device saw built/written, for the clipping assertions. */
interface DeviceRecord {
  pipelines: { label: string; hasFragment: boolean; buffers?: readonly GPUVertexBufferLayout[] }[];
  /** Last data written to the buffer labelled 'shadow-clip-uniform'. */
  clipWrite: Float32Array | null;
  /** Last packed per-draw RTE payload (the real dynamic uniform write). */
  drawWrite: Float32Array | null;
  /** Light matrix + instanced camera high/low payload. */
  lightWrite: Float32Array | null;
}

function mockShadowDevice(rec?: DeviceRecord): GPUDevice {
  const queue = {
    writeBuffer(buffer: GPUBuffer, _offset: number, data: Float32Array | ArrayBuffer, start = 0, size?: number) {
      if (!rec) return;
      // WebGPU counts ArrayBuffer ranges in bytes and typed-array ranges in elements.
      const copy = () => data instanceof Float32Array
        ? data.slice(start, size === undefined ? undefined : start + size)
        : new Float32Array(data.slice(start, size === undefined ? undefined : start + size));
      if (buffer.label === 'shadow-clip-uniform') rec.clipWrite = copy();
      if (buffer.label === 'shadow-per-draw-uniform') rec.drawWrite = copy();
      if (buffer.label === 'shadow-light-uniform') rec.lightWrite = copy();
    },
  };

  return new Proxy({} as Record<string | symbol, unknown>, {
    get(_t, prop) {
      switch (prop) {
        case 'limits':
          return { minUniformBufferOffsetAlignment: 256 };
        case 'queue':
          return queue;
        case 'createBuffer':
          return (d: { label?: string }) => ({ label: d?.label, destroy() { /* no-op */ } });
        case 'createTexture':
          return () => ({ createView: () => ({}), destroy() { /* no-op */ } });
        case 'createSampler':
          return () => ({});
        case 'createBindGroupLayout':
          return () => ({});
        case 'createBindGroup':
          return () => ({});
        case 'createShaderModule':
          return () => ({});
        case 'createPipelineLayout':
          return () => ({});
        case 'createRenderPipeline':
          return (d: { label?: string; fragment?: unknown; vertex?: { buffers?: readonly GPUVertexBufferLayout[] } }) => {
            rec?.pipelines.push({
              label: d?.label ?? '',
              hasFragment: d?.fragment != null,
              buffers: d?.vertex?.buffers,
            });
            return { label: d?.label };
          };
        default:
          return () => undefined;
      }
    },
  }) as unknown as GPUDevice;
}

function mockEncoder(rec: MockRecord): GPUCommandEncoder {
  return {
    beginRenderPass: () => {
      rec.passesBegun++;
      let pipelineLabel = '';
      return new Proxy({} as Record<string | symbol, unknown>, {
        get(_t, prop) {
          switch (prop) {
            case 'setPipeline':
              return (p: { label?: string }) => { pipelineLabel = p?.label ?? ''; };
            case 'drawIndexed':
              return () => { rec.drawPipelines.push(pipelineLabel); };
            case 'setBindGroup':
              return (_i: number, _bg: unknown, offsets?: number[]) => {
                if (offsets) rec.dynamicOffsets.push(...offsets);
              };
            default:
              return () => undefined;
          }
        },
      });
    },
  } as unknown as GPUCommandEncoder;
}

function emptyRecord(): MockRecord {
  return { drawPipelines: [], passesBegun: 0, dynamicOffsets: [] };
}

describe('ShadowPass.render', () => {
  it('draws every geometry path through its own depth pipeline', () => {
    const rec = emptyRecord();
    const device = mockShadowDevice();
    const pass = new ShadowPass(device, 1024);

    const draws = collectShadowOccluders(allFourPaths());
    const encoder = mockEncoder(rec);

    pass.render(encoder, { m: new Float32Array(16) }, draws);

    assert.equal(rec.passesBegun, 1, 'exactly one depth pass');
    assert.equal(rec.drawPipelines.length, 4, 'one draw per path');
    const labels = rec.drawPipelines.slice().sort();
    assert.deepEqual(labels, [
      'shadow-pipeline-vs_shadow_flat',
      'shadow-pipeline-vs_shadow_instanced',
      'shadow-pipeline-vs_shadow_quantized',
      'shadow-pipeline-vs_shadow_textured',
    ]);
    // Each draw binds a distinct 256-aligned dynamic offset.
    assert.deepEqual(rec.dynamicOffsets, [0, 256, 512, 768]);
  });

  it('keeps distinct sub-float translations for textured and individual shadow casters (#13378)', () => {
    const camera = 5_000_000;
    const textured = texturedMesh();
    textured.origin = [camera + 0.03125, 0, 0];
    const world: [number, number, number] = [camera + 0.015625, 0, 0];
    // #13378: the collector accepts full mesh literals, including non-depth fields.
    const draws = collectShadowOccluders({
      batches: [], instanced: [], textured: [textured],
      meshes: [{
        expressId: 501, modelIndex: 3, color: [1, 1, 1, 1], indexCount: 3,
        vertexBuffer: buf('v'), indexBuffer: buf('i'),
        transform: { m: originModelMatrix(world) }, rteOrigin: world,
      }],
    });
    assert.deepStrictEqual(draws.map(draw => draw.entityIdAnchor), [900, 501]);
    const dev: DeviceRecord = { pipelines: [], clipWrite: null, drawWrite: null, lightWrite: null };
    const pass = new ShadowPass(mockShadowDevice(dev), 1024);
    pass.render(mockEncoder(emptyRecord()), { m: new Float32Array(16) }, draws, null, { cameraWorld: [camera, 0, 0] });
    const data = dev.drawWrite;
    assert.ok(data);
    // Both f32 translations round to the camera position. The two eye-relative offsets must survive.
    const stride = 256 / Float32Array.BYTES_PER_ELEMENT;
    assert.strictEqual(data.length, 2 * stride);
    assert.strictEqual(data[20] + data[24], 0.03125);
    assert.strictEqual(data[stride + 20] + data[stride + 24], 0.015625);
    pass.destroy();
  });

  it('packs a 5,000-km origin as a centimetre eye-relative residual (#5049)', () => {
    const dev: DeviceRecord = { pipelines: [], clipWrite: null, drawWrite: null, lightWrite: null };
    const pass = new ShadowPass(mockShadowDevice(dev), 1024);
    const draw = collectShadowOccluders({ batches: [flatBatch(1)], instanced: [], textured: [] })[0];
    draw.origin = [5_000_000.015625, 0, 0];
    pass.render(
      mockEncoder(emptyRecord()),
      { m: new Float32Array(16) },
      [draw],
      null,
      { cameraWorld: [5_000_000, 0, 0] },
    );

    assert.ok(dev.drawWrite, 'the depth pass must upload its per-draw RTE uniform');
    // originHigh starts at float 20 and originLow at 24. This is the exact
    // CPU->GPU payload the shadow vertex shader evaluates, not a helper-only
    // approximation. 15.625 mm survives at a national-grid coordinate.
    const residual = dev.drawWrite![20] + dev.drawWrite![24];
    assert.ok(Math.abs(residual - 0.015625) < 1e-8, `shadow origin residual became ${residual}`);
    assert.equal(dev.drawWrite![12], 0, 'absolute model translation must not leak into the f32 matrix');
    assert.ok(dev.lightWrite, 'instanced shadow anchors need the same camera split');
    assert.equal(dev.lightWrite![16] + dev.lightWrite![20], 5_000_000);
  });

  it('submits collector-produced instanced anchors at 5,000 km without a fictitious draw origin (#5049)', () => {
    const dev: DeviceRecord = { pipelines: [], clipWrite: null, drawWrite: null, lightWrite: null };
    const pass = new ShadowPass(mockShadowDevice(dev), 1024);
    const draw = collectShadowOccluders({ batches: [], instanced: [instancedTemplate()], textured: [] });
    assert.equal(draw[0].origin, undefined, 'occurrences, not the batch, own the canonical anchors');
    draw[0]!.canonicalAnchors = Float64Array.from(
      { length: 15 },
      (_, index) => index % 3 === 0 ? 5_000_000 : 0,
    );
    assert.doesNotThrow(() => pass.render(
      mockEncoder(emptyRecord()), { m: new Float32Array(16) }, draw, null,
      { cameraWorld: [5_000_000, 0, 0] },
    ));
    assert.ok(dev.drawWrite, 'the instanced depth draw still uploads its layout');
    assert.equal(dev.drawWrite![20], 0, 'per-draw origin lanes stay unused for per-occurrence anchors');
    assert.equal(dev.lightWrite![16] + dev.lightWrite![20], 5_000_000);
  });
});

// ---------------------------------------------------------------------------
// Clipping: the colour pass discards section/crop-clipped fragments, so the
// shadow pass must cut the same geometry — otherwise a sliced-off roof keeps
// shadowing the floor it no longer covers (greptile review, #2670).
// ---------------------------------------------------------------------------

describe('ShadowPass clipping', () => {
  const draws = () => collectShadowOccluders(allFourPaths());
  const section = { normal: [0, 0, 1] as const, distance: 12.5 };
  const box = { min: [-1, -2, -3] as const, max: [4, 5, 6] as const };

  it('stays fragment-less (depth-only) when nothing is clipped', () => {
    const dev: DeviceRecord = { pipelines: [], clipWrite: null, drawWrite: null, lightWrite: null };
    const rec = emptyRecord();
    const pass = new ShadowPass(mockShadowDevice(dev), 1024);
    pass.render(mockEncoder(rec), { m: new Float32Array(16) }, draws(), null);

    assert.equal(dev.pipelines.length, 4, 'only the four depth-only pipelines');
    assert.ok(dev.pipelines.every((p) => !p.hasFragment), 'no fragment stage without a clip');
    assert.ok(rec.drawPipelines.every((l) => !l.endsWith('-clipped')));
    assert.equal(dev.clipWrite, null, 'clip uniform untouched when nothing is cut');
  });

  it('clears extra-only clipping before a visibility-filtered shadow draw (#10636)', () => {
    const dev: DeviceRecord = { pipelines: [], clipWrite: null, drawWrite: null, lightWrite: null };
    const pass = new ShadowPass(mockShadowDevice(dev), 1024);
    const filtered = collectShadowOccluders(
      { batches: [{ ...flatBatch(1), expressIds: [101, 102] }], instanced: [], textured: [] },
      { hiddenIds: new Set([102]) },
    );
    pass.render(mockEncoder(emptyRecord()), { m: new Float32Array(16) }, filtered,
      { extraPlanes: [{ normal: [0, 0, 1], distance: 1, flipped: false }] });
    assert.ok(dev.clipWrite);
    assert.notEqual(new Uint32Array(dev.clipWrite!.buffer)[16], 0);
    dev.clipWrite = null;
    pass.render(mockEncoder(emptyRecord()), { m: new Float32Array(16) }, filtered, null);
    const clearedWrite = (dev as DeviceRecord).clipWrite;
    assert.ok(clearedWrite, 'removing extra-only planes must rewrite the uniform');
    const words = new Uint32Array(clearedWrite.buffer);
    assert.equal(words[12], 0);
    assert.equal(words[16], 0);
  });

  it('routes every path through a clipping pipeline when a section plane is on', () => {
    const dev: DeviceRecord = { pipelines: [], clipWrite: null, drawWrite: null, lightWrite: null };
    const rec = emptyRecord();
    const pass = new ShadowPass(mockShadowDevice(dev), 1024);
    pass.render(mockEncoder(rec), { m: new Float32Array(16) }, draws(), { section });

    assert.equal(rec.drawPipelines.length, 4, 'one draw per path, still');
    assert.deepEqual(rec.drawPipelines.slice().sort(), [
      'shadow-pipeline-vs_shadow_flat-clipped',
      'shadow-pipeline-vs_shadow_instanced-clipped',
      'shadow-pipeline-vs_shadow_quantized-clipped',
      'shadow-pipeline-vs_shadow_textured-clipped',
    ]);
    const clipped = dev.pipelines.filter((p) => p.label.endsWith('-clipped'));
    assert.equal(clipped.length, 4);
    assert.ok(clipped.every((p) => p.hasFragment), 'clipping pipelines discard in a fragment stage');
  });

  it('packs the section plane and its flipped bit like the colour pass', () => {
    const dev: DeviceRecord = { pipelines: [], clipWrite: null, drawWrite: null, lightWrite: null };
    const pass = new ShadowPass(mockShadowDevice(dev), 1024);
    pass.render(mockEncoder(emptyRecord()), { m: new Float32Array(16) }, draws(), { section });

    const w = dev.clipWrite!;
    assert.deepEqual(Array.from(w.slice(0, 4)), [0, 0, 1, 12.5]);
    assert.equal(new Uint32Array(w.buffer)[12], 1, 'bit 0 = section enabled');

    pass.render(mockEncoder(emptyRecord()), { m: new Float32Array(16) }, draws(), {
      section: { ...section, flipped: true },
    });
    assert.equal(new Uint32Array(dev.clipWrite!.buffer)[12], 1 | 2, 'bit 1 = flipped');
  });

  it('packs the clip box bounds and enable bit', () => {
    const dev: DeviceRecord = { pipelines: [], clipWrite: null, drawWrite: null, lightWrite: null };
    const pass = new ShadowPass(mockShadowDevice(dev), 1024);
    pass.render(mockEncoder(emptyRecord()), { m: new Float32Array(16) }, draws(), { box });

    const w = dev.clipWrite!;
    assert.deepEqual(Array.from(w.slice(4, 7)), [-1, -2, -3]);
    assert.deepEqual(Array.from(w.slice(8, 11)), [4, 5, 6]);
    assert.equal(new Uint32Array(w.buffer)[12], 4, 'bit 2 = clip box enabled');
  });

  it('builds the clipping pipelines once, on the first clipped frame', () => {
    const dev: DeviceRecord = { pipelines: [], clipWrite: null, drawWrite: null, lightWrite: null };
    const pass = new ShadowPass(mockShadowDevice(dev), 1024);
    assert.equal(dev.pipelines.length, 4, 'construction builds only the depth-only set');

    pass.render(mockEncoder(emptyRecord()), { m: new Float32Array(16) }, draws(), { box });
    assert.equal(dev.pipelines.length, 8, 'first clipped frame adds the clipping set');
    pass.render(mockEncoder(emptyRecord()), { m: new Float32Array(16) }, draws(), { box });
    assert.equal(dev.pipelines.length, 8, 'later frames reuse them');
  });
});

// ---------------------------------------------------------------------------
// Phase 2b / #10264 S2: per-element hide/isolate must not cast a phantom shadow.
//
// A partly hidden batch casts its own buffers whole, marked for the shadow
// fragment's visibility test; instanced geometry is filtered in the depth
// shader via a per-occurrence flag, which requires the instanced shadow
// pipeline to bind the flags lane. Both halves are pinned here.
// ---------------------------------------------------------------------------

describe('partly hidden batches cast whole under the GPU visibility test (#10264 S2)', () => {
  const twoEntities = (): BatchedMesh => ({ ...flatBatch(1), expressIds: [101, 102] });

  it('marks only a partly hidden batch for the fragment test', () => {
    const [partly] = collectShadowOccluders({ batches: [twoEntities()], instanced: [], textured: [] }, { hiddenIds: new Set([102]) });
    assert.equal(partly?.visibilityFiltered, true);
    const [whole] = collectShadowOccluders({ batches: [twoEntities()], instanced: [], textured: [] }, { hiddenIds: new Set([7]) });
    assert.ok(whole, 'the fully visible batch must still cast a shadow');
    assert.equal(whole?.visibilityFiltered, undefined, 'a fully visible batch keeps the depth-only path');
    assert.deepEqual(collectShadowOccluders({ batches: [twoEntities()], instanced: [], textured: [] }, { isolatedIds: new Set() }), []);
  });

  it('draws a marked batch through the fragment set without a clip, and clears stale clip flags', () => {
    const dev: DeviceRecord = { pipelines: [], clipWrite: null, drawWrite: null, lightWrite: null };
    const pass = new ShadowPass(mockShadowDevice(dev), 1024);
    const draws = collectShadowOccluders(
      { batches: [twoEntities(), flatBatch(3)], instanced: [], textured: [] },
      { hiddenIds: new Set([102]) },
    );
    const box = { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] };
    pass.render(mockEncoder(emptyRecord()), { m: new Float32Array(16) }, draws, { box });
    const rec = emptyRecord();
    pass.render(mockEncoder(rec), { m: new Float32Array(16) }, draws);
    assert.deepEqual(rec.drawPipelines, ['shadow-pipeline-vs_shadow_flat-clipped', 'shadow-pipeline-vs_shadow_flat']);
    const words = new Uint32Array(dev.drawWrite!.buffer);
    assert.deepEqual([words[29], words[64 + 29]], [1, 0], 'entity.y flags only the partly hidden draw');
    assert.ok(dev.clipWrite!.every((v) => v === 0), 'the fragment set must not cut by last frame\'s box');
  });
});

describe('ShadowPass instanced pipeline', () => {
  it('binds the per-occurrence flags lane so a hidden instance can be culled in-shader', () => {
    const dev: DeviceRecord = { pipelines: [], clipWrite: null, drawWrite: null, lightWrite: null };
    new ShadowPass(mockShadowDevice(dev), 1024);

    const inst = dev.pipelines.find((p) => p.label === 'shadow-pipeline-vs_shadow_instanced');
    assert.ok(inst, 'instanced shadow pipeline built');
    // #6393: the depth pass reads the colour pass's layout, not its own copy.
    assert.equal(inst!.buffers, INSTANCED_VERTEX_BUFFERS);
    const instanceLayout = inst!.buffers?.[1];
    assert.equal(instanceLayout?.stepMode, 'instance', 'slot-1 instance-step layout present');
    const flags = [...instanceLayout!.attributes].find((a) => a.shaderLocation === 9);
    assert.ok(flags, 'flags lane (shaderLocation 9) bound');
    // Offset 84 within the record (mat4 + id + rgba + flags).
    assert.equal(flags!.offset, INSTANCE_FLAGS_OFFSET);
    assert.equal(flags!.format, 'uint32');
  });
});
