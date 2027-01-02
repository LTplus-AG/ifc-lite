/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Click and marquee picks through the real scene, picking manager and picker,
 * over a device that runs the picker's own fragment shaders. Every surface
 * covers a range of texel columns at a fixed depth, so the only things under
 * test are which fragments the shader keeps and which entity a texel names.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import './index.js'; // installs point-cloud support, which provides the point picker
import { Camera } from './camera.js';
import type { WebGPUDevice } from './device.js';
import { INSTANCED_VERTEX_BUFFERS } from './instanced-vertex-layout.js';
import { Picker } from './picker.js';
import { PickingManager } from './picking-manager.js';
import { Scene } from './scene.js';

Object.assign(globalThis, {
  GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
  GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256 },
  GPUTextureUsage: { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 },
  GPUMapMode: { READ: 1, WRITE: 2 },
});

const SIZE = 100;

interface SoftBuffer { data: ArrayBuffer }
interface SoftGroup { entries: { binding: number; resource: { buffer: SoftBuffer; offset?: number } }[] }
interface SoftDraw { code: string; groups: Map<number, SoftGroup>; buffers: Map<number, SoftBuffer>; first: number; count: number; samples?: (number | null)[] }
/** Texel columns `from <= x < to` at `depth`; reverse-Z, so the larger depth is nearer. */
interface Surface { depth: number; from?: number; to?: number }
type FragmentInput = Record<string, number | object>;

/** The body of a WGSL function as JS: the integer subset the pick shaders' entity and visibility tests use. */
function wgslFunction(code: string, name: string): string {
  const start = code.indexOf(`fn ${name}(`);
  assert.ok(start >= 0, `the shader defines ${name}`);
  const params = code.slice(code.indexOf('(', start) + 1, code.indexOf(')', start));
  const open = code.indexOf('{', start);
  let depth = 0, end = open;
  do { depth += code[end] === '{' ? 1 : code[end] === '}' ? -1 : 0; end++; } while (depth > 0);
  const body = code.slice(open, end)
    .replace(/\/\/.*$/gm, '')
    .replace(/\b(0[xX][0-9a-fA-F]+|\d+)u\b/g, '$1')
    .replace(/\blet (\w+)(?:\s*:\s*[^=]+)? =/g, 'const $1 =')
    .replace(/\bvar (\w+)(?:\s*:\s*[^=]+)? =/g, 'let $1 =')
    .replace(/\(([^()]*)\) \/ 2\b/g, 'Math.trunc(($1) / 2)')
    .replace(/\bdiscard;/g, 'return null;');
  return `function ${name}(${params.split(',').map((p) => p.split(':')[0]!.trim()).join(', ')}) ${body}`;
}

/** Every function `entry` reaches, except the clip tests: no pick here has a section plane or crop box. */
function fragmentProgram(code: string): string {
  const functions = new Map<string, string>();
  const visit = (name: string): void => {
    if (functions.has(name)) return;
    const js = wgslFunction(code, name);
    functions.set(name, js);
    for (const [, callee] of js.matchAll(/\b(\w+)\(/g)) {
      if (callee && callee !== 'sectionExcluded' && callee !== 'extraClipClipped' && code.includes(`fn ${callee}(`)) visit(callee);
    }
  };
  visit('fs_main');
  return [...functions.values()].join('\n');
}

const u32 = (buffer: SoftBuffer, byteOffset = 0): Uint32Array => new Uint32Array(buffer.data, byteOffset);
const vec4u = (words: Uint32Array, at: number) => ({ x: words[at]!, y: words[at + 1]!, z: words[at + 2]!, w: words[at + 3]! });

function shade(draw: SoftDraw, input: FragmentInput): number | null {
  const bound = (group: number, binding: number): SoftBuffer | undefined =>
    draw.groups.get(group)?.entries.find((entry) => entry.binding === binding)?.resource.buffer;
  const uniforms = u32(bound(0, 0)!);
  const visibility = bound(3, 1);
  const sample: number | null = runInNewContext(`${fragmentProgram(draw.code)}\nfs_main(input)`, {
    input,
    uniforms: { clipFlags: vec4u(uniforms, 28) }, // the instanced pick block: mat4 + three vec4s, then the flags
    u: { entityIdOverride: vec4u(uniforms, 24) }, // the point pick block: mat4 + two vec4s, then the id lane
    entityVisibility: visibility ? u32(visibility) : new Uint32Array(4),
    select: (no: number, yes: number, cond: boolean) => cond ? yes : no,
    dot: () => 0, // the middle of a splat
    sectionExcluded: () => false,
    extraClip: {},
    extraClipClipped: () => false,
  });
  return sample === null ? null : sample >>> 0;
}

/** The per-occurrence fragment inputs, built by the vertex shader's own assignments from its instance record. */
function instancedInput(draw: SoftDraw, slot: number): FragmentInput {
  const { arrayStride, attributes } = INSTANCED_VERTEX_BUFFERS[1]!;
  const lane = (location: number): number => {
    const attribute = [...attributes].find((entry) => entry.shaderLocation === location)!;
    return new DataView(draw.buffers.get(1)!.data).getUint32(slot * arrayStride + attribute.offset, true);
  };
  const inst = { instEntityId: lane(7), instFlags: lane(9) };
  const vertex = wgslFunction(draw.code, 'vs_main');
  const input: FragmentInput = {};
  for (const [, name, value] of vertex.matchAll(/output\.(\w+) = ([^;]*\binst\.inst(?:EntityId|Flags)\b[^;]*);/g)) {
    input[name!] = runInNewContext(`(${value}) >>> 0`, { inst });
  }
  return input;
}

function softGpu(surfaces: Map<unknown, Surface>) {
  let submissions = 0;
  let draws: SoftDraw[] = [];
  const texel = (x: number): number => {
    let nearest = 0, sample = 0;
    for (const draw of draws) {
      const surface = surfaces.get(draw.buffers.get(0));
      if (!surface || surface.depth <= nearest || x < (surface.from ?? 0) || x >= (surface.to ?? SIZE)) continue;
      // Every fragment of one occurrence shades the same, so once per draw is enough.
      draw.samples ??= Array.from({ length: draw.count }, (_, i) =>
        shade(draw, draw.buffers.has(1) ? instancedInput(draw, draw.first + i) : { entityId: 0, quadUv: {} }));
      for (const written of draw.samples) {
        if (written === null) continue;
        nearest = surface.depth;
        sample = written;
      }
    }
    return sample;
  };
  const beginRenderPass = () => {
    let code = '';
    const groups = new Map<number, SoftGroup>(), buffers = new Map<number, SoftBuffer>();
    draws = [];
    const record = (count: number, first: number) => { draws.push({ code, groups: new Map(groups), buffers: new Map(buffers), first, count }); };
    return {
      setPipeline(pipeline: { code: string }) { code = pipeline.code; buffers.clear(); },
      setBindGroup(index: number, group: SoftGroup) { groups.set(index, group); },
      setVertexBuffer(slot: number, buffer: SoftBuffer) { buffers.set(slot, buffer); },
      setIndexBuffer() {}, setScissorRect() {}, end() {},
      drawIndexed(_indices: number, count = 1, _firstIndex = 0, _baseVertex = 0, first = 0) { record(count, first); },
      draw(_vertices: number, count = 1, _firstVertex = 0, first = 0) { record(count, first); },
    };
  };
  const pipeline = (descriptor: { fragment?: { module: { code: string } } }) =>
    ({ code: descriptor.fragment?.module.code ?? '', getBindGroupLayout: () => ({}) });
  const device = {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 27, minUniformBufferOffsetAlignment: 256 },
    queue: {
      writeBuffer(buffer: SoftBuffer, offset: number, data: ArrayBuffer | ArrayBufferView<ArrayBuffer>, start = 0, size?: number) {
        const view = ArrayBuffer.isView(data);
        const unit = view && 'BYTES_PER_ELEMENT' in data ? Number(data.BYTES_PER_ELEMENT) : 1;
        const bytes = view ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        new Uint8Array(buffer.data).set(bytes.subarray(start * unit, size === undefined ? undefined : (start + size) * unit), offset);
      },
      submit(commands: (() => void)[]) { submissions++; for (const run of commands) run(); },
    },
    pushErrorScope() {}, popErrorScope: async () => null,
    createShaderModule: ({ code }: { code: string }) => ({ code }),
    createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createBindGroup: (descriptor: SoftGroup) => descriptor,
    createRenderPipeline: pipeline,
    createComputePipeline: () => ({ code: '', getBindGroupLayout: () => ({}) }),
    createTexture: ({ size }: { size: { width: number; height: number } }) => ({ ...size, createView: () => ({}), destroy() {} }),
    createBuffer: ({ size }: GPUBufferDescriptor) => ({
      size, data: new ArrayBuffer(Math.max(size, 16)), destroy() {}, unmap() {}, mapAsync: async () => {},
      getMappedRange() { return this.data; },
    }),
    createCommandEncoder() {
      const copies: (() => void)[] = [];
      return {
        beginRenderPass,
        beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
        copyBufferToBuffer() {},
        copyTextureToBuffer(source: { origin: { x: number } }, target: { buffer: SoftBuffer; bytesPerRow: number }, size: { width: number; height: number }) {
          copies.push(() => {
            const row = Uint32Array.from({ length: size.width }, (_, x) => texel(source.origin.x + x));
            for (let y = 0; y < size.height; y++) new Uint32Array(target.buffer.data, y * target.bytesPerRow, size.width).set(row);
          });
        },
        finish: () => () => { for (const copy of copies) copy(); },
      };
    },
  };
  return { device: device as unknown as GPUDevice, submissions: () => submissions };
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function setup(instances: (Surface & { id: number })[], clouds: (Surface & { id: number; modelIndex: number })[] = []) {
  const surfaces = new Map<unknown, Surface>();
  const gpu = softGpu(surfaces);
  const scene = new Scene();
  if (instances.length > 0) {
    scene.addInstancedShard(gpu.device, {
      carriesItemIds: false,
      templates: instances.map(() => ({
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        origin: [0, 0, 0] as [number, number, number],
      })),
      instances: instances.map(({ id }, templateIndex) => ({ templateIndex, entityId: id, transform: IDENTITY, color: [1, 1, 1, 1] as [number, number, number, number] })),
    }, 0);
    scene.getInstancedTemplates().forEach((template, index) => surfaces.set(template.vertexBuffer, instances[index]!));
  }
  const camera = new Camera();
  camera.setAspect(1);
  camera.setPosition(0, 0, 10);
  camera.setTarget(0, 0, 0);
  const canvas = { width: SIZE, height: SIZE, getBoundingClientRect: () => ({ width: SIZE, height: SIZE }) } as unknown as HTMLCanvasElement;
  const picker = new Picker({ getDevice: () => gpu.device } as unknown as WebGPUDevice);
  const manager = new PickingManager(camera, scene, picker, canvas, () => { throw new Error('nothing to hydrate'); });
  const nodes = clouds.map((cloud) => {
    const vertexBuffer = gpu.device.createBuffer({ size: 24, usage: GPUBufferUsage.VERTEX });
    surfaces.set(vertexBuffer, cloud);
    return { expressId: cloud.id, modelIndex: cloud.modelIndex, chunks: [{ vertexBuffer, pointCount: 1 }] };
  });
  if (nodes.length > 0) manager.setPointPickProvider(() => ({ nodes, sizing: { sizeMode: 0, worldRadius: 0.02, pointSizePx: 4 } }));
  return { scene, manager, submissions: gpu.submissions, marquee: (options?: Parameters<PickingManager['pick']>[2]) => manager.pickRect(0, 0, SIZE, SIZE, options) };
}

describe('a pick applies its own hide/isolate filter to instanced geometry (#15591)', () => {
  const occluded = () => setup([{ id: 7, depth: 0.9 }, { id: 8, depth: 0.5 }]);

  it('selects what is behind an occurrence hidden since the last frame', async () => {
    const { manager, marquee } = occluded();
    assert.equal((await manager.pick(50, 50))?.expressId, 7, 'setup: 7 is in front');
    assert.equal((await manager.pick(50, 50, { hiddenIds: new Set([7]) }))?.expressId, 8);
    assert.deepEqual(await marquee({ hiddenIds: new Set([7]) }), new Set([8]));
  });

  it('selects only isolated occurrences, and nothing when the isolation is empty', async () => {
    const { manager, marquee } = occluded();
    assert.deepEqual(await marquee({ isolatedIds: new Set([8]) }), new Set([8]));
    assert.equal((await manager.pick(50, 50, { isolatedIds: new Set([8]) }))?.expressId, 8);
    assert.equal(await manager.pick(50, 50, { isolatedIds: new Set() }), null);
  });

  it('does not carry one request\'s filter into the next, nor drop what the last frame hid', async () => {
    const { scene, manager } = occluded();
    await manager.pick(50, 50, { hiddenIds: new Set([7, 8]) });
    assert.equal((await manager.pick(50, 50))?.expressId, 7);
    scene.setInstancedVisibility(new Set([7]), null);
    assert.equal((await manager.pick(50, 50))?.expressId, 8);
  });
});

describe('a pick names the full uint32 entity id (#15592)', () => {
  for (const id of [0x40000000, 0x4000002a, 0x8000002a, 0xfffffffe]) {
    it(`an instanced occurrence with id ${id}`, async () => {
      const { manager, marquee } = setup([{ id, depth: 0.9, to: 60 }, { id: 42, depth: 0.5 }]);
      assert.equal((await manager.pick(50, 50))?.expressId, id);
      assert.equal((await manager.pick(70, 50))?.expressId, 42);
      assert.deepEqual(await marquee(), new Set([id, 42]));
      assert.deepEqual(await marquee({ hiddenIds: new Set([42]) }), new Set([id]));
      assert.equal((await manager.pick(50, 50, { hiddenIds: new Set([id]) }))?.expressId, 42);
    });
  }

  for (const id of [0x80000000, 0x8000002a, 0xfffffffe]) {
    it(`a point cloud with id ${id}, beside an occurrence as wide`, async () => {
      const { manager, marquee } = setup([{ id: 0x4000002a, depth: 0.5 }], [{ id, modelIndex: 3, depth: 0.9, to: 60 }]);
      const hit = await manager.pick(50, 50);
      assert.deepEqual([hit?.expressId, hit?.modelIndex], [id, 3]);
      assert.equal((await manager.pick(70, 50))?.expressId, 0x4000002a);
      assert.deepEqual(await marquee(), new Set([id, 0x4000002a]));
    });
  }

  it('ids that fit their sample still take one pass', async () => {
    const { manager, marquee, submissions } = setup([{ id: 0x3fffffff, depth: 0.5 }], [{ id: 0x7fffffff, modelIndex: 1, depth: 0.9, to: 60 }]);
    assert.equal((await manager.pick(50, 50))?.expressId, 0x7fffffff);
    assert.equal((await manager.pick(70, 50))?.expressId, 0x3fffffff);
    assert.deepEqual(await marquee(), new Set([0x7fffffff, 0x3fffffff]));
    assert.equal(submissions(), 3);
  });
});
