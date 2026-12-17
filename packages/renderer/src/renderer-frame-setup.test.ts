/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeFrameClearColor,
    prepareRendererFramePasses,
    prepareRendererFrameVisibility,
    type RendererFramePassesHost,
    type RendererFrameVisibilityHost,
} from './renderer-frame-setup.js';
import { InteractionEffectsGovernor } from './interaction-effects-governor.js';
import { PickClipRevision } from './pick-clip-revision.js';
import { SelectionSnapshot } from './selection-highlight.js';
import { LastingVisibility, VisibilityEpochTracker } from './visibility-epoch.js';
import { VisualEnhancementResolver, livePostEffects } from './visual-enhancement.js';
import { XRayAlpha, XRayEpochTracker } from './xray-alpha.js';
import { DEFAULT_GHOST_ALPHA, shouldRouteMeshTransparent } from './overlay-routing.js';
import type { Mesh, RenderOptions } from './types.js';
import type { RelativeToEyeFrame } from './relative-to-eye.js';
import type { sourceFrustumFromRte } from './rte-frustum.js';
import type { sectionExclusions } from './section-exclusions.js';

function makeMesh(expressId: number, alpha = 1.0, transparency = 0.0): Mesh {
    return {
        expressId,
        vertexBuffer: {} as GPUBuffer,
        indexBuffer: {} as GPUBuffer,
        indexCount: 3,
        transform: { m: new Float32Array(16) },
        color: [1, 1, 1, alpha],
        material: transparency > 0 ? { baseColor: [1, 1, 1, alpha], metallic: 0, roughness: 0.5, transparency } : undefined,
    };
}

describe('renderer-frame-setup', () => {
    it('normalizeFrameClearColor handles default, tuple, object, and repeated getter evaluation', () => {
        assert.deepEqual(normalizeFrameClearColor({}), { r: 0.1, g: 0.1, b: 0.1, a: 1 });
        assert.deepEqual(normalizeFrameClearColor({ clearColor: [0.2, 0.4, 0.6, 0.8] }), { r: 0.2, g: 0.4, b: 0.6, a: 0.8 });
        const literal = { r: 0.5, g: 0.25, b: 0.75, a: 1 };
        assert.equal(normalizeFrameClearColor({ clearColor: literal }), literal);

        let reads = 0;
        const dynamicTuple = {
            get clearColor(): [number, number, number, number] {
                reads++;
                return [reads * 0.1, 0.2, 0.3, 1];
            },
        };
        const resolved = normalizeFrameClearColor(dynamicTuple);
        assert.equal(reads, 6);
        assert.ok(Math.abs(resolved.r - 0.3) < 1e-12);

        let throwReads = 0;
        const throwingOnSecond = {
            get clearColor(): [number, number, number, number] {
                throwReads++;
                if (throwReads === 2) throw new Error('second read boom');
                return [0.1, 0.2, 0.3, 1];
            },
        };
        assert.throws(() => normalizeFrameClearColor(throwingOnSecond), /second read boom/);
        assert.equal(throwReads, 2);
    });

    it('prepareRendererFrameVisibility drops partial caches when filters clear, tolerates frustum throw, and resizes pipeline', () => {
        const events: string[] = [];
        const droppedPartialArgs: boolean[] = [];
        const resizedTo: Array<[number, number]> = [];
        let cornerMarkerClears = 0;

        const m1 = makeMesh(10);
        const m2 = makeMesh(20);
        const m3 = makeMesh(30);

        const scene = {
            hasQueuedMeshes: () => false,
            getColorOverrideGeneration: () => 1,
            dropAllPartialCaches: (keepEvicted?: boolean) => { droppedPartialArgs.push(Boolean(keepEvicted)); },
            getBatchedMeshes: () => [],
            getTexturedMeshes: () => [],
            getMeshes: () => [m1, m2, m3],
            setInstancedVisibility: () => { events.push('setInstancedVisibility'); },
            setInstancedGhosting: () => { events.push('setInstancedGhosting'); },
            getColorOverrides: () => null,
        };
        const pipeline = {
            getUniformBufferSize: () => 336,
            getBindGroupLayout: () => ({} as GPUBindGroupLayout),
            getBatchSelectionPipeline: () => null,
            needsResize: () => true,
            resize: (w: number, h: number) => { resizedTo.push([w, h]); },
        };

        const host: RendererFrameVisibilityHost<typeof pipeline, { id: string }, typeof scene> = {
            canvas: { width: 640, height: 480 },
            scene,
            visualEnhancementResolver: new VisualEnhancementResolver(),
            interactionEffects: new InteractionEffectsGovernor(),
            selection: new SelectionSnapshot(),
            visibilityEpochs: new VisibilityEpochTracker(),
            markerVisibility: new LastingVisibility(),
            xrayEpochs: new XRayEpochTracker(),
            selectionHighlight: {
                resolve: () => {
                    events.push('selectionHighlight.resolve');
                    return [];
                },
            },
            raycastEngine: { cornerMarkers: { set: () => { cornerMarkerClears++; } } },
            defaultGhostAlpha: DEFAULT_GHOST_ALPHA,
            pipeline,
            visibilityVersion: 0,
            lastColorOverrideGen: -1,
            xrayVersion: 0,
            partialBatchEpoch: 0,
            lastHadPartialSources: false,
            xrayAlpha: null,
            xrayAlphaEpoch: -1,
            createMeshFromData: () => ({ ok: true, value: undefined }),
            createMergedMeshes: () => true,
            ensureMeshResources: () => { events.push('ensureMeshResources'); },
            requestRender: () => { events.push('requestRender'); },
            getSectionExclusions: () => ({} as ReturnType<typeof sectionExclusions>),
        };

        const frustum: ReturnType<typeof sourceFrustumFromRte> = { planes: [] };
        const origWarn = console.warn;
        let warnings = 0;
        console.warn = () => { warnings++; };
        try {
            // Frame 1: hidden filter active + spatialIndex throws -> fallback keeps remaining visible meshes.
            const opts1: RenderOptions = {
                hiddenIds: new Set([20]),
                enableFrustumCulling: true,
                spatialIndex: {
                    queryFrustum: () => { throw new Error('bvh unavailable'); },
                    queryAABB: () => [],
                    raycast: () => [],
                },
            };
            const first = prepareRendererFrameVisibility(host, opts1, { id: 'gpu' }, frustum);
            assert.equal(warnings, 1);
            assert.equal(first.hasVisibilityFiltering, true);
            assert.deepEqual(first.meshes.map((m) => m.expressId), [10, 30]);
            assert.equal(host.lastHadPartialSources, true);
            assert.deepEqual(droppedPartialArgs, []);
            assert.equal(cornerMarkerClears, 1);
            assert.deepEqual(resizedTo, [[640, 480]]);

            // Frame 2: all visibility and X-Ray sources cleared -> releases partial caches preserving evicted parents.
            const second = prepareRendererFrameVisibility(host, {}, { id: 'gpu' }, frustum);
            assert.equal(second.hasVisibilityFiltering, false);
            assert.deepEqual(second.meshes.map((m) => m.expressId), [10, 20, 30]);
            assert.equal(host.lastHadPartialSources, false);
            assert.deepEqual(droppedPartialArgs, [true]);
            assert.equal(cornerMarkerClears, 2);
        } finally {
            console.warn = origWarn;
        }
    });

    it('prepareRendererFramePasses sorts transparent meshes back-to-front, respects short-circuits, and snapshots pick clip state', () => {
        let modelBoundsReads = 0;
        let rasterResolveOptionReads = 0;
        let packedOrder: number[] = [];
        let updatedExclusions: number[] = [];
        let cornerMarkerClears = 0;
        let leadCommandsRecorded = 0;

        const mOpaque = makeMesh(10, 1.0);
        const mGlassLow = makeMesh(5, 0.4);
        const mGlassHigh = makeMesh(25, 0.3);

        const canvasView = { label: 'canvas-view' } as GPUTextureView;
        const objectIdView = { label: 'object-id-view' } as GPUTextureView;
        const msaaView = { label: 'msaa-view' } as GPUTextureView;
        const mainEncoder = { label: 'main-enc' } as GPUCommandEncoder;
        const preBuffer = { label: 'pre-cmd' } as GPUCommandBuffer;
        const preEncoder = { finish: () => preBuffer } as GPUCommandEncoder;

        let encoderCalls = 0;
        const device = {
            createCommandEncoder: () => (++encoderCalls === 1 ? mainEncoder : preEncoder),
        };
        const pipeline = {
            getObjectIdTextureView: () => objectIdView,
            getMultisampleTextureView: () => msaaView,
        };
        const pool = {
            flush: () => {},
            cull: () => {},
        };
        const exclusions = {
            update: (ids: ReadonlySet<number>) => { updatedExclusions = [...ids]; },
        };
        const camera = {
            getProjectionMode: (): 'perspective' | 'orthographic' => 'orthographic',
        };

        const host: RendererFramePassesHost<typeof pipeline, typeof device, typeof pool, typeof exclusions, typeof camera> = {
            canvas: { width: 800, height: 600 },
            device: { getFormat: () => 'bgra8unorm' },
            camera,
            scene: {
                getInstancedTemplates: () => [{ poolGroup: 0 } as ReturnType<RendererFramePassesHost['scene']['getInstancedTemplates']>[number]],
                getGpuInstancePool: () => pool,
                setGpuPoolHover: () => {},
                getTexturedMeshes: () => [],
                getMeshes: () => [mOpaque, mGlassLow, mGlassHigh],
            },
            raycastEngine: { cornerMarkers: { set: () => { cornerMarkerClears++; } } },
            frameVisibility: { write: () => true },
            pickClipRevision: new PickClipRevision(),
            uniformScratch: new Float32Array(84),
            uniformScratchU32: new Uint32Array(4),
            uniformOverrideU32: new Uint32Array(4),
            shadowScratch: new Float32Array(16),
            pipeline,
            pixelRatio: 2,
            rasterResolve: null,
            get rasterResolveOptions() {
                rasterResolveOptionReads++;
                return { toneMapping: 'agx' as const, exposure: 1, reflections: true };
            },
            loggedSectionBounds: false,
            visibilityVersion: 3,
            sectionFrameInput: null,
            activePickSection: null,
            sectionExcludedIds: new Set(),
            gpuVisibility: false,
            activePickExtraPlanes: null,
            activePickClipBox: null,
            shadowPass: null,
            shadowsWired: false,
            resolveSectionFrame: () => ({
                sectionPlaneData: { enabled: true, normal: [0, 1, 0], distance: 4 },
                extraPlanes: [{ normal: [1, 0, 0], distance: 2, flipped: true }],
                bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
            }),
            activePickClip: () => ({
                sectionPlane: host.activePickSection ?? undefined,
                extraPlanes: host.activePickExtraPlanes ?? undefined,
                clipBox: host.activePickClipBox ?? undefined,
            }),
            getModelBounds: () => { modelBoundsReads++; return null; },
            shadowOccluderBatches: () => [],
            requestRender: () => {},
            livePostEffects,
            shouldRouteMeshTransparent,
            packIndividualMeshUniforms: (inp) => {
                packedOrder = inp.meshes.map((m) => m.expressId);
                return new Set();
            },
            traceColorFrameEncoder: (_cap, enc) => enc,
            beginGpuTiming: () => {},
            poolCullParams: () => ({ eye: [0, 0, 0], planes: null, thresholdPx: 0 }),
            setFrameLeadCommands: () => { leadCommandsRecorded++; },
            encodeSunShadowPass: () => false,
            getSectionExclusions: () => exclusions,
        };

        const visibility = {
            visualEnhancement: new VisualEnhancementResolver().resolve(undefined),
            interacting: false,
            governorEffectsLive: true,
            hasIsolatedFilter: false,
            hasVisibilityFiltering: false,
            selectedId: null,
            selectedIds: undefined,
            selectedModelIndex: undefined,
            selectedExpressIds: new Set<number>(),
            newVisibilityVersion: 3,
            colorOverrideGen: 0,
            partialEpochChanged: false,
            xrayActive: false,
            selectedMeshes: [],
            meshes: [mGlassLow, mOpaque, mGlassHigh],
            xray: new XRayAlpha({}, new Set()),
            alphaForMesh: (_id: number, fallback: number) => fallback,
            alphaForBatch: (_b: unknown, fallback: number) => fallback,
            colorOverrides: null,
        };

        const out = prepareRendererFramePasses(host, {
            options: {
                deferPostPasses: true,
                sectionPlane: { axis: 'down', position: 50, enabled: true, flipped: true },
                sectionExcludedIds: new Set([42]),
                clipBox: { enabled: true, min: [0, 0, 0], max: [5, 5, 5] },
                sunShadows: { enabled: false },
            },
            device,
            currentTexture: { createView: () => canvasView },
            colorCapture: null,
            viewProj: new Float32Array(16),
            relativeToEyeFrame: {} as RelativeToEyeFrame,
            rteCullFrustum: { planes: [] },
            rteCullCamera: [0, 0, 0],
            visibility: visibility as Parameters<typeof prepareRendererFramePasses>[1]['visibility'],
        });

        assert.equal(out.deferPost, true);
        assert.equal(out.effectsLive, false);
        assert.equal(rasterResolveOptionReads, 0, 'rasterResolveOptions must not be read when rasterResolve is null');
        assert.equal(modelBoundsReads, 0, 'getModelBounds must not be read when sunShadows are disabled');
        assert.deepEqual(out.opaqueMeshes.map((m) => m.expressId), [10]);
        assert.deepEqual(out.transparentMeshes.map((m) => m.expressId), [25, 5]);
        assert.deepEqual(packedOrder, [10, 25, 5]);
        assert.deepEqual(host.activePickSection, { normal: [0, 1, 0], distance: 4, flipped: true });
        assert.deepEqual(host.activePickExtraPlanes, [{ normal: [1, 0, 0], distance: 2, flipped: true }]);
        assert.deepEqual(host.activePickClipBox, { enabled: true, min: [0, 0, 0], max: [5, 5, 5] });
        assert.deepEqual(updatedExclusions, [42]);
        assert.equal(host.gpuVisibility, true);
        assert.equal(cornerMarkerClears, 1);
        assert.equal(out.orthoPre, true);
        assert.equal(leadCommandsRecorded, 1);
        assert.equal(out.msaaView, msaaView);
    });
});
