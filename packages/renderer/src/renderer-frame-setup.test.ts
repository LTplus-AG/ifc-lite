/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeFrameClearColor,
    prepareRendererFramePasses,
    type RendererFramePassesHost,
} from './renderer-frame-setup.js';
import { prepareRendererFrameVisibility, type RendererFrameVisibilityHost } from './renderer-frame-visibility.js';
import { resolveContributionThresholdPx } from './contribution-cull.js';
import { InteractionEffectsGovernor } from './interaction-effects-governor.js';
import { PickClipRevision } from './pick-clip-revision.js';
import { SelectionSnapshot } from './selection-highlight.js';
import { LastingVisibility, VisibilityEpochTracker } from './visibility-epoch.js';
import { VisualEnhancementResolver } from './visual-enhancement.js';
import { XRayAlpha, XRayEpochTracker } from './xray-alpha.js';
import { DEFAULT_GHOST_ALPHA } from './overlay-routing.js';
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
    it('normalizeFrameClearColor gives the default, converts a tuple, and passes an object through', () => {
        assert.deepEqual(normalizeFrameClearColor({}), { r: 0.1, g: 0.1, b: 0.1, a: 1 });
        assert.deepEqual(normalizeFrameClearColor({ clearColor: [0.2, 0.4, 0.6, 0.8] }), { r: 0.2, g: 0.4, b: 0.6, a: 0.8 });
        const literal = { r: 0.5, g: 0.25, b: 0.75, a: 1 };
        assert.equal(normalizeFrameClearColor({ clearColor: literal }), literal);
    });

    /** Real trackers around a fake scene, pipeline and highlighter that log each call with its arguments. */
    function makeVisibilityHarness() {
        const calls: unknown[][] = [];
        const s = { queued: false, overrideGen: 0, batched: 0, textured: 0, needsResize: false, meshes: [makeMesh(10), makeMesh(20), makeMesh(30)] };
        const overrides = new Map<number, [number, number, number, number]>();
        const highlighted = [makeMesh(99)];
        const table = {} as ReturnType<typeof sectionExclusions>;
        const gpu = { id: 'gpu' };
        const governor = { frame: (...args: Parameters<InteractionEffectsGovernor['frame']>) => { calls.push(['governor', args[0], args[2], args[3]]); return false; } };
        const scene = {
            hasQueuedMeshes: () => s.queued,
            getColorOverrideGeneration: () => s.overrideGen,
            dropAllPartialCaches: (keepEvicted?: boolean) => { calls.push(['dropAllPartialCaches', keepEvicted]); },
            getBatchedMeshes: () => new Array<never>(s.batched),
            getTexturedMeshes: () => new Array<never>(s.textured),
            getMeshes: () => { calls.push(['getMeshes']); return s.meshes; },
            setInstancedVisibility: (...args: unknown[]) => { calls.push(['setInstancedVisibility', ...args]); },
            setInstancedGhosting: (...args: unknown[]) => { calls.push(['setInstancedGhosting', ...args]); },
            getColorOverrides: () => overrides,
        };
        const pipeline = {
            getUniformBufferSize: () => 336,
            getBindGroupLayout: () => ({} as GPUBindGroupLayout),
            getBatchSelectionPipeline: () => null,
            needsResize: (w: number, h: number) => { assert.deepEqual([w, h], [640, 480]); return s.needsResize; },
            resize: (w: number, h: number) => { calls.push(['resize', w, h]); },
        };
        const host: RendererFrameVisibilityHost<typeof pipeline, { id: string }, typeof scene> = {
            canvas: { width: 640, height: 480 }, scene, pipeline,
            visualEnhancementResolver: new VisualEnhancementResolver(), interactionEffects: governor,
            selection: new SelectionSnapshot(), visibilityEpochs: new VisibilityEpochTracker(),
            markerVisibility: new LastingVisibility(), xrayEpochs: new XRayEpochTracker(),
            selectionHighlight: {
                resolve: (from, input, createMesh, createMerged, target) => {
                    assert.equal(from, scene);
                    assert.deepEqual([target.device, target.pipeline, target.table], [gpu, pipeline, table]);
                    calls.push(['highlight', input]);
                    assert.equal(createMesh({ expressId: 1 } as never), false);
                    assert.equal(createMerged([], {} as never), true);
                    target.onTableReady();
                    target.onPipelineReady();
                    return highlighted;
                },
            },
            raycastEngine: { cornerMarkers: { set: (value) => { calls.push(['cornerMarkers.set', value]); } } },
            visibilityVersion: 0, lastColorOverrideGen: 0, xrayVersion: 0, partialBatchEpoch: 0,
            lastHadPartialSources: false, xrayAlpha: null, xrayAlphaEpoch: -1,
            createMeshFromData: (piece) => { calls.push(['createMeshFromData', piece.expressId]); return { ok: false, reason: 'device-lost' } as never; },
            createMergedMeshes: (pieces) => { calls.push(['createMergedMeshes', pieces.length]); return true; },
            ensureMeshResources: () => { calls.push(['ensureMeshResources']); },
            requestRender: () => { calls.push(['requestRender']); },
            getSectionExclusions: (device) => { assert.equal(device, gpu); return table; },
        };
        const frustum: ReturnType<typeof sourceFrustumFromRte> = { planes: [] };
        const frame = (options: RenderOptions) => { calls.length = 0; return prepareRendererFrameVisibility(host, options, gpu, frustum); };
        const named = (name: string) => calls.filter((c) => c[0] === name).map((c) => c.slice(1));
        return { host, s, calls, frame, named, frustum, overrides, highlighted };
    }
    const ids = (meshes: readonly Mesh[]) => meshes.map((m) => m.expressId);

    it('prepareRendererFrameVisibility runs its steps in order and hands each the frame inputs', () => {
        const h = makeVisibilityHarness();
        h.s.needsResize = true;
        h.s.batched = 1;
        const hiddenIds = new Set([20]), isolatedIds = new Set([10, 20]), selectedIds = new Set([10, 30]);
        const ghostExceptIds = new Set([10]), transparencyOverrides = new Map([[30, 0.25]]);
        const out = h.frame({
            hiddenIds, isolatedIds, selectedId: 10, selectedIds, selectedItemId: 7, selectedModelIndex: 2,
            ghostExceptIds, ghostAlpha: 0.4, transparencyOverrides,
            isInteracting: true, interactionFrameIntervalMs: 16,
        });
        assert.deepEqual(h.calls, [
            ['governor', true, false, 16],
            ['cornerMarkers.set', null],
            ['highlight', {
                selected: new Set([10, 30]), selectionVersion: 1, hiddenIds, isolatedIds, visibilityVersion: out.newVisibilityVersion,
                modelIndex: 2, itemFilterExpressId: 10, itemFilterItemId: 7, pool: true,
            }],
            ['createMeshFromData', 1], ['createMergedMeshes', 0], ['requestRender'], ['requestRender'],
            // Meshes are read after the highlight resolves: it retires old copies first.
            ['getMeshes'],
            ['setInstancedVisibility', hiddenIds, isolatedIds],
            ['setInstancedGhosting', ghostExceptIds, new Set([10, 30]), 0.4, transparencyOverrides],
            ['ensureMeshResources'],
            ['resize', 640, 480],
        ]);
        assert.deepEqual(ids(out.meshes), [10]);
        assert.equal(out.selectedMeshes, h.highlighted);
        assert.equal(out.colorOverrides, h.overrides);
        assert.deepEqual([out.interacting, out.governorEffectsLive, out.hasIsolatedFilter, out.hasVisibilityFiltering, out.xrayActive], [true, false, true, true, true]);
        assert.deepEqual([out.selectedId, out.selectedIds, out.selectedModelIndex], [10, selectedIds, 2]);
        // Selected entities keep full alpha; everything outside the ghost set fades.
        assert.equal(out.alphaForMesh(10, 1), 1);
        assert.equal(out.alphaForMesh(20, 1), 0.4);
        assert.equal(out.alphaForBatch({ expressIds: [20] } as never, 1), out.xray.forBatch({ expressIds: [20] } as never, 1));
    });

    it('prepareRendererFrameVisibility uses its defaults, and counts streaming and queued frames as unstable', () => {
        const h = makeVisibilityHarness();
        const out = h.frame({});
        assert.deepEqual(h.named('governor'), [[false, false, 0]]);
        assert.deepEqual(h.named('setInstancedGhosting'), [[null, new Set(), DEFAULT_GHOST_ALPHA, undefined]]);
        assert.deepEqual(h.named('resize'), []);
        assert.deepEqual(ids(out.meshes), [10, 20, 30]);
        const input = () => h.named('highlight')[0][0] as Record<string, unknown>;
        assert.equal(input().pool, false);
        // An item filter needs a selected entity.
        h.frame({ selectedItemId: 7 });
        assert.deepEqual([input().itemFilterExpressId, input().itemFilterItemId], [undefined, undefined]);
        h.frame({ selectedItemId: 7, selectedId: null });
        assert.deepEqual([input().itemFilterExpressId, input().itemFilterItemId], [undefined, undefined]);
        h.s.textured = 1;
        h.frame({ isStreaming: true });
        assert.equal(input().pool, true);
        assert.deepEqual(h.named('governor'), [[false, true, 0]]);
        h.s.queued = true;
        h.frame({});
        assert.deepEqual(h.named('governor'), [[false, true, 0]]);
    });

    it('prepareRendererFrameVisibility moves the partial-batch epoch once for each input that changes a subset (#4129)', () => {
        const h = makeVisibilityHarness();
        const ghostExceptIds = new Set([10]);
        const steps: Array<[string, RenderOptions, boolean]> = [
            ['first X-Ray frame', { ghostExceptIds }, true],
            ['same frame again', { ghostExceptIds }, false],
            ['selection while X-Ray is on', { ghostExceptIds, selectedId: 20 }, true],
            ['same selection', { ghostExceptIds, selectedId: 20 }, false],
            ['hide', { ghostExceptIds, selectedId: 20, hiddenIds: new Set([30]) }, true],
            ['identical hide set', { ghostExceptIds, selectedId: 20, hiddenIds: new Set([30]) }, false],
        ];
        for (const [name, options, changes] of steps) {
            const epoch = h.host.partialBatchEpoch, xray = h.host.xrayAlpha;
            const out = h.frame(options);
            assert.equal(h.host.partialBatchEpoch, epoch + (changes ? 1 : 0), name);
            assert.equal(out.partialEpochChanged, changes, name);
            assert.equal(h.host.xrayAlpha !== xray, changes, `${name}: the alpha table is rebuilt exactly with the epoch`);
            assert.equal(out.xray, h.host.xrayAlpha);
            assert.equal(out.newVisibilityVersion, h.host.visibilityVersion);
        }
        h.s.overrideGen = 5;
        const epoch = h.host.partialBatchEpoch;
        assert.equal(h.frame(steps[5][1]).colorOverrideGen, 5);
        h.frame(steps[5][1]);
        assert.equal(h.host.partialBatchEpoch, epoch + 1, 'a colour override moves it once');
    });

    it('prepareRendererFrameVisibility gives the X-Ray epoch the selection version, not only the ids', () => {
        const h = makeVisibilityHarness();
        const seen: unknown[][] = [];
        const tracker = h.host.xrayEpochs;
        Object.assign(h.host, { xrayEpochs: { update: (...args: Parameters<XRayEpochTracker['update']>) => { seen.push([args[1], args[2]]); return tracker.update(...args); } } });
        const gestures: unknown[] = [];
        const selection = h.host.selection;
        Object.assign(h.host, { selection: { getVersion: () => selection.getVersion(), update: (...args: Parameters<SelectionSnapshot['update']>) => { gestures.push(args[2]); return selection.update(...args); } } });
        h.frame({ selectedId: 10, isInteracting: true });
        h.frame({ selectedId: 20 });
        h.frame({ selectedId: 20 });
        assert.deepEqual(seen, [[new Set([10]), 1], [new Set([20]), 2], [new Set([20]), 2]]);
        assert.deepEqual(gestures, [true, false, false], 'a gesture frame may use the bounded selection check');
    });

    it('prepareRendererFrameVisibility releases partial caches once, when the last source turns off (#9227)', () => {
        const h = makeVisibilityHarness();
        const sources: RenderOptions[] = [
            { hiddenIds: new Set([20]) }, { isolatedIds: new Set([10]) },
            { ghostExceptIds: new Set([10]) }, { transparencyOverrides: new Map([[10, 0.5]]) },
        ];
        for (const source of sources) {
            h.frame(source);
            assert.deepEqual(h.named('dropAllPartialCaches'), []);
            h.frame({});
            assert.deepEqual(h.named('dropAllPartialCaches'), [[true]]);
            h.frame({});
            assert.deepEqual(h.named('dropAllPartialCaches'), []);
        }
    });

    it('prepareRendererFrameVisibility keeps corner markers through a capture that only changes the filter (#12126)', () => {
        const h = makeVisibilityHarness();
        h.frame({});
        h.frame({ hiddenIds: new Set([20]), restoreEvictedForCapture: true });
        assert.deepEqual(h.named('cornerMarkers.set'), []);
        h.frame({ hiddenIds: new Set([20]) });
        assert.deepEqual(h.named('cornerMarkers.set'), [[null]]);
    });

    it('prepareRendererFrameVisibility filters by hide, isolate and frustum, and skips culling if the index fails', () => {
        const h = makeVisibilityHarness();
        // An empty hide set filters nothing; an isolate set filters on its own.
        assert.equal(h.frame({ hiddenIds: new Set() }).hasVisibilityFiltering, false);
        assert.deepEqual(ids(h.frame({ isolatedIds: new Set([10]) }).meshes), [10]);
        const queried: unknown[] = [];
        const spatialIndex = { queryFrustum: (f: unknown) => { queried.push(f); return [20, 30]; }, queryAABB: () => [], raycast: () => [] };
        assert.deepEqual(ids(h.frame({ enableFrustumCulling: true, spatialIndex, hiddenIds: new Set([30]) }).meshes), [20]);
        assert.deepEqual(queried, [h.frustum]);
        assert.deepEqual(ids(h.frame({ spatialIndex }).meshes), [10, 20, 30]);
        assert.deepEqual(ids(h.frame({ enableFrustumCulling: true }).meshes), [10, 20, 30]);

        const warn = console.warn;
        const warnings: unknown[][] = [];
        console.warn = (...args) => { warnings.push(args); };
        try {
            const broken = { ...spatialIndex, queryFrustum: () => { throw new Error('bvh unavailable'); } };
            assert.deepEqual(ids(h.frame({ enableFrustumCulling: true, spatialIndex: broken, hiddenIds: new Set([20]) }).meshes), [10, 30]);
            assert.equal(warnings.length, 1);
        } finally {
            console.warn = warn;
        }
    });

    it('prepareRendererFramePasses sorts transparent meshes back-to-front, respects short-circuits, and snapshots pick clip state', () => {
        let drawnBoundsReads = 0;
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
            getDrawnBounds: () => { drawnBoundsReads++; return null; },
            shadowOccluderBatches: () => [],
            requestRender: () => {},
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
        assert.equal(drawnBoundsReads, 0, 'the drawn bounds must not be measured when sunShadows are disabled');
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

    /** Every input on: HDR resolve, instance pool, clips, shadows. Each fake logs what it was handed. */
    function makePassesHarness() {
        const calls: unknown[][] = [];
        const tag = (label: string) => ({ label }) as never;
        const views = { canvas: tag('canvas-view'), hdr: tag('hdr-view'), objectId: tag('object-id'), msaa: tag('msaa') };
        const mainEncoder = tag('main-encoder'), tracedEncoder = tag('traced-encoder'), lead = tag('lead-commands');
        const preEncoder = { finish: () => lead } as unknown as GPUCommandEncoder;
        const s = {
            projection: 'orthographic' as 'perspective' | 'orthographic', cullParams: { eye: [1, 2, 3], planes: null, thresholdPx: 4 } as never,
            templates: [{ poolGroup: 0 }, { poolGroup: undefined }] as never[], pooled: true, clipMoved: true,
            sectionEnabled: true, extraPlanes: [{ normal: [1, 0, 0] as [number, number, number], distance: 2, flipped: true }],
            frameBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } } as never,
        };
        const sectionNormal: [number, number, number] = [0, 1, 0];
        const device = { createCommandEncoder: (d?: { label?: string }) => { calls.push(['createCommandEncoder', d?.label]); return d?.label ? preEncoder : mainEncoder; } };
        const pipeline = { getObjectIdTextureView: () => views.objectId, getMultisampleTextureView: () => views.msaa };
        const pool = { flush: () => { calls.push(['pool.flush']); }, cull: (...a: unknown[]) => { calls.push(['pool.cull', ...a]); } };
        const exclusions = { update: (ids: ReadonlySet<number>) => { calls.push(['exclusions.update', ids]); } };
        const camera = { getProjectionMode: () => s.projection };
        const drawnBounds = tag('drawn-bounds'), packed = new Set<Mesh>(), clip = tag('pick-clip');
        const textured: never[] = [], meshes = [makeMesh(10), makeMesh(5, 0.4)];
        const sceneMeshes = [...meshes, makeMesh(20)]; // one more than the frame draws: it is culled or hidden, yet still casts a shadow
        let packInput: Record<string, unknown> = {}, shadowInput: Record<string, unknown> = {};
        const host: RendererFramePassesHost<typeof pipeline, typeof device, typeof pool, typeof exclusions, typeof camera> = {
            canvas: { width: 800, height: 600 }, device: { getFormat: () => 'bgra8unorm' }, camera, pipeline, pixelRatio: 2,
            scene: {
                getInstancedTemplates: () => s.templates, getGpuInstancePool: () => (s.pooled ? pool : null),
                setGpuPoolHover: (...a) => { calls.push(['setGpuPoolHover', ...a]); },
                getTexturedMeshes: () => textured, getMeshes: () => sceneMeshes,
            },
            raycastEngine: { cornerMarkers: { set: (value) => { calls.push(['cornerMarkers.set', value]); } } },
            frameVisibility: { write: (...a) => { calls.push(['frameVisibility.write', ...a.slice(0, 4)]); a[4](); return true; } },
            pickClipRevision: { note: (...a) => { calls.push(['pickClipRevision.note', ...a]); return s.clipMoved; } },
            uniformScratch: new Float32Array(84), uniformScratchU32: new Uint32Array(4), uniformOverrideU32: new Uint32Array(5), shadowScratch: new Float32Array(16),
            rasterResolve: { sceneView: (w, h) => { calls.push(['sceneView', w, h]); return views.hdr; } },
            rasterResolveOptions: { reflections: true },
            loggedSectionBounds: false, visibilityVersion: 3, sectionFrameInput: null, activePickSection: null, sectionExcludedIds: new Set(),
            gpuVisibility: false, activePickExtraPlanes: null, activePickClipBox: null, shadowPass: null, shadowsWired: false,
            resolveSectionFrame: (opts, log) => {
                calls.push(['resolveSectionFrame', opts, log]);
                return { sectionPlaneData: { enabled: s.sectionEnabled, normal: sectionNormal, distance: 4 }, extraPlanes: s.extraPlanes, bounds: s.frameBounds };
            },
            activePickClip: () => clip, getDrawnBounds: () => drawnBounds,
            shadowOccluderBatches: (...a) => { calls.push(['shadowOccluderBatches', ...a]); return []; },
            requestRender: () => { calls.push(['requestRender']); },
            packIndividualMeshUniforms: (input) => { packInput = input as never; calls.push(['pack']); return packed; },
            traceColorFrameEncoder: (capture, encoder) => { calls.push(['trace', capture, encoder]); return tracedEncoder; },
            beginGpuTiming: (...a) => { calls.push(['beginGpuTiming', ...a]); },
            poolCullParams: (...a) => { calls.push(['poolCullParams', ...a]); return s.cullParams; },
            setFrameLeadCommands: (...a) => { calls.push(['setFrameLeadCommands', ...a]); },
            encodeSunShadowPass: (input) => { shadowInput = input as never; calls.push(['shadow']); return true; },
            getSectionExclusions: (d) => { assert.equal(d, device); return exclusions; },
        };
        const visibility = {
            visualEnhancement: new VisualEnhancementResolver().resolve({ separationLines: { enabled: false } }), interacting: true, governorEffectsLive: true,
            hasIsolatedFilter: false, hasVisibilityFiltering: false, selectedId: 5, selectedIds: new Set([5]), selectedModelIndex: 1,
            selectedExpressIds: new Set([5]), newVisibilityVersion: 3, colorOverrideGen: 0, partialEpochChanged: false, xrayActive: false,
            selectedMeshes: [], meshes, xray: new XRayAlpha({}, new Set()), colorOverrides: null,
            alphaForMesh: (_id: number, fallback: number) => fallback, alphaForBatch: (_b: unknown, fallback: number) => fallback,
        } as Parameters<typeof prepareRendererFramePasses>[1]['visibility'];
        const input = {
            device, currentTexture: { createView: () => views.canvas }, colorCapture: null, viewProj: new Float32Array(16),
            relativeToEyeFrame: tag('rte') as RelativeToEyeFrame, rteCullFrustum: { planes: tag('planes') } as Parameters<typeof prepareRendererFramePasses>[1]['rteCullFrustum'],
            rteCullCamera: [7, 8, 9] as [number, number, number], visibility,
        };
        const frame = (options: RenderOptions, extra: Partial<typeof input> | { colorCapture: never } = {}) => {
            calls.length = 0;
            return prepareRendererFramePasses(host, { ...input, ...extra, options });
        };
        const named = (name: string) => calls.filter((c) => c[0] === name).map((c) => c.slice(1));
        return { host, s, calls, frame, named, views, input, device, pipeline, pool, exclusions, camera, clip, drawnBounds, packed, meshes, sceneMeshes, textured, sectionNormal, mainEncoder, tracedEncoder, preEncoder, lead, packInput: () => packInput, shadowInput: () => shadowInput };
    }

    it('prepareRendererFramePasses runs its steps in order and hands each the frame inputs', () => {
        const h = makePassesHarness();
        const hiddenIds = new Set([1]), isolatedIds = new Set([2]), sectionExcludedIds = new Set([42]);
        const extra = { normal: [1, 0, 0], distance: 2 } as never;
        const options: RenderOptions = {
            sectionPlane: { axis: 'down', position: 50, enabled: true, flipped: true }, extraSectionPlanes: [extra], buildingRotation: 0.5,
            sectionExcludedIds, hiddenIds, isolatedIds, restoreEvictedForCapture: true,
            clipBox: { enabled: true, min: [0, 0, 0], max: [5, 5, 5] }, sunShadows: { enabled: true },
            contributionCull: { enabled: true, thresholdPx: 3, interactingThresholdPx: 9 } as never,
            hoverOutline: { id: 10, modelIndex: 4 } as never,
        };
        const out = h.frame(options);
        assert.deepEqual(h.calls, [
            ['sceneView', 800, 600], ['resolveSectionFrame', options, true],
            ['exclusions.update', sectionExcludedIds],
            ['frameVisibility.write', h.exclusions, 3, hiddenIds, isolatedIds], ['requestRender'],
            ['pickClipRevision.note', h.clip, true], ['cornerMarkers.set', null], ['pack'],
            ['createCommandEncoder', undefined], ['trace', null, h.mainEncoder], ['beginGpuTiming', h.device, h.tracedEncoder],
            // Instance state is uploaded before the cull reads it, and the cull is recorded ahead of the main encoder.
            ['setGpuPoolHover', 10, 4], ['pool.flush'],
            ['poolCullParams', h.camera, [7, 8, 9], h.input.rteCullFrustum.planes, resolveContributionThresholdPx(options.contributionCull, true), 300],
            ['createCommandEncoder', 'instance-cull'], ['pool.cull', h.preEncoder, h.s.cullParams], ['setFrameLeadCommands', h.tracedEncoder, h.lead],
            ['shadow'],
        ]);
        const { viewProj, relativeToEyeFrame, visibility } = h.input;
        assert.deepEqual(h.packInput(), {
            device: h.device, meshes: h.meshes, viewProj, relativeToEyeFrame,
            meshBuf: h.host.uniformScratch, meshFlags: h.host.uniformScratchU32, overrideU32: h.host.uniformOverrideU32,
            selectedId: 5, selectedIds: visibility.selectedIds, selectedModelIndex: 1, alphaForMesh: visibility.alphaForMesh,
            sectionPlaneData: out.sectionPlaneData, sectionFlipped: true, clipBox: options.clipBox, extraClipPlanes: h.s.extraPlanes,
        });
        const { getOccluderBatches, state, ...shadow } = h.shadowInput() as { getOccluderBatches: () => unknown; state: Record<string, (v?: unknown) => unknown> };
        assert.deepEqual(shadow, {
            device: h.device, encoder: h.tracedEncoder, pipeline: h.pipeline, camera: h.camera, canvasWidth: 800, canvasHeight: 600, options,
            bounds: h.drawnBounds, relativeToEyeFrame, sectionPlaneData: out.sectionPlaneData, sectionExcludedIds, extraClipPlanes: h.s.extraPlanes,
            instancePool: h.pool, directTemplates: [h.s.templates[1]], textured: h.textured, meshes: h.sceneMeshes,
        });
        getOccluderBatches();
        assert.deepEqual(h.named('shadowOccluderBatches'), [[options, h.device]]);
        const pass = {};
        state.setShadowPass(pass); state.setShadowsWired(true);
        assert.deepEqual([h.host.shadowPass === pass, state.getShadowPass() === pass, h.host.shadowsWired, state.getShadowsWired()], [true, true, true, true]);
        assert.equal(state.shadowScratch, h.host.shadowScratch);

        assert.deepEqual(h.host.sectionFrameInput, { primary: options.sectionPlane, extras: [extra], bounds: h.s.frameBounds, buildingRotation: 0.5 });
        assert.equal(h.host.gpuVisibility, true);
        const { opaqueMeshes, transparentMeshes, ...rest } = out;
        assert.deepEqual([ids(opaqueMeshes), ids(transparentMeshes)], [[10], [5]]);
        assert.deepEqual(rest, {
            deferPost: false, effectsLive: true, needsObjectIdPass: true, canvasView: h.views.canvas, sceneColorView: h.views.hdr, sceneFormat: 'rgba16float',
            objectIdView: h.views.objectId, sectionPlaneData: out.sectionPlaneData, extraClipPlanes: h.s.extraPlanes, outsideEyeEnvelope: h.packed,
            encoder: h.tracedEncoder, frameTemplates: h.s.templates, instancePool: h.pool, directTemplates: [h.s.templates[1]],
            colourCull: h.s.cullParams, orthoPre: true, rendererPipeline: h.pipeline, shadowsThisFrame: true, msaaView: h.views.msaa,
        });

        // Picks read a copy: later edits by the caller must not change what was rendered.
        h.sectionNormal[0] = 9; h.s.extraPlanes[0].normal[0] = 9; options.clipBox!.min[0] = 9; options.clipBox!.max[0] = 9; sectionExcludedIds.add(43);
        assert.deepEqual(h.host.activePickSection, { normal: [0, 1, 0], distance: 4, flipped: true });
        assert.deepEqual(h.host.activePickExtraPlanes, [{ normal: [1, 0, 0], distance: 2, flipped: true }]);
        assert.deepEqual(h.host.activePickClipBox, { enabled: true, min: [0, 0, 0], max: [5, 5, 5] });
        assert.deepEqual(h.host.sectionExcludedIds, new Set([42]));
    });

    it('prepareRendererFramePasses clears last frame\'s clips and skips work that is switched off', () => {
        const h = makePassesHarness();
        h.frame({ clipBox: { enabled: true, min: [0, 0, 0], max: [5, 5, 5] } });
        Object.assign(h.s, { sectionEnabled: false, extraPlanes: [], frameBounds: null, clipMoved: false, pooled: false });
        Object.assign(h.host, { rasterResolve: null, loggedSectionBounds: true });
        const out = h.frame({ clipBox: { enabled: false, min: [0, 0, 0], max: [5, 5, 5] } });
        assert.deepEqual([h.host.activePickSection, h.host.activePickExtraPlanes, h.host.activePickClipBox, h.host.sectionFrameInput], [null, null, null, null]);
        assert.equal(h.named('resolveSectionFrame')[0][1], false, 'section bounds are logged once');
        assert.deepEqual(h.named('pickClipRevision.note'), [[h.clip, false]]);
        for (const skipped of ['cornerMarkers.set', 'setGpuPoolHover', 'pool.flush', 'poolCullParams', 'pool.cull', 'setFrameLeadCommands']) assert.deepEqual(h.named(skipped), [], skipped);
        assert.equal(h.shadowInput().bounds, null);
        assert.equal(h.packInput().sectionFlipped, false);
        assert.deepEqual([out.instancePool, out.colourCull, out.orthoPre, out.needsObjectIdPass], [null, null, false, false]);
        // Glass can be authored on the material alone, with an opaque colour.
        h.meshes.push(makeMesh(30, 1, 0.6));
        assert.deepEqual(ids(h.frame({}).transparentMeshes), [30, 5]);
        assert.deepEqual([out.sceneColorView, out.sceneFormat], [h.views.canvas, 'bgra8unorm']);
        assert.equal(out.directTemplates, h.s.templates, 'without a pool every template is drawn directly');
        h.s.pooled = true;
        h.s.templates = [];
        assert.equal(h.frame({}).instancePool, null, 'no templates, no pool');
    });

    it('prepareRendererFramePasses defers post passes only outside a capture, and culls early only in orthographic', () => {
        const h = makePassesHarness();
        assert.equal(h.frame({ deferPostPasses: true }).deferPost, true);
        const capture = {} as never;
        assert.equal(h.frame({ deferPostPasses: true }, { colorCapture: capture }).deferPost, false);
        assert.equal(h.named('trace')[0][0], capture);
        h.s.projection = 'perspective';
        const out = h.frame({});
        assert.deepEqual([out.orthoPre, out.colourCull, h.named('setFrameLeadCommands')], [false, h.s.cullParams, []]);
        assert.deepEqual(h.named('setGpuPoolHover'), [[null, undefined]]);
        h.s.projection = 'orthographic';
        h.s.cullParams = null as never;
        assert.equal(h.frame({}).orthoPre, false);
        Object.assign(h.host, { rasterResolveOptions: { reflections: false } });
        assert.equal(h.frame({}).needsObjectIdPass, false);
    });

    it('prepareRendererFramePasses needs object ids for edge lines only while post effects are live', () => {
        const h = makePassesHarness();
        Object.assign(h.host, { rasterResolve: null }); // reflections need object ids too
        const edges = { ...h.input.visibility, visualEnhancement: new VisualEnhancementResolver().resolve({ separationLines: { enabled: true, quality: 'low' } }) };
        const needs = (options: RenderOptions, visibility: typeof edges) => h.frame(options, { visibility }).needsObjectIdPass;
        assert.equal(needs({}, edges), true);
        assert.equal(needs({ deferPostPasses: true }, edges), false, 'the frame defers its post passes');
        assert.equal(needs({}, { ...edges, governorEffectsLive: false }), false, 'the governor switched effects off');
        assert.equal(needs({}, h.input.visibility), false, 'edge lines are off');
    });

    it('prepareRendererFramePasses keeps a colour-overridden glass mesh opaque unless the user faded it (#677, #13179)', () => {
        const h = makePassesHarness();
        const colorOverrides = new Map<number, [number, number, number, number]>([[5, [1, 0, 0, 1]]]);
        const routed = (visibility: typeof h.input.visibility) => ids(h.frame({}, { visibility }).transparentMeshes);
        assert.deepEqual(routed({ ...h.input.visibility, colorOverrides }), []);
        assert.deepEqual(routed({ ...h.input.visibility, colorOverrides, xray: new XRayAlpha({ transparencyOverrides: new Map([[5, 0.3]]) }, new Set()) }), [5]);
    });
});
