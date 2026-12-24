/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert';
import { Renderer } from './index.js';
import { Picker } from './picker.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderOptions, BatchedMesh, Mesh } from './types.js';
import type { Scene } from './scene.js';
import { decodeSceneSnapshot, encodeSceneSnapshot, type SceneSnapshot } from './scene-snapshot.js';
import { replayReleasedGeometry } from './released-geometry-replay-lazy.js';
import { OpaqueVisibilityPass } from './opaque-visibility-pass.js';
import { mainShaderSource } from './shaders/main.wgsl.js';
import type { RenderPipeline } from './pipeline.js';
import { DEFAULT_GHOST_ALPHA } from './overlay-routing.js';
import { rteFrustum, sourceFrustumFromRte } from './rte-frustum.js';
import { rteRelativePositionF32 } from './relative-to-eye.js';
import { MESH_UNIFORM_BYTES, MESH_UNIFORM_OFFSET } from './mesh-rte-uniforms.js';
import { meshUniformArena, type MeshUniformSlot } from './mesh-uniform-arena.js';
import { sectionExclusions } from './section-exclusions.js';
import { entityVisibleInImage, MESH_FLAG_ENTITY_VISIBILITY } from './entity-visibility-table.js';
import type { GaussianBackend } from './gaussian/gaussian-backend.js';

// The stub pipeline cannot build the draw stream, which starts once a scene held for `settleMs`: stop the clock,
// so that a slow machine draws the same frames as a fast one.
mock.method(performance, 'now', () => 0);

async function requireColorTable() {
    const module = await import('./entity-color-table.js').catch(() => null);
    assert.ok(module, 'the renderer provides the entity colour table');
    return module;
}

/**
 * Drives the REAL render() loop against a stub GPU so the frame-lifecycle
 * fixes are exercised end to end without a browser: error-scope push/pop
 * balance on every exit path, destroy() idempotency, content-based
 * visibility epochs reaching the batched draw path, partial-cache
 * drop/rebuild on hide/isolate toggling, hydrated-mesh disposal across
 * selections and federated models, and the pick path's device-liveness
 * guard. The stub records buffer creates/destroys, draw calls and
 * `mapAsync` readbacks; everything else (Scene, Camera, batching, caches,
 * Picker, PickingManager) is real.
 */

// WebGPU enum globals used by Scene buffer creation (not defined in node).
(globalThis as Record<string, unknown>).GPUBufferUsage = {
    MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
    VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};
(globalThis as Record<string, unknown>).GPUMapMode = { READ: 1, WRITE: 2 };
(globalThis as Record<string, unknown>).GPUTextureUsage = {
    COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16,
};
// Used by the SkyPass bind-group layout (GPUShaderStage.FRAGMENT).
(globalThis as Record<string, unknown>).GPUShaderStage = {
    VERTEX: 1, FRAGMENT: 2, COMPUTE: 4,
};

/**
 * Verbatim Chromium/Dawn wording when a pending (or newly issued) buffer map
 * is completed by wire-client shutdown — i.e. the GPU device behind it is
 * destroyed or lost. This is the exact string reported in #1901.
 */
const MAP_ASYNC_ABORT =
    "Failed to execute 'mapAsync' on 'GPUBuffer': A valid external Instance reference no longer exists.";

interface FakeBuffer {
    size: number;
    destroyed: number;
    getMappedRange(): ArrayBuffer;
    mapAsync(mode: number): Promise<void>;
    unmap(): void;
    destroy(): void;
}

interface Harness {
    renderer: Renderer;
    stats: {
        push: number;
        pop: number;
        submissions: number;
        /** vertex buffer bound at slot 0 when each drawIndexed fired */
        draws: unknown[];
        createdBuffers: FakeBuffer[];
        /** how many times a readback buffer was actually mapped */
        mapAsync: number;
        /** every `queue.writeBuffer` payload, copied at call time */
        writes: { buffer: unknown; offset: number; floats: Float32Array }[];
        /** what each buffer holds after every write, kept when a test clears `writes` */
        gpuBytes: Map<unknown, Uint8Array>;
        /**
         * Ordered log of `setPipeline` / `setBindGroup` / `drawIndexed` calls on
         * the render pass, so a test can assert command ORDER (e.g. that the
         * lighting environment is rebound at group(1) after the sky pass).
         */
        commands: { op: string; index?: number; pipeline?: unknown; bindGroup?: GPUBindGroupDescriptor; indexCount?: number; vertexBuffer?: unknown }[];
        /** label of every `beginRenderPass` in call order (so a test can assert
         *  the sun shadow depth pass IS or is NOT encoded). */
        passes: string[];
        renderPasses: { descriptor: GPURenderPassDescriptor; groups: Map<number, GPUBindGroupDescriptor> }[];
        canvasViews: GPUTextureView[];
        /** number of GPU textures allocated after the harness is constructed */
        createdTextures: number;
        /** label and size of every texture allocated, in call order */
        textures: { label: string; width: number; height: number; format: GPUTextureFormat; views: GPUTextureView[] }[];
        /** label of every texture whose `destroy()` fired (shadow depth-texture
         *  release on toggle-off). */
        destroyedTextures: string[];
        /** every buffer handed to `RenderPipeline.setEntityColorTableBuffer` (#6076) */
        boundColorTables: unknown[];
        environments: RenderOptions['environment'][];
        selections: unknown[];
    };
    knobs: {
        /** 'texture' = getCurrentTexture succeeds; 'null' = returns null */
        textureMode: 'texture' | 'null';
        visibilityCompilation: Promise<GPURenderPipeline> | null;
        /** make command encoding throw (mid-encode device fault) */
        encodeThrows: boolean;
        /** make queue.submit() throw after the color readback has been encoded */
        submitThrows: boolean;
        /** #6881: faults after a Picker owns transient readback buffers. */
        pickFault: 'id-copy' | 'depth-encode' | 'depth-copy' | 'finish' | 'mapped-range' | null;
        /** make popErrorScope() reject (device lost while scope pending) */
        popRejects: boolean;
        /** when set, every popErrorScope() returns this for the popped filter (a delayed scope outcome) */
        scopeOutcome: ((filter: GPUErrorFilter) => Promise<GPUError | null>) | null;
        /**
         * The GPU device behind the stub is gone (destroyed by us, or lost to a
         * driver reset / GPU-process crash). Set automatically by
         * `device.destroy()`; set by hand to model an involuntary loss, where
         * the device object stays wired up but every map rejects.
         */
        gpuDead: boolean;
        /**
         * Park every `mapAsync` instead of resolving it, so a test can land a
         * teardown *while a readback is in flight* — the window no entry guard
         * can close. `settlePendingMaps()` decides how each parked map ends.
         */
        deferMaps: boolean;
    };
    render(options?: RenderOptions): void;
    /** flush the popErrorScope() promise chains */
    settle(): Promise<void>;
    /** number of `mapAsync` calls currently parked (deferMaps) */
    pendingMaps(): number;
    loseDevice(): void;
    /** complete every parked map: resolve it, or reject it with `reason` */
    settlePendingMaps(reason?: unknown): void;
}

const OPAQUE_PIPELINE = { label: 'opaque', getBindGroupLayout: () => ({}) };
const TRANSPARENT_PIPELINE = { label: 'transparent' };
const GHOST_PIPELINE = { label: 'ghost' };

function makeHarness(rasterHdr = false, maxSampleCount = 4): Harness {
    const stats: Harness['stats'] = { push: 0, pop: 0, submissions: 0, draws: [], createdBuffers: [], mapAsync: 0, writes: [], gpuBytes: new Map(), commands: [], passes: [], renderPasses: [], canvasViews: [], createdTextures: 0, textures: [], destroyedTextures: [], boundColorTables: [], environments: [], selections: [] };
    const knobs: Harness['knobs'] = {
        textureMode: 'texture', visibilityCompilation: null, encodeThrows: false, submitThrows: false, popRejects: false, gpuDead: false,
        deferMaps: false, pickFault: null, scopeOutcome: null,
    };
    const scopes: GPUErrorFilter[] = [];
    let loseDevice!: () => void;
    const lost = new Promise<void>((resolve) => { loseDevice = resolve; });
    const parkedMaps: { resolve: () => void; reject: (e: unknown) => void }[] = [];

    const makeBuffer = (desc: { size: number; usage?: number }): FakeBuffer => {
        const buf: FakeBuffer & { _ab: ArrayBuffer } = {
            size: desc.size,
            destroyed: 0,
            _ab: new ArrayBuffer(desc.size),
            getMappedRange() {
                if (knobs.pickFault === 'mapped-range' && ((desc.usage ?? 0) & GPUBufferUsage.MAP_READ)) {
                    throw new Error('boom mapped range');
                }
                return this._ab;
            },
            mapAsync() {
                stats.mapAsync++;
                // Same failure mode as the browser: a map issued against a dead
                // device rejects rather than resolving.
                if (knobs.gpuDead) {
                    return Promise.reject(new DOMException(MAP_ASYNC_ABORT, 'AbortError'));
                }
                if (knobs.deferMaps) {
                    return new Promise<void>((resolve, reject) => { parkedMaps.push({ resolve, reject }); });
                }
                return Promise.resolve();
            },
            unmap() { /* no-op */ },
            destroy() { this.destroyed++; },
        };
        stats.createdBuffers.push(buf);
        return buf;
    };

    let boundVertexBuffer: unknown = null;
    let currentPass: Harness['stats']['renderPasses'][number] | undefined;
    const pass = new Proxy({} as Record<string | symbol, unknown>, {
        get(_t, prop) {
            if (prop === 'setVertexBuffer') {
                return (slot: number, buf: unknown) => { if (slot === 0) boundVertexBuffer = buf; };
            }
            if (prop === 'setPipeline') {
                return (pipeline: unknown) => { stats.commands.push({ op: 'setPipeline', pipeline }); };
            }
            if (prop === 'setBindGroup') {
                return (index: number, bindGroup: GPUBindGroupDescriptor) => {
                    stats.commands.push({ op: 'setBindGroup', index, bindGroup });
                    currentPass?.groups.set(index, bindGroup);
                };
            }
            if (prop === 'drawIndexed') {
                return (indexCount: number) => {
                    stats.commands.push({ op: 'drawIndexed', indexCount, vertexBuffer: boundVertexBuffer });
                    stats.draws.push(boundVertexBuffer);
                };
            }
            if (prop === 'end') return () => { stats.commands.push({ op: 'end' }); };
            // The sky pass issues a NON-indexed draw (pass.draw(3)); record it
            // so a test can pin the env rebind to AFTER the sky draw, not merely
            // after the sky pipeline was set (the boundary Greptile/CodeRabbit
            // flagged on #2669).
            if (prop === 'draw') {
                return () => { stats.commands.push({ op: 'draw' }); };
            }
            return () => undefined;
        },
    });

    const encoder = new Proxy({} as Record<string | symbol, unknown>, {
        get(_t, prop) {
            if (prop === 'beginRenderPass') {
                return (descriptor: GPURenderPassDescriptor) => {
                    stats.passes.push(descriptor.label ?? '');
                    currentPass = { descriptor, groups: new Map() };
                    stats.renderPasses.push(currentPass);
                    if (knobs.encodeThrows) throw new Error('boom mid-encode');
                    return pass;
                };
            }
            if (prop === 'copyTextureToBuffer') return () => {
                if (knobs.pickFault === 'id-copy') throw new Error('boom ID copy');
            };
            if (prop === 'copyBufferToBuffer') return () => {
                if (knobs.pickFault === 'depth-copy') throw new Error('boom depth copy');
            };
            if (prop === 'beginComputePass') return () => {
                if (knobs.pickFault === 'depth-encode') throw new Error('boom depth encode');
                return pass;
            };
            if (prop === 'finish') return () => {
                if (knobs.pickFault === 'finish') throw new Error('boom encoder finish');
                return {};
            };
            return () => undefined;
        },
    });

    const queue = {
        // Copied eagerly: the renderer reuses one scratch array for every
        // per-mesh uniform, so holding the reference would read back only the
        // LAST value written in the frame.
        writeBuffer(buffer: unknown, offset: number, data: ArrayBufferView | ArrayBuffer) {
            const floats = ArrayBuffer.isView(data)
                ? new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
                : new Float32Array(data.slice(0));
            stats.writes.push({ buffer, offset, floats });
            const written = new Uint8Array(floats.buffer, floats.byteOffset, floats.byteLength);
            const previous = stats.gpuBytes.get(buffer);
            const held = new Uint8Array(Math.max(previous?.length ?? 0, offset + written.length));
            if (previous) held.set(previous);
            held.set(written, offset);
            stats.gpuBytes.set(buffer, held);
        },
        writeTexture() { /* no-op */ },
        copyExternalImageToTexture() { /* no-op */ },
        submit() { if (knobs.submitThrows) throw new Error('boom on submit'); stats.submissions++; },
        onSubmittedWorkDone() { return Promise.resolve(); },
    };
    const fakeGpuDevice = new Proxy({} as Record<string | symbol, unknown>, {
        get(_t, prop) {
            switch (prop) {
                case 'lost': return lost;
                case 'limits': return { maxSampleCount, maxComputeWorkgroupsPerDimension: 65535, maxTextureDimension2D: 8192, maxBufferSize: 256 * 1024 * 1024, maxStorageBufferBindingSize: 128 * 1024 * 1024 };
                case 'queue': return queue;
                case 'pushErrorScope': return (filter: GPUErrorFilter) => { stats.push++; scopes.push(filter); };
                case 'popErrorScope': return () => {
                    stats.pop++;
                    const filter = scopes.pop() ?? 'validation';
                    if (knobs.scopeOutcome) return knobs.scopeOutcome(filter);
                    return knobs.popRejects
                        ? Promise.reject(new Error('Instance dropped in popErrorScope'))
                        : Promise.resolve(null);
                };
                case 'createCommandEncoder': return () => encoder;
                case 'createBuffer': return (desc: { size: number }) => makeBuffer(desc);
                case 'createBindGroup': return (descriptor: GPUBindGroupDescriptor) => descriptor;
                case 'createTexture': return (desc: { label?: string; size: { width: number; height: number }; format: GPUTextureFormat }) => {
                    stats.createdTextures++;
                    const views: GPUTextureView[] = [];
                    stats.textures.push({ label: desc.label ?? '', width: desc.size.width, height: desc.size.height, format: desc.format, views });
                    return {
                        width: desc.size.width,
                        height: desc.size.height,
                        createView() {
                            const view = {} as GPUTextureView;
                            views.push(view);
                            return view;
                        },
                        destroy() { stats.destroyedTextures.push(desc.label ?? ''); },
                    };
                };
                // Picker builds real pipelines in its constructor and binds
                // through the auto layout, so both arms must return objects.
                case 'createShaderModule': return () => ({});
                case 'createRenderPipelineAsync': return () => knobs.visibilityCompilation ?? Promise.resolve({ getBindGroupLayout: () => ({}) });
                case 'createComputePipeline':
                case 'createRenderPipeline': return () => ({ getBindGroupLayout: () => ({}) });
                // Destroying a device also completes every map still pending
                // against it — with an AbortError, exactly as Chromium does.
                case 'destroy': return () => {
                    knobs.gpuDead = true;
                    for (const m of parkedMaps.splice(0)) {
                        m.reject(new DOMException(MAP_ASYNC_ABORT, 'AbortError'));
                    }
                };
                default: return () => undefined;
            }
        },
    });

    const fakeContext = {
        configure() { /* no-op */ },
        getCurrentTexture() {
            if (knobs.textureMode !== 'texture') return null;
            return {
                createView() {
                    const view = {} as GPUTextureView;
                    stats.canvasViews.push(view);
                    return view;
                },
            };
        },
    };

    const canvas = {
        width: 256,
        height: 256,
        getBoundingClientRect: () => ({ width: 256, height: 256 }),
    } as unknown as HTMLCanvasElement;

    const renderer = new Renderer(canvas, { rasterHdr });
    // Wire the stub GPU into the real WebGPUDevice wrapper (init() needs a
    // browser); keep lastWidth/lastHeight in sync so no reconfigure fires.
    const wdev = renderer['device'] as unknown as Record<string, unknown>;
    wdev['device'] = fakeGpuDevice;
    wdev['context'] = fakeContext;
    wdev['canvas'] = canvas;
    wdev['contextConfigured'] = true;
    wdev['lastWidth'] = 256;
    wdev['lastHeight'] = 256;
    const visibility = new OpaqueVisibilityPass(fakeGpuDevice as unknown as GPUDevice, 1);
    // Permissive pipeline stub: draw-state getters return inert objects,
    // sizing predicates return stable values, everything else no-ops.
    (renderer as unknown as Record<string, unknown>)['pipeline'] = new Proxy(
        {} as Record<string | symbol, unknown>,
        {
            get(_t, prop) {
                switch (prop) {
                    case 'selectionColorUniform': return { update: (color: unknown) => stats.selections.push(color) };
                    case 'updateEnvironment': return (environment: RenderOptions['environment']) => stats.environments.push(environment);
                    case 'visibility': return visibility;
                    case 'needsResize': return () => false;
                    case 'getSampleCount': return () => 1;
                    case 'getMultisampleTextureView': return () => null;
                    case 'getUniformBufferSize': return () => MESH_UNIFORM_BYTES; // the real block size: arena slots stage exactly this many bytes
                    case 'getQuantizedPipelineVariant': return () => null;
                    // The selection keeps its copies here; the batch highlight route
                    // (#10264 S3) is pinned in selection-batch-highlight.test.ts.
                    case 'getBatchSelectionPipeline': return () => null;
                    // Stable identities so a test can tell which pipeline drew what.
                    case 'getPipeline': return () => OPAQUE_PIPELINE;
                    // Opaque draws resolve through opaquePipeline (its twin or the base); the
                    // stub answers with the base, as before the twins compile.
                    case 'opaquePipeline': return (kind: string) => kind === 'instanced' ? {} : OPAQUE_PIPELINE;
                    case 'getTransparentPipeline': return () => TRANSPARENT_PIPELINE;
                    case 'getGhostPipeline': return () => GHOST_PIPELINE;
                    case 'setEntityColorTableBuffer': return (buffer: unknown) => { stats.boundColorTables.push(buffer); };
                    default: return () => ({});
                }
            },
        },
    );

    return {
        renderer,
        stats,
        knobs,
        render(options: RenderOptions = {}) {
            // Post passes need real GPU textures — keep them off in the stub.
            renderer.render({ visualEnhancement: { enabled: false }, ...options });
        },
        async settle() {
            // Two microtask turns flush the then/catch chains on popErrorScope.
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        },
        pendingMaps() { return parkedMaps.length; },
        loseDevice() { knobs.gpuDead = true; loseDevice(); },
        settlePendingMaps(reason?: unknown) {
            for (const m of parkedMaps.splice(0)) {
                if (reason === undefined) m.resolve(); else m.reject(reason);
            }
        },
    };
}

/**
 * The concrete `Scene`, not the narrowed `SceneContents` that `getScene()`
 * publishes. These render-path tests reach for internals (`partialBatchCache`,
 * `addMeshData`, `getTexturedMeshes`) that are deliberately absent from the
 * published surface, the same way they already reach `renderer['device']` and
 * `renderer['pipeline']`.
 */
function sceneOf(h: Harness): Scene {
    return h.renderer['scene'];
}

function triangle(expressId: number, color: [number, number, number, number], modelIndex?: number): MeshData {
    return {
        expressId,
        modelIndex,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        color,
    } as MeshData;
}

const GREY: [number, number, number, number] = [0.5, 0.5, 0.5, 1];
const RED: [number, number, number, number] = [0.8, 0.1, 0.1, 1];

/** Build two real colour batches: grey {1, 2} and red {3}. */
function seedBatches(h: Harness): { grey: BatchedMesh; red: BatchedMesh } {
    const scene = sceneOf(h);
    const device = h.renderer['device'].getDevice();
    const pipeline = h.renderer['pipeline'] as never;
    scene.appendToBatches([triangle(1, GREY), triangle(2, GREY), triangle(3, RED)], device, pipeline, false);
    const batches = scene.getBatchedMeshes();
    assert.strictEqual(batches.length, 2, 'expected one grey and one red batch');
    // Strip bounds so the default camera cannot frustum-cull the fixtures.
    for (const b of batches) b.bounds = undefined;
    const grey = batches.find((b) => b.expressIds.includes(1))!;
    const red = batches.find((b) => b.expressIds.includes(3))!;
    return { grey, red };
}

// The frame-setup helpers see Renderer only through host objects built in renderFrame; these are the members no other test notices.
it('frame setup writes back to the real renderer and reaches it from its callbacks (#13378)', () => {
    const h = makeHarness();
    try {
        assert.ok(h.renderer.loadGeometry([triangle(1, GREY), triangle(2, RED)]).ok);
        const fields = h.renderer as unknown as Record<string, unknown>;
        const merged: unknown[][] = [];
        fields.createMergedMeshes = (...args: unknown[]) => { merged.push(args); return true; };
        const woken: string[] = [];
        const wakes = (name: string, call: () => void) => {
            h.renderer.consumeRenderRequest();
            call();
            if (h.renderer.peekRenderRequest()) woken.push(name);
        };
        const pieces = [triangle(1, GREY)], coverage = {};
        fields._selectionHighlight = {
            clear() { /* destroy() */ },
            resolve: (_scene: unknown, _input: unknown, _create: unknown, createMerged: (...args: unknown[]) => boolean, gpu: { onTableReady(): void }) => {
                assert.equal(createMerged(pieces, coverage), true);
                wakes('visibility', () => gpu.onTableReady());
                return [];
            },
        };
        fields._frameVisibility = { write: (...args: unknown[]) => { wakes('passes', args[4] as () => void); return false; } };

        h.render({ hiddenIds: new Set([2]), sectionExcludedIds: new Set([42]), extraSectionPlanes: [{ axis: 'side', position: 50, enabled: true }] });

        assert.deepEqual(merged, [[pieces, coverage]]);
        assert.deepEqual(woken, ['visibility', 'passes']);
        assert.equal(fields._lastHadPartialSources, true);
        assert.deepEqual(fields._sectionExcludedIds, new Set([42]));
        assert.equal((fields._activePickExtraPlanes as unknown[]).length, 1);
    } finally {
        h.renderer.destroy();
    }
});

it('resolves reflections before TAA and discards reflected history on disable (#13207)', async () => {
    for (const samples of [1, 4]) {
        const h = makeHarness(true, samples);
        h.renderer['pipeline'] = null;
        h.renderer['device'].init = async () => { /* device stub already initialized */ };
        h.renderer['overlays'].init = () => { /* no browser text atlas */ };
        try {
            h.renderer.setRasterResolveOptions({ reflections: true, temporalAA: true });
            await h.renderer.init();
            assert.ok(h.renderer.loadGeometry([triangle(1, GREY)]).ok);
            h.render();
            const find = (label: string) => h.stats.renderPasses.find(p => p.descriptor.label === label);
            const reflected = find('Raster reflections');
            const temporal = find('Raster temporal AA');
            assert.ok(reflected && temporal);
            const main = h.stats.renderPasses.find(record => record.descriptor.depthStencilAttachment);
            assert.ok(main);
            const [, surface] = main.descriptor.colorAttachments;
            assert.ok(surface);
            assert.equal(surface.storeOp, 'store', 'retain material roughness even with separation lines off');
            assert.equal(Array.from(reflected.groups.get(0)!.entries).find(e => e.binding === 3)?.resource, surface.view);
            const [output] = reflected.descriptor.colorAttachments;
            assert.ok(output);
            assert.equal(Array.from(temporal.groups.get(0)!.entries)[0].resource, output.view);
            h.renderer.setRasterResolveOptions({ exposureEv: 1 });
            h.render();
            assert.equal(h.stats.textures.filter(t => t.label === 'Raster reflections').length, 1);
            h.renderer.setRasterResolveOptions({ reflections: false });
            assert.ok(h.stats.destroyedTextures.includes('Raster reflections'));
            assert.equal(h.stats.destroyedTextures.filter(t => t === 'Raster temporal color').length, 2);
            h.stats.renderPasses.length = 0;
            h.render();
            assert.ok(find('Raster temporal AA'));
            assert.equal(find('Raster reflections'), undefined);
        } finally {
            h.renderer.destroy();
        }
    }
});

it('#12435 allocates and resolves floating-point scene colour only when enabled', async () => {
    for (const [rasterHdr, sampleCount] of [[false, 1], [false, 4], [true, 1], [true, 4]] as const) {
        const h = makeHarness(rasterHdr, sampleCount);
        h.renderer['pipeline'] = null;
        h.renderer['device'].init = async () => { /* stub is already initialized */ };
        h.renderer['overlays'].init = () => { /* skip the browser-only text atlas */ };
        try {
            await h.renderer.init();
            assert.equal(h.renderer.loadGeometry([triangle(1, GREY)]).ok, true);
            for (let frame = 0; frame < 2; frame++) {
                const firstPass = h.stats.renderPasses.length;
                h.render();
                const canvas = h.stats.canvasViews[frame];
                assert.ok(canvas, 'frame acquires a canvas view');
                const passes = h.stats.renderPasses.slice(firstPass);
                const main = passes.find(record => record.descriptor.depthStencilAttachment);
                assert.ok(main, 'frame encodes a main scene pass');
                const [attachment] = main.descriptor.colorAttachments;
                assert.ok(attachment, 'main pass has a color attachment');
                const target = sampleCount > 1 ? attachment.resolveTarget : attachment.view;
                const resolves = passes.filter(record => record.descriptor.label === 'Raster resolve');
                const textures = h.stats.textures.filter(t => t.label === 'Raster HDR scene');
                assert.equal(textures.length, Number(rasterHdr), 'scene texture is allocated once only for HDR');
                assert.equal(resolves.length, Number(rasterHdr), 'resolve runs once only for HDR');
                if (!rasterHdr) {
                    assert.equal(target, canvas, 'direct path presents the scene to the canvas');
                    continue;
                }
                const [scene] = textures;
                assert.equal(scene.format, 'rgba16float', 'HDR scene texture uses float format');
                const [sceneView] = scene.views;
                assert.ok(sceneView, 'HDR scene texture has a view');
                assert.equal(target, sceneView, 'main pass presents to the HDR scene view');
                const [resolve] = resolves;
                const [output] = resolve.descriptor.colorAttachments;
                const input = resolve.groups.get(0)?.entries;
                const source = input && Array.from(input).find(entry => entry.binding === 0)?.resource;
                assert.notEqual(source, output?.view, 'resolve must sample and write distinct views');
                assert.equal(source, sceneView, 'resolve samples the HDR scene view');
                assert.equal(output?.view, canvas, 'resolve presents to the canvas');
            }
        } finally {
            h.renderer.destroy();
        }
        assert.equal(h.stats.destroyedTextures.filter(label => label === 'Raster HDR scene').length, Number(rasterHdr));
    }
});

it('#13207 temporal AA jitters, accumulates eight samples, then stops and releases its history when disabled', async () => {
    const h = makeHarness(true, 1);
    h.renderer['pipeline'] = null;
    h.renderer['device'].init = async () => { /* stub is already initialized */ };
    h.renderer['overlays'].init = () => { /* skip the browser-only text atlas */ };
    try {
        await h.renderer.init();
        assert.equal(h.renderer.loadGeometry([triangle(1, GREY)]).ok, true);
        h.renderer.setRasterResolveOptions({ temporalAA: true });
        const resolve = h.renderer['rasterResolve']!;
        const camera = h.renderer['camera'];
        const { width, height } = h.renderer['canvas'];
        // Offset a column-major matrix by (x, y) pixels, as a clip-space shift of every vertex.
        const jittered = (m: ArrayLike<number>, [x, y]: readonly number[]) => Array.from(m, (v, i) =>
            i % 4 === 0 ? v + 2 * x / width * m[i + 3] : i % 4 === 1 ? v + 2 * y / height * m[i + 2] : v);
        const near = (a: ArrayLike<number>, b: ArrayLike<number>) => b.length === a.length && Array.from(a).every((v, i) => Math.abs(v - b[i]) <= 1e-5 * Math.max(1, Math.abs(v)));
        const jitters = new Set<string>();
        const rerequested: boolean[] = [];
        for (let frame = 0; frame < 10; frame++) {
            const offset = resolve.jitter();
            jitters.add(offset.join());
            assert.ok(offset[0] !== 0 || offset[1] !== 0, 'every TAA frame is jittered');
            const viewProj = jittered(camera.getViewProjMatrix().m, offset);
            const rteViewProj = jittered(camera.getRelativeToEyeFrame().getViewProjection().m, offset);
            const firstPass = h.stats.renderPasses.length, firstWrite = h.stats.writes.length;
            h.renderer['_renderRequested'] = false;
            h.render();
            rerequested.push(h.renderer['_renderRequested']);
            const meshUniforms = h.stats.writes.slice(firstWrite).filter(({ floats }) => near(viewProj, floats.subarray(0, 16)));
            assert.ok(meshUniforms.length > 0, `frame ${frame} draws with the jittered view-projection`);
            const rte = MESH_UNIFORM_OFFSET.rteViewProj;
            assert.ok(meshUniforms.some(({ floats }) => near(rteViewProj, floats.subarray(rte, rte + 16))), `frame ${frame} jitters the relative-to-eye view-projection too`);
            const passes = h.stats.renderPasses.slice(firstPass);
            const temporal = passes.find(record => record.descriptor.label === 'Raster temporal AA');
            assert.ok(temporal, `frame ${frame} encodes the temporal pass`);
            const [output] = temporal.descriptor.colorAttachments;
            const present = passes.find(record => record.descriptor.label === 'Raster resolve');
            const source = Array.from(present?.groups.get(0)?.entries ?? []).find(entry => entry.binding === 0)?.resource;
            assert.equal(source, output?.view, 'resolve presents the accumulated history, not the raw scene');
        }
        assert.equal(jitters.size, 8, 'eight distinct jitter offsets');
        assert.deepEqual(rerequested, [true, true, true, true, true, true, true, false, false, false], 'a still camera re-renders until eight samples, then idles');
        const history = h.stats.textures.filter(t => t.label === 'Raster temporal color').length;
        assert.ok(history > 0, 'temporal history targets are allocated');
        h.renderer.setRasterResolveOptions({ temporalAA: false });
        assert.equal(h.stats.destroyedTextures.filter(label => label === 'Raster temporal color').length, history, 'disabling TAA destroys the history');
        assert.deepEqual(resolve.jitter(), [0, 0], 'disabled TAA does not jitter');
    } finally {
        h.renderer.destroy();
    }
});

it('init() records its generation, resets the picker, publishes readiness and honours its options (#14129)', async () => {
    const h = makeHarness(true);
    const fields = h.renderer as unknown as Record<string, unknown>;
    const recovery = fields.recovery as { initStartedGeneration: number };
    const initOnce = (options?: { clearDeviceLost?: boolean; publishReady?: boolean }) =>
        (fields.initOnce as (generation: number, o?: typeof options) => Promise<void>).call(h.renderer, fields.initGeneration as number, options);
    const reset = () => Object.assign(fields, { pipeline: null, picker: {}, pickerReady: false, ready: false, deviceLost: true });
    h.renderer['device'].init = async () => { /* device stub already initialized */ };
    h.renderer['overlays'].init = () => { /* no browser text atlas */ };
    try {
        reset();
        await h.renderer.init();
        assert.equal(recovery.initStartedGeneration, fields.initGeneration);
        assert.deepEqual([fields.picker, fields.pickerReady, fields.deviceLost, h.renderer.isReady()], [null, true, false, true]);

        reset();
        await initOnce({ clearDeviceLost: false, publishReady: false });
        assert.deepEqual([fields.deviceLost, fields.ready], [true, false], 'recovery clears and publishes on its own');
    } finally {
        fields.picker = null;
        h.renderer.destroy();
    }
});

// #8564 round 5: section resolution used to persist the visible Gaussian union
// into fit bounds. Exercise the real render/submit path, not just layer callbacks.
for (const action of ['hide', 'remove'] as const) {
    for (const keepSection of [false, true]) {
        it(`#8564 section render preserves model/annotation bounds after ${action}, section=${keepSection}`, async () => {
            const h = makeHarness();
            const fields = h.renderer as unknown as Record<string, unknown>;
            fields.ready = true;
            const layer = fields.gaussianLayer as Record<string, unknown>;
            (layer.slot as Record<string, unknown>).createBackend = async (): Promise<GaussianBackend> => ({
                upstreamReverseZ: true,
                createScene: () => ({ gpuBytes: 64, async replaceRows(_layout: unknown, fill: (writer: { write(): void; copy(): void }) => Promise<unknown>) { await fill({ write() {}, copy() {} }); }, setFilter() {}, encode() {}, destroy() {} }),
            });
            const mesh = triangle(1, GREY);
            mesh.positions = new Float32Array([0, 0, 0, 100, 0, 0, 0, 100, 100]);
            assert.equal(h.renderer.loadGeometry([mesh]).ok, true);
            // Keep the real overlay/bounds facade, stubbing only its GPU renderer.
            (fields.overlays as Record<string, unknown>).section2DOverlayRenderer = new Proxy({}, { get: () => () => undefined });
            h.renderer.setLineOverlay('annotation', new Float32Array([-20, -20, -20, 120, 120, 120]));
            const persistent = structuredClone(h.renderer.getModelBounds());
            assert.deepEqual(persistent, { min: { x: -20, y: -20, z: -20 }, max: { x: 120, y: 120, z: 120 } });
            const camera = h.renderer.getCamera();
            camera.setProjectionMode('orthographic');
            camera.setPosition(-200, 50, 50);
            camera.setTarget(0, 50, 50);
            const attributes = {
                count: 1, positions: new Float32Array([500, 50, 50]), scales: new Float32Array([1, 1, 1]),
                rotations: new Float32Array([1, 0, 0, 0]), colors: new Float32Array([1, 0, 0, 1]),
                opacities: new Float32Array([1]), sphericalHarmonics: new Float32Array(), sphericalHarmonicsDegree: 0 as const,
            };
            const handle = await h.renderer.gaussianSplats.add({ attributes, placement: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }, modelIndex: 0 }, { qualification: 'internal-unqualified' });
            const render = (enabled: boolean) => {
                const before = h.stats.submissions;
                h.render({ sectionPlane: { enabled, axis: 'side', position: 50 } });
                assert.equal(h.stats.submissions, before + 1, 'the actual section frame submits successfully');
            };
            // Reverse-Z orthographic clip depth for a point 700m along +X from
            // this eye: view z=-700, and the public projection must map to [0,1].
            const centreClipDepth = () => {
                const m = camera.getProjMatrix().m;
                return -700 * m[10] + m[14];
            };
            try {
                render(true);
                assert.equal(h.renderer.getSectionPlaneFrames()[0].distance, 250, 'transient slider spans IFC 0..100 plus the visible centre at 500');
                assert.deepEqual(h.renderer.getModelBounds(), persistent, 'section rendering cannot pollute fit bounds or drop annotations');
                assert.deepEqual(camera.getSceneBounds(), persistent, 'persistent camera bounds also retain annotations');
                assert.ok(centreClipDepth() >= 0 && centreClipDepth() <= 1, 'visible centre is inside the rendered near/far interval');
                render(keepSection);
                if (action === 'hide') h.renderer.gaussianSplats.setVisible(handle, false);
                else h.renderer.gaussianSplats.remove(handle);
                render(keepSection);
                assert.equal(h.renderer.getSectionPlaneFrames()[0].distance, 50, 'slider returns to IFC bounds after withdrawal');
                assert.deepEqual(h.renderer.getModelBounds(), persistent, 'fits retain only model/annotation bounds');
                assert.deepEqual(camera.getSceneBounds(), persistent);
                assert.ok(centreClipDepth() < 0, 'withdrawn far centre no longer inflates the rendered depth interval');
                assert.equal(h.renderer.getDiagnostics().errors, 0);
            } finally {
                h.renderer.gaussianSplats.remove(handle);
                h.renderer.destroy();
                await h.settle();
            }
        });
    }
}

describe('canonical render submission result (#6709)', () => {
    it('reports a new submitted frame while preserving render() void behavior', () => {
        const h = makeHarness();
        assert.strictEqual(h.renderer.renderWithResult({ visualEnhancement: { enabled: false } }), true);
        assert.strictEqual(h.stats.submissions, 1, 'the actual render body reached queue.submit');
        assert.strictEqual(h.renderer.render({ visualEnhancement: { enabled: false } }), undefined);
        assert.strictEqual(h.stats.submissions, 2, 'the void API uses that same render body');
    });

    for (const failure of ['uninitialized', 'pipeline', 'collapsed', 'texture', 'encode', 'submit'] as const) {
        it(`reports ${failure} refusal instead of claiming the previous submission`, async () => {
            const h = makeHarness();
            h.render();
            assert.strictEqual(h.stats.submissions, 1, 'seed one genuine canonical submission');
            if (failure === 'uninitialized') h.renderer['device'].destroy();
            if (failure === 'pipeline') h.renderer['pipeline'] = null;
            if (failure === 'collapsed') h.renderer.getCanvas().getBoundingClientRect = () => ({ width: 0, height: 0 } as DOMRect);
            if (failure === 'texture') h.knobs.textureMode = 'null';
            if (failure === 'encode') h.knobs.encodeThrows = true;
            if (failure === 'submit') h.knobs.submitThrows = true;
            const warn = mock.method(console, 'warn', () => {});
            try {
                assert.strictEqual(h.renderer.renderWithResult({ visualEnhancement: { enabled: false } }), false);
                await h.settle();
                assert.strictEqual(h.stats.submissions, 1, 'no new command buffer was submitted');
                assert.strictEqual(h.stats.push, h.stats.pop, 'existing validation scope ownership is preserved');
            } finally { warn.mock.restore(); }
        });
    }

    it('contains pre-encoding restoration failure and recovers through the same path', () => {
        const h = makeHarness();
        const restore = mock.method(sceneOf(h), 'restoreAllEvicted', () => { throw new RangeError('controlled restoration failure'); });
        const warn = mock.method(console, 'warn', () => {});
        try {
            assert.strictEqual(h.renderer.renderWithResult({ restoreEvictedForCapture: true }), false);
            assert.strictEqual(h.stats.submissions, 0);
            assert.strictEqual(h.renderer.getDiagnostics().errors, 1, 'the existing containment reports the error');
            restore.mock.restore();
            assert.strictEqual(h.renderer.renderWithResult({ visualEnhancement: { enabled: false } }), true);
            assert.strictEqual(h.stats.submissions, 1);
        } finally { restore.mock.restore(); warn.mock.restore(); }
    });
});

it('a scene that cannot rebuild its instances sends the renderer to device recovery (#13378)', () => {
    const h = makeHarness();
    const lost: string[] = [];
    h.renderer.onDeviceLost((info) => { lost.push(info.message); });
    assert.equal(h.renderer.isDeviceLost(), false);
    sceneOf(h).reportInstanceRecoveryFailure!(new Error('out of memory'));
    assert.deepEqual(lost, ['out of memory']);
    assert.equal(h.renderer.isDeviceLost(), true);
    h.renderer.destroy();
});

describe('renderer members with no other test (#13378)', () => {
    it('model bounds let go of a cleared point cloud', () => {
        const h = makeHarness();
        assert.ok(h.renderer.loadGeometry([triangle(1, GREY)]).ok);
        const before = structuredClone(h.renderer.getModelBounds());
        assert.ok(before);
        h.renderer.addPointClouds([{ expressId: 42, chunk: {
            pointCount: 1, positions: new Float32Array([900, 0, 0]), bbox: { min: [900, 0, 0], max: [900, 0, 0] },
        } }]);
        assert.notDeepEqual(h.renderer.getModelBounds(), before, 'precondition: the points widened the bounds');
        h.renderer.clearPointClouds();
        assert.deepEqual(h.renderer.getModelBounds(), before);
        h.renderer.destroy();
    });

    it('counts a frame that fails before it encodes as skipped', () => {
        const h = makeHarness();
        const warn = mock.method(console, 'warn', () => {});
        const camera = mock.method(h.renderer.getCamera(), 'getViewProjMatrix', () => { throw new Error('boom in setup'); });
        assert.equal(h.renderer.renderWithResult(), false);
        assert.equal(h.renderer.getDiagnostics().skips, 1);
        camera.mock.restore(); warn.mock.restore();
        h.render();
        assert.equal(h.stats.submissions, 1);
        assert.equal(h.renderer.getDiagnostics().skips, 1);
        h.renderer.destroy();
    });

    it('a new theme repaints the clash colours already shown, and asks for a frame', () => {
        const h = makeHarness();
        assert.ok(h.renderer.loadGeometry([triangle(1, GREY)]).ok);
        const theme = h.renderer['overlayTheme'];
        sceneOf(h).setColorOverrides(new Map([[1, [...theme.clashA]]]), h.renderer['device'].getDevice(), h.renderer['pipeline'] as never);
        h.renderer.consumeRenderRequest();
        h.renderer.setOverlayTheme({ ...theme, clashA: [0, 1, 0, 1] });
        assert.deepEqual(sceneOf(h).getColorOverrides()?.get(1), [0, 1, 0, 1]);
        assert.equal(h.renderer.consumeRenderRequest(), true);
        h.renderer.setOverlayTheme(h.renderer['overlayTheme']);
        assert.equal(h.renderer.consumeRenderRequest(), true, 'also with nothing to repaint');
        h.renderer.destroy();
    });

    it('hands the clash contact lines to the overlays, and clears them', () => {
        const h = makeHarness();
        const shown: unknown[] = [];
        mock.method(h.renderer['overlays'], 'setClashContactLines', (lines: unknown) => { shown.push(lines); });
        const lines = { vertices: new Float32Array([0, 0, 0, 1, 0, 0]) };
        h.renderer.setClashContactLines(lines);
        h.renderer.setClashContactLines(null);
        assert.equal(shown.length, 2);
        assert.equal(shown[0], lines);
        assert.equal(shown[1], null);
        h.renderer.destroy();
    });
});

// #9002: render() is what notes the pick clip, so a cut change moves
// getPickClipRevision() (the viewer's Measure Point Live reading, #8886). A
// capture render's cleared or swapped clip is restored by the next frame, so it
// must not count as a change; a real change around a capture still does.
describe('pick clip revision wiring (#9002)', () => {
    const cut = (distance: number): RenderOptions => ({ sectionPlane: { axis: 'side', position: 50, enabled: true, normal: [0, 1, 0], distance } });

    it('a cut change bumps the revision; the same cut on the next frame does not', () => {
        const h = makeHarness();
        h.render();
        const uncut = h.renderer.getPickClipRevision();
        h.render(cut(2));
        const cutRev = h.renderer.getPickClipRevision();
        assert.ok(cutRev > uncut, 'adding a section kept the revision');
        h.render(cut(2));
        assert.strictEqual(h.renderer.getPickClipRevision(), cutRev, 'an unchanged cut bumped the revision');
        h.render(cut(3));
        assert.ok(h.renderer.getPickClipRevision() > cutRev, 'moving the section kept the revision');
        h.render();
        assert.ok(h.renderer.getPickClipRevision() > cutRev + 1, 'removing the section kept the revision');
    });

    it('a capture render with the clip cleared does not outlive its frame', () => {
        const h = makeHarness();
        h.render(cut(2));
        const before = h.renderer.getPickClipRevision();
        // idsBcfViewpoints captures with the section, extra planes and clip box cleared.
        assert.strictEqual(h.renderer.renderWithResult({ sectionPlane: undefined, restoreEvictedForCapture: true, visualEnhancement: { enabled: false } }), true);
        const during = h.renderer.getPickClipRevision();
        // A pick until the next frame reads through the cleared clip: it must not match the cut's revision.
        assert.notStrictEqual(during, before, 'the capture frame\'s cleared clip shares the cut\'s revision');
        h.render(cut(2));
        assert.strictEqual(h.renderer.getPickClipRevision(), before, 'restoring the cut after a capture left a new revision, ending Live');
        h.render(cut(2));
        assert.strictEqual(h.renderer.getPickClipRevision(), before);
        assert.notStrictEqual(during, before, 'a reading taken during the capture would survive the restore');
    });

    it('pieces read back for a ray stop answering it once the cut changes (#13378)', () => {
        const h = makeHarness();
        h.render(cut(2));
        h.renderer.setReadbackRaycastMeshes([triangle(1, GREY)], { x: 100, y: 100 });
        h.render(cut(2));
        assert.strictEqual(h.renderer.readbackRaycastCovers(100, 100), true, 'precondition: the same view and cut');
        h.render(cut(3));
        assert.strictEqual(h.renderer.readbackRaycastCovers(100, 100), false, 'the new cut exposes other surfaces');
        h.renderer.destroy();
    });

    it('a real cut change across a capture still bumps the revision', () => {
        const h = makeHarness();
        h.render(cut(2));
        const before = h.renderer.getPickClipRevision();
        h.renderer.renderWithResult({ restoreEvictedForCapture: true, visualEnhancement: { enabled: false } });
        const during = h.renderer.getPickClipRevision();
        h.render(cut(3));
        const moved = h.renderer.getPickClipRevision();
        assert.ok(moved !== before && moved !== during, 'a cut moved during the capture reused an earlier revision');
        h.renderer.renderWithResult({ ...cut(3), restoreEvictedForCapture: true, visualEnhancement: { enabled: false } });
        assert.strictEqual(h.renderer.getPickClipRevision(), moved, 'a capture of the same cut moved the revision');
        h.render();
        assert.ok(h.renderer.getPickClipRevision() !== moved, 'removing the cut after a capture kept the revision');
    });
});

// The corner markers belong to the surfaces a pick could hit. Hiding a model or a class, isolating a
// storey, or cutting a section changes those surfaces while the pointer rests, so no new pick runs to
// retire them: render() sees every resolved input and must withdraw them (#12126).
describe('corner markers follow what the frame shows (#12126)', () => {
    const cut = (distance: number): RenderOptions => ({ sectionPlane: { axis: 'side', position: 50, enabled: true, normal: [0, 1, 0], distance } });
    const markers = (renderer: Renderer) => ({ viewKey: renderer.readbackRaycastViewKey(), activeIndex: 0,
        candidates: [{ screen: { x: 10, y: 10 }, position: { x: 0, y: 0, z: 0 }, expressId: 1, distancePx: 1 }] });
    const drawn = (h: Harness, options: RenderOptions) => {
        const channel = h.renderer.cornerMarkers;
        h.render(options);
        channel.set(markers(h.renderer));
        assert.ok(channel.get(), 'the markers are published');
        return channel;
    };

    it('hiding entities (a model or a class resolves to these ids) withdraws them', () => {
        const h = makeHarness();
        const channel = drawn(h, {});
        h.render({ hiddenIds: new Set([1]) });
        assert.strictEqual(channel.get(), null);
    });

    it('isolating (a storey resolves to these ids) withdraws them', () => {
        const h = makeHarness();
        const channel = drawn(h, {});
        h.render({ isolatedIds: new Set([2]) });
        assert.strictEqual(channel.get(), null);
    });

    it('a section cut withdraws them', () => {
        const h = makeHarness();
        const channel = drawn(h, {});
        h.render({ sectionPlane: { axis: 'side', position: 50, enabled: true, normal: [0, 1, 0], distance: 2 } });
        assert.strictEqual(channel.get(), null);
    });

    it('a capture frame with another clip, and the return from it, keep them', () => {
        const h = makeHarness();
        const channel = drawn(h, cut(2));
        h.renderer.renderWithResult({ sectionPlane: undefined, restoreEvictedForCapture: true, visualEnhancement: { enabled: false } });
        assert.ok(channel.get(), 'a screenshot capture withdrew the markers');
        h.render(cut(2));
        assert.ok(channel.get(), 'returning from a capture withdrew the markers');
        h.render(cut(3));
        assert.strictEqual(channel.get(), null, 'a real cut change after a capture kept them');
    });

    it('an isolation capture frame, and the return from it, keep them', () => {
        const h = makeHarness();
        const channel = drawn(h, { isolatedIds: new Set([1, 2]) });
        h.renderer.renderWithResult({ isolatedIds: new Set([7]), restoreEvictedForCapture: true, visualEnhancement: { enabled: false } });
        assert.ok(channel.get(), 'an isolation capture withdrew the markers');
        h.render({ isolatedIds: new Set([2, 1]) });
        assert.ok(channel.get(), 'returning from an isolation capture withdrew the markers');
        h.render({ isolatedIds: new Set([2]) });
        assert.strictEqual(channel.get(), null, 'a lasting isolate change after a capture kept them');
    });

    it('a frame that changes nothing keeps them', () => {
        const h = makeHarness();
        const options: RenderOptions = { hiddenIds: new Set([1]), isolatedIds: new Set([2]), sectionPlane: { axis: 'side', position: 50, enabled: true, normal: [0, 1, 0], distance: 2 } };
        const channel = drawn(h, options);
        h.render({ ...options, hiddenIds: new Set([1]) });
        assert.ok(channel.get(), 'an identical frame withdrew the markers');
    });
});

describe('render() error-scope balance', () => {
    it('pops the scope on a null-current-texture frame', async () => {
        const h = makeHarness();
        h.knobs.textureMode = 'null';
        h.render();
        await h.settle();
        assert.strictEqual(h.stats.push, 1);
        assert.strictEqual(h.stats.pop, 1);
    });

    it('pops the scope when encoding throws mid-frame, and keeps counts balanced across mixed frames', async () => {
        const h = makeHarness();
        h.knobs.encodeThrows = true;
        h.render();
        await h.settle();
        assert.strictEqual(h.stats.push, 1);
        assert.strictEqual(h.stats.pop, 1);
        assert.strictEqual(h.renderer.getDiagnostics().errors, 1);

        // A throwing frame, a null-texture frame, and normal frames — every
        // pushed scope must be popped exactly once, incl. past the capture
        // window (first 5 renders) where neither is called.
        h.knobs.encodeThrows = false;
        h.knobs.textureMode = 'null';
        h.render();
        h.knobs.textureMode = 'texture';
        for (let i = 0; i < 6; i++) h.render();
        await h.settle();
        assert.strictEqual(h.stats.push, h.stats.pop);
        assert.ok(h.stats.push < 8, 'capture window must stop pushing after the first renders');
    });

    it('logs (not swallows) a popErrorScope rejection and invalidates the context', async () => {
        const h = makeHarness();
        h.knobs.popRejects = true;
        const warn = mock.method(console, 'warn', () => undefined);
        try {
            h.render();
            await h.settle();
            const logged = warn.mock.calls.some((c) =>
                String(c.arguments[0]).includes('popErrorScope rejected'));
            assert.ok(logged, 'rejection must be logged, not silently caught');
        } finally {
            warn.mock.restore();
        }
        // The wrapper marks the context for reconfiguration on loss evidence.
        assert.strictEqual(h.renderer['device']['contextConfigured'], false);
    });

    it('logs the rejection from the null-texture bail-out path too', async () => {
        const h = makeHarness();
        h.knobs.popRejects = true;
        h.knobs.textureMode = 'null';
        const warn = mock.method(console, 'warn', () => undefined);
        try {
            h.render();
            await h.settle();
            const logged = warn.mock.calls.some((c) =>
                String(c.arguments[0]).includes('popErrorScope rejected'));
            assert.ok(logged);
        } finally {
            warn.mock.restore();
        }
    });
});

describe('renderFrame wiring into the frame-setup helpers (#14180)', () => {
    it('begins a diagnostic capture before it sets up the passes, and records them', async () => {
        const h = makeHarness();
        seedBatches(h);
        const pending = h.renderer.captureColorFrame(true);
        h.render();
        const frame = await pending;
        const passes = frame?.metadata?.passes as unknown[] | undefined;
        assert.ok(passes && passes.length > 0, 'the traced encoder lists the passes of the captured frame');
    });

    it('starts GPU timing for the frame when it is switched on', () => {
        const h = makeHarness();
        const device = h.renderer['device'].getDevice();
        const featureless = new Proxy(device, { get: (target, prop) => (prop === 'features' ? new Set() : Reflect.get(target, prop)) });
        (h.renderer['device'] as unknown as Record<string, unknown>).device = featureless;
        h.renderer.setGpuFrameTiming(true);
        assert.equal(h.renderer.getGpuFrameTiming().mode, 'disabled');
        h.render();
        assert.equal(h.renderer.getGpuFrameTiming().mode, 'unsupported', 'the frame asked this device for timing');
    });

    it('ghosts instanced geometry at the default alpha unless the caller sets one', () => {
        const h = makeHarness();
        const alphas: unknown[] = [];
        sceneOf(h).setInstancedGhosting = (_except, _selected, alpha) => { alphas.push(alpha); };
        h.render({ ghostExceptIds: new Set([2]) });
        h.render({ ghostExceptIds: new Set([2]), ghostAlpha: 0.5 });
        assert.deepEqual(alphas, [DEFAULT_GHOST_ALPHA, 0.5]);
    });

    it('logs the section bounds once, on the first frame with a section', (t) => {
        const h = makeHarness();
        seedBatches(h);
        h.renderer.setModelBounds(UNIT_BOUNDS);
        const info = t.mock.method(console, 'info', () => {});
        const logged = () => info.mock.calls.filter(({ arguments: [message] }) => String(message).startsWith('[Section]')).length;
        const sectionPlane = { axis: 'down', position: 50, enabled: true } as const;
        h.render();
        assert.equal(logged(), 0);
        h.render({ sectionPlane });
        assert.equal(logged(), 1);
        h.render({ sectionPlane });
        assert.equal(logged(), 1);
    });

    it('culls the spatial index in model space and the instance pool relative to the eye', () => {
        const h = makeHarness();
        const camera = h.renderer.getCamera();
        camera.setPosition(5000, 20, 9000);
        camera.setTarget(5000, 0, 8900);
        const eyeFrustum = rteFrustum(camera.getRelativeToEyeFrame());
        const modelFrustum = sourceFrustumFromRte(eyeFrustum, camera.getRelativeToEyeFrame().getCameraWorld());
        assert.notDeepEqual(eyeFrustum.planes, modelFrustum.planes, 'precondition: the two frames differ');

        const queried: unknown[] = [], culled: unknown[] = [];
        const pool = { flush() { /* no edits */ }, cull: (_encoder: unknown, view: { planes: unknown }) => { culled.push(view.planes); } };
        Object.assign(sceneOf(h), { getInstancedTemplates: () => [{ poolGroup: 0 }], getGpuInstancePool: () => pool });
        const spatialIndex = { queryFrustum: (frustum: { planes: unknown }) => { queried.push(frustum.planes); return []; } };
        h.render({ enableFrustumCulling: true, spatialIndex: spatialIndex as never });

        assert.deepEqual(queried, [modelFrustum.planes]);
        assert.deepEqual(culled[0], eyeFrustum.planes);
    });

    it('renders through the hosts it built, not through new ones (#14248)', () => {
        const h = makeHarness();
        const fields = h.renderer as unknown as Record<string, object>;
        const reads = { _frameVisibilityHost: 0, _framePassesHost: 0, _frameEncodeHost: 0 };
        for (const name of ['_frameVisibilityHost', '_framePassesHost', '_frameEncodeHost'] as const) {
            fields[name] = new Proxy(fields[name], { get(host, member) { reads[name]++; return Reflect.get(host, member); } });
        }
        try {
            h.render();
            assert.ok(reads._frameVisibilityHost > 0, 'the visibility step reads the cached host');
            assert.ok(reads._framePassesHost > 0, 'the passes step reads the cached host');
            assert.ok(reads._frameEncodeHost > 0, 'the main and post passes read the cached host');
        } finally {
            h.renderer.destroy();
        }
    });

    it('builds its hosts once, and every member keeps reading and writing the live renderer (#14207)', () => {
        const h = makeHarness();
        const fields = h.renderer as unknown as Record<string, unknown>;
        // Members whose renderer field has another name; the rest are called the same.
        const renamed: Record<string, string> = {
            selection: '_selection', selectionHighlight: '_selectionHighlight', visibilityEpochs: '_visibilityEpochs', markerVisibility: '_markerVisibility',
            xrayEpochs: '_xrayEpochs', visibilityVersion: '_visibilityVersion', lastColorOverrideGen: '_lastColorOverrideGen', xrayVersion: '_xrayVersion',
            partialBatchEpoch: '_partialBatchEpoch', lastHadPartialSources: '_lastHadPartialSources', xrayAlpha: '_xrayAlpha', xrayAlphaEpoch: '_xrayAlphaEpoch',
            frameVisibility: '_frameVisibility', pickClipRevision: '_pickClipRevision', loggedSectionBounds: '_loggedSectionBounds', sectionFrameInput: '_sectionFrameInput',
            activePickSection: '_activePickSection', sectionExcludedIds: '_sectionExcludedIds', gpuVisibility: '_gpuVisibility',
            activePickExtraPlanes: '_activePickExtraPlanes', activePickClipBox: '_activePickClipBox',
        };
        const names = ['_frameVisibilityHost', '_framePassesHost', '_frameEncodeHost'];
        const hosts = names.map((name) => fields[name]) as Record<string, unknown>[];
        h.render();
        assert.deepEqual(names.map((name, i) => fields[name] === hosts[i]), [true, true, true]);
        try {
            for (const host of hosts) {
                for (const [member, { get, set, value }] of Object.entries(Object.getOwnPropertyDescriptors(host))) {
                    assert.ok(get || typeof value === 'function', `${member} was copied when the host was built`);
                    if (!get) continue;
                    const field = renamed[member] ?? member;
                    assert.ok(field in fields, `${field} is a renderer field`);
                    const original = fields[field], replacement = {}, written = {};
                    fields[field] = replacement;
                    assert.equal(host[member], replacement, `${member} reads the live field`);
                    if (set) { host[member] = written; assert.equal(fields[field], written, `${member} writes the live field`); }
                    fields[field] = original;
                }
            }
        } finally {
            h.renderer.destroy();
        }
    });
});

describe('renderFrame hands its targets and results from step to step (#13378)', () => {
    /** Answers these pipeline getters instead of the harness's (which has no MSAA). */
    function withPipeline(h: Harness, answers: Record<string, unknown>) {
        const fields = h.renderer as unknown as Record<string, object>;
        fields.pipeline = new Proxy(fields.pipeline, { get: (target, key) => (key in answers ? answers[key as string] : Reflect.get(target, key)) });
    }
    const MSAA_VIEW = { label: 'msaa' } as unknown as GPUTextureView;
    const withMsaa = (h: Harness) => withPipeline(h, { getSampleCount: () => 4, getMultisampleTextureView: () => MSAA_VIEW, getDepthFormat: () => 'depth24plus-stencil8' });
    /** The colour attachment of the frame's (first) main pass, which also writes object ids. */
    const mainColour = (h: Harness) => [...h.stats.renderPasses.find((p) => [...p.descriptor.colorAttachments].length === 2)!.descriptor.colorAttachments][0]!;

    it('draws into the MSAA target, and leaves the resolve to an external layer when there is one', () => {
        const seed = (h: Harness) => {
            sceneOf(h).appendToBatches([triangle(1, GREY), triangle(2, [0.2, 0.4, 0.8, 0.5])], h.renderer['device'].getDevice(), h.renderer['pipeline'] as never, false);
            for (const b of sceneOf(h).getBatchedMeshes()) b.bounds = undefined;
        };
        const alone = makeHarness();
        withMsaa(alone);
        seed(alone);
        alone.render({ clearColor: [0.25, 0.5, 0.75, 1] });
        const { view, resolveTarget, storeOp, clearValue } = mainColour(alone);
        assert.deepEqual(clearValue, { r: 0.25, g: 0.5, b: 0.75, a: 1 });
        assert.equal(view, MSAA_VIEW);
        assert.equal(resolveTarget, alone.stats.canvasViews[0]);
        assert.equal(storeOp, 'discard');

        const h = makeHarness();
        withMsaa(h);
        seed(h);
        const encoded: { stage: unknown; colorView: unknown; resolveTarget: unknown }[] = [];
        h.renderer.setExternalTileLayer({
            supportsStageSplit: true,
            encode: ({ stage, colorView, resolveTarget: resolve }) => { encoded.push({ stage, colorView, resolveTarget: resolve }); return { drawCalls: 5, triangles: 0, resolved: true }; },
            pick: async () => null, getResidentGpuBytes: () => 0, getTriangleCount: () => 0, destroy() {},
        });
        h.render();
        assert.equal(h.renderer.getDiagnostics().lastError, '');
        assert.equal(mainColour(h).resolveTarget, undefined);
        assert.equal(mainColour(h).storeOp, 'store');
        assert.equal(encoded.length, 2);
        assert.deepEqual(encoded.map((e) => e.stage), ['opaque', 'transparent'], 'the opaque stage goes in before the glass, the rest after the pass');
        assert.ok(encoded.every((e) => e.colorView === MSAA_VIEW));
        assert.equal(encoded[0].resolveTarget, undefined);
        assert.equal(encoded[1].resolveTarget, h.stats.canvasViews[0]);
        assert.equal(h.renderer.getFrameStats()!.drawCalls, alone.renderer.getFrameStats()!.drawCalls + 10, 'both stages count');
        alone.renderer.destroy();
        h.renderer.destroy();
    });

    it('follows the canvas layout before it draws, and counts one skip for a frame it cannot draw', () => {
        const h = makeHarness();
        const canvas = h.renderer.getCanvas();
        const device = h.renderer['device'];
        const steps: string[] = [];
        mock.method(h.renderer.getCamera(), 'setAspect', (aspect: number) => { steps.push(`aspect ${aspect}`); });
        mock.method(device, 'configureContext', () => { steps.push(`configure ${canvas.width}x${canvas.height}`); });
        withPipeline(h, { resize: (width: number, height: number) => { steps.push(`resize ${width}x${height}`); } });
        const layout = (width: number, height: number) => { canvas.getBoundingClientRect = () => ({ width, height }) as DOMRect; };

        layout(300, 200);
        h.render();
        assert.deepEqual(steps.slice(0, 3), ['aspect 1.5', 'configure 300x200', 'resize 300x200']);
        assert.equal(h.stats.submissions, 1);
        assert.equal(h.renderer.getDiagnostics().skips, 0);

        layout(300, 5);
        assert.equal(h.renderer.renderWithResult(), false);
        assert.equal(h.renderer.getDiagnostics().skips, 1, 'a collapsed canvas');
        assert.equal(canvas.height, 200, 'keeps the buffer it had');

        layout(300, 200);
        const context = mock.method(device, 'ensureContext', () => false);
        assert.equal(h.renderer.renderWithResult(), false);
        assert.equal(h.renderer.getDiagnostics().skips, 2, 'a context that is not ready');
        assert.equal(h.stats.submissions, 1);
        context.mock.restore();
        h.render({ maxPixelRatio: 0.5 });
        assert.equal(h.stats.submissions, 2);
        assert.deepEqual([canvas.width, canvas.height, h.renderer['pixelRatio']], [150, 100, 0.5]);
        h.renderer.destroy();
    });

    it('gives the overlays this frame\'s bounds and clip, and runs EDL only over points it drew', () => {
        const h = makeHarness();
        h.renderer.setModelBounds(UNIT_BOUNDS);
        h.renderer.addPointClouds([{ expressId: 42, chunk: {
            pointCount: 1, positions: new Float32Array([0, 0, 0]),
            bbox: { min: [0, 0, 0], max: [0, 0, 0] },
        } }]);
        h.renderer.setEdlOptions({ enabled: true });
        type OverlayFrame = { modelBounds: unknown; primaryPlane: { flipped: boolean } | null; clip: { sectionPlane: unknown; clipBox: unknown }; canvasWidth: number };
        const drawn: OverlayFrame[] = [];
        mock.method(h.renderer['overlays'], 'draw', (_pass: unknown, frame: OverlayFrame) => { drawn.push(frame); });
        const clipBox = { enabled: true, min: [-1, -1, -1] as [number, number, number], max: [1, 1, 1] as [number, number, number] };

        h.render({ sectionPlane: { axis: 'down', position: 50, enabled: true, flipped: true }, clipBox, hiddenIds: new Set([42]) });
        assert.equal(h.renderer['postPasses'], null, 'an empty frame builds no post passes');
        assert.deepEqual(drawn[0].modelBounds, h.renderer.getModelBounds());
        assert.equal(drawn[0].primaryPlane?.flipped, true);
        assert.ok(drawn[0].clip.sectionPlane);
        assert.deepEqual(drawn[0].clip.clipBox, clipBox);
        assert.equal(drawn[0].canvasWidth, 256);

        h.render();
        const chain = h.renderer['postPasses'];
        assert.ok(chain, 'drawn points are enough to build them');
        const posted: { edl: unknown; outlineTheme?: unknown }[] = [];
        mock.method(chain, 'encode', (frame: { edl: unknown; outlineTheme?: unknown }) => { posted.push(frame); });
        h.render();
        h.render({ hiddenIds: new Set([42]) });
        assert.deepStrictEqual(posted.map((frame) => frame.edl), [h.renderer['edlOptions'], null]);
        assert.equal(posted[0].outlineTheme, h.renderer['overlayTheme']);
        assert.deepStrictEqual([drawn[1].primaryPlane, drawn[1].clip.sectionPlane, drawn[1].clip.clipBox], [null, null, null]);
        h.renderer.destroy();
    });

    it('keeps the sky pass, and gives the resolve and the outline what the frame drew', () => {
        const h = makeHarness();
        seedBatches(h);
        const environment = { skyEnabled: true };
        h.render({ environment });
        const sky = h.renderer['skyPass'];
        assert.ok(sky);
        const resolved: unknown[][] = [];
        (h.renderer as unknown as Record<string, unknown>).rasterResolve = {
            jitter: () => [0, 0], sceneView: () => ({}), clearColor: (colour: unknown) => colour, submitted: () => false, destroy() {},
            encodeTemporal: (...args: unknown[]) => { resolved.push(args); return undefined; }, encode() {},
        };
        const posted: { selectionOutline: { selected: Mesh[] } }[] = [];
        mock.method(h.renderer['postPasses']!, 'encode', (frame: { selectionOutline: { selected: Mesh[] } }) => { posted.push(frame); });
        const before = h.renderer['_visibilityVersion'];
        h.render({ environment, selectedId: 1, hiddenIds: new Set([3]) });
        assert.equal(h.renderer['skyPass'], sky, 'built once');
        assert.equal(posted[0].selectionOutline.selected.length, 1);
        const [, , , samples, visibilityVersion, , , options, drawnEnvironment] = resolved[0];
        assert.deepEqual([samples, visibilityVersion], [1, before + 1]);
        assert.equal((options as RenderOptions).selectedId, 1);
        assert.equal((drawnEnvironment as { skyEnabled: boolean }).skyEnabled, true);
        h.renderer.destroy();
    });

    it('leaves the MSAA resolve to the splat pass, which continues the main pass\'s targets', () => {
        const draw = (msaa: boolean) => {
            const h = makeHarness();
            if (msaa) withMsaa(h);
            seedBatches(h);
            const layer = h.renderer['gaussianLayer'];
            const encoded: { colorView: unknown; resolveTarget?: unknown; sampleCount: number }[] = [];
            mock.method(layer, 'frameReady', () => true);
            mock.method(layer, 'glassRecorder', () => null);
            mock.method(layer, 'encode', (frame: typeof encoded[number]) => { encoded.push(frame); });
            h.render();
            assert.equal(h.renderer.getDiagnostics().lastError, '');
            const { view, resolveTarget, storeOp } = mainColour(h);
            assert.deepStrictEqual([resolveTarget, storeOp], [undefined, 'store'], 'the main pass keeps its samples');
            assert.equal(encoded.length, 1);
            assert.equal(encoded[0].colorView, view);
            const result = { view, canvas: h.stats.canvasViews[0], ...encoded[0] };
            h.renderer.destroy();
            return result;
        };
        const multi = draw(true);
        assert.equal(multi.view, MSAA_VIEW);
        assert.equal(multi.resolveTarget, multi.canvas);
        assert.equal(multi.sampleCount, 4);
        const single = draw(false);
        assert.equal(single.view, single.canvas);
        assert.equal(single.resolveTarget, undefined);
    });

    it('leaves the MSAA resolve to the splat pass when an external layer draws before it', () => {
        const h = makeHarness();
        withMsaa(h);
        seedBatches(h);
        const encoded: { by: string; colorView: unknown; resolveTarget: unknown }[] = [];
        h.renderer.setExternalTileLayer({
            encode: ({ colorView, resolveTarget }) => { encoded.push({ by: 'tiles', colorView, resolveTarget }); return { drawCalls: 1, triangles: 0, resolved: true }; },
            pick: async () => null, getResidentGpuBytes: () => 0, getTriangleCount: () => 0, destroy() {},
        });
        const layer = h.renderer['gaussianLayer'];
        mock.method(layer, 'frameReady', () => true);
        mock.method(layer, 'glassRecorder', () => null);
        mock.method(layer, 'encode', ({ colorView, resolveTarget }: { colorView: unknown; resolveTarget?: unknown }) => { encoded.push({ by: 'splats', colorView, resolveTarget }); });
        h.render();
        assert.equal(h.renderer.getDiagnostics().lastError, '');
        assert.deepEqual(encoded.map((e) => e.by), ['tiles', 'splats']);
        assert.ok(encoded.every((e) => e.colorView === MSAA_VIEW));
        assert.equal(encoded[0].resolveTarget, undefined, 'the tiles keep the samples the splats blend over');
        assert.ok(h.stats.canvasViews[0]);
        assert.equal(encoded[1].resolveTarget, h.stats.canvasViews[0]);
        h.renderer.destroy();
    });

    it('culls the instances again for the colour view, unless an orthographic frame did and drew no shadows since', () => {
        const h = makeHarness();
        seedBatches(h);
        h.renderer.setModelBounds(UNIT_BOUNDS);
        const culls: string[] = [];
        // The frame's pool: records who culls it, and answers every other call with nothing to draw.
        const pool = new Proxy({} as Record<string | symbol, unknown>, { get: (_target, key) => key === 'cull'
            ? (_encoder: unknown, _params: unknown, _timestamps: unknown, view?: unknown) => { culls.push(view === undefined ? 'colour' : 'shadow'); } : () => undefined });
        const scene = sceneOf(h);
        mock.method(scene, 'getInstancedTemplates', () => [{ poolGroup: 0 }]);
        mock.method(scene, 'getGpuInstancePool', () => pool);
        mock.method(scene, 'setGpuPoolHover', () => {});
        const frame = (mode: 'perspective' | 'orthographic', enabled: boolean) => {
            h.renderer.getCamera().setProjectionMode(mode);
            culls.length = 0;
            h.render({ sunShadows: { enabled } });
            assert.equal(h.renderer.getDiagnostics().lastError, '');
            return [...culls];
        };
        assert.deepEqual(frame('perspective', false), ['colour']);
        assert.deepEqual(frame('orthographic', false), ['colour'], 'the cull ahead of the frame still holds');
        assert.deepEqual(frame('orthographic', true), ['colour', 'shadow', 'colour'], 'the shadow view replaced it');
        h.renderer.destroy();
    });

    it('draws no points, reference images or overlays while a pipeline is parked', () => {
        const h = makeHarness();
        h.renderer.addPointClouds([{ expressId: 42, chunk: {
            pointCount: 1, positions: new Float32Array([0, 0, 0]),
            bbox: { min: [0, 0, 0], max: [0, 0, 0] },
        } }]);
        const drawn: string[] = [];
        mock.method(h.renderer['pointCloudRenderer']!, 'draw', () => { drawn.push('points'); return true; });
        mock.method(h.renderer['referenceImages'], 'draw', () => { drawn.push('images'); });
        mock.method(h.renderer['overlays'], 'draw', () => { drawn.push('overlays'); });
        const fields = h.renderer as unknown as Record<string, unknown>;
        fields.parkedPipeline = { destroy() {} };
        h.render();
        assert.equal(h.stats.submissions, 1);
        assert.deepEqual(drawn, []);
        fields.parkedPipeline = null;
        h.render();
        assert.deepEqual(drawn, ['points', 'images', 'overlays']);
        h.renderer.destroy();
    });

    it('describes the captured frame in a diagnostic capture', async () => {
        const h = makeHarness();
        withMsaa(h);
        seedBatches(h);
        const pending = h.renderer.captureColorFrame(true);
        h.render();
        const metadata = (await pending)?.metadata as { sampleCount: number; useMSAA: boolean; gaussianPass: boolean; viewport: number[]; passes: unknown[]; postpass: { edl: unknown } } | undefined;
        assert.ok(metadata);
        assert.deepEqual([metadata.sampleCount, metadata.useMSAA, metadata.gaussianPass], [4, true, false]);
        assert.deepEqual(metadata.viewport, [0, 0, 256, 256]);
        assert.ok(metadata.passes.length > 0, 'the pass trace recorded before it is kept');
        assert.deepEqual(metadata.postpass.edl, h.renderer['edlOptions']);
        h.renderer.destroy();
    });
});

it('a device promise that reports a loss already latched records it as the replacement loss (#14176)', async () => {
    const h = makeHarness(true);
    const fields = h.renderer as unknown as Record<string, unknown>;
    let lose!: (info: { message: string; reason: string }) => void;
    h.renderer['device'].init = async () => { /* device stub already initialized */ };
    h.renderer['device'].onDeviceLost = (listener) => { lose = listener; };
    h.renderer['overlays'].init = () => { /* no browser text atlas */ };
    try {
        fields.pipeline = null;
        await h.renderer.init();
        // An upload can notice the loss first; the device's own signal then arrives while it is latched.
        fields.deviceLost = true;
        const info = { message: 'reset', reason: 'unknown' };
        lose(info);
        assert.equal((fields.recovery as { replacementLostInfo: unknown }).replacementLostInfo, info);
    } finally {
        h.renderer.destroy();
    }
});

describe('captureColorFrame() lifecycle (#5051 strict GPU evidence)', () => {
    it('cancels a discarded orthographic capture and permits a fresh capture after async validation (#6729)', async () => {
        const h = makeHarness();
        let finish!: (pipeline: GPURenderPipeline) => void;
        h.knobs.visibilityCompilation = new Promise(resolve => { finish = resolve; });
        const pipeline = h.renderer['pipeline']!;
        const module = {} as GPUShaderModule;
        pipeline.visibility.register(OPAQUE_PIPELINE as unknown as GPURenderPipeline, {
            layout: 'auto', vertex: { module, entryPoint: 'vs_main' },
            fragment: { module, entryPoint: 'fs_main', targets: [{ format: 'rgba8unorm' }] },
            depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
        }, mainShaderSource);
        h.renderer.getCamera().setProjectionMode('orthographic');
        try {
            let settled = false;
            const discarded = h.renderer.captureColorFrame();
            void discarded.then(() => { settled = true; });
            h.renderer.consumeRenderRequest(); h.render(); await h.settle();
            assert.equal(h.stats.submissions, 0, 'a compiling frame never submits');
            assert.equal(settled, true, 'an unsubmitted frame must not retain a coalesced capture');
            assert.equal(await discarded, null);
            finish(OPAQUE_PIPELINE as unknown as GPURenderPipeline);
            await pipeline.visibility.prepare(); await h.settle();
            h.renderer.consumeRenderRequest();
            const fresh = h.renderer.captureColorFrame();
            assert.notStrictEqual(fresh, discarded, 'the discarded request cannot absorb a later capture');
            h.render();
            assert.ok(await fresh, 'a validated replacement frame supplies actual readback bytes');
            assert.equal(h.stats.submissions, 1); assert.equal(h.stats.mapAsync, 1);
        } finally { finish(OPAQUE_PIPELINE as unknown as GPURenderPipeline); h.renderer.destroy(); }
    });

    it('coalesces concurrent callers into one bounded next-frame readback', async () => {
        const h = makeHarness();
        const first = h.renderer.captureColorFrame();
        const second = h.renderer.captureColorFrame();
        assert.strictEqual(first, second, 'only one in-flight color capture may allocate GPU readback memory');
        const texturesBefore = h.stats.createdTextures;

        h.renderer.consumeRenderRequest();
        h.render();
        const frame = await first;

        assert.ok(frame, 'the submitted production frame resolves its color copy');
        assert.deepStrictEqual([frame.width, frame.height], [256, 256]);
        assert.strictEqual(h.stats.mapAsync, 1, 'exactly one color buffer is mapped');
        assert.strictEqual(h.stats.createdTextures, texturesBefore, 'capture reuses the canvas texture at every viewport size');
        assert.strictEqual(h.renderer.peekRenderRequest(), false, 'capture reuses the presented frame without scheduling another');
    });

    it('retries a transient context skip but bounds unavailable-frame polling', async () => {
        const h = makeHarness();
        h.knobs.textureMode = 'null';
        const pending = h.renderer.captureColorFrame();

        h.renderer.consumeRenderRequest();
        h.render();
        assert.strictEqual(h.renderer.peekRenderRequest(), true, 'one unavailable canvas texture requests another frame');

        h.knobs.textureMode = 'texture';
        h.renderer.consumeRenderRequest();
        h.render();
        assert.ok(await pending, 'the next submitted production frame resolves actual color bytes');

        const unavailable = makeHarness();
        unavailable.knobs.textureMode = 'null';
        const bounded = unavailable.renderer.captureColorFrame();
        for (let attempt = 0; attempt <= 3; attempt++) {
            unavailable.renderer.consumeRenderRequest();
            unavailable.render();
        }
        assert.strictEqual(await bounded, null, 'three transient retries never create a perpetual requestAnimationFrame loop');
        assert.strictEqual(unavailable.renderer.peekRenderRequest(), false, 'the bounded capture releases its final dirty request');
    });

    it('settles a pending color capture on teardown, device loss, or a contained encode failure', async () => {
        const destroyed = makeHarness();
        const pendingDestroy = destroyed.renderer.captureColorFrame();
        destroyed.renderer.destroy();
        assert.strictEqual(await pendingDestroy, null, 'destroy cannot leave an E2E capture promise suspended');

        const lost = makeHarness();
        const pendingLoss = lost.renderer.captureColorFrame();
        const lossWarn = mock.method(console, 'warn', () => undefined);
        try {
            lost.renderer['handleDeviceLost']({ message: 'driver reset', reason: 'unknown' });
        } finally {
            lossWarn.mock.restore();
        }
        assert.strictEqual(await pendingLoss, null, 'device loss cannot leave an E2E capture promise suspended');

        const inFlight = makeHarness();
        inFlight.knobs.deferMaps = true;
        const pendingInFlightLoss = inFlight.renderer.captureColorFrame();
        inFlight.renderer.consumeRenderRequest();
        inFlight.render();
        assert.strictEqual(inFlight.pendingMaps(), 1, 'the loss lands while the submitted color readback is mapped');
        const warn = mock.method(console, 'warn', () => undefined);
        try {
            inFlight.renderer['handleDeviceLost']({ message: 'driver reset', reason: 'unknown' });
            assert.strictEqual(await pendingInFlightLoss, null, 'device loss settles an already-submitted capture without another frame');
        } finally {
            warn.mock.restore();
            inFlight.settlePendingMaps();
            await inFlight.settle();
        }
        const failed = makeHarness();
        failed.knobs.encodeThrows = true;
        const pendingFailure = failed.renderer.captureColorFrame();
        failed.render();
        assert.strictEqual(await pendingFailure, null, 'a contained render failure cannot publish partial color evidence');

        const submitFailure = makeHarness();
        submitFailure.render(); // Allocate shared frame resources before measuring the readback.
        const beforeReadback = submitFailure.stats.createdBuffers.length;
        submitFailure.knobs.submitThrows = true;
        const pendingSubmitFailure = submitFailure.renderer.captureColorFrame();
        submitFailure.render();
        assert.strictEqual(await pendingSubmitFailure, null, 'a failed submit cannot publish partial color evidence');
        assert.strictEqual(
            submitFailure.stats.createdBuffers.at(-1)!.destroyed,
            1,
            'the current frame readback buffer is freed when queue.submit() throws',
        );
        assert.strictEqual(submitFailure.stats.createdBuffers.length, beforeReadback + 1, 'the assertion observes the color readback, not setup buffers');
    });

    it('settles an unencoded capture when re-initialization tears down the active GPU stack', async () => {
        const h = makeHarness();
        const pending = h.renderer.captureColorFrame();
        h.renderer['device'].init = async () => { throw new Error('replacement init failed'); };

        await assert.rejects(h.renderer.init(), /replacement init failed/);
        assert.strictEqual(await pending, null, 'a failed replacement cannot strand a capture owned by the old stack');
    });
});

describe('destroy() lifecycle', () => {
    it('is idempotent and render() after destroy() is a silent skip', () => {
        const h = makeHarness();
        seedBatches(h);
        h.render();
        assert.doesNotThrow(() => h.renderer.destroy());
        assert.doesNotThrow(() => h.renderer.destroy());
        const skipsBefore = h.renderer.getDiagnostics().skips;
        assert.doesNotThrow(() => h.render());
        assert.strictEqual(h.renderer.getDiagnostics().skips, skipsBefore + 1);
        assert.strictEqual(h.renderer.getDiagnostics().errors, 0);
    });

    it('destroy() frees batch buffers exactly once', () => {
        const h = makeHarness();
        const { grey, red } = seedBatches(h);
        h.renderer.destroy();
        h.renderer.destroy();
        assert.strictEqual((grey.vertexBuffer as unknown as FakeBuffer).destroyed, 1);
        assert.strictEqual((red.vertexBuffer as unknown as FakeBuffer).destroyed, 1);
    });
});

describe('lighting environment bind ordering', () => {
    // Regression: switching the WebGPU "Environment" preset away from Default
    // enables the procedural sky, whose pipeline has an incompatible layout
    // (its own group(0), no group(1)). Drawing the sky invalidates the
    // per-frame lighting group(1) binding on conformant WebGPU
    // implementations; the flat batch loop re-sets only group(0) per batch, so
    // when the env was bound BEFORE the sky pass every non-Default preset drew
    // no geometry ("the model disappears when I change the environment") on
    // strict drivers. The env must be (re)bound at group(1) AFTER the sky pass
    // and BEFORE the first geometry draw.
    it('rebinds the environment at group(1) after the sky draw, before geometry', () => {
        const h = makeHarness();
        seedBatches(h);
        h.stats.commands.length = 0;
        h.render({ environment: { skyEnabled: true, sunDirection: [0.45, 0.83, 0.33] } });

        const cmds = h.stats.commands;
        const firstPipeline = cmds.findIndex((c) => c.op === 'setPipeline');
        // The sky pass's own non-indexed draw — the real boundary the env
        // rebind must clear. Anchoring on this (not just on a setPipeline)
        // is what rejects a rebind issued before the sky actually drew.
        const skyDraw = cmds.findIndex((c) => c.op === 'draw');
        const firstGeometryDraw = cmds.findIndex((c) => c.op === 'drawIndexed');
        assert.ok(firstPipeline >= 0, 'the sky pass must set a pipeline');
        assert.ok(skyDraw > firstPipeline, 'the sky must draw after its pipeline is set');
        assert.ok(firstGeometryDraw > skyDraw, 'geometry must draw after the sky');
        const envBind = cmds.findIndex(
            (c, i) => c.op === 'setBindGroup' && c.index === 1 && i > skyDraw && i < firstGeometryDraw,
        );
        assert.ok(envBind >= 0, 'group(1) must be re-bound after the sky draw and before geometry');
    });

    it('binds the environment at group(1) before geometry with the sky off (Default preset)', () => {
        const h = makeHarness();
        seedBatches(h);
        h.stats.commands.length = 0;
        h.render();

        const cmds = h.stats.commands;
        const firstDraw = cmds.findIndex((c) => c.op === 'drawIndexed');
        assert.ok(firstDraw >= 0, 'geometry must draw');
        const envBind = cmds.findIndex(
            (c, i) => c.op === 'setBindGroup' && c.index === 1 && i < firstDraw,
        );
        assert.ok(envBind >= 0, 'group(1) must be bound before the first geometry draw');
    });

    // #9060: the main layout pads group(2). WebGPU before gpuweb#4946 rejects
    // a draw with any layout slot unbound, empty or not, so every frame was
    // invalid ("No bind group set at group index 2") and nothing rendered.
    for (const skyEnabled of [false, true]) {
        it(`binds the group(2) padding after the sky and before geometry (sky ${skyEnabled ? 'on' : 'off'})`, () => {
            const h = makeHarness();
            seedBatches(h);
            h.stats.commands.length = 0;
            h.render(skyEnabled ? { environment: { skyEnabled: true, sunDirection: [0.45, 0.83, 0.33] } } : {});

            const cmds = h.stats.commands;
            const skyDraw = cmds.findIndex((c) => c.op === 'draw');
            const firstGeometryDraw = cmds.findIndex((c) => c.op === 'drawIndexed');
            assert.ok(firstGeometryDraw >= 0, 'geometry must draw');
            assert.equal(skyDraw >= 0, skyEnabled);
            const paddingBind = cmds.findIndex(
                (c, i) => c.op === 'setBindGroup' && c.index === 2 && i > skyDraw && i < firstGeometryDraw,
            );
            assert.ok(paddingBind >= 0, 'group(2) must be bound before the first geometry draw');
        });
    }
});

describe('visibility epoch drives the batched draw path', () => {
    it('sees an IN-PLACE mutation of the hiddenIds Set (regression: reference-compare epoch)', () => {
        const h = makeHarness();
        const { grey, red } = seedBatches(h);

        const hidden = new Set<number>();
        h.render({ hiddenIds: hidden });
        assert.ok(h.stats.draws.includes(grey.vertexBuffer), 'grey batch draws while nothing is hidden');
        assert.ok(h.stats.draws.includes(red.vertexBuffer));
        assert.strictEqual(visibilityTested(h, grey), false, 'a fully visible batch keeps the discard-free path');

        // Mutate the SAME Set in place: id 1 hides, grey batch {1,2} becomes
        // partially visible. It draws whole from its own buffers and the GPU
        // discards entity 1 (#10264 S2); no sub-batch is cut.
        hidden.add(1);
        h.stats.draws.length = 0;
        h.render({ hiddenIds: hidden });
        assert.ok(h.stats.draws.includes(grey.vertexBuffer), 'partially hidden batch draws from its own buffers');
        assert.strictEqual(visibilityTested(h, grey), true, 'with the per-fragment visibility test');
        assert.ok(h.stats.draws.includes(red.vertexBuffer), 'red batch is unaffected');
        assert.strictEqual(visibilityTested(h, red), false);
        assert.strictEqual(sceneOf(h)['partialBatchCache'].size, 0, 'no sub-batch from the CPU copy');
        assert.deepStrictEqual([...tableImage(h)], [1, 0, 0, 0, 1], 'the table holds this frame\'s hidden id');

        // Mutate in place again: id 2 hides too, the grey batch is now fully
        // hidden — the batched path must notice (no grey geometry at all).
        hidden.add(2);
        h.stats.draws.length = 0;
        h.render({ hiddenIds: hidden });
        const greyIshDraws = h.stats.draws.filter((d) => d !== red.vertexBuffer);
        assert.strictEqual(greyIshDraws.length, 0, 'fully hidden batch must not draw');
    });

    it('does NOT rebuild caches for a fresh Set with identical content', () => {
        const h = makeHarness();
        seedBatches(h);
        h.render({ hiddenIds: new Set([1]) });
        const version = h.renderer['_visibilityVersion'];
        const buffersAfterFirst = h.stats.createdBuffers.length;

        h.render({ hiddenIds: new Set([1]) });
        assert.strictEqual(h.renderer['_visibilityVersion'], version, 'same content, new reference: no epoch bump');
        assert.strictEqual(h.stats.createdBuffers.length, buffersAfterFirst, 'nothing reallocated');
    });

    it('treats empty hidden set, undefined, and null isolation as the same no-filter state', () => {
        const h = makeHarness();
        seedBatches(h);
        h.render({});
        const version = h.renderer['_visibilityVersion'];
        h.render({ hiddenIds: new Set() });
        h.render({ hiddenIds: undefined, isolatedIds: null });
        h.render({ isolatedIds: undefined });
        assert.strictEqual(h.renderer['_visibilityVersion'], version);
    });

    it('hide -> show-all -> same set -> different set: no sub-batch, and the table is written once per change (#10264 S2)', () => {
        const h = makeHarness();
        const { grey } = seedBatches(h);
        const writes = () => h.stats.writes.filter((w) => w.buffer === sectionExclusions(h.renderer['device'].getDevice()).visibility).length;
        const steps: Array<[RenderOptions, boolean, number[]]> = [
            [{ hiddenIds: new Set([1]) }, true, [1, 0, 0, 0, 1]],
            [{ hiddenIds: new Set([1]) }, true, [1, 0, 0, 0, 1]],
            [{}, false, [0, 0, 0, 0]],
            [{ hiddenIds: new Set([2]) }, true, [1, 0, 0, 0, 2]],
            [{ isolatedIds: new Set([2]) }, true, [0, 1, 1, 0, 2]],
        ];
        let expectedWrites = writes();
        let last: number[] | null = null;
        for (const [options, tested, image] of steps) {
            h.stats.draws.length = 0;
            h.render(options);
            assert.ok(h.stats.draws.includes(grey.vertexBuffer));
            assert.strictEqual(visibilityTested(h, grey), tested, JSON.stringify(image));
            assert.deepStrictEqual([...tableImage(h)], image);
            if (last === null || last.join() !== image.join()) expectedWrites++;
            last = image;
            assert.strictEqual(writes(), expectedWrites, 'an unchanged frame uploads nothing');
            assert.strictEqual(sceneOf(h)['partialBatchCache'].size, 0);
        }
    });
});

describe('a partly visible batch is drawn whole, so residency keeps it like any drawn batch (#9034, #10264 S2)', () => {
    const lastDrawn = (h: Harness, batch: BatchedMesh) => sceneOf(h)['lastDrawnFrame'].getAnyUse(batch.id);
    const frame = (h: Harness) => sceneOf(h)['residencyFrame'];
    const IDLE_FRAMES = 100; // well past MIN_EVICTION_AGE_FRAMES (30)

    for (const [label, filter] of [
        ['hide', { hiddenIds: new Set([1, 3]) }],
        ['isolate', { isolatedIds: new Set([2]) }],
    ] as const) {
        it(`${label}: the partially visible batch stays drawn and GPU-resident; the undrawn batch still ages out`, () => {
            const h = makeHarness();
            const { grey, red } = seedBatches(h);
            const scene = sceneOf(h);
            scene.setGpuResidencyBudget(1); // everything is over budget
            for (let i = 0; i < IDLE_FRAMES; i++) h.render(filter);

            assert.strictEqual(scene['partialBatchCache'].size, 0, 'no sub-batch');
            assert.notStrictEqual(grey.gpuResident, false, 'its own buffers are read every frame');
            assert.strictEqual(lastDrawn(h, grey), frame(h));
            assert.strictEqual(visibilityTested(h, grey), true);
            assert.strictEqual(red.gpuResident, false, 'a batch that is truly not drawn is still evicted');
            assert.strictEqual(lastDrawn(h, red), undefined);
        });
    }

    it('a GPU-evicted batch revealed partly is rebuilt through the queue, then drawn whole under the test, never as a subset', () => {
        const h = makeHarness();
        const { grey } = seedBatches(h);
        const scene = sceneOf(h);
        scene.setGpuResidencyBudget(1);
        for (let i = 0; i < 40; i++) h.render({ hiddenIds: new Set([1, 2, 3]) });
        assert.strictEqual(grey.gpuResident, false);

        h.render({ hiddenIds: new Set([1, 3]) });
        assert.strictEqual(h.renderer.getFrameStats()?.batchesNotResident, 1, 'missing this frame, and counted');
        assert.strictEqual(scene.hasResidencyRestoreWork(), true, 'its own buffers are asked back');
        assert.strictEqual(scene['partialBatchCache'].size, 0, 'nothing cut from the CPU copy meanwhile');
        scene.setGpuResidencyBudget(Infinity);
        scene.processResidencyRestores(h.renderer['device'].getDevice(), h.renderer['pipeline'] as never, Infinity);
        const rebuilt = scene.getBatchedMeshes().find((b) => b.expressIds.includes(2))!;
        rebuilt.bounds = undefined;
        h.stats.draws.length = 0;
        h.render({ hiddenIds: new Set([1, 3]) });
        assert.ok(h.stats.draws.includes(rebuilt.vertexBuffer));
        assert.strictEqual(visibilityTested(h, rebuilt), true);
    });

    // The dependency the audit recorded (docs/architecture/viewer-cpu-geometry.md,
    // "What breaks when it runs"): with the CPU copy released, a partly hidden
    // batch used to vanish, visible batchmates and shadow included.
    for (const [label, filter] of [
        ['hide', { hiddenIds: new Set([1]) }],
        ['isolate', { isolatedIds: new Set([2]) }],
        ['storey-style isolate across batches', { isolatedIds: new Set([2, 3]) }],
    ] as const) {
        it(`${label} after the CPU geometry is released: visible batchmates still draw and cast, from the batch's own buffers`, () => {
            const h = makeHarness();
            const { grey, red } = seedBatches(h);
            const scene = sceneOf(h);
            h.renderer.setModelBounds(UNIT_BOUNDS);
            scene.releaseGeometryData();
            assert.strictEqual(scene.getMeshDataPieces(2), undefined, 'setup: no CPU pieces left to cut a subset from');
            h.stats.draws.length = 0;
            h.stats.commands.length = 0;
            h.render({ ...filter, sunShadows: { enabled: true } });
            const greyDraws = h.stats.draws.filter((d) => d === grey.vertexBuffer).length;
            assert.strictEqual(greyDraws, 2, 'grey draws in the shadow pass and the colour pass');
            assert.strictEqual(visibilityTested(h, grey), true);
            assert.strictEqual(scene['partialBatchCache'].size, 0);
            const redVisible = 'isolatedIds' in filter ? filter.isolatedIds.has(3) : true;
            assert.strictEqual(h.stats.draws.includes(red.vertexBuffer), redVisible);
            assert.strictEqual(h.renderer.getFrameStats()?.batchesNotResident, 0, 'nothing missing');
        });
    }

    it('when the table cannot hold the sets, a partly visible batch is left out rather than drawn with its hidden entity', () => {
        const h = makeHarness();
        const { grey, red } = seedBatches(h);
        const table = sectionExclusions(h.renderer['device'].getDevice());
        const write = table.writeVisibility.bind(table);
        table.writeVisibility = () => false; // over the device's storage binding limit
        try {
            h.render({ hiddenIds: new Set([1]) });
            assert.ok(!h.stats.draws.includes(grey.vertexBuffer), 'grey would show entity 1 without the test');
            assert.ok(h.stats.draws.includes(red.vertexBuffer), 'a fully visible batch needs no table');
            assert.strictEqual(h.renderer.getFrameStats()?.batchesNotResident, 1, 'reported as missing, not silent');
        } finally {
            table.writeVisibility = write;
        }
    });

    it('a table growth rejected later by out-of-memory is never bound, is not retried, and recovers (#10636)', async () => {
        const h = makeHarness();
        const { grey, red } = seedBatches(h);
        const table = sectionExclusions(h.renderer['device'].getDevice());
        const bound = table.visibility as unknown as { size: number; destroyed: number };
        // Each growth's two scopes settle only when the test says so: WebGPU
        // reports createBuffer OOM through the scope, after the call returned.
        // Frame-level scopes settle clean at once.
        const outcomes: Array<(error: GPUError | null) => void> = [];
        h.knobs.scopeOutcome = filter => filter === 'out-of-memory'
            ? new Promise(resolve => outcomes.push(resolve)) : Promise.resolve(null);
        const settleGrowth = async (memory: GPUError | null) => {
            assert.strictEqual(outcomes.length, 1, 'one growth, one pending out-of-memory scope');
            outcomes.splice(0)[0]!(memory);
            await h.settle();
        };
        const large = (base: number) => new Set([1, ...Array.from({ length: 20_000 }, (_, i) => base + i)]);
        const groupBuffers = () => h.stats.commands.flatMap(c => c.op === 'setBindGroup' && c.index === 3
            ? (c.bindGroup?.entries ?? []).flatMap(e => 'buffer' in e.resource ? [e.resource.buffer as unknown as { size: number; destroyed: number }] : [])
            : []);
        const frame = (options: RenderOptions) => {
            h.stats.draws.length = 0; h.stats.commands.length = 0;
            h.render({ ...options, sunShadows: { enabled: true } });
        };

        // 20k ids outgrow the initial table; growth doubles it.
        const grown = () => h.stats.createdBuffers.filter(b => b.size === 2 * bound.size) as unknown as Array<{ size: number; destroyed: number }>;
        frame({ hiddenIds: large(1000) });
        assert.strictEqual(grown().length, 1, 'one replacement allocated');
        const candidate = grown()[0]!;
        assert.ok(!h.stats.draws.includes(grey.vertexBuffer), 'no colour or shadow draw relies on the unconfirmed table');
        assert.ok(h.stats.draws.includes(red.vertexBuffer), 'fully visible batches still draw');
        assert.ok(groupBuffers().length > 0 && !groupBuffers().includes(candidate), 'the unconfirmed buffer is never in a submitted group');
        assert.strictEqual(bound.destroyed, 0, 'the validated table stays alive and bound');
        h.renderer.consumeRenderRequest();

        await settleGrowth({ message: 'Out of memory' } as GPUError);
        assert.strictEqual(candidate.destroyed, 1, 'the rejected buffer is released');
        assert.strictEqual(table.visibility, bound as unknown as GPUBuffer);
        assert.strictEqual(h.renderer.consumeRenderRequest(), false, 'a rejected growth requests no redraw');

        // Sustained OOM: the same state neither reallocates nor asks for frames.
        for (let i = 0; i < 3; i++) frame({ hiddenIds: large(1000) });
        assert.strictEqual(grown().length, 1, 'a rejected image is not retried');
        assert.strictEqual(outcomes.length, 0);
        assert.ok(!h.stats.draws.includes(grey.vertexBuffer));
        assert.strictEqual(h.renderer.consumeRenderRequest(), false, 'no render loop under sustained OOM');

        // A state that fits the validated table works at once.
        frame({ hiddenIds: new Set([1]) });
        assert.ok(h.stats.draws.includes(grey.vertexBuffer), 'recovered with a smaller image');
        assert.strictEqual(visibilityTested(h, grey), true);
        assert.strictEqual(h.renderer.getFrameStats()?.batchesNotResident, 0);

        // A new large state may try once more; a clean outcome is bound and redrawn.
        frame({ hiddenIds: large(50_000) });
        assert.strictEqual(grown().length, 2, 'a new state retries once');
        const retry = grown()[1]!;
        assert.ok(!h.stats.draws.includes(grey.vertexBuffer));
        h.renderer.consumeRenderRequest();
        await settleGrowth(null);
        assert.strictEqual(h.renderer.consumeRenderRequest(), true, 'the confirmed table redraws the frame');
        assert.strictEqual(bound.destroyed, 1, 'the old table is released once replaced');
        frame({ hiddenIds: large(50_000) });
        assert.ok(h.stats.draws.includes(grey.vertexBuffer));
        assert.ok(groupBuffers().includes(retry) && !groupBuffers().includes(bound), 'every group now binds the confirmed table');
        const written = h.stats.gpuBytes.get(retry as never);
        assert.ok(written && new Uint32Array(written.buffer, written.byteOffset, 1)[0] === 20_001, 'the current image was written into the new table');
    });
});

describe('sub-batch residency: a parent drawn only as X-Ray or promotion subsets keeps its CPU pieces (#9050)', () => {
    const IDLE_FRAMES = 100; // well past MIN_EVICTION_AGE_FRAMES (30)
    const device = (h: Harness) => h.renderer['device'].getDevice();
    const pipeline = (h: Harness) => h.renderer['pipeline'] as never;
    const greyOf = (h: Harness) => sceneOf(h).getBatchedMeshes().find((b) => b.expressIds.includes(2))!;
    const subBatchKeys = (h: Harness) => [...sceneOf(h)['partialBatchCacheKeys'].keys()];

    it('a capture still rebuilds an evicted batch it reveals whose subset was not on screen', () => {
        const h = makeHarness();
        const { grey } = seedBatches(h);
        const scene = sceneOf(h);
        scene.setGpuResidencyBudget(1);
        for (let i = 0; i < IDLE_FRAMES; i++) h.render({ hiddenIds: new Set([1, 2]) });
        assert.strictEqual(grey.gpuResident, false);
        h.stats.draws.length = 0;
        h.render({ restoreEvictedForCapture: true });
        assert.notStrictEqual(greyOf(h).gpuResident, false);
        assert.ok(h.stats.draws.includes(greyOf(h).vertexBuffer), 'complete in the capture frame');
    });

    it('a cold parent waiting for its pieces under isolate counts as not resident (#9227)', async () => {
        const h = makeHarness();
        seedBatches(h);
        await coldGrey(h);
        h.render({ isolatedIds: new Set([2]) });
        assert.strictEqual(h.renderer.getFrameStats()?.batchesNotResident, 1, 'its subset is missing this frame');
    });

    it('a full draw and a subset draw of the same parent in one frame keep its own buffers resident, in either order', () => {
        for (const order of ['full-first', 'subset-first'] as const) {
            const h = makeHarness();
            const { grey } = seedBatches(h);
            const scene = sceneOf(h);
            scene.setGpuResidencyBudget(1);
            for (let i = 0; i < IDLE_FRAMES; i++) {
                scene.beginResidencyFrame();
                if (order === 'full-first') { scene.recordBatchDrawn(grey); scene.recordBatchSubsetDrawn(grey); }
                else { scene.recordBatchSubsetDrawn(grey); scene.recordBatchDrawn(grey); }
                scene.enforceGpuBudget();
            }
            assert.notStrictEqual(grey.gpuResident, false, `${order}: the full draw reads the parent buffers`);
        }
    });

    // Shared set-up: grey {1,2} cold (hidden past both passes), provider ready.
    const coldGrey = async (h: Harness) => {
        const scene = sceneOf(h);
        const source = [triangle(1, GREY), triangle(2, GREY), triangle(3, RED)];
        scene.setColdGeometryProvider({ loadMeshesInBounds: async () => source.map((m) => ({ ...m })) });
        await scene.drainColdTier(); // The cold tier is loaded on demand.
        scene.setGpuResidencyBudget(1);
        scene.setHostResidencyBudget(1);
        for (let i = 0; i < 260; i++) h.render({ hiddenIds: new Set([1, 2, 3]) });
        const grey = greyOf(h);
        assert.ok(scene['coldBuckets'].has(grey.colorKey));
        grey.bounds = { min: [-1, -1, -1], max: [2, 2, 2] }; // the disk fetch is by bounds
        return grey;
    };

    it('a cold batch revealed partly, then whole, while its disk fetch is in flight: the full draw gets its GPU rebuild', async () => {
        const h = makeHarness();
        seedBatches(h);
        const scene = sceneOf(h);
        await coldGrey(h);
        h.render({ isolatedIds: new Set([2]) });
        scene.processResidencyRestores(device(h), pipeline(h), Infinity); // disk fetch in flight
        h.render({ hiddenIds: new Set([3]) });                            // grey fully visible now
        await Promise.all(scene['coldRestoresInFlight'].values());
        scene.processResidencyRestores(device(h), pipeline(h), Infinity);
        assert.notStrictEqual(greyOf(h).gpuResident, false, 'the full draw\'s request wins over the earlier subset request');
    });

    it('a subset drawn only as a shadow caster does not qualify its parent for the un-isolate rebuild', () => {
        const h = makeHarness();
        const { grey } = seedBatches(h);
        const scene = sceneOf(h);
        scene.setGpuResidencyBudget(1);
        for (let i = 0; i < IDLE_FRAMES; i++) h.render({ hiddenIds: new Set([1, 2]) });
        assert.strictEqual(grey.gpuResident, false);
        scene.beginResidencyFrame();
        scene.recordBatchSubsetDrawn(grey, false); // the shadow pass cast {2}; the view did not show it
        h.render({});
        assert.strictEqual(greyOf(h), grey, 'not rebuilt synchronously');
        assert.strictEqual(scene.hasResidencyRestoreWork(), true);
        assert.ok(scene.getMeshDataPieces(2)?.length, 'its pieces still count as used');
    });

    it('an evicted batch whose subset was NOT on screen is still restored through the time-sliced queue', () => {
        const h = makeHarness();
        const { grey } = seedBatches(h);
        const scene = sceneOf(h);
        scene.setGpuResidencyBudget(1);
        for (let i = 0; i < IDLE_FRAMES; i++) h.render({ hiddenIds: new Set([1, 2]) });
        assert.strictEqual(grey.gpuResident, false);
        h.render({});
        assert.strictEqual(greyOf(h), grey, 'not rebuilt synchronously');
        assert.strictEqual(scene.hasResidencyRestoreWork(), true);
    });

    describe('a fully visible batch drawn only as X-Ray alpha or promotion sub-batches (#9136)', () => {
        // Grey {1, 2} resolves to two alphas: {1} faded, {2} native. Red {3} stays uniform.
        const XRAY = { transparencyOverrides: new Map([[1, 0.18]]) } as const;
        const TRANSPARENT: [number, number, number, number] = [0.2, 0.4, 0.8, 0.4];
        /** Count every rebuild of the batch holding `expressId`, synchronous or queued: both go through rebuildEvicted. */
        const countRebuilds = (scene: Scene, expressId: number): { n: number } => {
            const residency = scene['subsetResidency'];
            const rebuild = residency.rebuildEvicted.bind(residency);
            const count = { n: 0 };
            residency.rebuildEvicted = ((...args: Parameters<typeof rebuild>) => {
                if (args[1].expressIds.includes(expressId)) count.n++;
                return rebuild(...args);
            }) as typeof rebuild;
            return count;
        };
        /** The sub-batches cut from `batch`, by slot. */
        const subBatchesOf = (h: Harness, batch: BatchedMesh): BatchedMesh[] => subBatchKeys(h)
            .filter((k) => k.startsWith(`${batch.colorKey}:${batch.id}:`))
            .map((k) => sceneOf(h)['partialBatchCache'].get(sceneOf(h)['partialBatchCacheKeys'].get(k)!) as BatchedMesh);
        /** Seed glass {4, 5}: natively transparent, with {4} carrying a promoting override. */
        const seedGlass = (h: Harness): BatchedMesh => {
            const scene = sceneOf(h);
            scene.appendToBatches([triangle(4, TRANSPARENT), triangle(5, TRANSPARENT)], device(h), pipeline(h), false);
            const glass = scene.getBatchedMeshes().find((b) => b.expressIds.includes(4))!;
            glass.bounds = undefined;
            scene.setColorOverrides(new Map([[4, [1, 0, 0, 1]]]), device(h), pipeline(h));
            return glass;
        };
        /** One frame plus the app loop's restore drain, the way the viewer drives it. */
        const frame = (h: Harness, options: RenderOptions) => {
            h.render(options);
            sceneOf(h).processResidencyRestores(device(h), pipeline(h), Infinity);
        };

        it('X-Ray alpha split: the parent\'s own buffers are evicted, both alpha groups keep drawing, nothing asks for a GPU rebuild', () => {
            const h = makeHarness();
            const { grey, red } = seedBatches(h);
            const scene = sceneOf(h);
            scene.setGpuResidencyBudget(1);
            const rebuilds = countRebuilds(scene, 1);
            for (let i = 0; i < IDLE_FRAMES; i++) h.render(XRAY);

            assert.strictEqual(grey.gpuResident, false, 'nothing reads the parent buffers, so the GPU tier frees them');
            assert.notStrictEqual(red.gpuResident, false, 'a uniform batch drawn whole keeps its own buffers');
            assert.ok(scene.getMeshDataPieces(1)?.length && scene.getMeshDataPieces(2)?.length, 'the pieces stay warm');
            assert.strictEqual(scene['partialBatchCache'].size, 2, 'one sub-batch per alpha group');
            const subs = [...scene['partialBatchCache'].values()] as BatchedMesh[];
            const drawsBefore = h.stats.draws.length;
            h.render(XRAY);
            const drawn = h.stats.draws.slice(drawsBefore);
            for (const sub of subs) assert.ok(drawn.includes(sub.vertexBuffer), 'each alpha group is still drawn');
            assert.strictEqual(scene.hasResidencyRestoreWork(), false, 'no GPU rebuild is queued');
            assert.strictEqual(rebuilds.n, 0, 'and none happened synchronously');
        });

        it('promotion split: a transparent batch with mixed overrides frees its own buffers, both sub-batches keep drawing', () => {
            const h = makeHarness();
            seedBatches(h);
            const scene = sceneOf(h);
            const glass = seedGlass(h);
            scene.setGpuResidencyBudget(1);
            const rebuilds = countRebuilds(scene, 4);
            for (let i = 0; i < IDLE_FRAMES; i++) frame(h, {});

            assert.strictEqual(glass.gpuResident, false, 'the :promoted and :remaining sub-batches never read the parent buffers');
            assert.ok(scene.getMeshDataPieces(4)?.length && scene.getMeshDataPieces(5)?.length);
            const slots = subBatchKeys(h).filter((k) => k.startsWith(`${glass.colorKey}:${glass.id}`));
            assert.deepStrictEqual(slots.map((k) => k.slice(k.lastIndexOf(':'))).sort(), [':promoted', ':remaining']);
            const drawsBefore = h.stats.draws.length;
            h.render({});
            const drawn = h.stats.draws.slice(drawsBefore);
            for (const slot of slots) {
                const sub = scene['partialBatchCache'].get(scene['partialBatchCacheKeys'].get(slot)!) as BatchedMesh;
                assert.ok(drawn.includes(sub.vertexBuffer), `${slot} is still drawn`);
            }
            assert.strictEqual(rebuilds.n, 0);
            assert.strictEqual(scene.getBatchedMeshes().find((b) => b.expressIds.includes(4)), glass, 'the same shell, never rebuilt');
        });

        it('no thrash: with the app loop draining restores every frame, the parent is evicted once and never rebuilt', () => {
            const h = makeHarness();
            const { grey } = seedBatches(h);
            const scene = sceneOf(h);
            scene.setGpuResidencyBudget(1);
            const rebuilds = countRebuilds(scene, 1);
            const residency = scene['subsetResidency'];
            const noteEvicted = residency.noteEvicted.bind(residency);
            let greyEvictions = 0;
            residency.noteEvicted = ((batch: BatchedMesh) => { if (batch.expressIds.includes(1)) greyEvictions++; noteEvicted(batch); }) as typeof noteEvicted;
            let evictedAt = -1;
            for (let i = 0; i < 3 * IDLE_FRAMES; i++) {
                frame(h, XRAY);
                if (evictedAt < 0 && grey.gpuResident === false) evictedAt = i;
                if (evictedAt >= 0) {
                    assert.strictEqual(greyOf(h), grey, `frame ${i}: the evicted shell was replaced by a rebuild`);
                    assert.strictEqual(grey.gpuResident, false, `frame ${i}: the parent buffers came back`);
                }
            }
            assert.ok(evictedAt >= 0, 'the parent was evicted');
            assert.strictEqual(greyEvictions, 1, 'evicted exactly once');
            assert.strictEqual(rebuilds.n, 0, 'never rebuilt, neither synchronously nor through the queue');
        });

        it('a cold parent under X-Ray gets its pieces back, not its GPU buffers, and then splits', async () => {
            const h = makeHarness();
            seedBatches(h);
            const scene = sceneOf(h);
            await coldGrey(h);
            const rebuilds = countRebuilds(scene, 1);
            h.render(XRAY);
            assert.ok(scene['subsetResidency'].warmOnly.has(greyOf(h).colorKey), 'queued for its pieces only');
            scene.processResidencyRestores(device(h), pipeline(h), Infinity);
            await Promise.all(scene['coldRestoresInFlight'].values());
            scene.processResidencyRestores(device(h), pipeline(h), Infinity);
            assert.ok(scene.getMeshDataPieces(1)?.length && scene.getMeshDataPieces(2)?.length, 'warm again');
            assert.strictEqual(rebuilds.n, 0, 'no parent GPU rebuild');
            const grey = greyOf(h);
            assert.strictEqual(grey.gpuResident, false);
            grey.bounds = undefined;
            const drawsBefore = h.stats.draws.length;
            h.render(XRAY);
            const subs = subBatchesOf(h, grey);
            assert.strictEqual(subs.length, 2, 'one sub-batch per alpha group');
            const drawn = h.stats.draws.slice(drawsBefore);
            for (const sub of subs) assert.ok(drawn.includes(sub.vertexBuffer), 'each alpha group draws from the restored pieces');
            scene.processResidencyRestores(device(h), pipeline(h), Infinity);
            assert.strictEqual(rebuilds.n, 0);
            assert.strictEqual(greyOf(h), grey);
        });

        it('a cold transparent batch with mixed promotion gets its pieces back, not its GPU buffers', async () => {
            const h = makeHarness();
            seedBatches(h);
            const scene = sceneOf(h);
            let glass = seedGlass(h);
            scene.setColorOverrides(new Map(), device(h), pipeline(h)); // no split while it goes cold
            const source = [triangle(1, GREY), triangle(2, GREY), triangle(3, RED), triangle(4, TRANSPARENT), triangle(5, TRANSPARENT)];
            scene.setColdGeometryProvider({ loadMeshesInBounds: async () => source.map((m) => ({ ...m })) });
            await scene.drainColdTier(); // The cold tier is loaded on demand.
            scene.setGpuResidencyBudget(1);
            scene.setHostResidencyBudget(1);
            for (let i = 0; i < 260; i++) h.render({ hiddenIds: new Set([1, 2, 3, 4, 5]) });
            glass = scene.getBatchedMeshes().find((b) => b.expressIds.includes(4))!;
            assert.ok(scene['coldBuckets'].has(glass.colorKey), 'glass went cold while hidden');
            glass.bounds = { min: [-1, -1, -1], max: [2, 2, 2] }; // the disk fetch is by bounds
            scene.setColorOverrides(new Map([[4, [1, 0, 0, 1]]]), device(h), pipeline(h));
            const rebuilds = countRebuilds(scene, 4);
            h.render({ hiddenIds: new Set([1, 2, 3]) });
            assert.ok(scene['subsetResidency'].warmOnly.has(glass.colorKey), 'queued for its pieces only');
            scene.processResidencyRestores(device(h), pipeline(h), Infinity);
            await Promise.all(scene['coldRestoresInFlight'].values());
            scene.processResidencyRestores(device(h), pipeline(h), Infinity);
            assert.ok(scene.getMeshDataPieces(4)?.length && scene.getMeshDataPieces(5)?.length, 'warm again');
            glass = scene.getBatchedMeshes().find((b) => b.expressIds.includes(4))!;
            glass.bounds = undefined;
            const drawsBefore = h.stats.draws.length;
            h.render({ hiddenIds: new Set([1, 2, 3]) });
            const subs = subBatchesOf(h, glass);
            assert.strictEqual(subs.length, 2, ':promoted and :remaining');
            const drawn = h.stats.draws.slice(drawsBefore);
            for (const sub of subs) assert.ok(drawn.includes(sub.vertexBuffer));
            scene.processResidencyRestores(device(h), pipeline(h), Infinity);
            assert.strictEqual(rebuilds.n, 0, 'no parent GPU rebuild');
            assert.strictEqual(glass.gpuResident, false);
        });

        it('X-Ray still on but the batch no longer splits: rebuilt and drawn whole on that frame, its alpha slots retired', () => {
            const h = makeHarness();
            const { grey } = seedBatches(h);
            const scene = sceneOf(h);
            scene.setGpuResidencyBudget(1);
            for (let i = 0; i < IDLE_FRAMES; i++) h.render(XRAY);
            assert.strictEqual(grey.gpuResident, false);
            const oldSubs = subBatchesOf(h, grey);
            assert.strictEqual(oldSubs.length, 2);
            h.stats.draws.length = 0;
            h.render({ transparencyOverrides: new Map([[3, 0.18]]) }); // grey uniform again; X-Ray stays active
            const rebuilt = greyOf(h);
            assert.notStrictEqual(rebuilt, grey);
            assert.notStrictEqual(rebuilt.gpuResident, false);
            assert.ok(h.stats.draws.includes(rebuilt.vertexBuffer), 'drawn whole on the transition frame');
            assert.ok(!scene['residencyRestoreQueue'].has(rebuilt.colorKey));
            assert.deepStrictEqual(subBatchesOf(h, grey), [], 'the old alpha slots are gone');
            for (const sub of oldSubs) assert.strictEqual((sub.vertexBuffer as unknown as FakeBuffer).destroyed, 1);
        });

        it('X-Ray cleared: the evicted parent is rebuilt and drawn on the transition frame', () => {
            const h = makeHarness();
            const { grey } = seedBatches(h);
            const scene = sceneOf(h);
            scene.setGpuResidencyBudget(1);
            for (let i = 0; i < IDLE_FRAMES; i++) h.render(XRAY);
            assert.strictEqual(grey.gpuResident, false);
            h.stats.draws.length = 0;
            h.render({});
            const rebuilt = greyOf(h);
            assert.notStrictEqual(rebuilt, grey);
            assert.notStrictEqual(rebuilt.gpuResident, false, 'rebuilt in the transition frame');
            assert.ok(h.stats.draws.includes(rebuilt.vertexBuffer), 'drawn whole in the transition frame');
            assert.ok(!scene['residencyRestoreQueue'].has(rebuilt.colorKey));
        });

        it('an evicted batch that cannot be partitioned is restored whole under X-Ray, not left waiting for pieces', () => {
            const h = makeHarness();
            const { grey } = seedBatches(h);
            const scene = sceneOf(h);
            scene.setGpuResidencyBudget(1);
            for (let i = 0; i < IDLE_FRAMES; i++) h.render({ hiddenIds: new Set([1, 2]) }); // grey undrawn: evicted, still warm
            assert.strictEqual(grey.gpuResident, false);
            scene.canPartitionBatch = () => false; // e.g. a colour-merged piece
            frame(h, XRAY);
            assert.ok(!scene['subsetResidency'].warmOnly.has(grey.colorKey), 'no pieces-only restore for a warm batch');
            const rebuilt = greyOf(h);
            assert.notStrictEqual(rebuilt.gpuResident, false, 'the whole-batch fallback asked for its own buffers back');
            h.stats.draws.length = 0;
            h.render(XRAY);
            assert.ok(h.stats.draws.includes(rebuilt.vertexBuffer), 'drawn whole at the batch-wide alpha');
        });

        it('regression guard: a resident batch that cannot be partitioned still draws whole under X-Ray and keeps its own buffers', () => {
            const h = makeHarness();
            const { grey } = seedBatches(h);
            const scene = sceneOf(h);
            scene.setGpuResidencyBudget(1);
            scene.canPartitionBatch = () => false; // e.g. a colour-merged piece
            const rebuilds = countRebuilds(scene, 1);
            for (let i = 0; i < IDLE_FRAMES; i++) frame(h, XRAY);
            assert.notStrictEqual(grey.gpuResident, false, 'the whole-batch fallback reads its own buffers');
            assert.strictEqual(scene['partialBatchCache'].size, 0);
            assert.strictEqual(rebuilds.n, 0);
        });

        it('with sun shadows on, the shadow pass casts the parent whole, so it stays resident and is never rebuilt', () => {
            const h = makeHarness();
            const { grey } = seedBatches(h);
            const scene = sceneOf(h);
            h.renderer.setModelBounds(UNIT_BOUNDS);
            scene.setGpuResidencyBudget(1);
            const rebuilds = countRebuilds(scene, 1);
            for (let i = 0; i < IDLE_FRAMES; i++) frame(h, { ...XRAY, sunShadows: { enabled: true } });
            assert.notStrictEqual(grey.gpuResident, false, 'the shadow pass reads its own buffers');
            assert.strictEqual(greyOf(h), grey);
            assert.strictEqual(rebuilds.n, 0);
            assert.strictEqual(scene['partialBatchCache'].size, 2, 'the colour pass still splits it');
        });

        describe('follow-ups (#9227)', () => {
            /** The pipeline the colour pass bound for each draw of `vertexBuffer`. */
            const pipelinesOf = (h: Harness, vertexBuffer: GPUBuffer): unknown[] => {
                let bound: unknown = null;
                let draw = 0;
                const out: unknown[] = [];
                for (const c of h.stats.commands) {
                    if (c.op === 'setPipeline') bound = c.pipeline;
                    if (c.op === 'drawIndexed' && h.stats.draws[draw++] === vertexBuffer) out.push(bound);
                }
                return out;
            };
            const evictedUnderXRay = (h: Harness, options: RenderOptions = XRAY) => {
                const { grey } = seedBatches(h);
                sceneOf(h).setGpuResidencyBudget(1);
                for (let i = 0; i < IDLE_FRAMES; i++) h.render(options);
                assert.strictEqual(grey.gpuResident, false);
                const subs = subBatchesOf(h, grey);
                assert.strictEqual(subs.length, 2);
                return { grey, subs };
            };

            it('#9227: a natively transparent parent stands in through the transparent pipeline after un-X-Ray', () => {
                const h = makeHarness();
                const scene = sceneOf(h);
                scene.appendToBatches([triangle(4, TRANSPARENT), triangle(5, TRANSPARENT)], device(h), pipeline(h), false);
                const glass = scene.getBatchedMeshes().find((b) => b.expressIds.includes(4))!;
                glass.bounds = undefined;
                scene.setGpuResidencyBudget(1);
                const X = { transparencyOverrides: new Map([[4, 0.18]]) };
                for (let i = 0; i < IDLE_FRAMES; i++) h.render(X);
                assert.strictEqual(glass.gpuResident, false);
                const subs = subBatchesOf(h, glass);
                assert.strictEqual(subs.length, 2);
                scene['subsetResidency'].rebuildBudgetMs = 0;
                h.stats.draws.length = 0; h.stats.commands.length = 0;
                h.render({});
                for (const sub of subs) assert.deepStrictEqual(pipelinesOf(h, sub.vertexBuffer), [TRANSPARENT_PIPELINE]);
            });
            it('#9227: a stand-in frame keeps the parent eligible for the next frame\'s capped rebuild; no double draw', () => {
                const h = makeHarness();
                const { grey, subs } = evictedUnderXRay(h);
                const scene = sceneOf(h);
                scene['subsetResidency'].rebuildBudgetMs = 0;
                h.render({});
                scene['subsetResidency'].rebuildBudgetMs = 32;
                h.stats.draws.length = 0;
                h.render({});
                const rebuilt = greyOf(h);
                assert.notStrictEqual(rebuilt, grey, 'rebuilt in-frame, not via the queue');
                assert.ok(h.stats.draws.includes(rebuilt.vertexBuffer));
                for (const sub of subs) {
                    assert.ok(!h.stats.draws.includes(sub.vertexBuffer), 'stand-in not drawn beside the rebuild');
                    assert.strictEqual((sub.vertexBuffer as unknown as FakeBuffer).destroyed, 1);
                }
            });
            it('#9227: show-all frees a RESIDENT parent\'s sub-batches at once under a budget', () => {
                const h = makeHarness();
                const { grey } = seedBatches(h);
                const scene = sceneOf(h);
                scene.setGpuResidencyBudget(1);
                h.render({});
                h.render(XRAY);
                assert.notStrictEqual(grey.gpuResident, false, 'still resident: drawn whole a frame ago');
                assert.strictEqual(scene['partialBatchCache'].size, 2);
                h.render({});
                assert.strictEqual(scene['partialBatchCache'].size, 0);
            });
            it('#9227 / #10264 S2: hiding a stand-in element while still evicted draws the stand-ins under the visibility test', () => {
                const h = makeHarness();
                const { grey, subs } = evictedUnderXRay(h);
                const scene = sceneOf(h);
                scene['subsetResidency'].rebuildBudgetMs = 0;
                h.render({});
                h.stats.draws.length = 0;
                h.render({ hiddenIds: new Set([2]) });
                assert.strictEqual(greyOf(h), grey, 'still evicted past the cap');
                for (const sub of subs) {
                    assert.ok(h.stats.draws.includes(sub.vertexBuffer), 'the stand-ins keep the visible element on screen');
                    assert.strictEqual(visibilityTested(h, sub), true, 'and the GPU drops the hidden one from them');
                    assert.strictEqual((sub.vertexBuffer as unknown as FakeBuffer).destroyed, 0, 'not cut again');
                }
                assert.deepStrictEqual(subBatchesOf(h, grey), subs, 'no new subset from the CPU copy');
            });
            it('X-Ray cleared past the rebuild cap: the alpha sub-batches stand in, opaque, until the queue rebuilds the parent', () => {
                const h = makeHarness();
                const { grey, subs } = evictedUnderXRay(h);
                const scene = sceneOf(h);
                scene['subsetResidency'].rebuildBudgetMs = 0;
                for (let frame = 0; frame < 3; frame++) {
                    h.stats.draws.length = 0;
                    h.stats.commands.length = 0;
                    h.render({});
                    assert.strictEqual(greyOf(h), grey, `frame ${frame}: not rebuilt past the cap`);
                    for (const sub of subs) {
                        assert.strictEqual((sub.vertexBuffer as unknown as FakeBuffer).destroyed, 0, `frame ${frame}: kept`);
                        assert.deepStrictEqual(pipelinesOf(h, sub.vertexBuffer), [OPAQUE_PIPELINE], `frame ${frame}: drawn once, at the native alpha`);
                    }
                }
                assert.strictEqual(scene.hasResidencyRestoreWork(), true, 'the rebuild is queued');
                scene.processResidencyRestores(device(h), pipeline(h), Infinity);
                const rebuilt = greyOf(h);
                assert.notStrictEqual(rebuilt, grey);
                for (const sub of subs) assert.strictEqual((sub.vertexBuffer as unknown as FakeBuffer).destroyed, 1, 'freed with the replaced shell');
                h.stats.draws.length = 0;
                h.render({});
                assert.ok(h.stats.draws.includes(rebuilt.vertexBuffer));
                assert.strictEqual(scene['partialBatchCache'].size, 0);
            });

            it('X-Ray cleared while hide stays on, past the cap: the alpha slot sweep keeps the stand-ins', () => {
                const h = makeHarness();
                const hideRed = { hiddenIds: new Set([3]) };
                const { grey, subs } = evictedUnderXRay(h, { ...XRAY, ...hideRed });
                sceneOf(h)['subsetResidency'].rebuildBudgetMs = 0;
                h.stats.draws.length = 0;
                h.render(hideRed);
                assert.strictEqual(greyOf(h), grey);
                for (const sub of subs) {
                    assert.strictEqual((sub.vertexBuffer as unknown as FakeBuffer).destroyed, 0);
                    assert.ok(h.stats.draws.includes(sub.vertexBuffer), 'each alpha group stands in');
                }
            });

            it('stand-ins of a parent that then leaves the view are freed after the eviction age', () => {
                const h = makeHarness();
                const { subs } = evictedUnderXRay(h);
                const scene = sceneOf(h);
                scene['subsetResidency'].rebuildBudgetMs = 0;
                h.render({});
                for (let i = 0; i < IDLE_FRAMES; i++) h.render({ hiddenIds: new Set([1, 2]) });
                for (const sub of subs) assert.strictEqual((sub.vertexBuffer as unknown as FakeBuffer).destroyed, 1);
                assert.strictEqual(scene['partialBatchCache'].size, 0);
                assert.strictEqual(scene['subsetResidency'].parents.size, 0);
            });

            it('a capture under the same X-Ray neither rebuilds the parent nor cuts its alpha sub-batches again', () => {
                const h = makeHarness();
                const { grey, subs } = evictedUnderXRay(h);
                const scene = sceneOf(h);
                const rebuilds = countRebuilds(scene, 1);
                const createdBefore = h.stats.createdBuffers.length;
                h.stats.draws.length = 0;
                h.render({ ...XRAY, restoreEvictedForCapture: true });
                assert.strictEqual(rebuilds.n, 0, 'the capture draws the split from the warm pieces');
                assert.strictEqual(greyOf(h), grey);
                assert.deepStrictEqual(subBatchesOf(h, grey), subs, 'the same sub-batches');
                for (const sub of subs) assert.ok(h.stats.draws.includes(sub.vertexBuffer));
                assert.strictEqual(h.stats.createdBuffers.length, createdBefore, 'no GPU allocation for the capture');
                for (let i = 0; i < IDLE_FRAMES; i++) h.render(XRAY);
                assert.strictEqual(rebuilds.n, 0, 'nothing for the budget to evict again');
            });

            it('a cold parent waiting for its pieces under X-Ray counts as not resident', async () => {
                const h = makeHarness();
                seedBatches(h);
                await coldGrey(h);
                h.render({ ...XRAY, hiddenIds: new Set([3]) });
                assert.ok(sceneOf(h)['subsetResidency'].warmOnly.has(greyOf(h).colorKey), 'waiting for its pieces');
                assert.strictEqual(h.renderer.getFrameStats()?.batchesNotResident, 1, 'missing this frame');
            });
        });

        describe('a transparent batch with mixed promotion that cannot be partitioned draws from its own buffers (#9220, #14772)', () => {
            /** The pipeline of every colour-pass draw from `vertexBuffer`, in order. */
            const pipelinesDrawing = (h: Harness, vertexBuffer: GPUBuffer): unknown[] => {
                const out: unknown[] = [];
                let pipeline: unknown = null;
                let draw = 0;
                for (const c of h.stats.commands) {
                    if (c.op === 'setPipeline') pipeline = c.pipeline;
                    if (c.op === 'drawIndexed' && h.stats.draws[draw++] === vertexBuffer) out.push(pipeline);
                }
                return out;
            };
            const clearFrame = (h: Harness) => { h.stats.draws.length = 0; h.stats.commands.length = 0; };
            /**
             * Glass {4, 5} whose merged piece holds BOTH entities, tagged per vertex, beside a
             * plain piece of {5}: the batch lists 4 and 5, and {4} carries a promoting override.
             * Promoted {4} and remaining {5} would each pull the merged piece in.
             */
            const seedMergedGlass = (h: Harness, extra: MeshData[] = []): BatchedMesh => {
                const scene = sceneOf(h);
                const merged = { ...triangle(4, TRANSPARENT), entityIds: new Uint32Array([4, 5, 5]) } as MeshData;
                scene.appendToBatches([merged, triangle(5, TRANSPARENT), ...extra], device(h), pipeline(h), false);
                const glass = scene.getBatchedMeshes().find((b) => b.expressIds.includes(4))!;
                glass.bounds = undefined;
                assert.deepStrictEqual([...new Set(glass.expressIds)].sort(), [4, 5, ...extra.map((m) => m.expressId)].sort(), 'setup: one batch');
                assert.strictEqual(scene.canPartitionBatch(glass), false, 'setup: a colour-merged piece');
                scene.setColorOverrides(new Map([[4, [1, 0, 0, 1]]]), device(h), pipeline(h));
                return glass;
            };

            it('under geometryReleased, the promoted member draws solid and the rest at its native routing', () => {
                const h = makeHarness();
                seedBatches(h);
                const scene = sceneOf(h);
                const glass = seedGlass(h);
                scene.releaseGeometryData();
                assert.strictEqual(scene.isGeometryDataReleased(), true, 'setup: released');
                clearFrame(h);
                h.render({});
                assert.deepStrictEqual(pipelinesDrawing(h, glass.vertexBuffer), [OPAQUE_PIPELINE, TRANSPARENT_PIPELINE], 'one draw per layer (entity-layers.ts)');
                assert.strictEqual(scene['partialBatchCache'].size, 0, 'no sub-batch asked for: there is no CPU geometry to cut one from');
            });

            it('a colour-merged piece in a fully visible batch is drawn by layers, and the batch keeps its own buffers', () => {
                const h = makeHarness();
                seedBatches(h);
                const scene = sceneOf(h);
                const glass = seedMergedGlass(h);
                assert.strictEqual(glass.indexCount, 6, 'setup: the merged piece and the plain {5}');
                scene.setGpuResidencyBudget(1);
                const rebuilds = countRebuilds(scene, 4);
                for (let i = 0; i < IDLE_FRAMES; i++) frame(h, {});
                clearFrame(h);
                h.render({});
                assert.deepStrictEqual(pipelinesDrawing(h, glass.vertexBuffer), [OPAQUE_PIPELINE, TRANSPARENT_PIPELINE], 'the promoted entity, then the rest');
                assert.strictEqual(scene['partialBatchCache'].size, 0);
                assert.notStrictEqual(glass.gpuResident, false, 'the whole draw reads its own buffers, so they stay');
                assert.strictEqual(scene.getBatchedMeshes().find((b) => b.expressIds.includes(4)), glass, 'never rebuilt');
                assert.strictEqual(rebuilds.n, 0, 'no evict/rebuild cycle');
            });

            it('under hide, a batch with a colour-merged piece is drawn by layers, each under the visibility test (#10264 S2)', () => {
                const h = makeHarness();
                seedBatches(h);
                const scene = sceneOf(h);
                const glass = seedMergedGlass(h, [triangle(6, TRANSPARENT)]);
                clearFrame(h);
                h.render({ hiddenIds: new Set([6]) });
                assert.deepStrictEqual(subBatchKeys(h).filter((k) => k.startsWith(`${glass.colorKey}:${glass.id}`)), [], 'no sub-batch at all');
                assert.strictEqual(scene['partialBatchCache'].size, 0);
                assert.deepStrictEqual(pipelinesDrawing(h, glass.vertexBuffer), [OPAQUE_PIPELINE, TRANSPARENT_PIPELINE], 'the promoted entity, then the rest');
                const layers = h.renderer['entityLayers']['splits'].flatMap((split) => split.layers ?? []);
                assert.deepStrictEqual(layers.map((layer) => [...layer.part.expressIds]), [[4], [5]], 'the lane test drops entity 6');
                for (const { slot } of layers) assert.strictEqual(visibilityTested(h, { ...glass, uniformSlot: slot }), true);
            });

            it('regression guard: a partitionable transparent batch under hide still splits by promotion', () => {
                const h = makeHarness();
                seedBatches(h);
                const scene = sceneOf(h);
                scene.appendToBatches([4, 5, 6].map((id) => triangle(id, TRANSPARENT)), device(h), pipeline(h), false);
                const glass = scene.getBatchedMeshes().find((b) => b.expressIds.includes(4))!;
                glass.bounds = undefined;
                assert.strictEqual(scene.canPartitionBatch(glass), true, 'setup');
                scene.setColorOverrides(new Map([[4, [1, 0, 0, 1]]]), device(h), pipeline(h));
                h.render({ hiddenIds: new Set([6]) });
                const slots = subBatchKeys(h).filter((k) => k.startsWith(`${glass.colorKey}:${glass.id}`));
                assert.deepStrictEqual(slots.map((k) => k.slice(k.lastIndexOf(':'))).sort(), [':promoted', ':remaining']);
            });
        });
    });
});

describe('hydrated selection meshes across renders', () => {
    // #2985. Renderer.createMeshFromData is the only place a MeshData becomes an
    // individual GPU Mesh, and it is what the GPU pick pass indexes into — so a
    // representation item dropped HERE cannot be reported by any pick, however
    // correct picker.ts is. Tested through the real render() + real Scene
    // because the method needs a device; the rest of the pick contract lives in
    // pick-item-id.test.ts.
    it('hydration carries the source geometryItemId onto the individual mesh', () => {
        const ITEM = 4638; // deliberately unlike the expressId below
        const h = makeHarness();
        const scene = sceneOf(h);
        const device = h.renderer['device'].getDevice();
        const withItem = { ...triangle(7, GREY), geometryItemId: ITEM } as MeshData;
        scene.appendToBatches([withItem, triangle(8, RED)], device, h.renderer['pipeline'] as never, false);
        for (const b of scene.getBatchedMeshes()) b.bounds = undefined;

        h.render({ selectedId: 7 });
        const hydrated = scene.getMeshes().filter((m) => m.hydrated && m.expressId === 7);
        assert.strictEqual(hydrated.length, 1, 'selecting the entity hydrates its mesh');
        assert.strictEqual(hydrated[0].geometryItemId, ITEM);

        // And a piece with no item identity leaves the key readable as absent
        // rather than as a plausible id.
        h.render({ selectedId: 8 });
        const plain = scene.getMeshes().filter((m) => m.hydrated && m.expressId === 8);
        assert.strictEqual(plain.length, 1);
        assert.strictEqual(plain[0].geometryItemId, undefined);
    });

    // A colour-merged piece's item id belongs to no single entity in it, so
    // hydration must withhold it exactly as the CPU raycaster does — one click
    // must not answer two ways either side of the pick-mesh budget (#2985).
    //
    // Called DIRECTLY, not through a render: both in-tree callers reach this
    // method via Scene.getMeshDataPieces, which splits a merged piece per
    // entity and — as a side effect of rebuilding the literal, not by any
    // stated rule — carries neither entityIds nor geometryItemId forward. This
    // method is public, so it owns the rule rather than inheriting that
    // accident, and a raw merged MeshData is what tests the rule.
    it('createMeshFromData withholds a colour-merged batch id, matching the CPU raycast', () => {
        const ITEM = 4638;
        const h = makeHarness();
        const scene = sceneOf(h);
        const merged = {
            ...triangle(9, GREY),
            geometryItemId: ITEM,
            entityIds: new Uint32Array([9, 10, 10]),
        } as MeshData;
        h.renderer.createMeshFromData(merged);

        const made = scene.getMeshes().filter((m) => m.expressId === 9);
        assert.strictEqual(made.length, 1, 'the mesh was created');
        assert.strictEqual(made[0].geometryItemId, undefined);

        // Positive control: the same call on an UNMERGED piece does report it,
        // so the assertion above is the merge rule and not a dead field.
        h.renderer.createMeshFromData({ ...triangle(11, GREY), geometryItemId: ITEM } as MeshData);
        const plainItem = scene.getMeshes().filter((m) => m.expressId === 11);
        assert.strictEqual(plainItem.length, 1);
        assert.strictEqual(plainItem[0].geometryItemId, ITEM);
    });

    it('selection thrash: earlier selections are disposed, the current one is kept', () => {
        const h = makeHarness();
        seedBatches(h);
        const scene = sceneOf(h);

        const hydratedFor = (id: number) =>
            scene.getMeshes().filter((m) => m.hydrated && m.expressId === id);

        h.render({ selectedId: 1 });
        assert.strictEqual(hydratedFor(1).length, 1, 'selected entity hydrates an individual mesh');
        const mesh1 = hydratedFor(1)[0];

        h.render({ selectedId: 2 });
        assert.strictEqual(hydratedFor(1).length, 0, 'previous selection is disposed');
        assert.strictEqual((mesh1.vertexBuffer as unknown as FakeBuffer).destroyed, 1);
        assert.strictEqual(hydratedFor(2).length, 1);
        const mesh2 = hydratedFor(2)[0];

        h.render({ selectedId: 3 });
        assert.strictEqual((mesh2.vertexBuffer as unknown as FakeBuffer).destroyed, 1);
        assert.strictEqual(hydratedFor(3).length, 1);

        h.render({});
        assert.strictEqual(scene.getMeshes().filter((m) => m.hydrated).length, 0, 'deselect frees everything');
        for (const buf of h.stats.createdBuffers) {
            assert.ok(buf.destroyed <= 1, 'hydrated mesh buffer double-destroyed');
        }
    });

    it('same express id in two federated models: switching models disposes the other model\'s mesh', () => {
        const h = makeHarness();
        seedBatches(h);
        const scene = sceneOf(h);
        // Two models share express id 42 (federation reuses local ids).
        scene.addMeshData(triangle(42, GREY, 0));
        scene.addMeshData(triangle(42, RED, 1));

        h.render({ selectedId: 42, selectedModelIndex: 0 });
        const model0 = scene.getMeshes().filter((m) => m.hydrated && m.expressId === 42);
        assert.strictEqual(model0.length, 1);
        assert.strictEqual(model0[0].modelIndex, 0);

        // Same express id, different model — the model-0 mesh must be freed
        // (an id-only snapshot would keep it resident and drawing).
        h.render({ selectedId: 42, selectedModelIndex: 1 });
        const hydrated = scene.getMeshes().filter((m) => m.hydrated && m.expressId === 42);
        assert.strictEqual(hydrated.length, 1, 'exactly one model\'s mesh stays hydrated');
        assert.strictEqual(hydrated[0].modelIndex, 1);
        assert.strictEqual((model0[0].vertexBuffer as unknown as FakeBuffer).destroyed, 1);

        h.render({});
        assert.strictEqual(scene.getMeshes().filter((m) => m.hydrated).length, 0);
    });

    // #4382, a follow-up on #2985: RenderOptions.selectedItemId narrows the
    // whole-product highlight to one representation item. End-to-end through
    // the real render() loop (unlike scene-level tests, this also proves
    // index.ts's own selectedMeshes/hydration filtering, not just Scene's).
    it('RenderOptions.selectedItemId hydrates and highlights only the matching representation item', () => {
        const ITEM_A = 301;
        const ITEM_B = 302;
        const h = makeHarness();
        seedBatches(h);
        const scene = sceneOf(h);
        scene.addMeshData({ ...triangle(50, GREY), geometryItemId: ITEM_A } as MeshData);
        scene.addMeshData({ ...triangle(50, GREY), geometryItemId: ITEM_B } as MeshData);

        h.render({ selectedId: 50, selectedItemId: ITEM_A });
        let hydrated = scene.getMeshes().filter((m) => m.hydrated && m.expressId === 50);
        assert.strictEqual(hydrated.length, 1, 'only the item-A piece hydrates');
        assert.strictEqual(hydrated[0].geometryItemId, ITEM_A);
        const itemAMesh = hydrated[0];

        // Switching the item within the SAME still-selected product replaces
        // the highlight cleanly: item A's piece is disposed (not left
        // resident alongside item B's).
        h.render({ selectedId: 50, selectedItemId: ITEM_B });
        hydrated = scene.getMeshes().filter((m) => m.hydrated && m.expressId === 50);
        assert.strictEqual(hydrated.length, 1, 'item A is disposed, only item B hydrates');
        assert.strictEqual(hydrated[0].geometryItemId, ITEM_B);
        assert.strictEqual((itemAMesh.vertexBuffer as unknown as FakeBuffer).destroyed, 1);

        // Dropping selectedItemId (whole product again) is the ordinary path
        // and must be unaffected: both pieces hydrate.
        h.render({ selectedId: 50 });
        hydrated = scene.getMeshes().filter((m) => m.hydrated && m.expressId === 50);
        assert.strictEqual(hydrated.length, 2, 'whole-product selection hydrates every piece');
    });
});

describe('the copies a pick makes of a small model are not drawn (#14925)', () => {
    const GLASS: [number, number, number, number] = [0.5, 0.7, 0.9, 0.3];
    function smallModel(): Harness {
        const h = makeHarness();
        const scene = sceneOf(h);
        scene.appendToBatches([triangle(1, GREY), triangle(2, GREY), triangle(3, GLASS), triangle(4, GLASS)],
            h.renderer['device'].getDevice(), h.renderer['pipeline'] as never, false);
        for (const b of scene.getBatchedMeshes()) b.bounds = undefined;
        h.renderer['pickingManager'].setPicker(new Picker(h.renderer['device'], 256, 256));
        return h;
    }
    const drawn = (h: Harness, options: RenderOptions): { buffers: unknown[]; calls: number } => {
        h.stats.draws.length = 0;
        h.render(options);
        return { buffers: [...h.stats.draws], calls: h.renderer.getFrameStats()!.drawCalls };
    };

    for (const [name, options] of [
        ['glass', {}],
        ['X-Ray', { ghostExceptIds: new Set([2]) }],
        ['X-Ray with a selected element', { ghostExceptIds: new Set([2]), selectedId: 1 }],
        ['X-Ray with hidden elements', { ghostExceptIds: new Set([2]), hiddenIds: new Set([4]) }],
    ] as [string, RenderOptions][]) {
        it(`a frame after a pick draws what it drew before: ${name}`, async () => {
            const h = smallModel();
            drawn(h, options); // makes the highlight of a selected element
            const before = drawn(h, options);
            await h.renderer.pick(10, 10, { hiddenIds: options.hiddenIds });
            assert.ok(sceneOf(h).getMeshes().filter((m) => m.hydrated).length >= 3, 'setup: the pick made its copies');
            assert.deepEqual(drawn(h, options), before);
        });
    }

    it('see-through meshes added by the caller are still drawn beside batches', () => {
        const h = smallModel();
        const own = makeHarness();
        own.renderer.createMeshFromData(triangle(9, GLASS));
        const { hydrated: _copy, ...authored } = sceneOf(own).getMeshes()[0]!;
        const before = drawn(h, {}).calls;
        h.renderer.addMesh(authored);
        const after = drawn(h, {});
        assert.equal(after.calls, before + 1);
        assert.ok(after.buffers.includes(authored.vertexBuffer));
    });

    it('a scene of copies alone, without batches, is still drawn', () => {
        const h = makeHarness();
        h.renderer.createMeshFromData(triangle(9, GLASS));
        assert.equal(drawn(h, {}).calls, 1);
    });
});

describe('drawables outside the RTE eye envelope (#6128)', () => {
    /**
     * One mesh at the camera and one 3,000 km away (a stray element, or a
     * second model on another grid). The far one cannot be represented in the
     * camera's RTE frame; both passes must skip it rather than throw.
     */
    function seedNearAndFar(h: Harness): { near: Mesh; far: Mesh } {
        h.renderer.createMeshFromData(triangle(21, GREY));
        h.renderer.createMeshFromData({ ...triangle(22, RED), origin: [3_000_000, 0, 0] } as MeshData);
        const meshes = sceneOf(h).getMeshes();
        return {
            near: meshes.find((m) => m.expressId === 21)!,
            far: meshes.find((m) => m.expressId === 22)!,
        };
    }

    it('pick() resolves instead of throwing a camera-relative envelope RangeError', async () => {
        const h = makeHarness();
        seedNearAndFar(h);
        const picker = new Picker(h.renderer['device'], 256, 256);
        (h.renderer as unknown as Record<string, unknown>)['picker'] = picker;
        h.renderer['pickingManager'].setPicker(picker);

        assert.strictEqual(await h.renderer.pick(10, 10), null);
        assert.strictEqual(h.stats.mapAsync, 1, 'the pick pass ran to its combined readback (#6881)');
        assert.deepStrictEqual(await h.renderer.pickRect(0, 0, 8, 8), new Set());
    });

    it('still picks supported templates when another instance is outside the source envelope (#12490)', async () => {
        const h = makeHarness();
        const device = h.renderer['device'];
        const scene = sceneOf(h);
        const transform = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
        scene.addInstancedShard(device.getDevice(), {
            carriesItemIds: false,
            templates: [0, 1003742820.7033234].map(x => ({
                positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
                normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
                indices: new Uint32Array([0, 1, 2]),
                origin: [x, 0, 0] as [number, number, number],
            })),
            instances: [
                { templateIndex: 0, entityId: 21, color: GREY, transform },
                { templateIndex: 1, entityId: 22, color: RED, transform },
            ],
        }, 0);
        const [near, unsupported] = scene.getInstancedTemplates();
        assert.equal(unsupported!.canonicalAnchors[0], 1003742820.7033234);

        const picker = new Picker(device, 256, 256);
        h.renderer['pickingManager'].setPicker(picker);
        try {
            // This harness records draw commands and returns an empty GPU readback.
            assert.equal(await h.renderer.pick(10, 10), null);
            assert.equal(h.stats.mapAsync, 1);
            assert.deepEqual(h.stats.draws, [near!.vertexBuffer]);
            h.stats.draws.length = 0;
            assert.deepEqual(await h.renderer.pickRect(0, 0, 8, 8), new Set());
            assert.deepEqual(h.stats.draws, [near!.vertexBuffer]);
        } finally {
            picker.destroy();
        }
    });

    it('the colour frame draws the near mesh, skips the far one, and does not degrade', () => {
        const h = makeHarness();
        const { near, far } = seedNearAndFar(h);
        h.render();
        assert.strictEqual(h.renderer['frameContainedThrow'], false, 'the frame completed');
        assert.ok(h.stats.draws.includes(near.vertexBuffer), 'the near mesh is drawn');
        assert.ok(!h.stats.draws.includes(far.vertexBuffer), 'the far mesh is skipped');
    });
});

function stageDirectSnapshot(renderer: Renderer): object {
    const scene = renderer.getScene(), device = renderer.getGPUDevice(), pipeline = renderer.getPipeline();
    assert.ok(device && pipeline);
    const adoption = scene.adoptSceneSnapshot({
        policy: scene.sceneSnapshotPolicy(), pieceCount: 1, paged: new Uint32Array(),
        nextSplitId: 0, sharedFrameOrigins: [], activeBuckets: [],
        batches: [{
            key: 'flat', color: GREY, modelIndex: 0, vertexBytes: 84,
            expressIds: Uint32Array.of(21), ordinals: Uint32Array.of(0), pieceIndexCounts: Uint32Array.of(3),
            vertexData: new Uint8Array(84), indices: Uint32Array.of(0, 1, 2),
        }],
    }, device, pipeline);
    assert.ok(adoption);
    return adoption;
}

it('#12979 prepares the lazy picker before allowing a direct snapshot commit', async () => {
    const { renderer } = makeHarness();
    renderer['pickerReady'] = true; // GPU setup completed, as it would after init().
    const scene = renderer.getScene(), adoption = stageDirectSnapshot(renderer);
    assert.equal(scene.commitDirectSnapshot?.(adoption), false, 'a fresh renderer starts with no picker');
    assert.equal(await renderer.prepareDirectSnapshotPicking(false), true);
    assert.equal(scene.commitDirectSnapshot?.(adoption), true);
});

it('#12980 a failed GPU lane validation prevents a GPU-only snapshot commit', async () => {
    const { renderer, knobs } = makeHarness();
    renderer['pickerReady'] = true;
    knobs.scopeOutcome = async filter => filter === 'validation' ? { message: 'lane validation refused' } : null;
    const scene = renderer.getScene(), adoption = stageDirectSnapshot(renderer);
    assert.equal(await renderer.prepareDirectSnapshotPicking(false), false);
    assert.equal(scene.commitDirectSnapshot?.(adoption), false);
    assert.equal(scene.hasDirectSnapshot?.(), false);
    scene.abandonSceneSnapshot(adoption);
});

it('#12980 a lost GPU-only snapshot without a rebuild cannot report a successful recovery', async () => {
    const harness = makeHarness();
    const { renderer } = harness;
    renderer['pickerReady'] = true;
    const scene = sceneOf(harness), adoption = stageDirectSnapshot(renderer);
    assert.equal(await renderer.prepareDirectSnapshotPicking(false), true);
    assert.equal(scene.commitDirectSnapshot?.(adoption), true);
    renderer['handleDeviceLost']({ message: 'device lost', reason: 'unknown' });

    for (let attempt = 0; attempt < 2; attempt++) {
        assert.deepEqual(await renderer.recoverDevice(), { ok: false, reason: 'cpu-geometry-released' });
        assert.equal(renderer.isDeviceLost(), true);
    }
    assert.equal(scene.hasDirectSnapshot(), true);
});

it('#12980 a registered host can restore its direct snapshot on the replacement device', async () => {
    const harness = makeHarness();
    const { renderer } = harness;
    renderer['pickerReady'] = true;
    const scene = sceneOf(harness), adoption = stageDirectSnapshot(renderer);
    assert.equal(await renderer.prepareDirectSnapshotPicking(false), true);
    assert.equal(scene.commitDirectSnapshot(adoption), true);
    const originalBuffer = scene.getBatchedMeshes()[0].vertexBuffer;

    const replacement = makeHarness().renderer;
    renderer['initOnce'] = async () => {
        renderer['device'] = replacement['device'];
        renderer['pipeline'] = replacement['pipeline'];
        renderer['pickerReady'] = true;
    };
    async function* retainedBacking() {
        yield [triangle(21, GREY)];
    }
    renderer.setReleasedSceneRebuild(async ({ device, pipeline, isCurrent, requestRender }) => {
        const replay = await replayReleasedGeometry(
            { getScene: () => scene, getGPUDevice: () => device, getPipeline: () => pipeline, requestRender },
            retainedBacking(), { isCurrent },
        );
        return replay.status === 'complete' && replay.meshes === 1;
    });
    renderer['handleDeviceLost']({ message: 'device lost', reason: 'unknown' });

    assert.deepEqual(await renderer.recoverDevice(), { ok: true, omissions: [] });
    assert.equal(renderer.isDeviceLost(), false);
    assert.equal(scene.isGeometryDataReleased(), true);
    assert.equal(scene.getBatchedMeshes().length, 1);
    assert.notEqual(scene.getBatchedMeshes()[0].vertexBuffer, originalBuffer);
});

/**
 * Regression for #1901: an unhandled `AbortError` from `mapAsync` on every
 * click after the GPU device went away.
 *
 * `render()` has always early-returned on a destroyed/lost device; the pick
 * path did not. A pick is a full GPU round trip ending in a `mapAsync`
 * readback, so once the device is gone that readback rejects — and the DOM
 * click/contextmenu handlers that reach here are `async` listeners whose
 * promise nobody awaits, so the rejection escapes unhandled. Not a one-shot
 * teardown race: the picker stays dead, so it fired once per click (three
 * aborts 0.8 s apart in one production session).
 *
 * Every assertion below is on `stats.mapAsync`, not just on the returned
 * value: the fix must short-circuit BEFORE the GPU call. A try/catch around
 * the readback would still report a non-zero count and fail these.
 */
describe('pick path survives a dead GPU device (#1901)', () => {
    /** Wire a REAL Picker into the renderer (init() needs a browser). */
    function installPicker(h: Harness): Picker {
        const picker = new Picker(h.renderer['device'], 256, 256);
        (h.renderer as unknown as Record<string, unknown>)['picker'] = picker;
        h.renderer['pickingManager'].setPicker(picker);
        return picker;
    }

    /** Model an involuntary loss (driver reset / GPU-process crash). */
    function loseDevice(h: Harness): void {
        h.knobs.gpuDead = true;
        h.renderer['handleDeviceLost']({ message: 'device lost', reason: 'unknown' });
    }

    it('positive control: a healthy pick really does reach the mapAsync readback', async () => {
        const h = makeHarness();
        installPicker(h);
        // Resolves null because the stub reads back a zeroed sample (no hit);
        // the readback COUNT is what proves the pass ran, not the value.
        assert.strictEqual(await h.renderer.pick(10, 10), null);
        assert.strictEqual(h.stats.mapAsync, 1, 'pick() maps the combined ID/depth readback (#6881)');

        h.stats.mapAsync = 0;
        assert.deepStrictEqual(await h.renderer.pickRect(0, 0, 8, 8), new Set());
        assert.strictEqual(h.stats.mapAsync, 1, 'pickRect() maps the rect readback');
    });

    it('pick() after destroy() resolves null instead of rejecting with AbortError', async () => {
        const h = makeHarness();
        installPicker(h);
        h.renderer.destroy();

        h.stats.mapAsync = 0;
        assert.strictEqual(await h.renderer.pick(10, 10), null);
        assert.strictEqual(h.stats.mapAsync, 0, 'guard must fire before the GPU readback');
    });

    it('pick() after an involuntary device loss resolves null instead of rejecting', async () => {
        const h = makeHarness();
        installPicker(h);
        // The production shape: renderer still mounted, canvas frozen, user
        // keeps clicking. Every click used to mint an unhandled rejection.
        loseDevice(h);

        h.stats.mapAsync = 0;
        for (let i = 0; i < 3; i++) {
            assert.strictEqual(await h.renderer.pick(10, 10), null);
        }
        assert.strictEqual(h.stats.mapAsync, 0, 'no click may reach the GPU readback');
    });

    it('pickRect() resolves an empty set after destroy() and after device loss', async () => {
        const destroyed = makeHarness();
        installPicker(destroyed);
        destroyed.renderer.destroy();
        destroyed.stats.mapAsync = 0;
        assert.deepStrictEqual(await destroyed.renderer.pickRect(0, 0, 8, 8), new Set());
        assert.strictEqual(destroyed.stats.mapAsync, 0);

        const lost = makeHarness();
        installPicker(lost);
        loseDevice(lost);
        lost.stats.mapAsync = 0;
        assert.deepStrictEqual(await lost.renderer.pickRect(0, 0, 8, 8), new Set());
        assert.strictEqual(lost.stats.mapAsync, 0);
    });

    it('Picker itself is inert after destroy() (it is a public export, usable standalone)', async () => {
        const h = makeHarness();
        const picker = installPicker(h);
        const viewProj = new Float32Array(16);
        picker.destroy();
        h.knobs.gpuDead = true;

        h.stats.mapAsync = 0;
        assert.strictEqual(await picker.pick(10, 10, 256, 256, [], viewProj), null);
        assert.deepStrictEqual(await picker.pickRect(0, 0, 8, 8, 256, 256, [], viewProj), new Set());
        assert.strictEqual(h.stats.mapAsync, 0);
    });

    it('destroy() clears the picker the PickingManager holds, not just the renderer\'s', () => {
        const h = makeHarness();
        installPicker(h);
        h.renderer.destroy();
        assert.strictEqual(h.renderer['pickingManager']['picker'], null,
            'a dangling manager reference keeps driving destroyed GPU resources');
    });
});

/**
 * Second half of #1901: the window the entry guards CANNOT close.
 *
 * A pick that was perfectly legal when it started is still aborted if the
 * device dies between `queue.submit()` and the `mapAsync` settling — the
 * canvas unmounts, the model reloads (`Renderer.destroy()` ends in
 * `device.destroy()`), or the driver resets. Same `AbortError`, same async
 * stack (the awaiting `pick` frames are preserved), same unhandled rejection,
 * because the DOM listeners that reach here are `async` functions nobody
 * awaits.
 *
 * These tests deliberately let the readback RUN (`stats.mapAsync > 0`) — that
 * is the whole point, the guard already fired for everything it can see.
 */
describe('pick path survives the device dying mid-readback (#1901)', () => {
    function installPicker(h: Harness): Picker {
        const picker = new Picker(h.renderer['device'], 256, 256);
        (h.renderer as unknown as Record<string, unknown>)['picker'] = picker;
        h.renderer['pickingManager'].setPicker(picker);
        return picker;
    }

    /**
     * The picker allocates its id/depth targets and per-mesh slot buffers on
     * its first pick and keeps them; they are not per-pick transients. Warm it
     * so an allocation count taken afterwards measures one pick's own buffers.
     */
    async function warm(h: Harness, picker: Picker): Promise<Picker> {
        await picker.pick(0, 0, 64, 64, [], new Float32Array(16));
        h.stats.mapAsync = 0;
        return picker;
    }

    /**
     * Run the pick up to the point where it is parked on `mapAsync`. Boxed in
     * an object because `await` unwraps a promise-of-a-promise — returning the
     * in-flight promise directly would await the very thing we want to keep
     * parked.
     */
    async function park(h: Harness, start: () => Promise<unknown>): Promise<{ inflight: Promise<unknown> }> {
        h.knobs.deferMaps = true;
        const inflight = start();
        for (let i = 0; i < 5; i++) await Promise.resolve();
        assert.ok(h.pendingMaps() > 0, 'pick should be parked on the mapAsync readback');
        return { inflight };
    }

    it('grows pick visibility before recording any shared bind group (#10636)', async () => {
        const h = makeHarness();
        const picker = installPicker(h);
        await h.settle();
        const device = h.renderer['device'].getDevice();
        const table = sectionExclusions(device);
        table.writeVisibility(new Uint32Array(4));
        const initial = table.visibility;
        h.stats.commands.length = 0;
        const buffer = device.createBuffer({ size: 256, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX });
        // 20k ids outgrow the initial table: the pick waits for the confirmed
        // replacement rather than failing or binding it unconfirmed.
        await picker.pick(0, 0, 64, 64, [], new Float32Array(16),
            undefined, undefined, [], null, h.renderer.getCamera().getRelativeToEyeFrame().snapshot(),
            { draws: [{ layout: 'flat', vertexBuffer: buffer, indexBuffer: buffer, indexCount: 3, origin: [0, 0, 0], anchor: 0 }],
              hiddenIds: new Set(Array.from({ length: 20_000 }, (_, i) => i + 100)) });
        assert.notStrictEqual(table.visibility, initial, 'the table grew before the pick encoded');
        const groups = h.stats.commands.filter(command => command.op === 'setBindGroup' && command.index === 3);
        assert.ok(groups.length > 0, 'the actual pick encoded the shared group');
        assert.ok(groups.every(command => command.bindGroup?.entries.some(e => 'buffer' in e.resource && e.resource.buffer === table.visibility)),
            'the pick binds only the confirmed table');
        for (const command of groups) for (const entry of command.bindGroup?.entries ?? []) {
            if ('buffer' in entry.resource) {
                const held = entry.resource.buffer as unknown as { destroyed: number };
                assert.equal(held.destroyed, 0, 'no recorded bind group may reference a destroyed buffer');
            }
        }
        picker.destroy();
    });

    it('overlapping picks wait for their own visibility capacity (#10636)', async () => {
        const h = makeHarness();
        const picker = installPicker(h);
        await h.settle();
        const frame = h.renderer.getCamera().getRelativeToEyeFrame().snapshot();
        const pick = (count: number) => picker.pick(0, 0, 64, 64, [], new Float32Array(16),
            undefined, undefined, [], null, frame,
            { draws: [], hiddenIds: new Set(Array.from({ length: count }, (_, i) => i + 100)) });
        await Promise.all([pick(20_000), pick(40_000)]);
        assert.ok(h.stats.mapAsync >= 2, 'both picks reach their readback instead of throwing on the second growth');
        picker.destroy();
    });

    for (const kind of ['point', 'rectangle'] as const) {
        it(`does not allocate after teardown during the initial await: ${kind} (#10636)`, async () => {
            const h = makeHarness();
            const picker = installPicker(h);
            const inflight = kind === 'point'
                ? picker.pick(0, 0, 64, 64, [], new Float32Array(16))
                : picker.pickRect(0, 0, 8, 8, 64, 64, [], new Float32Array(16));
            picker.destroy();
            const allocations = h.stats.createdBuffers.length;
            assert.deepEqual(await inflight, kind === 'point' ? null : new Set());
            assert.equal(h.stats.createdBuffers.length, allocations, 'teardown must not be followed by fresh pick allocations');
        });

        it(`suppresses a completed-map result after device loss and releases exactly once: ${kind} (#6881)`, async () => {
            const h = makeHarness();
            const picker = await warm(h, installPicker(h));
            const before = h.stats.createdBuffers.length;
            const { inflight } = await park(h, () => kind === 'point'
                ? picker.pick(0, 0, 64, 64, [], new Float32Array(16))
                : picker.pickRect(0, 0, 8, 8, 64, 64, [], new Float32Array(16)));
            // Native Chromium can complete the map, then invalidate the range
            // before its consumer resumes. Delivery remains parked here.
            h.knobs.pickFault = 'mapped-range';
            h.loseDevice();
            await Promise.resolve();
            h.settlePendingMaps();
            assert.deepStrictEqual(await inflight, kind === 'point' ? null : new Set());
            const owned = h.stats.createdBuffers.slice(before);
            assert.strictEqual(owned.length, kind === 'point' ? 3 : 1);
            picker.destroy();
            for (const buffer of owned) assert.strictEqual(buffer.destroyed, 1);
        });
    }

    it('pick() parked on mapAsync when destroy() lands resolves null, not AbortError', async () => {
        const h = makeHarness();
        installPicker(h);
        const { inflight } = await park(h, () => h.renderer.pick(10, 10));
        h.renderer.destroy();
        assert.strictEqual(await inflight, null);
        assert.ok(h.stats.mapAsync > 0, 'the readback really was in flight');
    });

    it('pickRect() parked on mapAsync when destroy() lands resolves empty, not AbortError', async () => {
        const h = makeHarness();
        installPicker(h);
        const { inflight } = await park(h, () => h.renderer.pickRect(0, 0, 8, 8));
        h.renderer.destroy();
        assert.deepStrictEqual(await inflight, new Set());
    });

    it('an involuntary loss mid-readback degrades the same way', async () => {
        const h = makeHarness();
        installPicker(h);
        const { inflight } = await park(h, () => h.renderer.pick(10, 10));
        h.knobs.gpuDead = true;
        h.renderer['handleDeviceLost']({ message: 'device lost', reason: 'unknown' });
        h.settlePendingMaps(new DOMException(MAP_ASYNC_ABORT, 'AbortError'));
        assert.strictEqual(await inflight, null);
    });

    it('overlapping picks are all released, not just the newest', async () => {
        const h = makeHarness();
        installPicker(h);
        h.knobs.deferMaps = true;
        const first = h.renderer.pick(10, 10);
        for (let i = 0; i < 3; i++) await Promise.resolve();
        const second = h.renderer.pick(20, 20);
        for (let i = 0; i < 3; i++) await Promise.resolve();
        // Without this the case can pass vacuously: if the picks need more
        // microtask turns to reach mapAsync than we spun, destroy() lands
        // before submit and both settle via the ENTRY guard, never exercising
        // the overlapping-in-flight release this case exists to cover.
        // #6881: each pick maps one staging buffer containing both ID and depth.
        assert.strictEqual(h.pendingMaps(), 2, 'both picks must be parked on their readbacks');
        h.renderer.destroy();
        const settled = await Promise.allSettled([first, second]);
        assert.deepStrictEqual(settled.map((s) => s.status), ['fulfilled', 'fulfilled']);
    });

    for (const path of ['point', 'rectangle'] as const) {
        it(`direct ${path} teardown rejects completed old data (#6881 lifecycle)`, async () => {
            const h = makeHarness();
            const picker = installPicker(h);
            const before = h.stats.createdBuffers.length;
            const { inflight } = await park(h, () => path === 'point'
                ? picker.pick(0, 0, 64, 64, [], new Float32Array(16))
                : picker.pickRect(0, 0, 0, 0, 64, 64, [], new Float32Array(16)));
            const owned = h.stats.createdBuffers.slice(before);
            // Stated byte-layout input, not a GPU oracle: instanced ID 123 at
            // staging byte zero. A map completed before destroy may be delivered
            // afterwards without rejecting (e.g. a delayed promise continuation).
            new Uint32Array(owned[0].getMappedRange())[0] = 0x40000000 | 123;
            h.settlePendingMaps();
            picker.destroy(); // lands before the awaiting continuation resumes
            assert.deepEqual(await inflight, path === 'point' ? null : new Set());
            assert.ok(owned.every(buffer => buffer.destroyed === 1),
                'every transient resource must still be released exactly once');
        });
    }

    for (const path of ['point', 'rectangle'] as const) {
        it(`direct ${path} teardown releases all overlapping pending readbacks (#6881 lifecycle)`, async () => {
            const h = makeHarness();
            const picker = installPicker(h);
            const before = h.stats.createdBuffers.length;
            const start = () => path === 'point'
                ? picker.pick(0, 0, 64, 64, [], new Float32Array(16))
                : picker.pickRect(0, 0, 0, 0, 64, 64, [], new Float32Array(16));
            const first = await park(h, start);
            const mapsPerCall = h.pendingMaps();
            const second = await park(h, start);
            const owned = h.stats.createdBuffers.slice(before);
            assert.equal(h.pendingMaps(), mapsPerCall * 2, 'both calls reached the async boundary');
            assert.ok(owned.length >= 2, 'both calls allocated owned readbacks');
            picker.destroy();
            const releasedBeforeDelivery = owned.every(buffer => buffer.destroyed === 1);
            // Drain even the failing baseline: never leave parked fixture work.
            h.settlePendingMaps();
            await Promise.all([first.inflight, second.inflight]);
            assert.ok(releasedBeforeDelivery, 'destroy releases without waiting for promise delivery');
            assert.ok(owned.every(buffer => buffer.destroyed === 1), 'late finally must not double-release');
        });
    }

    it('point-pick transient allocation stays bounded across viewport sizes (#6881)', async () => {
        for (const [width, height] of [[64, 64], [1292, 1047]]) {
            const h = makeHarness();
            const picker = await warm(h, installPicker(h));
            const before = h.stats.createdBuffers.length;
            const { inflight } = await park(h, () => picker.pick(0, 0, width, height, [], new Float32Array(16)));
            const owned = h.stats.createdBuffers.slice(before);
            assert.ok(owned.reduce((bytes, buffer) => bytes + buffer.size, 0) <= 268,
                'point picking must not allocate a viewport-sized depth readback');
            h.settlePendingMaps();
            await inflight;
            assert.ok(owned.every(buffer => buffer.destroyed === 1), 'all per-pick resources are released once');
            picker.destroy();
        }
    });

    for (const fault of ['id-copy', 'depth-encode', 'depth-copy', 'finish', 'submit', 'mapped-range'] as const) {
        it(`point-pick releases every owned buffer when ${fault} fails (#6881)`, async () => {
            const h = makeHarness();
            const picker = await warm(h, installPicker(h));
            const before = h.stats.createdBuffers.length;
            if (fault === 'submit') h.knobs.submitThrows = true;
            else h.knobs.pickFault = fault;
            try {
                await assert.rejects(picker.pick(0, 0, 64, 64, [], new Float32Array(16)), /boom/);
                const owned = h.stats.createdBuffers.slice(before);
                assert.strictEqual(owned.length, fault === 'id-copy' ? 1 : 3,
                    'fault must occur after the expected transient allocations');
                assert.strictEqual(h.stats.mapAsync, fault === 'mapped-range' ? 1 : 0,
                    'fault must occur at the requested encoding or mapped-read boundary');
                assert.ok(owned.every(buffer => buffer.destroyed === 1),
                    'every transient buffer must be released exactly once on propagation');
            } finally {
                picker.destroy();
            }
        });
    }

    for (const fault of ['id-copy', 'finish', 'submit', 'mapped-range'] as const) {
        it(`rectangle-pick releases its staging buffer when ${fault} fails (#6881)`, async () => {
            const h = makeHarness();
            const picker = await warm(h, installPicker(h));
            const before = h.stats.createdBuffers.length;
            if (fault === 'submit') h.knobs.submitThrows = true;
            else h.knobs.pickFault = fault;
            try {
                await assert.rejects(picker.pickRect(0, 0, 8, 8, 64, 64, [], new Float32Array(16)), /boom/);
                const owned = h.stats.createdBuffers.slice(before);
                assert.strictEqual(owned.length, 1, 'rectangle fault must reach its staging allocation');
                assert.strictEqual(h.stats.mapAsync, fault === 'mapped-range' ? 1 : 0,
                    'fault must occur at the requested encoding or mapped-read boundary');
                assert.strictEqual(owned[0].destroyed, 1, 'staging must be released exactly once');
            } finally {
                picker.destroy();
            }
        });
    }

    it('a REAL readback fault still propagates — the catch is not a blanket swallow', async () => {
        const h = makeHarness();
        installPicker(h);
        const { inflight } = await park(h, () => h.renderer.pick(10, 10));
        // Validation failures reject with OperationError, never AbortError.
        h.settlePendingMaps(new DOMException('Buffer is already mapped', 'OperationError'));
        await assert.rejects(inflight, /already mapped/);

        const rect = makeHarness();
        installPicker(rect);
        const rectInflight = await park(rect, () => rect.renderer.pickRect(0, 0, 8, 8));
        rect.settlePendingMaps(new DOMException('Buffer is already mapped', 'OperationError'));
        await assert.rejects(rectInflight.inflight, /already mapped/);
    });

    it('a REAL readback fault still frees the readback buffers on its way out', async () => {
        // #1901: the abort path released the readbacks but the rethrow path did
        // not, so every real fault leaked its GPU allocation for the life of the
        // device. Promise.all rejects the moment ONE map fails, so the other
        // buffer can be mapped and live at that point — both must be freed.
        const h = makeHarness();
        await warm(h, installPicker(h));
        const before = h.stats.createdBuffers.length;
        const { inflight } = await park(h, () => h.renderer.pick(10, 10));
        h.settlePendingMaps(new DOMException('Buffer is already mapped', 'OperationError'));
        await assert.rejects(inflight, /already mapped/);

        const readbacks = h.stats.createdBuffers.slice(before);
        assert.strictEqual(readbacks.length, 3, 'pick() owns staging, coordinates and depth output (#6881)');
        for (const buf of readbacks) {
            assert.ok(buf.destroyed > 0, 'a readback buffer survived the rethrow — leaked');
        }
    });
});

/**
 * The other half of #2985's GPU route: `Picker.pick` is where a decoded texel
 * becomes the `PickResult` a host sees, and every other test of that mapping
 * stubs `picker.pick` and calls `resolvePickSample` directly. One
 * unconditional call, so the exposure is far smaller than `Scene.raycast`'s —
 * but the harness already runs a REAL `Picker` against the stub GPU, so
 * closing it costs one test rather than a browser lane.
 *
 * The readback is seeded by hand: the stub's pick target is zero-filled, which
 * decodes as "no hit" and returns before the mapping runs at all. Writing
 * (index + 1) into the parked colour readback is what the pick pass would have
 * written for a hit on mesh 0.
 */
describe('Picker.pick maps a real readback onto the picked item (#2985)', () => {
    it('carries the hit mesh\'s geometryItemId out onto the PickResult', async () => {
        const ITEM = 4638;
        const h = makeHarness();
        const picker = new Picker(h.renderer['device'], 256, 256);
        const mesh = {
            expressId: 7,
            modelIndex: 2,
            geometryItemId: ITEM,
            vertexBuffer: {},
            indexBuffer: {},
            indexCount: 3,
        } as unknown as Mesh;

        const before = h.stats.createdBuffers.length;
        h.knobs.deferMaps = true;
        const inflight = picker.pick(4, 4, 256, 256, [mesh], new Float32Array(16));
        for (let i = 0; i < 5; i++) await Promise.resolve();
        assert.ok(h.pendingMaps() > 0, 'the pick must be parked on its readbacks');

        // The combined ID/depth readback is the pick's only 256-byte buffer;
        // `pick` reads texel 0 of it as a u32 (#6881).
        const colour = h.stats.createdBuffers.slice(before).filter((b) => b.size === 256);
        assert.strictEqual(colour.length, 1, 'expected exactly one colour readback');
        new Uint32Array(colour[0].getMappedRange())[0] = 1; // mesh 0, written as index + 1

        h.settlePendingMaps();
        const result = await inflight;
        assert.strictEqual(result?.expressId, 7);
        assert.strictEqual(result?.modelIndex, 2);
        assert.strictEqual(result?.geometryItemId, ITEM, 'the pick collapsed to the product');
    });

    it('leaves the key absent for a mesh with no item identity', async () => {
        const h = makeHarness();
        const picker = new Picker(h.renderer['device'], 256, 256);
        const mesh = {
            expressId: 7, modelIndex: 2, vertexBuffer: {}, indexBuffer: {}, indexCount: 3,
        } as unknown as Mesh;

        const before = h.stats.createdBuffers.length;
        h.knobs.deferMaps = true;
        const inflight = picker.pick(4, 4, 256, 256, [mesh], new Float32Array(16));
        for (let i = 0; i < 5; i++) await Promise.resolve();
        const colour = h.stats.createdBuffers.slice(before).filter((b) => b.size === 256);
        new Uint32Array(colour[0].getMappedRange())[0] = 1;

        h.settlePendingMaps();
        const result = await inflight;
        assert.ok(result && !('geometryItemId' in result), 'expected the key to be absent');
    });
});

/**
 * #1973 — the textured sub-pass must carry each mesh's per-element `origin` as
 * its model translation. It used to hoist `tpl[28..30] = 0` out of the loop,
 * which was right only for the orphan type-geometry path (absolute positions,
 * `origin == 0`) and drew every textured occurrence offset by `-origin`.
 *
 * The scene-side bookkeeping is covered in `scene-textured-origin.test.ts`;
 * this asserts the value that actually reaches the GPU.
 */
function texturedTriangle(expressId: number, origin?: [number, number, number]): MeshData {
    return {
        expressId,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        color: [1, 1, 1, 1],
        uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
        texture: { width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]), repeatS: false, repeatT: false },
        ...(origin ? { origin } : {}),
    };
}

function isArenaSlot(target: unknown): target is MeshUniformSlot {
    return typeof target === 'object' && target !== null && 'release' in target && 'offset' in target;
}

/**
 * The uniform blocks `target` received, oldest first. A colour batch's arena
 * slot reports what the frame's flush queued for it on the GPU, not its CPU
 * mirror, so a stale flush fails here (mesh-uniform-arena.ts); a standalone
 * uniform buffer reports each write.
 */
function uniformBlocks(h: Harness, target: unknown): Float32Array[] {
    if (isArenaSlot(target)) {
        const held = h.stats.gpuBytes.get(target.buffer);
        if (!held || held.length < target.offset + target.size) return [];
        return [new Float32Array(held.slice(target.offset, target.offset + target.size).buffer)];
    }
    return h.stats.writes.filter((w) => w.buffer === target).map((w) => w.floats);
}

/** The last uniform block `target` received with at least `minFloats` floats. */
function lastBlock(h: Harness, target: unknown, minFloats: number): Float32Array | null {
    return uniformBlocks(h, target).filter((b) => b.length >= minFloats).at(-1) ?? null;
}

/** Whether `batch`'s last uniform asked its fragments for the visibility test (#10264 S2). */
function visibilityTested(h: Harness, batch: BatchedMesh): boolean {
    const block = lastBlock(h, batch.uniformSlot, MESH_UNIFORM_OFFSET.flags + 1);
    assert.ok(block, `batch ${batch.id} has a uniform`);
    return (new Uint32Array(block.buffer, block.byteOffset, block.length)[MESH_UNIFORM_OFFSET.flags] & MESH_FLAG_ENTITY_VISIBILITY) !== 0;
}

/** The hide/isolate image last uploaded into the shared GPU visibility table. */
function tableImage(h: Harness): Uint32Array {
    const buffer = sectionExclusions(h.renderer['device'].getDevice()).visibility;
    const write = h.stats.writes.filter((w) => w.buffer === buffer).at(-1);
    return write ? new Uint32Array(write.floats.buffer, write.floats.byteOffset, write.floats.length) : new Uint32Array(0);
}

/** The model-matrix translation column of the uniform written for `tm`. */
function translationFor(h: Harness, target: unknown): number[] | null {
    const block = lastBlock(h, target, 31);
    return block ? [block[28], block[29], block[30]] : null;
}

/** RTE drawable delta lanes appended after the legacy + quantized uniform ABI. */
function rteDeltaFor(h: Harness, target: unknown): Float32Array | null {
    return lastBlock(h, target, 84)?.slice(76, 84) ?? null;
}

describe('textured sub-pass carries the per-element origin (#1973)', () => {
    const ORIGIN: [number, number, number] = [12.5, 10.5, -3.25];

    function seedTextured(h: Harness, meshes: MeshData[]) {
        const scene = sceneOf(h);
        const device = h.renderer['device'].getDevice();
        const pipeline = h.renderer['pipeline'] as never;
        scene.appendToBatches(meshes, device, pipeline, false);
        return scene.getTexturedMeshes();
    }

    it('writes the mesh origin into the model translation', () => {
        const h = makeHarness();
        const textured = seedTextured(h, [texturedTriangle(1, ORIGIN)]);
        assert.strictEqual(textured.length, 1);

        h.stats.writes.length = 0;
        h.render();

        assert.deepStrictEqual(translationFor(h, textured[0].uniformBuffer), ORIGIN);
    });

    it('writes zero for a mesh whose positions are already absolute', () => {
        // The #961 orphan type-geometry path: `transform_mesh_local` leaves
        // positions in world space and sets no origin.
        const h = makeHarness();
        const textured = seedTextured(h, [texturedTriangle(1)]);

        h.stats.writes.length = 0;
        h.render();

        assert.deepStrictEqual(translationFor(h, textured[0].uniformBuffer), [0, 0, 0]);
    });

    it('gives each textured mesh its OWN origin, not the last one written', () => {
        // The bug class this replaces was a single hoisted write shared by every
        // mesh in the pass, so per-mesh divergence is the property that matters.
        const h = makeHarness();
        const other: [number, number, number] = [-4, 0.5, 88];
        const textured = seedTextured(h, [texturedTriangle(1, ORIGIN), texturedTriangle(2, other)]);
        assert.strictEqual(textured.length, 2);

        h.stats.writes.length = 0;
        h.render();

        assert.deepStrictEqual(translationFor(h, textured[0].uniformBuffer), ORIGIN);
        assert.deepStrictEqual(translationFor(h, textured[1].uniformBuffer), other);
    });

    it('keeps a centimetre residual at a 5,000 km textured origin (#5049)', () => {
        const h = makeHarness();
        const origin: [number, number, number] = [5_000_000.015625, 0, 0];
        const textured = seedTextured(h, [texturedTriangle(1, origin)]);
        h.renderer['camera'].setPosition(5_000_000, 0, 10);
        h.renderer['camera'].setTarget(5_000_000, 0, 0);

        h.stats.writes.length = 0;
        h.render();

        const packed = rteDeltaFor(h, textured[0].uniformBuffer);
        assert.ok(packed, 'textured draw must upload RTE high/low origin lanes');
        assert.equal(rteRelativePositionF32([0, 0, 0], packed)[0], 0.015625);
    });
});

describe('batched RTE draw uniforms (#5049)', () => {
    it('uses one high/low camera-relative origin for flat and quantized batches', () => {
        const h = makeHarness();
        const scene = sceneOf(h);
        const device = h.renderer['device'].getDevice();
        scene.appendToBatches([triangle(1, [0.4, 0.5, 0.6, 1])], device, h.renderer['pipeline'] as never, false);
        const batch = scene.getBatchedMeshes()[0];
        batch.origin = [5_000_000.015625, 0, 0];
        batch.bounds = undefined;
        batch.quantized = { min: [1, 2, 3], step: 0.001 };
        h.renderer['camera'].setPosition(5_000_000, 0, 10);
        h.renderer['camera'].setTarget(5_000_000, 0, 0);

        h.stats.writes.length = 0;
        h.render();

        const slot = batch.uniformSlot!;
        const packed = rteDeltaFor(h, slot);
        assert.ok(packed, 'flat batch must receive the appended RTE lanes');
        assert.equal(rteRelativePositionF32([0, 0, 0], packed)[0], 0.015625);
        const write = h.stats.writes.find((w) => w.buffer === slot.buffer
            && w.offset <= slot.offset && slot.offset + slot.size <= w.offset + w.floats.byteLength);
        assert.ok(write, 'the frame flush must upload the batch uniform block');
        const block = write.floats.slice((slot.offset - write.offset) / 4, (slot.offset - write.offset + slot.size) / 4);
        assert.equal(new Uint32Array(block.buffer)[44] & 0x10000, 0x10000);
        assert.deepStrictEqual(Array.from(block.slice(56, 60)), [1, 2, 3, Math.fround(0.001)]);
    });
});

describe('batch uniforms reach the GPU in one write per arena page', () => {
    /** Queue writes aimed at the arena pages the batches share. */
    function arenaWrites(h: Harness, batches: BatchedMesh[]): number {
        const pages = new Set(batches.map((b) => b.uniformSlot!.buffer));
        return h.stats.writes.filter((w) => pages.has(w.buffer as GPUBuffer)).length;
    }

    it('a moving camera rewrites every drawn batch with ONE queue write; a still one writes none', () => {
        const h = makeHarness();
        const { grey, red } = seedBatches(h);
        assert.strictEqual(grey.uniformSlot!.buffer, red.uniformSlot!.buffer, 'batches share one arena page');
        h.render();
        h.stats.writes.length = 0;
        h.renderer['camera'].setPosition(3, 4, 12);
        h.render();
        assert.strictEqual(arenaWrites(h, [grey, red]), 1, 'two drawn batches, one queue operation');
        assert.strictEqual(lastBlock(h, grey.uniformSlot, 36)?.[32], Math.fround(GREY[0]));
        assert.strictEqual(lastBlock(h, red.uniformSlot, 36)?.[32], Math.fround(RED[0]));
        h.stats.writes.length = 0;
        h.render();
        assert.strictEqual(arenaWrites(h, [grey, red]), 0, 'unchanged camera and state: nothing to upload');
    });

    it('binds each redundant pipeline once across consecutive batches', () => {
        const h = makeHarness();
        seedBatches(h);
        h.stats.commands.length = 0;
        h.render();
        const sets = h.stats.commands.filter((c) => c.op === 'setPipeline');
        for (let i = 1; i < sets.length; i++) {
            assert.notStrictEqual(sets[i]!.pipeline, sets[i - 1]!.pipeline, `setPipeline #${i} re-binds the bound pipeline`);
        }
    });
});

describe('individual mesh RTE fallback (#5049)', () => {
    it('keeps a 5,000-km centimetre origin through the no-batch opaque draw', () => {
        const h = makeHarness();
        const origin: [number, number, number] = [5_000_000.015625, 0, 0];
        h.renderer['createMeshFromData']({ ...triangle(91, GREY), origin });
        const mesh = sceneOf(h).getMeshes()[0];
        h.renderer['camera'].setPosition(5_000_000, 0, 10);
        h.renderer['camera'].setTarget(5_000_000, 0, 0);

        h.stats.writes.length = 0;
        h.render();

        const packed = rteDeltaFor(h, mesh.uniformBuffer);
        assert.ok(packed, 'no-batch mesh must write RTE drawable lanes');
        assert.equal(rteRelativePositionF32([0, 0, 0], packed)[0], 0.015625);
        const write = h.stats.writes.find(candidate => candidate.buffer === mesh.uniformBuffer)!;
        assert.equal(new Uint32Array(write.floats.buffer)[44] & 0x10000, 0x10000, 'shader selects RTE projection');
    });
});

describe('X-Ray fades the entity, not its colour batch (#4129)', () => {
    /**
     * The alpha (uniform float 35) of the LAST block `target` received,
     * compared against the f32 the GPU actually receives.
     */
    function assertAlpha(h: Harness, target: unknown, expected: number, message?: string): void {
        const actual = lastBlock(h, target, 36)?.[35] ?? null;
        assert.strictEqual(actual, Math.fround(expected), message ?? `expected alpha ${expected}`);
    }

    /** The cached sub-batch whose id set is exactly `ids`. */
    function subBatchFor(h: Harness, ids: number[]): BatchedMesh {
        const found = [...sceneOf(h)['partialBatchCache'].values()].filter(
            (b) => b.expressIds.length === ids.length && ids.every((id) => b.expressIds.includes(id)),
        );
        assert.strictEqual(found.length, 1, `expected exactly one sub-batch for {${ids}}`);
        return found[0];
    }

    it('draws the named entity faded and its batchmate solid, in one frame', () => {
        const h = makeHarness();
        const { grey, red } = seedBatches(h);

        // The reported case: one id in the caller's X-Ray set, and the grey
        // batch holds a second, unrelated entity at the same colour.
        h.render({ transparencyOverrides: new Map([[1, 0.18]]) });

        assert.ok(!h.stats.draws.includes(grey.vertexBuffer),
            'the mixed batch must not draw whole — that is what faded the batchmate');
        const faded = subBatchFor(h, [1]);
        const solid = subBatchFor(h, [2]);
        assert.ok(h.stats.draws.includes(faded.vertexBuffer), 'the X-Rayed entity draws');
        assert.ok(h.stats.draws.includes(solid.vertexBuffer), 'so does the entity nobody asked to fade');
        assertAlpha(h, faded.uniformSlot, 0.18);
        assertAlpha(h, solid.uniformSlot, 1, 'batchmate keeps the batch colour alpha');
        assert.ok(h.stats.draws.includes(red.vertexBuffer), 'an untouched batch still draws whole');
    });

    it('leaves a batch alone when every entity in it is X-Rayed alike', () => {
        const h = makeHarness();
        const { grey } = seedBatches(h);

        h.render({ transparencyOverrides: new Map([[1, 0.18], [2, 0.18]]) });

        assert.strictEqual(sceneOf(h)['partialBatchCache'].size, 0, 'no sub-batch worth building');
        assert.ok(h.stats.draws.includes(grey.vertexBuffer));
        assertAlpha(h, grey.uniformSlot, 0.18);
    });

    it('keeps a ghost-excepted entity solid without co-selecting it', () => {
        const h = makeHarness();
        const { grey } = seedBatches(h);

        h.render({ ghostExceptIds: new Set([2]) });

        assert.ok(!h.stats.draws.includes(grey.vertexBuffer));
        assertAlpha(h, subBatchFor(h, [1]).uniformSlot, DEFAULT_GHOST_ALPHA);
        assertAlpha(h, subBatchFor(h, [2]).uniformSlot, 1);
    });

    it('draws context ghosts with the ghost pipeline, and an X-Ray override with the transparent one', () => {
        const h = makeHarness();
        const { red } = seedBatches(h);
        const pipelineOfDraw = (vertexBuffer: GPUBuffer): unknown => {
            let pipeline: unknown = null;
            let draw = 0;
            for (const c of h.stats.commands) {
                if (c.op === 'setPipeline') pipeline = c.pipeline;
                if (c.op === 'drawIndexed' && h.stats.draws[draw++] === vertexBuffer) return pipeline;
            }
            return undefined;
        };

        h.render({ ghostExceptIds: new Set([2]) });
        assert.strictEqual(pipelineOfDraw(subBatchFor(h, [1]).vertexBuffer), GHOST_PIPELINE, 'the ghosted batchmate');
        assert.strictEqual(pipelineOfDraw(red.vertexBuffer), GHOST_PIPELINE, 'a wholly ghosted batch');
        assert.strictEqual(pipelineOfDraw(subBatchFor(h, [2]).vertexBuffer), OPAQUE_PIPELINE, 'the excepted entity');

        h.stats.commands.length = 0;
        h.stats.draws.length = 0;
        h.render({ transparencyOverrides: new Map([[1, 0.18]]) });
        assert.strictEqual(pipelineOfDraw(subBatchFor(h, [1]).vertexBuffer), TRANSPARENT_PIPELINE, 'an override keeps full shading');
    });

    it('re-splits when the X-Ray set changes and frees the clones when it clears', () => {
        const h = makeHarness();
        const { grey } = seedBatches(h);
        const scene = sceneOf(h);

        h.render({ transparencyOverrides: new Map([[1, 0.18]]) });
        const firstFaded = subBatchFor(h, [1]);
        const firstVb = firstFaded.vertexBuffer as unknown as FakeBuffer;

        // Same content, fresh Map: the epoch must NOT bump, so no rebuild.
        const buffersAfterFirst = h.stats.createdBuffers.length;
        h.render({ transparencyOverrides: new Map([[1, 0.18]]) });
        assert.strictEqual(h.stats.createdBuffers.length, buffersAfterFirst, 'identical content rebuilt the split');
        assert.strictEqual(subBatchFor(h, [1]), firstFaded);

        // Move the X-Ray to the other entity: both slots re-key by content.
        h.stats.draws.length = 0;
        h.render({ transparencyOverrides: new Map([[2, 0.18]]) });
        assertAlpha(h, subBatchFor(h, [2]).uniformSlot, 0.18);
        assertAlpha(h, subBatchFor(h, [1]).uniformSlot, 1);
        assert.strictEqual(firstVb.destroyed, 1, 'the superseded clone is freed exactly once');

        // X-Ray off: the batch draws whole again and the clones are released.
        h.stats.draws.length = 0;
        h.render({});
        assert.strictEqual(scene['partialBatchCache'].size, 0, 'X-Ray clones leaked past the last X-Ray frame');
        assert.ok(h.stats.draws.includes(grey.vertexBuffer));
        assertAlpha(h, grey.uniformSlot, 1);
        for (const buf of h.stats.createdBuffers) {
            assert.ok(buf.destroyed <= 1, 'a VRAM-tracked buffer was destroyed more than once');
        }
    });

    it('splits only the VISIBLE subset when hide/isolate is also active', () => {
        const h = makeHarness();
        const scene = sceneOf(h);
        const device = h.renderer['device'].getDevice();
        const pipeline = h.renderer['pipeline'] as never;
        scene.appendToBatches([triangle(1, GREY), triangle(2, GREY), triangle(3, GREY)], device, pipeline, false);
        for (const b of scene.getBatchedMeshes()) b.bounds = undefined;

        h.render({ hiddenIds: new Set([3]), transparencyOverrides: new Map([[1, 0.18]]) });

        assertAlpha(h, subBatchFor(h, [1]).uniformSlot, 0.18);
        assertAlpha(h, subBatchFor(h, [2]).uniformSlot, 1);
        assert.strictEqual(scene['partialBatchCache'].size, 2, 'the hidden id must not reach either sub-batch');
    });

    it('draws every faded sub-batch after every solid one, so no ghost is painted over', () => {
        // A ghost writes no depth, so an opaque draw that lands after it covers
        // it completely. With two split batches in one frame the naive order
        // (per parent) interleaves them; the pass has to be split by routing.
        const h = makeHarness();
        const scene = sceneOf(h);
        const device = h.renderer['device'].getDevice();
        const pipeline = h.renderer['pipeline'] as never;
        scene.appendToBatches(
            [triangle(1, GREY), triangle(2, GREY), triangle(3, RED), triangle(4, RED)],
            device, pipeline, false,
        );
        for (const b of scene.getBatchedMeshes()) b.bounds = undefined;

        h.render({ transparencyOverrides: new Map([[1, 0.18], [3, 0.18]]) });

        // "No solid draw lands after any ghost" = max(every solid index) <
        // min(every faded index). The solid side therefore has to measure its
        // LAST draw: with indexOf, a solid buffer recorded twice (early and
        // late) would report the early index and the assertion would pass while
        // a late opaque draw erased the ghost — failing open.
        const first = (ids: number[]) => h.stats.draws.indexOf(subBatchFor(h, ids).vertexBuffer);
        const last = (ids: number[]) => h.stats.draws.lastIndexOf(subBatchFor(h, ids).vertexBuffer);
        const lastSolid = Math.max(last([2]), last([4]));
        const firstFaded = Math.min(first([1]), first([3]));
        assert.ok(firstFaded >= 0 && lastSolid >= 0, 'every sub-batch drew');
        assert.ok(lastSolid < firstFaded, 'a solid sub-batch drew after a ghost and would erase it');
    });

    it('resolves X-Ray once per X-Ray edit, not once per frame', () => {
        // The resolution walks every id of every batch, which an orbit would
        // otherwise repeat each frame for an X-Ray that has not changed.
        const h = makeHarness();
        const { grey } = seedBatches(h);

        h.render({ ghostExceptIds: new Set([2]) });
        const first = h.renderer['_xrayAlpha'];
        assert.ok(first !== null);

        h.render({ ghostExceptIds: new Set([2]) });
        assert.strictEqual(h.renderer['_xrayAlpha'], first, 'identical content resolved X-Ray again');

        h.render({ ghostExceptIds: new Set([1]) });
        assert.notStrictEqual(h.renderer['_xrayAlpha'], first, 'a changed X-Ray kept the old resolution');
        assert.ok(!h.stats.draws.includes(grey.vertexBuffer));
        assertAlpha(h, subBatchFor(h, [2]).uniformSlot, DEFAULT_GHOST_ALPHA);
        assertAlpha(h, subBatchFor(h, [1]).uniformSlot, 1);
    });

    it('holds the X-Ray it resolved when the caller later mutates a set it has replaced', () => {
        // The tracker compares the set passed THIS frame with its own copy, so
        // the resolution it keeps must not read a set the caller still owns.
        // A batch already resolved keeps its answer, so the stale read shows on
        // the next batch the resolution meets: here, one rebuilt by new geometry.
        const h = makeHarness();
        const scene = sceneOf(h);
        const device = h.renderer['device'].getDevice();
        const pipeline = h.renderer['pipeline'] as never;
        scene.appendToBatches([triangle(1, GREY), triangle(2, GREY)], device, pipeline, false);
        for (const b of scene.getBatchedMeshes()) b.bounds = undefined;
        const ghostA = new Set([2]);
        const selectedA = new Set<number>();

        h.render({ ghostExceptIds: ghostA, selectedIds: selectedA });
        h.render({ ghostExceptIds: new Set([2]), selectedIds: new Set<number>() });
        ghostA.clear();
        selectedA.add(1);
        scene.appendToBatches([triangle(3, GREY)], device, pipeline, false);
        for (const b of scene.getBatchedMeshes()) b.bounds = undefined;
        h.render({ ghostExceptIds: new Set([2]), selectedIds: new Set<number>() });

        assertAlpha(h, subBatchFor(h, [1, 3]).uniformSlot, DEFAULT_GHOST_ALPHA);
        assertAlpha(h, subBatchFor(h, [2]).uniformSlot, 1);
    });

    it('re-splits when SELECTION changes, since selection exempts an entity from fading', () => {
        // Selection is an input to the split (a selected entity is exempt), so it
        // has to reach the sub-batch cache epoch. It did not: the epoch fast path
        // returns a cached clone without ever looking at the id set it was asked
        // for, so the slots kept their old membership. User-visible as: X-Ray an
        // element, select it, deselect it — and it stays solid.
        const h = makeHarness();
        const scene = sceneOf(h);
        const device = h.renderer['device'].getDevice();
        const pipeline = h.renderer['pipeline'] as never;
        scene.appendToBatches(
            [triangle(1, GREY), triangle(2, GREY), triangle(3, GREY)], device, pipeline, false,
        );
        for (const b of scene.getBatchedMeshes()) b.bounds = undefined;
        const overrides = () => new Map([[1, 0.18], [2, 0.18]]);

        // Entity 1 selected → exempt → it belongs to the SOLID group.
        h.render({ transparencyOverrides: overrides(), selectedIds: new Set([1]) });
        assertAlpha(h, subBatchFor(h, [2]).uniformSlot, 0.18);
        assertAlpha(h, subBatchFor(h, [1, 3]).uniformSlot, 1);

        // Deselect: entity 1 is X-Rayed again and must rejoin the faded group.
        h.render({ transparencyOverrides: overrides() });
        assertAlpha(h, subBatchFor(h, [1, 2]).uniformSlot, 0.18);
        assertAlpha(h, subBatchFor(h, [3]).uniformSlot, 1);
    });

    it('frees the sub-batch slots of a batch that stops splitting while X-Ray stays on', () => {
        // The clones live outside the GPU residency budget, and the wholesale
        // drop only fires once hide/isolate AND X-Ray are all off — so a batch
        // that stops needing a split mid-session used to pin its slots for the
        // rest of that session.
        const h = makeHarness();
        const { grey } = seedBatches(h);
        const scene = sceneOf(h);

        h.render({ transparencyOverrides: new Map([[1, 0.18]]) });
        const faded = subBatchFor(h, [1]);
        const solid = subBatchFor(h, [2]);
        assert.strictEqual(scene['partialBatchCache'].size, 2);

        // Move the X-Ray onto the OTHER batch: grey is uniform again and draws
        // whole, so neither of its slots can ever be revisited.
        h.render({ transparencyOverrides: new Map([[3, 0.18]]) });

        assert.ok(h.stats.draws.includes(grey.vertexBuffer), 'the un-split batch draws whole again');
        assert.strictEqual((faded.vertexBuffer as unknown as FakeBuffer).destroyed, 1, 'orphaned slot leaked');
        assert.strictEqual((solid.vertexBuffer as unknown as FakeBuffer).destroyed, 1, 'orphaned slot leaked');
        assert.ok(
            ![...scene['partialBatchCache'].values()].some((b) => b === faded || b === solid),
            'a retired clone must not stay reachable in the cache',
        );
    });

    it('frees a batch\'s sub-batch clones when the batch itself is rebuilt', () => {
        // Every other path that destroys a parent batch clears the partial cache
        // (residency eviction drops that batch's slots; finalize/release/clear
        // drop all of them). A bucket rebuild did not, and a rebuilt batch gets a
        // NEW id — which is baked into its slot keys — so the old slots became
        // unreachable with their GPU buffers still alive. Reachable whenever more
        // geometry lands in a bucket while X-Ray splits it: a federated model
        // add, or a late chunk of the same one.
        const h = makeHarness();
        const scene = sceneOf(h);
        const device = h.renderer['device'].getDevice();
        const pipeline = h.renderer['pipeline'] as never;
        scene.appendToBatches([triangle(1, GREY), triangle(2, GREY)], device, pipeline, false);
        for (const b of scene.getBatchedMeshes()) b.bounds = undefined;

        h.render({ transparencyOverrides: new Map([[2, 0.18]]) });
        assert.strictEqual(scene['partialBatchCache'].size, 2, 'setup: an X-Ray clone per alpha');
        const clone = [...scene['partialBatchCache'].values()][0] as BatchedMesh;
        const cloneVb = clone.vertexBuffer as unknown as FakeBuffer;

        // More geometry into the SAME bucket → the parent batch is rebuilt.
        scene.appendToBatches([triangle(3, GREY)], device, pipeline, false);

        assert.strictEqual(cloneVb.destroyed, 1, 'the rebuilt parent left its sub-batch clone pinned');
        assert.ok(
            ![...scene['partialBatchCache'].values()].some((b) => b === clone),
            'a freed clone must not stay reachable in the cache',
        );
    });

    it('fades only the named entity when the batch geometry cannot be partitioned (#14772)', () => {
        // A colour-merged piece carries many entities in ONE MeshData tagged per
        // vertex, so it cannot be handed to one subset without handing it to the
        // other too. The GPU tells the entities apart by their vertex tag.
        const h = makeHarness();
        const scene = sceneOf(h);
        const device = h.renderer['device'].getDevice();
        const pipeline = h.renderer['pipeline'] as never;
        const merged = triangle(1, GREY) as MeshData & { entityIds: Uint32Array };
        merged.entityIds = new Uint32Array([1, 1, 1]);
        scene.appendToBatches([merged, triangle(2, GREY)], device, pipeline, false);
        const batch = scene.getBatchedMeshes()[0];
        batch.bounds = undefined;
        assert.strictEqual(scene.canPartitionBatch(batch), false);

        h.render({ transparencyOverrides: new Map([[1, 0.18]]) });

        assert.strictEqual(scene['partialBatchCache'].size, 0);
        assert.strictEqual(h.stats.draws.filter((d) => d === batch.vertexBuffer).length, 2, 'one draw of its own buffers per opacity');
        const layers = h.renderer['entityLayers']['splits'][0]!.layers!;
        assert.deepStrictEqual(layers.map((layer) => [...layer.part.expressIds]), [[1], [2]]);
        assertAlpha(h, layers[0]!.slot, 0.18);
        assertAlpha(h, layers[1]!.slot, 1, 'its batchmate stays solid');
    });
});

/**
 * #14772: a model reopened from its stored copy draws from GPU buffers alone,
 * so its batches cannot be cut into sub-batches. The fade must still land on
 * the same entities as on the first opening, where they can.
 */
describe('X-Ray on a reopened model matches the first opening (#14772)', () => {
    const GLASS: [number, number, number, number] = [0.5, 0.7, 0.9, 0.3];
    interface Group { color: [number, number, number, number]; ids: number[] }
    const MODEL: Group[] = [{ color: GREY, ids: [1, 2, 3, 4] }, { color: RED, ids: [5, 6] }, { color: GLASS, ids: [7, 8, 9] }];

    function open(h: Harness, groups: Group[]): Harness {
        const scene = sceneOf(h);
        scene.appendToBatches(groups.flatMap((g) => g.ids.map((id) => triangle(id, g.color))),
            h.renderer['device'].getDevice(), h.renderer['pipeline'] as never, false);
        for (const b of scene.getBatchedMeshes()) b.bounds = undefined;
        return h;
    }

    /** What the first opening of `groups` leaves in the store, through its bytes. */
    async function store(groups: Group[]): Promise<SceneSnapshot> {
        const h = makeHarness(), scene = sceneOf(h);
        const device = h.renderer['device'].getDevice(), pipeline = h.renderer['pipeline'] as never;
        const stored: SceneSnapshot[] = [];
        scene.captureNextFinalize((snapshot) => { stored.push(snapshot); }, (reason) => assert.fail(`not captured: ${reason}`));
        scene.clearFlatGeometry();
        scene.queueMeshes(groups.flatMap((g) => g.ids.map((id) => triangle(id, g.color))));
        for (let pass = 0; scene.hasQueuedMeshes(); pass++) { assert.ok(pass < 1000, 'the queue drains'); scene.flushPending(device, pipeline, 0); }
        await scene.finalizeStreamingAsync(device, pipeline);
        assert.equal(stored.length, 1, 'setup: captured');
        const read = decodeSceneSnapshot(await encodeSceneSnapshot(stored[0]!).arrayBuffer());
        assert.ok(read);
        return read;
    }

    async function reopen(h: Harness, groups: Group[]): Promise<Harness> {
        h.renderer['pickerReady'] = true;
        const scene = sceneOf(h);
        const adoption = scene.adoptSceneSnapshot(await store(groups), h.renderer['device'].getDevice(), h.renderer['pipeline'] as never);
        assert.ok(adoption);
        assert.equal(await h.renderer.prepareDirectSnapshotPicking(false), true);
        assert.equal(scene.commitDirectSnapshot(adoption), true);
        for (const b of scene.getBatchedMeshes()) { b.bounds = undefined; assert.equal(scene.canPartitionBatch(b), false, 'setup: no shapes in memory'); }
        return h;
    }

    const words = (bytes: Uint8Array | undefined): Uint32Array => new Uint32Array((bytes ?? new Uint8Array()).slice().buffer);

    /**
     * What a frame shows of each entity: the pipeline, opacity and colour-override
     * bits of every draw whose fragments keep it, read from the bytes the shader
     * reads. `order` is the sequence of draws: the pipeline and the entities kept.
     */
    function picture(h: Harness, options: RenderOptions): { shown: Record<number, string[]>; order: string[] } {
        const scene = sceneOf(h);
        h.stats.commands.length = 0;
        h.render(options);
        const shared = sectionExclusions(h.renderer['device'].getDevice()).bindGroup;
        let entityTables: unknown = shared;
        /** The hide/isolate table the current draw reads: the shared one, or a layer's own. */
        const visibility = (): Uint32Array => {
            const { buffer, offset = 0, size } = [...(entityTables as GPUBindGroupDescriptor).entries].find((e) => e.binding === 1)!.resource as GPUBufferBinding;
            assert.equal(offset % 256, 0, 'a bindable offset');
            return words(h.stats.gpuBytes.get(buffer)?.slice(offset, size && offset + size));
        };
        const batches = [...scene.getBatchedMeshes(), ...scene['partialBatchCache'].values()];
        const shown: Record<number, string[]> = {};
        const order: string[] = [];
        let pipeline = '', uniforms: GPUBufferBinding | null = null;
        for (const c of h.stats.commands) {
            if (c.op === 'setPipeline') pipeline = (c.pipeline as { label: string }).label;
            if (c.op === 'setBindGroup' && c.index === 0) uniforms = [...c.bindGroup!.entries][0]!.resource as GPUBufferBinding;
            if (c.op === 'setBindGroup' && c.index === 3) entityTables = c.bindGroup;
            const batch = c.op === 'drawIndexed' ? batches.find((b) => b.vertexBuffer === c.vertexBuffer) : undefined;
            if (!batch) continue;
            const block = words(h.stats.gpuBytes.get(uniforms!.buffer)!.slice(uniforms!.offset!, uniforms!.offset! + uniforms!.size!));
            const flags = block.subarray(MESH_UNIFORM_OFFSET.flags, MESH_UNIFORM_OFFSET.flags + 4);
            const alpha = new Float32Array(block.buffer)[35]!.toFixed(3);
            const table = visibility();
            const kept = batch.expressIds.filter((id) => (flags[0]! & MESH_FLAG_ENTITY_VISIBILITY) === 0 || entityVisibleInImage(table, id));
            order.push(`${pipeline}: ${kept}`);
            for (const id of kept) {
                (shown[id] ??= []).push(`${pipeline} ${alpha} override:${block[MESH_UNIFORM_OFFSET.overrideParams + 1]}`);
            }
        }
        assert.equal(entityTables, shared, 'whatever is drawn next reads the shared table again');
        return { shown, order };
    }

    const SCENARIOS: { name: string; options: RenderOptions; colors?: [number, [number, number, number, number]][] }[] = [
        { name: 'fade the rest', options: { ghostExceptIds: new Set([2, 5, 8]) } },
        { name: 'fade named elements', options: { transparencyOverrides: new Map([[1, 0.18], [7, 0.1]]) } },
        { name: 'several opacities in one colour', options: { transparencyOverrides: new Map([[1, 0.18], [2, 0.5], [3, 0.7]]) } },
        { name: 'fade the rest, one element selected', options: { ghostExceptIds: new Set([2]), selectedId: 4 } },
        { name: 'fade the rest, elements hidden', options: { ghostExceptIds: new Set([2, 8]), hiddenIds: new Set([3, 8]) } },
        { name: 'fade the rest, elements isolated', options: { ghostExceptIds: new Set([2]), isolatedIds: new Set([1, 2, 3, 6]) } },
        { name: 'fade the rest, elements coloured', options: { ghostExceptIds: new Set([2]) }, colors: [[1, [1, 0, 0, 1]], [2, [0, 1, 0, 1]], [8, [0, 0, 1, 1]]] },
        { name: 'a coloured element also faded by name', options: { transparencyOverrides: new Map([[1, 0.18]]) }, colors: [[1, [1, 0, 0, 1]], [7, [1, 0, 0, 1]]] },
        { name: 'coloured glass, no X-Ray', options: {}, colors: [[7, [1, 0, 0, 1]]] },
        { name: 'no X-Ray', options: {} },
    ];
    for (const { name, options, colors } of SCENARIOS) {
        it(name, async () => {
            const [first, again] = [open(makeHarness(), MODEL), await reopen(makeHarness(), MODEL)].map((h) => {
                if (colors) sceneOf(h).setColorOverrides(new Map(colors), h.renderer['device'].getDevice(), h.renderer['pipeline'] as never);
                return picture(h, options);
            });
            for (const draws of Object.values(first!.shown)) assert.equal(draws.length, 1, 'setup: each visible entity once');
            assert.deepEqual(again, first);
        });
    }

    it('whatever order the colours of the stored copy had arrived in (#14934)', async () => {
        const options: RenderOptions = { ghostExceptIds: new Set([2, 5, 8]) };
        const first = picture(open(makeHarness(), MODEL), options);
        assert.deepEqual(picture(await reopen(makeHarness(), [...MODEL].reverse()), options), first);
    });

    it('the chosen elements stay solid and only the rest is faded', async () => {
        const { shown } = picture(await reopen(makeHarness(), MODEL), { ghostExceptIds: new Set([2]) });
        assert.deepEqual(shown[2], ['opaque 1.000 override:0']);
        for (const id of [1, 3, 4, 5, 6, 7, 8, 9]) assert.deepEqual(shown[id], ['ghost 0.120 override:0'], `entity ${id}`);
    });

    it('a reopened model beside a freshly opened one', async () => {
        const FRESH: Group[] = [{ color: GREY, ids: [1_000_001, 1_000_002] }];
        const options: RenderOptions = { ghostExceptIds: new Set([2, 1_000_002]) };
        const h = open(await reopen(makeHarness(), MODEL), FRESH);
        const { shown } = picture(h, options);
        assert.deepEqual(shown, { ...picture(open(makeHarness(), MODEL), options).shown, ...picture(open(makeHarness(), FRESH), options).shown });
    });

    it('see-through parts blend in batch order, whichever batches have shapes in memory', () => {
        const options: RenderOptions = { ghostExceptIds: new Set([2, 5]) };
        const [cut, mixed] = [false, true].map((merged) => {
            const h = makeHarness();
            const grey = [1, 2, 3].map((id) => triangle(id, GREY));
            if (merged) (grey[0] as MeshData).entityIds = new Uint32Array([1, 1, 1]); // cannot be cut (#14772)
            sceneOf(h).appendToBatches([...grey, ...[4, 5, 6].map((id) => triangle(id, RED))], h.renderer['device'].getDevice(), h.renderer['pipeline'] as never, false);
            for (const b of sceneOf(h).getBatchedMeshes()) b.bounds = undefined;
            return picture(h, options).order;
        });
        assert.deepEqual(cut, ['opaque: 2', 'opaque: 5', 'ghost: 1,3', 'ghost: 4,6']);
        assert.deepEqual(mixed, cut);
    });

    const liveSlots = (h: Harness): number => meshUniformArena(h.renderer['device'].getDevice()!, MESH_UNIFORM_BYTES).liveSlots;

    it('closing the last model returns every uniform block and table', async () => {
        const h = await reopen(makeHarness(), MODEL);
        const xray: RenderOptions = { ghostExceptIds: new Set([2]) };
        picture(h, xray);
        assert.equal(h.renderer['entityLayers']['splits'].length, 1, 'setup');
        sceneOf(h).clear();
        h.render(xray);
        assert.equal(h.renderer['entityLayers']['splits'].length, 0);
        assert.equal(liveSlots(h), 0);
        const tables = sectionExclusions(h.renderer['device'].getDevice());
        assert.deepEqual([tables['layerImage'], tables['layerGroups'].size, tables['layerTable']!['image']], [null, 0, null], 'only the shared GPU buffer stays');
    });

    it('destroying the renderer returns them too', async () => {
        const h = await reopen(makeHarness(), MODEL);
        picture(h, { ghostExceptIds: new Set([2]) });
        h.renderer.destroy();
        assert.equal(h.renderer['entityLayers']['splits'].length, 0);
    });

    it('a frame without X-Ray neither makes nor binds a table of its own', async () => {
        const h = await reopen(makeHarness(), MODEL);
        picture(h, { hiddenIds: new Set([3]) });
        const tables = sectionExclusions(h.renderer['device'].getDevice()), shared = tables.bindGroup;
        assert.equal(tables['layerTable'], null);
        assert.ok(h.stats.commands.every((c) => c.op !== 'setBindGroup' || c.index !== 3 || c.bindGroup === shared as unknown));
    });

    it('fading all but a few elements uploads those few, not the whole colour group', async () => {
        const many = Array.from({ length: 5000 }, (_, i) => i + 1);
        const h = await reopen(makeHarness(), [{ color: GREY, ids: many }]);
        const { shown } = picture(h, { ghostExceptIds: new Set([7, 9]) });
        assert.deepEqual([shown[7], shown[8]], [['opaque 1.000 override:0'], ['ghost 0.120 override:0']]);
        assert.ok(h.renderer['entityLayers']['splits'][0]!.image.length <= 128, 'two short lists, aligned');
    });

    it('reads no shapes back, uploads the ids once per change and frees its uniform blocks', async () => {
        const h = await reopen(makeHarness(), MODEL);
        const scene = sceneOf(h);
        const arena = () => meshUniformArena(h.renderer['device'].getDevice()!, MESH_UNIFORM_BYTES).liveSlots;
        const whole = picture(h, {});
        const slots = arena();
        const xray: RenderOptions = { ghostExceptIds: new Set([2]) };
        picture(h, xray);
        assert.equal(scene['partialBatchCache'].size, 0);
        assert.equal(scene['meshDataMap'].size, 0);
        assert.equal(arena(), slots + 2, 'one block for each of the two opacities of the grey batch');
        const writes = h.stats.writes.length, buffers = h.stats.createdBuffers.length;
        picture(h, { ghostExceptIds: new Set([2]) });
        assert.equal(h.stats.writes.length, writes, 'a still frame uploads nothing');
        assert.equal(h.stats.createdBuffers.length, buffers);
        picture(h, { ghostExceptIds: new Set([1]) });
        assert.equal(arena(), slots + 2, 'the superseded blocks are returned');
        assert.deepEqual(picture(h, {}), whole);
        assert.equal(arena(), slots, 'and all of them once X-Ray is off');
    });

    it('while the id table is too small the batch is drawn whole and a frame is asked for', async () => {
        const many = Array.from({ length: 40_000 }, (_, i) => i + 1);
        const h = await reopen(makeHarness(), [{ color: GREY, ids: many }]);
        const xray: RenderOptions = { ghostExceptIds: new Set(many.slice(20_000)) };
        h.renderer['_renderRequested'] = false;
        assert.deepEqual(picture(h, xray).order, [`transparent: ${many}`]);
        const complete = h.renderer.pendingFrameTables();
        await h.settle(); await h.settle(); await h.settle();
        assert.equal(h.renderer['_renderRequested'], true);
        assert.equal(await complete, true, 'the next frame can be right');
        const { shown } = picture(h, xray);
        assert.deepEqual([shown[1], shown[40_000]], [['ghost 0.120 override:0'], ['opaque 1.000 override:0']]);
        assert.equal(h.renderer.pendingFrameTables(), null, 'this frame is');
    });

    it('a frame that leaves partly hidden batches out says so until the hide table fits', async () => {
        const many = Array.from({ length: 40_000 }, (_, i) => i + 1);
        const h = await reopen(makeHarness(), [{ color: GREY, ids: many }]);
        const options: RenderOptions = { hiddenIds: new Set(many.slice(20_000)) };
        assert.deepEqual(picture(h, options).order, []);
        assert.equal(await h.renderer.pendingFrameTables(), true);
        assert.equal(picture(h, options).shown[1]?.length, 1);
        assert.equal(h.renderer.pendingFrameTables(), null);
    });

    for (const refused of [false, true]) {
        it(`temporal smoothing never blends in a frame whose id table was ${refused ? 'refused' : 'too small'}`, async () => {
            const h = makeHarness(true, 1);
            h.renderer['pipeline'] = null;
            h.renderer['device'].init = async () => { /* stub is already initialized */ };
            h.renderer['overlays'].init = () => { /* skip the browser-only text atlas */ };
            try {
                await h.renderer.init();
                const many = Array.from({ length: 40_000 }, (_, i) => i + 1);
                open(h, [{ color: GREY, ids: many }]);
                sceneOf(h).canPartitionBatch = () => false;
                h.renderer.setRasterResolveOptions({ temporalAA: true });
                const xray: RenderOptions = { ghostExceptIds: new Set(many.slice(20_000)) };
                if (refused) h.knobs.scopeOutcome = async (filter) => filter === 'out-of-memory' ? { message: 'refused' } as GPUError : null;
                /** Whether the frame was complete, and whether it blended in the one before. */
                const frame = (): [boolean, boolean] => {
                    h.render(xray);
                    return [h.renderer.pendingFrameTables() === null, h.renderer['rasterResolve']!['temporal']!['reusedHistory']];
                };
                assert.deepEqual(frame(), [false, false]);
                await h.renderer.pendingFrameTables();
                h.renderer['_renderRequested'] = false;
                assert.deepEqual(frame(), [!refused, false], 'starts afresh');
                assert.equal(h.renderer['_renderRequested'], !refused, 'a frame that cannot get better asks for no further one');
                assert.deepEqual(frame(), [!refused, !refused], 'complete frames blend as ever');
            } finally { h.renderer.destroy(); }
        });
    }

    it('a table WebGPU refuses is reported as never coming', async () => {
        const many = Array.from({ length: 40_000 }, (_, i) => i + 1);
        const h = await reopen(makeHarness(), [{ color: GREY, ids: many }]);
        const xray: RenderOptions = { ghostExceptIds: new Set(many.slice(20_000)) };
        h.knobs.scopeOutcome = async (filter) => filter === 'out-of-memory' ? { message: 'refused' } as GPUError : null;
        picture(h, xray);
        assert.equal(await h.renderer.pendingFrameTables(), false);
        h.knobs.scopeOutcome = null;
        picture(h, xray);
        assert.equal(await h.renderer.pendingFrameTables(), false, 'and stays so while the same table is asked for');
    });
});

const UNIT_BOUNDS = { min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } };

// The sun shadow depth pre-pass is opt-in (RenderOptions.sunShadows). These
// drive the REAL render() loop and read the encoded pass labels, so "no shadow
// pass was encoded" is actually observed rather than assumed — the gap the
// #2670 review flagged (the label lived only in shadow-pass.ts, in no test).
describe('sun shadow pass (#2670 review)', () => {
    it('encodes no shadow-depth-pass on the default off path', () => {
        const h = makeHarness();
        seedBatches(h);
        h.renderer.setModelBounds(UNIT_BOUNDS);
        h.render(); // sunShadows absent → off
        assert.ok(
            !h.stats.passes.includes('shadow-depth-pass'),
            'the zero-cost off path must not encode the depth pre-pass',
        );
        assert.strictEqual(h.renderer['shadowPass'], null, 'no ShadowPass constructed while off');
    });

    it('encodes exactly one shadow-depth-pass when enabled', () => {
        const h = makeHarness();
        seedBatches(h);
        h.renderer.setModelBounds(UNIT_BOUNDS);
        h.render({ sunShadows: { enabled: true } });
        assert.strictEqual(
            h.stats.passes.filter((l) => l === 'shadow-depth-pass').length,
            1,
            'enabling shadows must encode the depth pre-pass exactly once',
        );
    });

    it('fits the shadow map to what the scene draws, with no model bounds set or with ones that cover only a part', () => {
        for (const tracked of [null, { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }]) {
            const h = makeHarness();
            const { grey, red } = seedBatches(h);
            grey.bounds = { min: [-300, 0, -300], max: [0, 40, 0] };
            red.bounds = { min: [0, 0, 0], max: [300, 40, 300] };
            if (tracked) h.renderer.setModelBounds(tracked);
            h.render({ sunShadows: { enabled: true } });
            assert.equal(h.stats.passes.includes('shadow-depth-pass'), true, 'shadows are drawn');
            assert.deepEqual(h.renderer['_framePassesHost'].getDrawnBounds(), { min: { x: -300, y: 0, z: -300 }, max: { x: 300, y: 40, z: 300 } });
        }
    });

    it('an incoming external layer restores SDR and notifies the Live owner once (#13687)', async () => {
        const h = makeHarness();
        seedBatches(h);
        const { renderer } = h;
        const parked = makeHarness();
        const sdr = parked.renderer['pipeline'];
        assert.ok(sdr);
        renderer['ready'] = true;
        renderer['parkedPipeline'] = sdr;
        let exits = 0;
        assert.ok(await renderer.setLiveRendering(true, () => { exits++; }));
        renderer.setExternalTileLayer({
            encode: () => ({ drawCalls: 0, triangles: 0 }), pick: async () => null,
            getResidentGpuBytes: () => 0, getTriangleCount: () => 0, destroy() {},
        });
        assert.equal(renderer['pipeline'], sdr);
        assert.equal(exits, 1);
        assert.equal(await renderer.setLiveRendering(true), false);
        assert.deepEqual(parked.stats.selections, [renderer['overlayTheme'].selection]);
        h.render({ environment: { ambientIntensity: 0.25 } });
        assert.deepEqual(parked.stats.environments, [{ ambientIntensity: 0.25 }]);
        assert.ok(h.stats.submissions > 0);
        await renderer.setLiveRendering(false);
        assert.equal(exits, 1);
    });

    for (const mode of ['replace', 'append', 'stream'] as const) {
        it(`restores SDR on the first drawable ${mode} cloud, not an empty upload (#13687)`, async () => {
            const { renderer } = makeHarness();
            const sdr = makeHarness().renderer['pipeline'];
            assert.ok(sdr);
            renderer['ready'] = true;
            renderer['parkedPipeline'] = sdr;
            let exits = 0;
            assert.ok(await renderer.setLiveRendering(true, () => { exits++; }));
            renderer.setPointClouds([]);
            renderer.addPointClouds([]);
            const chunk = {
                pointCount: 1, positions: Float32Array.of(1, 2, 3),
                bbox: { min: [1, 2, 3] as [number, number, number], max: [1, 2, 3] as [number, number, number] },
            };
            const asset = { expressId: 42, chunk };
            const stream = mode === 'stream' ? renderer.beginPointCloudStream(asset) : undefined;
            assert.equal(exits, 0);
            if (stream) {
                assert.throws(() => renderer.appendPointCloudChunk({ id: -1 }, chunk));
                assert.equal(exits, 0);
                renderer.appendPointCloudChunk(stream, chunk);
            } else if (mode === 'replace') renderer.setPointClouds([asset]);
            else renderer.addPointClouds([asset]);
            assert.equal(renderer.getPointCloudPointCount(), 1);
            assert.equal(renderer['pipeline'], sdr);
            assert.equal(exits, 1);
            assert.equal(await renderer.setLiveRendering(true), false);
        });
    }

    it('detaches the SDR shadow view before parking the pipeline for Live', () => {
        const h = makeHarness();
        seedBatches(h);
        h.renderer.setModelBounds(UNIT_BOUNDS);
        h.render({ sunShadows: { enabled: true } });
        assert.ok(h.renderer['shadowsWired'], 'precondition: the frame wired its shadow map');
        const next = makeHarness().renderer['pipeline'];
        assert.ok(next);
        h.renderer['activateRasterPipeline'](next);
        assert.equal(h.renderer['shadowsWired'], false);
        assert.equal(h.renderer['shadowScratch'][17], 0);
        assert.ok(h.stats.destroyedTextures.includes('shadow-depth'));
    });

    it('frees the depth texture and stops encoding the pass on toggle-off', () => {
        const h = makeHarness();
        seedBatches(h);
        h.renderer.setModelBounds(UNIT_BOUNDS);
        h.render({ sunShadows: { enabled: true } });
        const freedBefore = h.stats.destroyedTextures.filter((l) => l === 'shadow-depth').length;

        h.stats.passes.length = 0;
        h.render({ sunShadows: { enabled: false } });

        assert.ok(
            !h.stats.passes.includes('shadow-depth-pass'),
            'the toggle-off frame must not encode the depth pass',
        );
        assert.strictEqual(
            h.stats.destroyedTextures.filter((l) => l === 'shadow-depth').length,
            freedBefore + 1,
            'toggle-off must release the depth texture, not hold it for the session',
        );
        assert.strictEqual(
            h.renderer['shadowPass'],
            null,
            'ShadowPass is nulled so a later re-enable reconstructs it lazily',
        );
    });
});

describe('rendered clipping query for exact correspondence picking (#4381)', () => {
    it('reports actual section, terrain and box clipping and clears on an unclipped frame', async () => {
        const h = makeHarness();
        seedBatches(h);
        h.render();
        assert.equal(h.renderer.hasActiveClipping(), false);
        h.render({ sectionPlane: { enabled: true, axis: 'down', position: 50 } });
        assert.equal(h.renderer.hasActiveClipping(), true);
        h.render({ sectionPlane: { enabled: false, axis: 'down', position: 50 } });
        assert.equal(h.renderer.hasActiveClipping(), false);
        h.render({ terrainClipY: 0 });
        assert.equal(h.renderer.hasActiveClipping(), true, 'zero is an active terrain elevation');
        const clipBox = { enabled: true, min: [0,0,0] as [number,number,number], max: [1,1,1] as [number,number,number] };
        h.render({ clipBox });
        clipBox.enabled = false;
        assert.equal(h.renderer.hasActiveClipping(), true, 'query describes the rendered snapshot, not mutated options');
        h.render({ clipBox });
        assert.equal(h.renderer.hasActiveClipping(), false);
        await h.settle();
        h.renderer.destroy();
    });
});

// Ambient occlusion (#5384) is `visualEnhancement.contactShading`. These drive
// the real render() loop and read the encoded pass labels and the textures the
// frame allocates, so "AO ran at half resolution" is observed, not assumed.
describe('ambient occlusion post pass (#5384)', () => {
    const AO_PASSES = ['ao', 'ao-blur-h', 'ao-blur-v', 'ao-composite'];
    const aoFrame = (quality: 'off' | 'low' | 'high'): RenderOptions => ({
        visualEnhancement: {
            enabled: true,
            contactShading: { quality, intensity: 0.8, radius: 1 },
            separationLines: { enabled: false },
        },
    });
    const aoTargets = (h: Harness) => h.stats.textures.filter((t) => t.label === 'ao-target' || t.label === 'ao-scratch');

    it('encodes AO for visible point-cloud draws with EDL disabled (#12962)', () => {
        const h = makeHarness();
        h.renderer.setEdlOptions({ enabled: false });
        h.renderer.addPointClouds([{ expressId: 42, chunk: {
            pointCount: 1, positions: new Float32Array([0, 0, 0]),
            bbox: { min: [0, 0, 0], max: [0, 0, 0] },
        } }]);

        h.render({ ...aoFrame('low'), hiddenIds: new Set([42]) });
        assert.ok(!h.stats.passes.includes('ao'), 'an entirely hidden cloud leaves the frame empty');
        h.render(aoFrame('low'));
        assert.deepEqual(h.stats.passes.filter((label) => AO_PASSES.includes(label)), AO_PASSES);
        assert.ok(!h.stats.passes.includes('edl'));
    });

    it('encodes AO, a separable blur and the composite after the scene pass', () => {
        const h = makeHarness();
        seedBatches(h);
        h.render(aoFrame('low'));
        const firstAo = h.stats.passes.indexOf('ao');
        assert.ok(firstAo > 0, `expected the AO passes after the scene pass, got ${JSON.stringify(h.stats.passes)}`);
        assert.deepStrictEqual(h.stats.passes.slice(firstAo, firstAo + 4), AO_PASSES);
    });

    it('works at half resolution on low and full resolution on high', () => {
        const h = makeHarness();
        seedBatches(h);
        h.render(aoFrame('low'));
        assert.deepStrictEqual(
            aoTargets(h).map((t) => [t.width, t.height]),
            [[128, 128], [128, 128]],
            'the 256 px canvas gets 128 px AO and blur targets',
        );
        h.stats.textures.length = 0;
        h.render(aoFrame('high'));
        assert.deepStrictEqual(aoTargets(h).map((t) => [t.width, t.height]), [[256, 256], [256, 256]]);
        assert.ok(h.stats.destroyedTextures.includes('ao-target'), 'the half-resolution target is released on the switch');
    });

    it('allocates nothing while off and releases its targets when switched off', () => {
        const h = makeHarness();
        seedBatches(h);
        h.render(aoFrame('off'));
        assert.ok(!h.stats.passes.includes('ao'), 'no AO pass while off');
        assert.deepStrictEqual(aoTargets(h), [], 'no AO targets while off');

        h.render(aoFrame('low'));
        assert.ok(h.stats.passes.includes('ao'));
        h.stats.passes.length = 0;
        h.render(aoFrame('off'));
        assert.ok(!h.stats.passes.includes('ao'), 'the toggle-off frame must not encode AO');
        assert.deepStrictEqual(
            h.stats.destroyedTextures.filter((l) => l === 'ao-target' || l === 'ao-scratch').sort(),
            ['ao-scratch', 'ao-target'],
            'toggle-off must release the screen-sized targets, not hold them for the session',
        );
    });

    it('keeps its targets across frames of the same size and quality', () => {
        const h = makeHarness();
        seedBatches(h);
        h.render(aoFrame('low'));
        h.render(aoFrame('low'));
        assert.strictEqual(aoTargets(h).length, 2, 'targets are created once, not per frame');
        assert.strictEqual(h.stats.passes.filter((l) => l === 'ao-composite').length, 2);
    });

    it('releases its targets when the renderer is destroyed', async () => {
        const h = makeHarness();
        seedBatches(h);
        h.render(aoFrame('low'));
        await h.settle();
        h.renderer.destroy();
        assert.deepStrictEqual(
            h.stats.destroyedTextures.filter((l) => l === 'ao-target' || l === 'ao-scratch').sort(),
            ['ao-scratch', 'ao-target'],
        );
    });
});

/**
 * #5623 review — the textured draw path called `packMeshMaterial(tpl)` with
 * neither the authored alpha nor `tm.material`, so every textured mesh
 * silently got the opaque-dielectric default no matter what it was authored
 * as. Fixed to `packMeshMaterial(tpl, tm.color[3], tm.material)`, matching
 * the flat/batched call sites. Asserted at the level that actually caught the
 * bug: the material row of the uniform buffer the real render() loop writes
 * for a textured draw, not the source text of the call site.
 */
describe('the textured draw path passes authored alpha and material to packMeshMaterial (#5623 review)', () => {
    function seedTextured(h: Harness, meshes: MeshData[]) {
        const scene = sceneOf(h);
        const device = h.renderer['device'].getDevice();
        const pipeline = h.renderer['pipeline'] as never;
        scene.appendToBatches(meshes, device, pipeline, false);
        return scene.getTexturedMeshes();
    }

    /** The material row (metallic, roughness, transmission flag) of the uniform written for `tm`. */
    function materialRowFor(h: Harness, target: unknown): number[] | null {
        const at = MESH_UNIFORM_OFFSET.metallicRoughness;
        const block = lastBlock(h, target, at + 4);
        return block ? [block[at], block[at + 1], block[at + 2]] : null;
    }

    it('gives an opaque textured mesh the default dielectric', () => {
        const h = makeHarness();
        const textured = seedTextured(h, [texturedTriangle(1)]);

        h.stats.writes.length = 0;
        h.render();

        const row = materialRowFor(h, textured[0].uniformBuffer);
        assert.ok(row, 'expected the textured draw to write the material row');
        assert.equal(row![1], Math.fround(0.9), 'roughness: default dielectric');
        assert.equal(row![2], 0, 'transmission flag: not glass');
    });

    it('gives a textured mesh with an authored translucent tint the glass roughness and transmission flag, not the opaque default', () => {
        const h = makeHarness();
        const mesh = texturedTriangle(1);
        mesh.color = [1, 1, 1, 0.4]; // translucent authored tint
        const textured = seedTextured(h, [mesh]);
        assert.strictEqual(textured.length, 1);

        h.stats.writes.length = 0;
        h.render();

        const row = materialRowFor(h, textured[0].uniformBuffer);
        assert.ok(row, 'expected the textured draw to write the material row');
        // Before the fix this was 0.9 / 0 (the opaque default), because
        // packMeshMaterial(tpl) never saw the authored alpha at all.
        assert.equal(row![1], Math.fround(0.05), 'roughness: expected GLASS_ROUGHNESS from the authored alpha');
        assert.equal(row![2], 1, 'transmission flag: expected glass from the authored alpha');
    });

    it('reads a material attached to the textured mesh, once one is set, the same way the flat/batched paths read mesh.material', () => {
        // Nothing wires this from MeshData yet (#5582: IFC-authored specular is
        // not extracted). This proves the DRAW PATH reads `tm.material` at
        // all — the exact argument the #5623 review found silently dropped —
        // independent of who eventually populates it.
        const h = makeHarness();
        const textured = seedTextured(h, [texturedTriangle(1)]);
        (textured[0] as { material?: unknown }).material = { baseColor: [1, 1, 1, 1], metallic: 0.8, roughness: 0.2 };

        h.stats.writes.length = 0;
        h.render();

        const row = materialRowFor(h, textured[0].uniformBuffer);
        assert.ok(row, 'expected the textured draw to write the material row');
        assert.equal(row![0], Math.fround(0.8), 'metallic override reaches the uniform');
        assert.equal(row![1], Math.fround(0.2), 'roughness override reaches the uniform');
    });
});

describe('colour overrides shade from the entity colour table, not overlay copies (#6076)', () => {
    const BLUE: [number, number, number, number] = [0.125, 0.25, 0.875, 1]; // f32-exact: the table stores f32
    const GREEN: [number, number, number, number] = [0.125, 0.875, 0.25, 1];

    /** overrideParams (x = anchor, y = mode bits) of the LAST uniform write into `buffer`. */
    function overrideLanes(h: Harness, target: unknown): number[] | null {
        const block = uniformBlocks(h, target).at(-1);
        if (!block) return null;
        return [...new Uint32Array(block.buffer, block.byteOffset + MESH_UNIFORM_OFFSET.overrideParams * 4, 4)];
    }

    /** The pipeline bound when the draw that used `vertexBuffer` fired. */
    function pipelineOfDraw(h: Harness, vertexBuffer: GPUBuffer): unknown {
        let pipeline: unknown = null;
        let draw = 0;
        for (const c of h.stats.commands) {
            if (c.op === 'setPipeline') pipeline = c.pipeline;
            if (c.op === 'drawIndexed' && h.stats.draws[draw++] === vertexBuffer) return pipeline;
        }
        return undefined;
    }

    function setOverrides(h: Harness, overrides: Map<number, [number, number, number, number]>): void {
        sceneOf(h).setColorOverrides(overrides, h.renderer['device'].getDevice(), h.renderer['pipeline']!);
    }

    it('allocates and uploads nothing but the table, and adds no draw calls', async () => {
        const { OVERRIDE_PARAM_PAINT, OVERRIDE_PARAM_EMPHASIZE } = await requireColorTable();
        const h = makeHarness();
        const { grey, red } = seedBatches(h);
        h.render();
        const baseline = h.renderer.getFrameStats()?.drawCalls;
        assert.ok(baseline !== undefined && baseline > 0, 'sanity: the batches drew');

        const createdBefore = h.stats.createdBuffers.length;
        h.stats.writes.length = 0;
        setOverrides(h, new Map([[1, BLUE], [3, BLUE]]));
        const created = h.stats.createdBuffers.slice(createdBefore);
        assert.equal(created.length, 1, 'no overlay vertex/index/uniform buffers');
        assert.equal(h.stats.writes.length, 1, 'one upload');

        h.stats.writes.length = 0;
        h.stats.commands.length = 0;
        h.stats.draws.length = 0;
        h.render();
        assert.equal(h.renderer.getFrameStats()?.drawCalls, baseline, 'the same draw calls as without overrides');
        const table = sceneOf(h).getEntityColorTable().getBuffer();
        assert.equal(created[0], table, 'the one allocation is the colour table');
        assert.equal(h.stats.boundColorTables.at(-1), table, 'the frame binds the scene table at group(1)');
        assert.deepEqual(overrideLanes(h, red.uniformSlot), [3, OVERRIDE_PARAM_PAINT, 0, 0], 'red batch paints from its anchor');
        assert.deepEqual(overrideLanes(h, grey.uniformSlot), [1, OVERRIDE_PARAM_PAINT, 0, 0], 'grey batch paints from its anchor');

        h.render({ emphasizeOverrides: true });
        assert.deepEqual(overrideLanes(h, red.uniformSlot), [3, OVERRIDE_PARAM_PAINT | OVERRIDE_PARAM_EMPHASIZE, 0, 0], 'emphasizeOverrides reaches the draw');
    });

    it('holds the colour at the entity slot, and clearing empties the table without touching a batch', async () => {
        const { lookupEntityColor } = await requireColorTable();
        const h = makeHarness();
        const { grey } = seedBatches(h);
        setOverrides(h, new Map([[2, GREEN]]));
        const image = sceneOf(h).getEntityColorTable().getImage();
        assert.deepEqual(lookupEntityColor(image, 2), GREEN);
        assert.equal(lookupEntityColor(image, 1), null);
        assert.equal(lookupEntityColor(image, 3), null);

        const createdBefore = h.stats.createdBuffers.length;
        h.stats.writes.length = 0;
        sceneOf(h).clearColorOverrides();
        assert.equal(h.stats.createdBuffers.length, createdBefore, 'clearing allocates nothing');
        const table = sceneOf(h).getEntityColorTable().getBuffer();
        assert.deepEqual(h.stats.writes.map((w) => w.buffer), [table], 'clearing rewrites only the table');
        assert.deepEqual([...new Uint32Array(h.stats.writes[0].floats.buffer)], [0, 0, 0, 0], 'header reset: count 0');
        assert.equal(lookupEntityColor(sceneOf(h).getEntityColorTable().getImage(), 2), null);

        h.stats.writes.length = 0;
        h.render();
        assert.deepEqual(overrideLanes(h, grey.uniformSlot), [1, 0, 0, 0], 'the entity anchor remains, with painting disabled after clearing');
    });

    it('keeps colour overrides available after CPU geometry is released (#6148 review)', async () => {
        const { lookupEntityColor, OVERRIDE_PARAM_PAINT } = await requireColorTable();
        const h = makeHarness();
        const { grey } = seedBatches(h);
        const scene = sceneOf(h);
        scene.releaseGeometryData();
        assert.equal(scene.isGeometryDataReleased(), true);

        setOverrides(h, new Map([[2, GREEN]]));
        assert.deepEqual(lookupEntityColor(scene.getEntityColorTable().getImage(), 2), GREEN);
        h.render();
        assert.deepEqual(overrideLanes(h, grey.uniformSlot), [1, OVERRIDE_PARAM_PAINT, 0, 0]);
    });

    it('paints a mesh that streams in AFTER the override without another setColorOverrides call', async () => {
        const { lookupEntityColor, OVERRIDE_PARAM_PAINT } = await requireColorTable();
        const h = makeHarness();
        seedBatches(h);
        setOverrides(h, new Map([[9, GREEN]]));
        const createdAfterOverride = h.stats.createdBuffers.length;
        const scene = sceneOf(h);
        scene.appendToBatches([triangle(9, [0.3, 0.3, 0.3, 1])], h.renderer['device'].getDevice(), h.renderer['pipeline']!, false);
        const late = scene.getBatchedMeshes().find((b) => b.expressIds.includes(9));
        assert.ok(late, 'sanity: the late mesh is batched');
        late.bounds = undefined;
        const table: unknown = scene.getEntityColorTable().getBuffer();
        assert.ok(
            h.stats.createdBuffers.slice(createdAfterOverride).every((b) => b !== table),
            'the table is not rebuilt for the late mesh',
        );

        h.stats.writes.length = 0;
        h.render();
        assert.deepEqual(overrideLanes(h, late.uniformSlot), [9, OVERRIDE_PARAM_PAINT, 0, 0]);
        assert.deepEqual(lookupEntityColor(scene.getEntityColorTable().getImage(), 9), GREEN);
    });

    it('paints entities of one bucket whose ids span 2^24, and still promotes them (#6076 review)', async () => {
        const { ENTITY_LANE_ID_SPAN, OVERRIDE_PARAM_PAINT, lookupEntityColor, resolveLaneEntityId } = await requireColorTable();
        // Same model, colour and cell: before page-keyed buckets these two
        // shared one batch whose ids span more than 2^24, the anchor was
        // refused, and both drew unpainted — while routing still promoted them.
        const h = makeHarness();
        const scene = sceneOf(h);
        const low = 10;
        const high = 10 + ENTITY_LANE_ID_SPAN + 100;
        const glass: [number, number, number, number] = [0.6, 0.8, 0.9, 0.4];
        scene.appendToBatches([triangle(low, glass), triangle(high, glass)], h.renderer['device'].getDevice(), h.renderer['pipeline']!, false);
        const batches = scene.getBatchedMeshes();
        for (const b of batches) b.bounds = undefined;
        setOverrides(h, new Map([[low, [1, 0, 0, 1]], [high, [1, 0, 0, 1]]]));
        h.render();
        for (const id of [low, high]) {
            const batch = batches.find((b) => b.expressIds.includes(id));
            assert.ok(batch, `batch for ${id}`);
            assert.deepEqual(overrideLanes(h, batch.uniformSlot), [Math.min(...batch.expressIds), OVERRIDE_PARAM_PAINT, 0, 0], `${id} paints`);
            assert.equal(resolveLaneEntityId(Math.min(...batch.expressIds), id & 0xFFFFFF), id, `${id} resolves to itself`);
            assert.deepEqual(lookupEntityColor(scene.getEntityColorTable().getImage(), id), [1, 0, 0, 1]);
            assert.equal(pipelineOfDraw(h, batch.vertexBuffer), OPAQUE_PIPELINE, `${id} is promoted to opaque`);
        }
    });

    for (const [label, finalize] of [
        ['finalizeStreaming', (s: Scene, d: GPUDevice, p: RenderPipeline) => { s.finalizeStreaming(d, p); }],
        ['finalizeStreamingAsync', (s: Scene, d: GPUDevice, p: RenderPipeline) => s.finalizeStreamingAsync(d, p)],
    ] as const) {
        it(`paints the batch ${label} installs after a mid-stream override, with no re-apply`, async () => {
            const { OVERRIDE_PARAM_PAINT } = await requireColorTable();
            const h = makeHarness();
            const scene = sceneOf(h);
            const device = h.renderer['device'].getDevice();
            const pipeline = h.renderer['pipeline']!;
            scene.appendToBatches([triangle(11, GREY), triangle(12, GREY)], device, pipeline, true);
            setOverrides(h, new Map([[12, GREEN]]));
            const table = scene.getEntityColorTable().getBuffer();
            await finalize(scene, device, pipeline);
            const finalBatch = scene.getBatchedMeshes().find((b) => b.expressIds.includes(12));
            assert.ok(finalBatch, 'finalized batch holds entity 12');
            finalBatch.bounds = undefined;
            assert.equal(scene.getEntityColorTable().getBuffer(), table, 'finalize does not touch the table');
            h.stats.writes.length = 0;
            h.render();
            assert.deepEqual(overrideLanes(h, finalBatch.uniformSlot), [11, OVERRIDE_PARAM_PAINT, 0, 0]);
        });
    }

    it('keeps the opaque promotion of a transparent entity with an override at alpha >= 0.2, and paints only there', async () => {
        const { OVERRIDE_PARAM_PAINT } = await requireColorTable();
        const h = makeHarness();
        const scene = sceneOf(h);
        const glass: [number, number, number, number] = [0.6, 0.8, 0.9, 0.4];
        scene.appendToBatches([triangle(4, glass), triangle(5, [0.2, 0.7, 0.3, 0.4])], h.renderer['device'].getDevice(), h.renderer['pipeline']!, false);
        const batches = scene.getBatchedMeshes();
        for (const b of batches) b.bounds = undefined;
        const promoted = batches.find((b) => b.expressIds.includes(4));
        const ghost = batches.find((b) => b.expressIds.includes(5));
        assert.ok(promoted && ghost && promoted !== ghost, 'sanity: two colour batches');

        // 0.5 is a deliberate colour: promoted to the opaque pipeline and painted.
        // 0.15 is ghost-tier: stays transparent, and a transparent draw never paints.
        setOverrides(h, new Map([[4, [1, 0, 0, 0.5]], [5, [1, 0, 0, 0.15]]]));
        h.render();
        assert.equal(pipelineOfDraw(h, promoted.vertexBuffer), OPAQUE_PIPELINE, 'alpha >= 0.2 override promotes to opaque');
        assert.deepEqual(overrideLanes(h, promoted.uniformSlot), [4, OVERRIDE_PARAM_PAINT, 0, 0]);
        assert.equal(pipelineOfDraw(h, ghost.vertexBuffer), TRANSPARENT_PIPELINE, 'ghost-tier override stays transparent');
        assert.deepEqual(overrideLanes(h, ghost.uniformSlot), [5, 0, 0, 0], 'a transparent draw keeps its entity anchor with painting disabled');
    });
});

/**
 * #5746: the derivative edge darkening in `main.wgsl.ts` read flags.z (enabled)
 * and flags.w (intensity x 1000) off every mesh uniform. It is gone, the edge
 * pass (#5385) is the one edge source, and the two lanes stay in the struct
 * only for layout. `edgeContrast` is still accepted, so a caller passing it
 * must not put anything back into those lanes on any draw path.
 */
describe('mesh uniforms leave the freed edge lanes zero (#5746)', () => {
    const FLAGS = MESH_UNIFORM_OFFSET.flags;

    /** flags as u32 for every write that landed on one of `buffers`. */
    function flagsWrittenTo(h: Harness, targets: Set<unknown>): Uint32Array[] {
        return [...targets].flatMap((t) => uniformBlocks(h, t))
            .filter((b) => b.length >= FLAGS + 4)
            .map((b) => new Uint32Array(b.buffer, b.byteOffset + FLAGS * 4, 4));
    }

    it('batched, selected-individual and textured draws write 0 to flags.z and flags.w with edgeContrast on', () => {
        const h = makeHarness();
        const { grey, red } = seedBatches(h);
        const scene = sceneOf(h);
        const device = h.renderer['device'].getDevice();
        scene.appendToBatches([texturedTriangle(9)], device, h.renderer['pipeline'] as never, false);
        const textured = scene.getTexturedMeshes();
        assert.strictEqual(textured.length, 1);

        h.stats.writes.length = 0;
        // Post passes stay off (the stub GPU has no textures for them); the
        // mesh uniforms are what the old edge block read.
        h.render({
            selectedId: 1,
            visualEnhancement: {
                enabled: true,
                edgeContrast: { enabled: true, intensity: 3 },
                contactShading: { quality: 'off' },
                separationLines: { enabled: false },
            },
        });

        const selected = scene.getMeshes().filter((m) => m.hydrated && m.expressId === 1);
        assert.strictEqual(selected.length, 1, 'selection hydrates an individual mesh');
        const buffers = new Set<unknown>([
            grey.uniformSlot, red.uniformSlot, textured[0].uniformBuffer, selected[0].uniformBuffer,
        ]);
        const flags = flagsWrittenTo(h, buffers);
        assert.ok(flags.length >= 4, `expected a uniform write per draw, got ${flags.length}`);
        // Positive control: the lanes are read at the right offset, because
        // the selected mesh's flags.x carries its selection bit.
        assert.ok(
            flagsWrittenTo(h, new Set([selected[0].uniformBuffer])).some((f) => (f[0] & 1) === 1),
            'selected mesh uniform carries flags.x bit 0',
        );
        for (const f of flags) {
            assert.strictEqual(f[2], 0, 'flags.z (was edgeEnabled) must stay 0');
            assert.strictEqual(f[3], 0, 'flags.w (was edgeIntensityMilli) must stay 0');
        }
    });
});

/**
 * Opaque draws pick the discard-free / no-object-id twin only on frames where
 * it draws the same pixels (opaque-draw-variants.ts): no clipping of any kind,
 * and the object id only while the edge pass reads it.
 */
describe('per-frame opaque draw mode', () => {
    type Mode = { discardFree: boolean; objectId: boolean };
    function recordModes(h: Harness): { kind: string; mode: Mode }[] {
        const modes: { kind: string; mode: Mode }[] = [];
        const stub = h.renderer['pipeline'] as unknown as Record<string | symbol, unknown>;
        (h.renderer as unknown as Record<string, unknown>)['pipeline'] = new Proxy(stub, {
            get(target, prop) {
                if (prop === 'opaquePipeline') return (kind: string, mode: Mode) => { modes.push({ kind, mode }); return OPAQUE_PIPELINE; };
                return Reflect.get(target, prop);
            },
        });
        return modes;
    }

    it('an unclipped perspective frame without edges asks for the discard-free twin without object-id writes', () => {
        const h = makeHarness();
        seedBatches(h);
        const modes = recordModes(h);
        h.render();
        assert.ok(modes.length >= 2, 'both colour batches resolve their pipeline');
        for (const { kind, mode } of modes) {
            assert.strictEqual(kind, 'flat');
            assert.deepStrictEqual(mode, { discardFree: true, objectId: false });
        }
    });

    it('a section plane, clip box or terrain clip keeps the discards', () => {
        const box = { enabled: true, min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] };
        for (const clip of [
            { sectionPlane: { enabled: true, axis: 'down', position: 50 } },
            { clipBox: box },
            { terrainClipY: 0 },
        ] as RenderOptions[]) {
            const h = makeHarness();
            seedBatches(h);
            const modes = recordModes(h);
            h.render(clip);
            assert.ok(modes.length > 0);
            assert.ok(modes.every(({ mode }) => !mode.discardFree), JSON.stringify(clip));
        }
    });
});

describe('the GPU picker allocates on its first pick', () => {
    it('holds no id/depth targets or 100K mesh slots until a pick, then sizes them to it', async () => {
        const h = makeHarness();
        const texturesBefore = h.stats.textures.length;
        const picker = new Picker(h.renderer['device'], 256, 256);
        assert.strictEqual(h.stats.textures.length, texturesBefore, 'construction allocates no texture');
        assert.deepStrictEqual(picker.renderTargets(), [null, null]);
        assert.ok(!h.stats.createdBuffers.some((b) => b.size >= 1024 * 1024), 'no megabyte-scale slot buffer up front');

        (h.renderer as unknown as Record<string, unknown>)['picker'] = picker;
        h.renderer['pickingManager'].setPicker(picker);
        await h.renderer.pick(10, 10);
        const pickTextures = h.stats.textures.slice(texturesBefore).filter((t) => t.label.startsWith('pick-'));
        assert.deepStrictEqual(pickTextures.map((t) => [t.label, t.width, t.height]), [['pick-id', 256, 256], ['pick-depth', 256, 256]]);
        assert.ok(picker.renderTargets().every((t) => t !== null));

        await h.renderer.pick(20, 20);
        assert.strictEqual(h.stats.textures.filter((t) => t.label.startsWith('pick-')).length, 2, 'a same-size pick reuses them');
    });
});

// #8564 option B: the nearest-glass split driven through the REAL renderFrame. The stub
// pass log shows where transparent IFC draws: held out of the main pass, replayed
// depth-only for P1 and the layer count, and drawn between the two splat passes.
describe('#8564 nearest-glass split in the render loop', () => {
    const GLASS: [number, number, number, number] = [0.2, 0.4, 0.8, 0.5];
    const glassDescriptor = {
        layout: {}, vertex: { module: {}, entryPoint: 'vs_main' },
        fragment: { module: {}, entryPoint: 'fs_main', targets: [{ format: 'bgra8unorm' }, { format: 'rgba8unorm' }] },
        depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: false, depthCompare: 'greater' }, multisample: { count: 1 },
    } as unknown as GPURenderPipelineDescriptor;

    async function splitHarness(options: { transparent?: boolean; splats?: boolean; depthInterval?: boolean } = {}) {
        const h = makeHarness();
        const fields = h.renderer as unknown as Record<string, unknown>;
        fields.ready = true;
        const stub = fields.pipeline as Record<string, unknown>;
        fields.pipeline = new Proxy(stub, { get: (target, key) => key === 'getDepthFormat' ? () => 'depth24plus-stencil8' : Reflect.get(target, key) });
        (stub.visibility as OpaqueVisibilityPass).register(TRANSPARENT_PIPELINE as unknown as GPURenderPipeline, glassDescriptor, mainShaderSource);
        const layer = fields.gaussianLayer as Record<string, unknown>;
        (layer.slot as Record<string, unknown>).createBackend = async (): Promise<GaussianBackend> => ({
            upstreamReverseZ: true, upstreamDepthInterval: options.depthInterval ?? true,
            createScene: () => ({ gpuBytes: 64, async replaceRows(_layout: unknown, fill: (writer: { write(): void; copy(): void }) => Promise<unknown>) { await fill({ write() {}, copy() {} }); }, setFilter() {}, destroy() {},
                encode: (_target, _camera, interval) => { h.stats.commands.push({ op: `splats:${interval?.compare ?? 'all'}` }); } }),
        });
        const passes = h.stats.passes;
        const push = passes.push.bind(passes);
        passes.push = (...labels: string[]) => { for (const label of labels) h.stats.commands.push({ op: `pass:${label}` }); return push(...labels); };
        const scene = sceneOf(h);
        scene.appendToBatches([triangle(1, GREY), ...(options.transparent === false ? [] : [triangle(2, GLASS)])], h.renderer['device'].getDevice(), h.renderer['pipeline'] as never, false);
        for (const b of scene.getBatchedMeshes()) b.bounds = undefined;
        if (options.splats !== false) {
            const attributes = {
                count: 1, positions: new Float32Array([0, 0, 0]), scales: new Float32Array([1, 1, 1]),
                rotations: new Float32Array([1, 0, 0, 0]), colors: new Float32Array([1, 0, 0, 1]),
                opacities: new Float32Array([1]), sphericalHarmonics: new Float32Array(), sphericalHarmonicsDegree: 0 as const,
            };
            await h.renderer.gaussianSplats.add({ attributes, placement: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }, modelIndex: 0 }, { qualification: 'internal-unqualified' });
        }
        const named = (pipeline: unknown) => (pipeline as { label?: string } | undefined)?.label;
        const frame = (options: RenderOptions = {}) => { h.stats.commands.length = 0; h.render(options); return h.stats.commands.map((c) => c.op === 'setPipeline'
            ? (c.pipeline === TRANSPARENT_PIPELINE ? 'glass' : c.pipeline === OPAQUE_PIPELINE ? 'opaque' : ['overlay', 'reference-image'].includes(named(c.pipeline) ?? '') ? named(c.pipeline)! : 'variant')
            : c.op).filter((op) => op !== 'setBindGroup' && op !== 'end'); };
        const report = () => h.renderer.gaussianSplats.getStats().compositionReport;
        const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
        return { h, frame, report, tick };
    }
    /** The ops from the main pass's first draw to its end, i.e. before any Gaussian pass. */
    const mainPass = (ops: string[]) => ops.slice(0, ops.findIndex((op) => op.startsWith('pass:ifc-lite-gaussian') || op.startsWith('splats:')));

    it('splits a splat frame around transparent IFC once the depth-only variants exist', async () => {
        const { h, frame, report, tick } = await splitHarness();
        try {
            const first = frame();
            assert.ok(mainPass(first).includes('glass'), 'while compiling, transparent IFC draws in the main pass as before');
            assert.deepEqual(first.filter((op) => op.startsWith('splats:')), ['splats:all']);
            assert.equal(report()?.composition, 'over-transparent-approximate');
            assert.equal(report()?.fallback, 'pipelines-compiling');
            await tick();
            const ops = frame();
            assert.ok(!mainPass(ops).includes('glass'), 'transparent IFC is held out of the main pass');
            const at = (op: string) => ops.indexOf(op);
            assert.deepEqual(['pass:ifc-lite-gaussian-nearest-transparent', 'pass:ifc-lite-gaussian-transparent-layers', 'splats:less-equal', 'pass:ifc-lite-gaussian-transparent', 'splats:greater'].map(at).every((index, i, all) => index >= 0 && (i === 0 || index > all[i - 1])), true, ops.join(' '));
            assert.deepEqual(ops.slice(at('pass:ifc-lite-gaussian-nearest-transparent') + 1, at('pass:ifc-lite-gaussian-transparent-layers')), ['variant', 'drawIndexed'], 'P1 replays the glass draw depth-only');
            assert.deepEqual(ops.slice(at('pass:ifc-lite-gaussian-transparent') + 1, at('splats:greater')), ['glass', 'drawIndexed'], 'the held draw replays between the splat passes');
            assert.equal(report()?.composition, 'nearest-glass-split');
            assert.equal(report()?.transparentLayers, 'unknown');
            await tick();
            assert.equal(report()?.transparentLayers, 'single', 'the frame\'s own occlusion count read back as zero and was published');
            assert.equal(h.renderer.getDiagnostics().errors, 0);
        } finally {
            h.renderer.destroy();
            await h.settle();
        }
    });

    it('keeps the single splat pass, unchanged, without transparent IFC', async () => {
        const { h, frame, report, tick } = await splitHarness({ transparent: false });
        try {
            frame();
            await tick();
            const ops = frame();
            assert.ok(!ops.some((op) => op.startsWith('pass:ifc-lite-gaussian')));
            assert.deepEqual(ops.filter((op) => op.startsWith('splats:')), ['splats:all']);
            assert.equal(report()?.composition, 'no-transparent');
        } finally {
            h.renderer.destroy();
            await h.settle();
        }
    });

    /** Spy every pass descriptor, texture and pipeline compile of the stub device. */
    function spyDevice(h: Harness) {
        const wdev = h.renderer['device'] as unknown as Record<string, unknown>;
        const raw = wdev['device'] as Record<string, unknown>;
        const spy = { passes: [] as GPURenderPassDescriptor[], textures: [] as string[], compiles: 0, querySets: 0 };
        wdev['device'] = new Proxy(raw, { get: (target, key) => {
            const member = Reflect.get(target, key) as (...args: unknown[]) => unknown;
            if (key === 'createCommandEncoder') return () => new Proxy(member() as Record<string, unknown>, { get: (encoder, method) => method === 'beginRenderPass'
                ? (d: GPURenderPassDescriptor) => { spy.passes.push(d); return (encoder.beginRenderPass as (d: unknown) => unknown)(d); } : Reflect.get(encoder, method) });
            if (key === 'createTexture') return (d: GPUTextureDescriptor) => { spy.textures.push(d.label ?? ''); return member(d); };
            if (key === 'createRenderPipelineAsync') return (d: unknown) => { spy.compiles++; return member(d); };
            if (key === 'createQuerySet') return (d: unknown) => { spy.querySets++; return member(d); };
            return member;
        } });
        return spy;
    }

    // #8564 review: IFC-only scenes must provably pay nothing for the split.
    for (const scene of ['no splats', 'hidden splats'] as const) {
        it(`records no extra pass, attachment, texture, query or pipeline with ${scene}`, async () => {
            const { h, frame } = await splitHarness({ splats: scene === 'hidden splats' });
            try {
                if (scene === 'hidden splats') {
                    const layer = (h.renderer as unknown as Record<string, unknown>).gaussianLayer as { records: Map<unknown, { handle: unknown }> };
                    assert.equal(layer.records.size, 1, 'a resident asset exists, only hidden');
                    for (const record of layer.records.values()) h.renderer.gaussianSplats.setVisible(record.handle as never, false);
                }
                const spy = spyDevice(h);
                for (let i = 0; i < 3; i++) {
                    const ops = frame();
                    assert.ok(mainPass(ops).includes('glass') && ops.indexOf('glass') > ops.indexOf('opaque'), 'transparent IFC draws in the main pass');
                    assert.ok(!ops.some((op) => op.startsWith('pass:ifc-lite-gaussian') || op.startsWith('splats:')));
                    await new Promise((resolve) => setTimeout(resolve, 0));
                }
                assert.deepEqual(spy.passes.filter((d) => d.label?.startsWith('ifc-lite-gaussian')), []);
                const main = spy.passes.filter((d) => d.colorAttachments.length === 2);
                assert.equal(main.length, 3, 'one main pass per frame');
                for (const d of main) {
                    const [colour, ids] = d.colorAttachments as GPURenderPassColorAttachment[];
                    assert.equal(colour.loadOp, 'clear');
                    assert.equal(colour.storeOp, 'store', 'the stub has no MSAA, so the swapchain is stored as before');
                    assert.equal(ids.loadOp, 'clear');
                    assert.equal(d.depthStencilAttachment?.stencilStoreOp, 'discard');
                }
                assert.deepEqual(spy.textures.filter((label) => label.includes('gaussian')), []);
                assert.equal(spy.compiles, 0, 'no depth-only variant compiles');
                assert.equal(spy.querySets, 0);
                const layer = (h.renderer as unknown as Record<string, unknown>).gaussianLayer as { glass: { split: unknown } };
                assert.equal(layer.glass.split, null, 'the split never allocated its per-device state');
            } finally {
                h.renderer.destroy();
                await h.settle();
            }
        });
    }

    for (const [why, setup] of [
        ['single-pass-mode', (h: Harness) => h.renderer.gaussianSplats.setCompositionMode('single-pass')],
        ['upstream-interval-missing', () => {}],
    ] as const) {
        it(`reports ${why} and composites over transparent IFC in one pass`, async () => {
            const { h, frame, report, tick } = await splitHarness({ depthInterval: why !== 'upstream-interval-missing' });
            try {
                setup(h);
                frame();
                await tick();
                const ops = frame();
                assert.ok(mainPass(ops).includes('glass'));
                assert.deepEqual(ops.filter((op) => op.startsWith('splats:') || op.startsWith('pass:ifc-lite-gaussian')), ['splats:all']);
                assert.equal(report()?.composition, 'over-transparent-approximate');
                assert.equal(report()?.fallback, why);
            } finally {
                h.renderer.destroy();
                await h.settle();
            }
        });
    }

    it('#8564 review F3: split frames draw reference images and overlays after transparent IFC and before the splats in front, as single passes do', async () => {
        const { h, frame, report, tick } = await splitHarness();
        const fields = h.renderer as unknown as Record<string, Record<string, unknown>>;
        const drawsWith = (label: string) => (pass: GPURenderPassEncoder) => { pass.setPipeline({ label } as unknown as GPURenderPipeline); pass.draw(3); };
        fields.referenceImages.draw = drawsWith('reference-image');
        fields.overlays.draw = drawsWith('overlay');
        try {
            frame();
            await tick();
            const ops = frame();
            const at = (op: string, from = 0) => ops.indexOf(op, from);
            const glassPass = at('pass:ifc-lite-gaussian-transparent');
            assert.ok(glassPass > 0 && !mainPass(ops).includes('overlay') && !mainPass(ops).includes('reference-image'), ops.join(' '));
            assert.deepEqual(ops.slice(glassPass + 1, at('splats:greater')), ['glass', 'drawIndexed', 'reference-image', 'draw', 'overlay', 'draw'],
                'glass, then reference images and overlays in their established order, then the splats in front');
            assert.ok(at('splats:less-equal') < glassPass);
            assert.equal(report()?.composition, 'nearest-glass-split');
            assert.equal(report()?.laterOverBehindSplats, true, 'drawing them after the splats behind the glass is disclosed');
            h.renderer.gaussianSplats.setCompositionMode('single-pass');
            const single = frame();
            assert.deepEqual(single.filter((op) => ['glass', 'reference-image', 'overlay', 'splats:all'].includes(op)), ['glass', 'reference-image', 'overlay', 'splats:all'],
                'the single pass has the same relative order');
        } finally {
            h.renderer.destroy();
            await h.settle();
        }
    });
});

// #8564 review (Codex on 372b9ec): established draw order is preserved.
describe('#8564 review: draw order around transparent IFC', () => {
    // The landmark used to be the hydration call, which sat between the
    // transparent draws and the highlight. #9835 moved hydration ahead of the
    // frame (it frees copies, and a buffer freed after the frame wrote it fails
    // the submit), so the order is now pinned on the highlight DRAW itself.
    it('#8564 review F2: IFC-only frames draw transparent partial batches where they always did, before the selection highlight and transparent instances', () => {
        const h = makeHarness();
        const HIGHLIGHT_PIPELINE = { label: 'selection' };
        (h.renderer as unknown as Record<string, unknown>)['pipeline'] = new Proxy(h.renderer['pipeline'] as object, {
            get: (target, prop, receiver) => (prop === 'getSelectionPipeline' ? () => HIGHLIGHT_PIPELINE : Reflect.get(target, prop, receiver)),
        });
        const scene = sceneOf(h);
        const glassColour: [number, number, number, number] = [0.2, 0.4, 0.8, 0.5];
        scene.appendToBatches([triangle(1, GREY), triangle(2, GREY), triangle(3, glassColour), triangle(4, glassColour)], h.renderer['device'].getDevice(), h.renderer['pipeline'] as never, false);
        for (const b of scene.getBatchedMeshes()) b.bounds = undefined;
        const hydrate = h.renderer.createMeshFromData.bind(h.renderer);
        h.renderer.createMeshFromData = (piece) => { h.stats.commands.push({ op: 'hydrate' }); return hydrate(piece); };
        try {
            h.stats.commands.length = 0;
            h.render({ hiddenIds: new Set([4]), selectedId: 1 }); // glass {3,4} with 4 hidden: drawn whole, 4 discarded on the GPU
            const ops = h.stats.commands.map((c) => c.op !== 'setPipeline' ? c.op : c.pipeline === TRANSPARENT_PIPELINE ? 'glass' : c.pipeline === HIGHLIGHT_PIPELINE ? 'highlight' : c.op);
            const glass = ops.indexOf('glass'), hydration = ops.indexOf('hydrate'), highlight = ops.indexOf('highlight');
            assert.ok(glass >= 0 && hydration >= 0 && highlight >= 0, ops.join(' '));
            assert.equal(ops[glass + 1], 'setBindGroup');
            // #9916: a later mask/instance draw must not stand in for an empty
            // highlight. Bound both draw assertions to their active pipeline.
            const commands = h.stats.commands;
            const pipelineDraws = (start: number) => {
                const end = commands.findIndex((c, i) => i > start && (c.op === 'setPipeline' || c.op === 'end'));
                assert.ok(end > start, 'the pipeline segment ends at a switch or pass end');
                return commands.slice(start + 1, end).filter((c) => c.op === 'drawIndexed');
            };
            const glassDraws = pipelineDraws(glass);
            assert.equal(glassDraws.length, 1, 'the transparent pipeline draws the partly hidden glass batch once');
            assert.equal(glassDraws[0].indexCount, 6, 'whole: the hidden triangle is dropped per fragment (#10264 S2)');
            assert.ok(commands.indexOf(glassDraws[0]) < highlight, 'the partly hidden transparent batch draws before the selection highlight');
            const highlightDraws = pipelineDraws(highlight);
            assert.equal(highlightDraws.length, 1, 'the highlight pipeline itself draws the selected triangle');
            assert.equal(highlightDraws[0].indexCount, 3);
            const selectedMesh = scene.getMeshes().find((mesh) => mesh.hydrated && mesh.expressId === 1);
            assert.ok(selectedMesh, 'selection hydration created the selected mesh');
            assert.strictEqual(highlightDraws[0].vertexBuffer, selectedMesh.vertexBuffer);
            assert.ok(hydration < ops.indexOf('setPipeline'), `the highlight copy is built before the frame draws anything (#9835): ${ops.join(' ')}`);
        } finally {
            h.renderer.destroy();
        }
    });

});

describe('the frame draws in an order that does not depend on the load (#14934)', () => {
    it('for see-through and opaque batches, whatever order they arrived in', () => {
        const colours: [number, number, number, number][] = [[0.2, 0.4, 0.8, 0.5], [0.9, 0.4, 0.1, 0.5], GREY, [1, 0, 0, 1]];
        const parts = colours.map((colour, i) => triangle(i + 1, colour));
        const drawn = (order: readonly MeshData[]): number[] => {
            const h = makeHarness();
            try {
                const scene = sceneOf(h);
                for (const part of order) scene.appendToBatches([part], h.renderer['device'].getDevice(), h.renderer['pipeline'] as never, false);
                h.stats.draws.length = 0;
                h.render();
                const entityOf = new Map<unknown, number>(scene.getBatchedMeshes().map((batch) => [batch.vertexBuffer, batch.expressIds[0]!]));
                return h.stats.draws.flatMap((buffer) => entityOf.get(buffer) ?? []);
            } finally {
                h.renderer.destroy();
            }
        };
        const first = drawn(parts);
        assert.equal(new Set(first).size, parts.length, 'every batch is drawn');
        assert.deepEqual(drawn([...parts].reverse()), first);
        assert.deepEqual(drawn([parts[2]!, parts[0]!, parts[3]!, parts[1]!]), first);
    });

    it('drops the cached draw order when the scene empties onto the fallback path', () => {
        const h = makeHarness();
        try {
            const scene = sceneOf(h);
            scene.appendToBatches([triangle(1, GREY)], h.renderer['device'].getDevice(), h.renderer['pipeline'] as never, false);
            h.render();
            const [batch] = scene.getBatchedMeshes();
            assert.ok(batch, 'the batched frame recorded one batch');

            let modelReads = 0;
            const originalModels = batch.modelIndices;
            Object.defineProperty(batch, 'modelIndices', {
                configurable: true,
                get() { modelReads++; return originalModels; },
            });

            h.render();
            assert.equal(modelReads, 0, 'the cached draw order reuses the batch while it stays in the scene');

            const realGetBatches = scene.getBatchedMeshes.bind(scene);
            scene.getBatchedMeshes = () => [];
            h.render(); // empty scene takes the individual-mesh fallback

            scene.getBatchedMeshes = realGetBatches;
            h.render();
            assert.ok(modelReads > 0, 'the empty fallback cleared the cached draw order instead of retaining removed batches');
        } finally {
            h.renderer.destroy();
        }
    });
});
