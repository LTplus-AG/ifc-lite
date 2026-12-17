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
} from './renderer-picking-and-view.js';
import { DEFAULT_OVERLAY_THEME } from './overlay-theme.js';
import type { PickClipState, PickResult } from './types.js';
import type { RasterResolveOptions } from './raster-resolve.js';

function makePipeline(tag: string, events: string[], quantizedOk = true): LivePipelineLike {
    return {
        resize: (w, h) => events.push(`${tag}.resize:${w}x${h}`),
        destroy: () => events.push(`${tag}.destroy`),
        ensureQuantizedPipelines: async () => {
            events.push(`${tag}.ensureQuantized`);
            return quantizedOk;
        },
        selectionColorUniform: { update: () => events.push(`${tag}.selectionColor`) },
        updateShadowUniform: () => events.push(`${tag}.updateShadowUniform`),
        setShadowDepthView: () => events.push(`${tag}.setShadowDepthView`),
    };
}

describe('renderer-picking-and-view', () => {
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

    it('setRendererLiveRendering activates and exits HDR live rendering, and destroys superseded live pipeline on race', async () => {
        const events: string[] = [];
        let ticket = 0;
        const original = makePipeline('orig', events);
        let pipeline: LivePipelineLike | null = original;
        let parkedPipeline: LivePipelineLike | null = null;
        let rasterResolve: LiveRasterResolveLike | null = null;
        let liveExit: (() => void) | undefined;
        let shadowsWired = true;
        let skyPass: { destroy(): void } | null = { destroy: () => events.push('sky.destroy') };
        let shadowPass: { destroy(): void } | null = { destroy: () => events.push('shadow.destroy') };
        let postPasses: { destroy(): void } | null = { destroy: () => events.push('post.destroy') };
        let depthProbe: { destroy(): void } | null = { destroy: () => events.push('depthProbe0.destroy') };
        const shadowScratch = new Float32Array(20);
        shadowScratch[17] = 1;

        const fakeDevice = { getDevice: () => ({ id: 'gpu' }), getFormat: (): GPUTextureFormat => 'bgra8unorm' };
        let nextLivePipeline: () => LivePipelineLike = () => makePipeline('live1', events);

        class FakeRasterResolve implements LiveRasterResolveLike {
            constructor() { events.push('resolve.new'); }
            setOptions(): void {}
            destroy(): void { events.push('resolve.destroy'); }
        }

        const host: RendererLiveRenderingHost<{ id: string }, typeof fakeDevice, LivePipelineLike, LiveRasterResolveLike, { destroy(): void }> = {
            canvas: { width: 800, height: 600 },
            bumpLiveTicket: () => ++ticket,
            getLiveTicket: () => ticket,
            isRasterHdr: () => false,
            isReady: () => true,
            getPipeline: () => pipeline,
            setPipeline: (p) => { pipeline = p; },
            getParkedPipeline: () => parkedPipeline,
            setParkedPipeline: (p) => { parkedPipeline = p; },
            getRasterResolve: () => rasterResolve,
            setRasterResolve: (r) => { rasterResolve = r; },
            getRasterResolveOptions: () => ({}),
            setLiveExit: (fn) => { liveExit = fn; },
            notifyLiveExit: () => { events.push('notifyLiveExit'); liveExit?.(); },
            getExternalTileLayer: () => null,
            getGaussianBounds: () => null,
            getPointCloudPointCount: () => 0,
            hasReferenceImages: () => false,
            getDevice: () => fakeDevice,
            loadRasterRuntime: async () => ({ RasterResolve: FakeRasterResolve }),
            createLivePipeline: () => nextLivePipeline(),
            activateRasterPipeline: (next) => activateRendererRasterPipeline(host, next),
            getOverlayTheme: () => DEFAULT_OVERLAY_THEME,
            drawStream: { destroy: () => events.push('drawStream.destroy') },
            getSkyPass: () => skyPass,
            clearSkyPass: () => { skyPass = null; },
            isShadowsWired: () => shadowsWired,
            setShadowsWired: (w) => { shadowsWired = w; },
            shadowScratch,
            getShadowPass: () => shadowPass,
            clearShadowPass: () => { shadowPass = null; },
            getPostPasses: () => postPasses,
            clearPostPasses: () => { postPasses = null; },
            getDepthProbe: () => depthProbe,
            setDepthProbe: (p) => { depthProbe = p; },
            createDepthProbe: () => ({ destroy: () => events.push('depthProbeNext.destroy') }),
            requestRender: () => events.push('requestRender'),
        };

        // Case 1: superseded mid-warmup must destroy the unactivated live pipeline in finally.
        nextLivePipeline = () => {
            const p = makePipeline('liveRace', events);
            return {
                ...p,
                ensureQuantizedPipelines: async () => {
                    events.push('liveRace.ensureQuantized');
                    ticket++; // another request landed mid-warmup
                    return true;
                },
            };
        };
        assert.equal(await setRendererLiveRendering(host, true), false);
        assert.equal(pipeline, original);
        assert.equal(parkedPipeline, null);
        assert.equal(events.includes('liveRace.destroy'), true, 'superseded live pipeline must be destroyed in finally');

        // Case 2: normal enable -> parks original, activates live, resizes original to 1x1, then disable restores original.
        events.length = 0;
        let exited = 0;
        nextLivePipeline = () => makePipeline('live2', events);
        assert.equal(await setRendererLiveRendering(host, true, () => { exited++; }), true);
        assert.equal(parkedPipeline, original);
        assert.equal(shadowsWired, false);
        assert.equal(shadowScratch[17], 0);
        assert.equal(events.includes('orig.resize:1x1'), true);
        assert.equal(events.includes('live2.resize:800x600'), true);

        events.length = 0;
        assert.equal(await setRendererLiveRendering(host, false), true);
        assert.equal(pipeline, original);
        assert.equal(parkedPipeline, null);
        assert.equal(rasterResolve, null);
        assert.equal(exited, 1);
        assert.equal(events.includes('live2.destroy'), true);
        assert.equal(events.includes('resolve.destroy'), true);
        assert.equal(events.includes('notifyLiveExit'), true);
    });

    it('pickRendererAt, probeRendererSurface, and pickRendererRect degrade when dead and route live external layers', async () => {
        let alive = false;
        let depthProbeReads = 0;
        let cssSizeReads = 0;
        let pickingCalls = 0;
        let currentLayer: { id: string } | null = null;
        let isCurrentLayerObserved: boolean | null = null;
        const clip: PickClipState = { sectionExcludedIds: new Set([5]), sectionPlane: null, extraPlanes: null, clipBox: null };
        const fakeHit: PickResult = { expressId: 42, modelIndex: 0 };

        const host: RendererPickingHost<object, object, object, { id: string }, string> = {
            pickPathAlive: () => alive,
            activePickClip: () => clip,
            getExternalTileLayer: () => currentLayer,
            device: { getDevice: () => ({}) },
            canvas: {},
            camera: {},
            pickingManager: {
                pick: async () => { pickingCalls++; return fakeHit; },
                pickRect: async () => { pickingCalls++; return new Set([42, 43]); },
            },
            pickWithExternalTileLayer: async (layer, _dev, _canvas, _cam, _x, _y, _clip, _opts, fallback, isCurrent) => {
                // Simulate mid-pick layer replacement and verify live getter detects it.
                currentLayer = { id: 'replacement' };
                isCurrentLayerObserved = isCurrent();
                assert.equal(layer.id, 'layerA');
                return fallback();
            },
            pickRectWithExternalTileLayer: async (_layer, _dev, _canvas, _cam, _x0, _y0, _x1, _y1, _clip, _opts, runBase, isCurrent) => {
                isCurrentLayerObserved = isCurrent();
                return runBase('pre');
            },
            getDepthProbe: () => {
                depthProbeReads++;
                return { probe: async (x, y, size) => ({ x: x + size.width, y: y + size.height, z: 1 }) };
            },
            readCanvasCssSize: () => { cssSizeReads++; return { width: 100, height: 200 }; },
        };

        // Dead path degrades cleanly without touching GPU collaborators or depthProbe.
        assert.equal(await pickRendererAt(host, 10, 20), null);
        assert.equal(await probeRendererSurface(host, 10, 20), null);
        assert.deepEqual([...(await pickRendererRect(host, 0, 0, 10, 10))], []);
        assert.equal(pickingCalls, 0);
        assert.equal(depthProbeReads, 0);
        assert.equal(cssSizeReads, 0);

        // Live path without external tile layer delegates directly.
        alive = true;
        assert.deepEqual(await pickRendererAt(host, 10, 20), fakeHit);
        assert.deepEqual(await probeRendererSurface(host, 10, 20), { x: 110, y: 220, z: 1 });
        assert.deepEqual([...(await pickRendererRect(host, 0, 0, 10, 10))], [42, 43]);

        // Live path with external tile layer checks liveness via live getter.
        currentLayer = { id: 'layerA' };
        assert.deepEqual(await pickRendererAt(host, 1, 2), fakeHit);
        assert.equal(isCurrentLayerObserved, false, 'isCurrentLayer must observe mid-pick replacement');

        currentLayer = { id: 'layerB' };
        assert.deepEqual([...(await pickRendererRect(host, 0, 0, 5, 5))], [42, 43]);
        assert.equal(isCurrentLayerObserved, true);

        // Clipping predicate helper.
        assert.equal(hasRendererActiveClipping(null, null, null), false);
        assert.equal(hasRendererActiveClipping({ normal: [1, 0, 0], distance: 0.5, flipped: false }, null, null), true);
        assert.equal(hasRendererActiveClipping(null, [], null), true);
        assert.equal(hasRendererActiveClipping(null, null, { min: [0, 0, 0], max: [1, 1, 1], enabled: true }), true);
    });
});
