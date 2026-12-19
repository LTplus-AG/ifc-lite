/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    activateRendererRasterPipeline,
    applyRendererRasterResolveOptions,
    hasRendererActiveClipping,
    pickRendererAt,
    pickRendererRect,
    probeRendererSurface,
    setRendererLiveRendering,
    type LivePipelineLike,
    type LiveRasterResolveLike,
    type RendererLiveRenderingHost,
    type RendererPickingHost,
} from './renderer-live-hdr-and-picking.js';
import { DEFAULT_OVERLAY_THEME } from './overlay-theme.js';
import { FrameDepthProbe } from './frame-depth-probe.js';
import { Renderer } from './renderer.js';
import type { ExternalTilePickInput, ExternalTilePickRectInput } from './external-tile-layer.js';
import type { PickClipState, PickOptions, PickResult } from './types.js';
import type { RasterResolveOptions } from './raster-resolve.js';

type Destroyable = { destroy(): void };
type FakeDevice = { getDevice(): { id: string }; getFormat(): GPUTextureFormat };
type LiveHost = RendererLiveRenderingHost<{ id: string }, FakeDevice, LivePipelineLike, LiveRasterResolveLike, Destroyable>;

/** Every collaborator logs its call with its arguments, so a test can assert the whole sequence. */
function makeLiveHarness() {
    const events: string[] = [];
    const tags = new Map<LivePipelineLike, string>();
    const pipelineOf = (tag: string, onWarm?: () => void, warm = true): LivePipelineLike => {
        const made: LivePipelineLike = {
            resize: (w, h) => events.push(`${tag}.resize:${w}x${h}`),
            destroy: () => events.push(`${tag}.destroy`),
            ensureQuantizedPipelines: async () => { events.push(`${tag}.ensureQuantized`); onWarm?.(); return warm; },
            selectionColorUniform: { update: (color) => events.push(`${tag}.selectionColor:${color.join()}`) },
            updateShadowUniform: (data) => events.push(`${tag}.updateShadowUniform:enabled=${data[17]}`),
            setShadowDepthView: (view) => events.push(`${tag}.setShadowDepthView:${view}`),
        };
        tags.set(made, tag);
        return made;
    };
    const logged = (name: string): Destroyable => ({ destroy: () => events.push(`${name}.destroy`) });
    const original = pipelineOf('orig');
    const gpu = { id: 'gpu' };
    const device: FakeDevice = { getDevice: () => gpu, getFormat: () => 'bgra8unorm' };
    const resolveOptions: RasterResolveOptions = { exposureEv: 1 };
    const s = {
        ticket: 0, rasterHdr: false, ready: true, pointCount: 0, referenceImages: false,
        externalLayer: null as unknown, gaussianBounds: null as unknown,
        pipeline: original as LivePipelineLike | null, parked: null as LivePipelineLike | null,
        resolve: null as LiveRasterResolveLike | null, exit: undefined as (() => void) | undefined,
        shadowsWired: true, sky: logged('sky') as Destroyable | null, shadow: logged('shadow') as Destroyable | null,
        post: logged('post') as Destroyable | null, probe: logged('probe:orig') as Destroyable | null,
        onLoad: () => {}, nextLive: () => pipelineOf('live'),
    };
    const shadowScratch = new Float32Array(24);
    shadowScratch[17] = 1;
    class FakeRasterResolve implements LiveRasterResolveLike {
        constructor(dev: { id: string }, format: GPUTextureFormat, options: RasterResolveOptions) {
            assert.equal(dev, gpu);
            assert.equal(options, resolveOptions);
            events.push(`resolve.new:${format}`);
        }
        setOptions(): void {}
        destroy(): void { events.push('resolve.destroy'); }
    }
    const host: LiveHost = {
        canvas: { width: 800, height: 600 }, shadowScratch, drawStream: logged('drawStream'),
        bumpLiveTicket: () => ++s.ticket, getLiveTicket: () => s.ticket,
        isRasterHdr: () => s.rasterHdr, isReady: () => s.ready,
        getPipeline: () => s.pipeline,
        setPipeline: (p) => { events.push(`setPipeline:${tags.get(p)}`); s.pipeline = p; },
        getParkedPipeline: () => s.parked, setParkedPipeline: (p) => { s.parked = p; },
        getRasterResolve: () => s.resolve, setRasterResolve: (r) => { s.resolve = r; },
        getRasterResolveOptions: () => resolveOptions,
        setLiveExit: (fn) => { s.exit = fn; },
        notifyLiveExit: () => { events.push('notifyLiveExit'); s.exit?.(); },
        getExternalTileLayer: () => s.externalLayer, getGaussianBounds: () => s.gaussianBounds,
        getPointCloudPointCount: () => s.pointCount, hasReferenceImages: () => s.referenceImages,
        getDevice: () => device,
        loadRasterRuntime: async () => { events.push('loadRuntime'); s.onLoad(); return { RasterResolve: FakeRasterResolve }; },
        createLivePipeline: (dev) => { assert.equal(dev, device); return s.nextLive(); },
        activateRasterPipeline: (next) => activateRendererRasterPipeline(host, next),
        getOverlayTheme: () => DEFAULT_OVERLAY_THEME,
        getSkyPass: () => s.sky, clearSkyPass: () => { s.sky = null; },
        isShadowsWired: () => s.shadowsWired, setShadowsWired: (w) => { s.shadowsWired = w; },
        getShadowPass: () => s.shadow, clearShadowPass: () => { s.shadow = null; },
        getPostPasses: () => s.post, clearPostPasses: () => { s.post = null; },
        getDepthProbe: () => s.probe, setDepthProbe: (p) => { s.probe = p; },
        createDepthProbe: (dev, p) => { assert.equal(dev, gpu); events.push(`probe.new:${tags.get(p)}`); return logged(`probe:${tags.get(p)}`); },
        requestRender: () => events.push('requestRender'),
    };
    return { host, s, events, original, pipelineOf };
}

describe('renderer-live-hdr-and-picking', () => {
    it('applyRendererRasterResolveOptions updates defined fields and requests render only when resolve exists', () => {
        const stored: RasterResolveOptions = { temporalAA: true, reflections: false, toneMapping: 'aces', exposureEv: 0 };
        let renders = 0;
        const applied: RasterResolveOptions[] = [];

        applyRendererRasterResolveOptions(stored, () => null, { temporalAA: false, exposureEv: 1.5 }, () => { renders++; });
        assert.deepEqual(stored, { temporalAA: false, reflections: false, toneMapping: 'aces', exposureEv: 1.5 });
        assert.equal(renders, 0, 'no redraw should be requested when rasterResolve is absent');

        let activeResolve: { setOptions: (o: RasterResolveOptions) => void } | null = { setOptions: (o: RasterResolveOptions) => { applied.push(o); } };
        applyRendererRasterResolveOptions(stored, () => activeResolve, { reflections: true, toneMapping: 'agx' }, () => { renders++; });
        assert.deepEqual(stored, { temporalAA: false, reflections: true, toneMapping: 'agx', exposureEv: 1.5 });
        assert.deepEqual(applied, [{ reflections: true, toneMapping: 'agx' }]);
        assert.equal(renders, 1);

        // An option getter that clears rasterResolve synchronously must skip setOptions() and requestRender().
        applied.length = 0;
        const reentrantOpts: RasterResolveOptions = {
            get exposureEv() {
                activeResolve = null;
                return 2.0;
            },
        };
        applyRendererRasterResolveOptions(stored, () => activeResolve, reentrantOpts, () => { renders++; });
        assert.equal(stored.exposureEv, 2.0);
        assert.deepEqual(applied, []);
        assert.equal(renders, 1);
    });

    const SELECTION = DEFAULT_OVERLAY_THEME.selection.join();

    it('setRendererLiveRendering swaps in the HDR pipeline and restores the original, in order', async () => {
        const { host, s, events, original } = makeLiveHarness();
        let exited = 0;
        assert.equal(await setRendererLiveRendering(host, true, () => { exited++; }), true);
        assert.deepEqual(events, [
            'loadRuntime', 'live.ensureQuantized', 'orig.ensureQuantized', 'resolve.new:bgra8unorm',
            'live.resize:800x600', `live.selectionColor:${SELECTION}`, 'drawStream.destroy', 'sky.destroy',
            // The shadow map is unwired from the OLD pipeline before its pass is destroyed and before the swap.
            'orig.updateShadowUniform:enabled=0', 'orig.setShadowDepthView:null', 'shadow.destroy',
            'post.destroy', 'probe:orig.destroy', 'probe.new:live', 'setPipeline:live', 'requestRender',
            'orig.resize:1x1',
        ]);
        assert.equal(s.parked, original);
        assert.equal(s.shadowsWired, false);
        assert.deepEqual([s.sky, s.shadow, s.post], [null, null, null], 'destroyed passes must not be reused');

        // Already live: only a supplied exit callback replaces the stored one.
        events.length = 0;
        let replaced = 0;
        assert.equal(await setRendererLiveRendering(host, true, () => { replaced++; }), true);
        assert.equal(await setRendererLiveRendering(host, true), true);
        assert.deepEqual(events, []);

        assert.equal(await setRendererLiveRendering(host, false), true);
        assert.deepEqual(events, [
            'orig.resize:800x600', `orig.selectionColor:${SELECTION}`, 'drawStream.destroy',
            'probe:live.destroy', 'probe.new:orig', 'setPipeline:orig', 'requestRender',
            'live.destroy', 'resolve.destroy', 'notifyLiveExit',
        ]);
        assert.deepEqual([s.parked, s.resolve], [null, null]);
        assert.deepEqual([exited, replaced], [0, 1]);

        // Not live: switching off again is a no-op.
        events.length = 0;
        assert.equal(await setRendererLiveRendering(host, false), true);
        assert.deepEqual(events, []);
    });

    it('setRendererLiveRendering calls the exit callback given when it was enabled', async () => {
        const { host } = makeLiveHarness();
        let exited = 0;
        await setRendererLiveRendering(host, true, () => { exited++; });
        await setRendererLiveRendering(host, false);
        assert.equal(exited, 1);
    });

    it('setRendererLiveRendering stores the parked pipeline and resolve before it activates, and drops a stale exit callback', async () => {
        const { host, s, original } = makeLiveHarness();
        s.exit = () => assert.fail('a callback from an earlier session must not fire');
        const atActivation: unknown[] = [];
        const observed: LiveHost = {
            ...host,
            activateRasterPipeline: (next) => { atActivation.push(s.parked, s.resolve !== null); host.activateRasterPipeline(next); },
        };
        assert.equal(await setRendererLiveRendering(observed, true), true);
        assert.deepEqual(atActivation, [original, true]);
        assert.equal(s.exit, undefined);
    });

    it('activateRendererRasterPipeline leaves unwired shadows alone and never sizes a target to zero', () => {
        const { host, s, events, pipelineOf } = makeLiveHarness();
        s.shadowsWired = false;
        activateRendererRasterPipeline({ ...host, canvas: { width: 0, height: 0 } }, pipelineOf('next'));
        assert.equal(events[0], 'next.resize:1x1');
        assert.equal(events.some((e) => e.startsWith('orig.')), false);
        assert.equal(host.shadowScratch[17], 1);
    });

    type LiveState = ReturnType<typeof makeLiveHarness>['s'];
    const refusals: Array<[string, (s: LiveState) => void]> = [
        ['a newer request', (s) => { s.ticket++; }],
        ['a lost renderer', (s) => { s.ready = false; }],
        ['a replaced pipeline', (s) => { s.pipeline = makeLiveHarness().original; }],
        ['an external tile layer', (s) => { s.externalLayer = {}; }],
        ['a Gaussian layer', (s) => { s.gaussianBounds = {}; }],
        ['a point cloud', (s) => { s.pointCount = 1; }],
        ['a reference image', (s) => { s.referenceImages = true; }],
    ];
    for (const [name, refuse] of refusals) {
        it(`setRendererLiveRendering gives up on ${name} at every await, destroying the unused pipeline`, async () => {
            // While the runtime loads: no live pipeline is built at all.
            const loading = makeLiveHarness();
            loading.s.onLoad = () => refuse(loading.s);
            assert.equal(await setRendererLiveRendering(loading.host, true), false);
            assert.deepEqual(loading.events, ['loadRuntime']);

            // While the live pipeline warms up.
            const warming = makeLiveHarness();
            warming.s.nextLive = () => warming.pipelineOf('live', () => refuse(warming.s));
            assert.equal(await setRendererLiveRendering(warming.host, true), false);
            assert.deepEqual(warming.events, ['loadRuntime', 'live.ensureQuantized', 'live.destroy']);

            // While the original pipeline warms up.
            const parking = makeLiveHarness();
            const original = parking.pipelineOf('orig', () => refuse(parking.s));
            parking.s.pipeline = original;
            assert.equal(await setRendererLiveRendering(parking.host, true), false);
            assert.deepEqual(parking.events, ['loadRuntime', 'live.ensureQuantized', 'orig.ensureQuantized', 'live.destroy']);
            assert.deepEqual([parking.s.parked, parking.s.resolve], [null, null]);
        });
    }

    it('setRendererLiveRendering refuses up front, and when either pipeline cannot warm up', async () => {
        const blockers: Array<(s: LiveState) => void> = [
            (s) => { s.ready = false; }, (s) => { s.pipeline = null; },
            (s) => { s.externalLayer = {}; }, (s) => { s.gaussianBounds = {}; },
            (s) => { s.pointCount = 1; }, (s) => { s.referenceImages = true; },
        ];
        for (const block of blockers) {
            const h = makeLiveHarness();
            block(h.s);
            assert.equal(await setRendererLiveRendering(h.host, true), false);
            assert.deepEqual(h.events, [], 'a refused request must not load the runtime');
            assert.equal(h.s.ticket, 1, 'even a refused request supersedes an earlier one');
        }

        // A renderer created with rasterHdr has no SDR pipeline to restore, so both directions refuse.
        const hdr = makeLiveHarness();
        hdr.s.rasterHdr = true;
        hdr.s.parked = hdr.pipelineOf('parked');
        assert.equal(await setRendererLiveRendering(hdr.host, true), false);
        assert.equal(await setRendererLiveRendering(hdr.host, false), false);
        assert.deepEqual(hdr.events, []);

        // A lost renderer keeps its parked pipeline: teardown owns it, not a late "switch off".
        const lost = makeLiveHarness();
        lost.s.parked = lost.pipelineOf('parked');
        lost.s.ready = false;
        assert.equal(await setRendererLiveRendering(lost.host, false), false);
        assert.deepEqual(lost.events, []);

        const coldLive = makeLiveHarness();
        coldLive.s.nextLive = () => coldLive.pipelineOf('live', undefined, false);
        assert.equal(await setRendererLiveRendering(coldLive.host, true), false);
        assert.deepEqual(coldLive.events, ['loadRuntime', 'live.ensureQuantized', 'live.destroy']);

        const coldOriginal = makeLiveHarness();
        coldOriginal.s.pipeline = coldOriginal.pipelineOf('orig', undefined, false);
        assert.equal(await setRendererLiveRendering(coldOriginal.host, true), false);
        assert.deepEqual(coldOriginal.events, ['loadRuntime', 'live.ensureQuantized', 'orig.ensureQuantized', 'live.destroy']);
    });

    it('pick, rectangle pick and surface probe forward every argument and degrade once the device is gone', async () => {
        const calls: unknown[][] = [];
        const gpu = { id: 'gpu' }, canvas = { id: 'canvas' }, camera = { id: 'camera' };
        const layerA = { id: 'layerA' };
        const options: PickOptions = { hiddenIds: new Set([9]) };
        const clipOf = (id: number): PickClipState => ({ sectionExcludedIds: new Set([id]), sectionPlane: null, extraPlanes: null, clipBox: null });
        const clip = clipOf(5), laterClip = clipOf(6);
        const hit: PickResult = { expressId: 42, modelIndex: 0 };
        const rectHits = new Set([42, 43]);
        let alive = false;
        let layer: { id: string } | null = null;
        let currentClip = clip;
        const observedCurrent: boolean[] = [];

        const host: RendererPickingHost<object, object, object, { id: string }, string> = {
            pickPathAlive: () => alive, activePickClip: () => currentClip, getExternalTileLayer: () => layer,
            device: { getDevice: () => gpu }, canvas, camera,
            pickingManager: {
                pick: async (...args) => { calls.push(['pick', ...args]); return hit; },
                pickRect: async (...args) => { calls.push(['pickRect', ...args]); return rectHits; },
            },
            pickWithExternalTileLayer: async (...args) => {
                calls.push(['layerPick', ...args.slice(0, 8)]);
                const [fallback, isCurrent] = [args[8], args[9]];
                observedCurrent.push(isCurrent());
                layer = { id: 'replacement' }; // replaced mid-pick, with a newer frame's clip
                currentClip = laterClip;
                observedCurrent.push(isCurrent());
                return fallback();
            },
            pickRectWithExternalTileLayer: async (...args) => {
                calls.push(['layerRect', ...args.slice(0, 10)]);
                const [runBase, isCurrent] = [args[10], args[11]];
                observedCurrent.push(isCurrent());
                layer = { id: 'replacement' };
                currentClip = laterClip;
                observedCurrent.push(isCurrent());
                return runBase('pre');
            },
            getDepthProbe: () => ({ probe: async (...args) => { calls.push(['probe', ...args]); return { x: 1, y: 2, z: 3 }; } }),
            readCanvasCssSize: () => { calls.push(['cssSize']); return { width: 100, height: 200 }; },
        };

        // Device gone, even with a layer installed: "no hit", and no GPU collaborator is touched (#1901).
        layer = layerA;
        assert.equal(await pickRendererAt(host, 10, 20), null);
        assert.equal(await probeRendererSurface(host, 10, 20), null);
        assert.deepEqual(await pickRendererRect(host, 1, 2, 3, 4), new Set());
        assert.deepEqual(calls, []);

        alive = true;
        layer = null;
        await pickRendererAt(host, 10, 20, options);
        await pickRendererRect(host, 1, 2, 3, 4, options);
        await probeRendererSurface(host, 11, 22);
        assert.deepEqual(calls, [
            ['pick', 10, 20, options, clip],
            ['pickRect', 1, 2, 3, 4, options, clip],
            ['cssSize'],
            ['probe', 11, 22, { width: 100, height: 200 }],
        ]);
        assert.equal(await probeRendererSurface({ ...host, getDepthProbe: () => null }, 11, 22), null);

        // With a layer, the base pick runs later, so it must read the clip of the frame on screen by then.
        calls.length = 0;
        layer = layerA;
        await pickRendererAt(host, 10, 20, options);
        assert.deepEqual(calls, [
            ['layerPick', layerA, gpu, canvas, camera, 10, 20, clip, options],
            ['pick', 10, 20, options, laterClip],
        ]);
        calls.length = 0;
        layer = layerA;
        currentClip = clip;
        await pickRendererRect(host, 1, 2, 3, 4, options);
        assert.deepEqual(calls, [
            ['layerRect', layerA, gpu, canvas, camera, 1, 2, 3, 4, clip, options],
            ['pickRect', 1, 2, 3, 4, options, laterClip, 'pre'],
        ]);
        assert.deepEqual(observedCurrent, [true, false, true, false]);
    });

    it('hasRendererActiveClipping reports each clip on its own', () => {
        assert.equal(hasRendererActiveClipping(null, null, null), false);
        assert.equal(hasRendererActiveClipping({ normal: [1, 0, 0], distance: 0.5, flipped: false }, null, null), true);
        assert.equal(hasRendererActiveClipping(null, [], null), true);
        assert.equal(hasRendererActiveClipping(null, null, { min: [0, 0, 0], max: [1, 1, 1], enabled: true }), true);
    });
});

/** The helpers see `Renderer` only through its host closures, so a closure that does nothing would pass every test above. */
describe('Renderer host wiring', () => {
    function makeRenderer(options?: { rasterHdr?: boolean }) {
        const canvas = { width: 800, height: 600, getBoundingClientRect: () => ({ width: 400, height: 300 }) } as unknown as HTMLCanvasElement;
        const renderer = new Renderer(canvas, options);
        const fields = renderer as unknown as Record<string, unknown>;
        Object.assign(fields.device as object, { device: { limits: {} }, context: {} });
        fields.ready = true;
        return { renderer, fields };
    }
    /** What the real FrameDepthProbe factory reads from a pipeline. */
    const withDepth = (pipeline: LivePipelineLike) => Object.assign(pipeline, { getSampleCount: () => 1, getDepthTexture: () => ({}) });

    it('activateRasterPipeline clears and replaces the real fields', () => {
        const { renderer, fields } = makeRenderer();
        const { events, pipelineOf, original } = makeLiveHarness();
        const next = withDepth(pipelineOf('next'));
        const logged = (name: string): Destroyable => ({ destroy: () => events.push(`${name}.destroy`) });
        const oldProbe = logged('probe');
        Object.assign(fields, { pipeline: original, shadowsWired: true, skyPass: logged('sky'), shadowPass: logged('shadow'), postPasses: logged('post'), depthProbe: oldProbe });
        (fields.shadowScratch as Float32Array)[17] = 1;
        fields.overlayTheme = { ...DEFAULT_OVERLAY_THEME, selection: [0.1, 0.2, 0.3, 0.4] };
        // The GPU half of the renderer's own draw stream, which destroy() must release.
        (fields.drawStream as Record<string, unknown>).stream = logged('drawStream.gpu');
        renderer.consumeRenderRequest();

        (fields.activateRasterPipeline as (p: LivePipelineLike) => void).call(renderer, next);

        assert.deepEqual(events, [
            'next.resize:800x600', 'next.selectionColor:0.1,0.2,0.3,0.4', 'drawStream.gpu.destroy', 'sky.destroy',
            'orig.updateShadowUniform:enabled=0', 'orig.setShadowDepthView:null', 'shadow.destroy', 'post.destroy', 'probe.destroy',
        ]);
        assert.deepEqual([fields.skyPass, fields.shadowPass, fields.postPasses, fields.shadowsWired], [null, null, null, false]);
        assert.equal(fields.pipeline, next);
        assert.ok(fields.depthProbe instanceof FrameDepthProbe, 'the probe must be rebuilt for the new pipeline');
        assert.equal(renderer.peekRenderRequest(), true);
    });

    it('setLiveRendering reads the real blockers', async () => {
        const blockers: Array<[string, (fields: Record<string, unknown>) => void]> = [
            ['external tiles', (f) => { f.externalTileLayer = { destroy() {} }; }],
            ['Gaussian bounds', (f) => { (f.gaussianLayer as Record<string, unknown>).getBounds = () => ({}); }],
            ['points', (f) => { f.pointCloudRenderer = { getPointCount: () => 1 }; }],
            ['reference images', (f) => { (f.referenceImages as Record<string, unknown>).hasImages = () => true; }],
        ];
        for (const [name, block] of blockers) {
            const { renderer, fields } = makeRenderer();
            fields.pipeline = makeLiveHarness().original;
            block(fields);
            assert.equal(await renderer.setLiveRendering(true), false, name);
        }
        // Control: with no blocker, the same renderer gets as far as building a pipeline, which needs a real GPU.
        const { renderer, fields } = makeRenderer();
        fields.pipeline = makeLiveHarness().original;
        await assert.rejects(renderer.setLiveRendering(true));
    });

    it('setLiveRendering refuses while the renderer is not ready', async () => {
        const { renderer, fields } = makeRenderer();
        fields.pipeline = makeLiveHarness().original;
        fields.ready = false;
        assert.equal(await renderer.setLiveRendering(true), false);
    });

    it('a later setLiveRendering request cancels one that is still warming up', async () => {
        const { renderer, fields } = makeRenderer();
        const { original } = makeLiveHarness();
        fields.pipeline = original;
        // Uncancelled, the first request would go on to build a pipeline and reject for want of a GPU.
        const superseded = renderer.setLiveRendering(true);
        const latest = renderer.setLiveRendering(false);
        assert.deepEqual(await Promise.all([superseded, latest]), [false, true]);
        assert.equal(fields.pipeline, original);
    });

    it('setRasterResolveOptions updates the active resolve and asks for a frame', () => {
        const { renderer, fields } = makeRenderer();
        const applied: RasterResolveOptions[] = [];
        fields.rasterResolve = { setOptions: (options: RasterResolveOptions) => { applied.push(options); } };
        renderer.consumeRenderRequest();
        renderer.setRasterResolveOptions({ exposureEv: 2 });
        assert.deepEqual(applied, [{ exposureEv: 2 }]);
        assert.equal(renderer.peekRenderRequest(), true);
    });

    it('setLiveRendering(false) restores the parked pipeline, unless the renderer itself is HDR', async () => {
        for (const rasterHdr of [false, true]) {
            const { renderer, fields } = makeRenderer({ rasterHdr });
            const { events, pipelineOf, original } = makeLiveHarness();
            const live = pipelineOf('live');
            let exits = 0;
            Object.assign(fields, { pipeline: live, parkedPipeline: withDepth(original), rasterResolve: { destroy: () => events.push('resolve.destroy') }, liveExit: () => { exits++; } });
            assert.equal(await renderer.setLiveRendering(false), !rasterHdr);
            assert.equal(fields.pipeline, rasterHdr ? live : original);
            assert.equal(fields.parkedPipeline, rasterHdr ? original : null);
            assert.equal(fields.rasterResolve === null, !rasterHdr);
            assert.equal(exits, rasterHdr ? 0 : 1);
            assert.equal(events.includes('resolve.destroy'), !rasterHdr);
        }
    });

    it('pick, pickRect and probeSurface reach the live device, clip and canvas CSS size', async () => {
        const { renderer, fields } = makeRenderer();
        const calls: unknown[][] = [];
        const excluded = new Set([7]);
        Object.assign(fields, {
            _sectionExcludedIds: excluded,
            depthProbe: { probe: async (...args: unknown[]) => { calls.push(['probe', ...args]); return null; } },
            pickingManager: {
                pick: async (...args: unknown[]) => { calls.push(['pick', ...args]); return null; },
                pickRect: async (...args: unknown[]) => { calls.push(['pickRect', ...args]); return new Set(); },
            },
        });
        // Read through the host before the device is replaced, so a host that remembers its first answer is caught.
        const host = fields._pickingHost as RendererPickingHost;
        assert.equal(host.device, fields.device);
        const clip = { sectionExcludedIds: excluded, sectionPlane: null, extraPlanes: null, clipBox: null };
        const pickAll = async () => { await renderer.pick(1, 2); await renderer.pickRect(1, 2, 3, 4); await renderer.probeSurface(5, 6); };
        await pickAll();
        assert.deepEqual(calls, [
            ['pick', 1, 2, undefined, clip],
            ['pickRect', 1, 2, 3, 4, undefined, clip],
            ['probe', 5, 6, { width: 400, height: 300 }],
        ]);

        // Recovery swaps the device object; the host built in the constructor must see the new one.
        const replacement = { id: 'replacement' };
        fields.device = { isInitialized: () => true, getDevice: () => replacement };
        assert.equal(host.device.getDevice(), replacement);

        calls.length = 0;
        fields.deviceLost = true;
        await pickAll();
        assert.deepEqual(calls, []);
    });

    it('pick and pickRect ask an external tile layer, with the live device, canvas and camera', async () => {
        const { renderer, fields } = makeRenderer();
        const gpu = (fields.device as { device: unknown }).device;
        const hit: PickResult = { expressId: 42 };
        const picks: ExternalTilePickInput[] = [];
        const rects: ExternalTilePickRectInput[] = [];
        Object.assign(fields, {
            externalTileLayer: {
                pick: async (input: ExternalTilePickInput) => { picks.push(input); return hit; },
                pickRect: async (input: ExternalTilePickRectInput) => { rects.push(input); return new Set([42]); },
            },
            pickingManager: { pick: async () => null, pickRect: async () => new Set([7]) },
        });
        renderer.getCamera().setPosition(11, 12, 13);
        const snapshot = renderer.getCamera().getRelativeToEyeFrame().snapshot();

        assert.equal(await renderer.pick(1, 2), hit);
        assert.deepEqual([...await renderer.pickRect(1, 2, 3, 4)].sort((a, b) => a - b), [7, 42], 'native and external ids are merged');

        assert.equal(picks.length, 1);
        assert.equal(rects.length, 1);
        const [{ x, y }] = picks;
        const [{ x0, y0, x1, y1 }] = rects;
        assert.deepEqual([x, y, x0, y0, x1, y1], [1, 2, 1, 2, 3, 4]);
        for (const input of [picks[0], rects[0]]) {
            assert.equal(input.device, gpu);
            assert.deepEqual([input.width, input.height], [400, 300], 'the canvas CSS size');
            assert.deepEqual(input.snapshot, snapshot, 'the camera as it is now');
        }
    });
});
