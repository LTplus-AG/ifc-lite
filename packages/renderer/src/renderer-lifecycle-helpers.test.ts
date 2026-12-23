/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import {
    applyRendererOverlayTheme,
    prepareRendererAuthoredOwner,
    prepareRendererTexturedOwner,
    replaceRendererExternalTileLayer,
    teardownRendererResources,
    type RendererOwnerHost,
    type RendererTeardownHost,
    type RendererThemeHost,
    type RendererTileLayerHost,
} from './renderer-lifecycle-helpers.js';
import { Renderer } from './renderer.js';
import { DEFAULT_OVERLAY_THEME, type OverlayTheme } from './overlay-theme.js';

function fakeMeshData(extra: Partial<MeshData> = {}): MeshData {
    return {
        expressId: 1,
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        color: [1, 1, 1, 1],
        ifcType: 'IfcWall',
        ...extra,
    };
}

describe('renderer-lifecycle-helpers', () => {
    it('teardownRendererResources clears PickingManager and destroys GPU collaborators before device.destroy()', () => {
        const events: string[] = [];
        let clearedPicker: unknown = 'unset';
        let externalProvider: unknown = 'unset';
        let quantizedBatches: unknown = 'unset';
        let gaussianArgs: [boolean, boolean] | null = null;
        let embeddedNoted: readonly unknown[] | null = null;
        let nextHandleId = 3;

        const host: RendererTeardownHost = {
            clearScene: true,
            isDestroyed: () => true,
            scene: {
                setQuantizedBatches: (v) => { quantizedBatches = v; events.push('scene.setQuantizedBatches'); },
                setExternalGpuBytesProvider: (fn) => { externalProvider = fn; events.push('scene.setExternalGpuBytesProvider'); },
            },
            selectionHighlight: { clear: () => events.push('selectionHighlight.clear') },
            bumpLiveTicket: () => events.push('bumpLiveTicket'),
            getParkedPipeline: () => ({ destroy: () => events.push('parkedPipeline.destroy') }),
            clearParkedPipeline: () => events.push('clearParkedPipeline'),
            getPipeline: () => ({ destroy: () => events.push('pipeline.destroy') }),
            clearPipeline: () => events.push('clearPipeline'),
            gpuTessellation: { reset: () => events.push('gpuTessellation.reset') },
            getPicker: () => ({ destroy: () => events.push('picker.destroy') }),
            clearPicker: () => events.push('clearPicker'),
            pickingManager: { setPicker: (p) => { clearedPicker = p; events.push('pickingManager.setPicker'); } },
            getDepthProbe: () => ({ destroy: () => events.push('depthProbe.destroy') }),
            clearDepthProbe: () => events.push('clearDepthProbe'),
            getPostPasses: () => ({ destroy: () => events.push('postPasses.destroy') }),
            clearPostPasses: () => events.push('clearPostPasses'),
            getRasterResolve: () => ({ destroy: () => events.push('rasterResolve.destroy') }),
            clearRasterResolve: () => events.push('clearRasterResolve'),
            hoverMeshes: { release: () => events.push('hoverMeshes.release') },
            hoverBatches: { clear: () => events.push('hoverBatches.clear') },
            entityLayers: { clear: () => events.push('entityLayers.clear') },
            getSkyPass: () => ({ destroy: () => events.push('skyPass.destroy') }),
            clearSkyPass: () => events.push('clearSkyPass'),
            getShadowPass: () => ({ destroy: () => events.push('shadowPass.destroy') }),
            clearShadowPass: () => events.push('clearShadowPass'),
            drawStream: { destroy: () => events.push('drawStream.destroy') },
            getExternalTileLayer: () => ({ destroy: () => events.push('externalTileLayer.destroy') }),
            clearExternalTileLayer: () => events.push('clearExternalTileLayer'),
            overlays: { destroy: () => events.push('overlays.destroy') },
            referenceImages: { destroy: () => events.push('referenceImages.destroy') },
            getPointCloudNextHandleId: () => nextHandleId,
            setPointCloudNextHandleId: (next) => { nextHandleId = next; },
            bumpPointCloudStreamEpoch: () => events.push('bumpPointCloudStreamEpoch'),
            getPointCloudRenderer: () => ({
                handleIds: { current: () => 42 },
                clear: () => events.push('pointCloudRenderer.clear'),
            }),
            clearPointCloudRenderer: () => events.push('clearPointCloudRenderer'),
            pickSources: { noteEmbeddedChanged: (v) => { embeddedNoted = v; events.push('pickSources.noteEmbeddedChanged'); } },
            getDeviationComputer: () => ({ destroy: () => events.push('deviationComputer.destroy') }),
            gaussianLayer: { release: (c, d) => { gaussianArgs = [c, d]; events.push('gaussianLayer.release'); } },
            raycastEngine: { clearCaches: () => events.push('raycastEngine.clearCaches') },
            device: { destroy: () => events.push('device.destroy') },
            releaseGpuTiming: () => events.push('releaseGpuTiming'),
            notifyLiveExit: () => events.push('notifyLiveExit'),
            cancelQuantizedProbe: () => events.push('cancelQuantizedProbe'),
        };

        teardownRendererResources(host);

        assert.equal(nextHandleId, 42);
        assert.equal(clearedPicker, null, 'PickingManager must drop the destroyed picker (#1901)');
        assert.equal(externalProvider, null);
        assert.equal(quantizedBatches, false);
        assert.deepEqual(gaussianArgs, [true, true]);
        assert.deepEqual(embeddedNoted, []);
        assert.equal(events.at(-1), 'device.destroy', 'device.destroy() must run last');
        const deviationDestroyIdx = events.indexOf('deviationComputer.destroy');
        const deviceDestroyIdx = events.indexOf('device.destroy');
        const pickerDestroyIdx = events.indexOf('picker.destroy');
        const pickerClearIdx = events.indexOf('pickingManager.setPicker');
        assert.ok(deviationDestroyIdx >= 0, 'deviationComputer.destroy must run during teardown');
        assert.ok(deviceDestroyIdx >= 0, 'device.destroy must run during teardown');
        assert.ok(deviationDestroyIdx < deviceDestroyIdx, 'deviationComputer.destroy must run before device.destroy');
        assert.ok(pickerDestroyIdx >= 0, 'picker.destroy must run during teardown');
        assert.ok(pickerClearIdx >= 0, 'pickingManager.setPicker must run during teardown');
        assert.ok(pickerDestroyIdx < pickerClearIdx, 'picker.destroy must run before pickingManager.setPicker');
    });

    it('teardownRendererResources reads mutable handles lazily across synchronous notifyLiveExit() reentrancy', () => {
        let nextHandleId = 1;
        let pointCloudCleared = 0;
        let pointCloudRenderer: { readonly handleIds?: { current(): number }; clear(): void } | null = null;
        let intermediateLayerDestroyed = 0;
        let externalTileLayer: { destroy(): void } | null = null;

        const host: RendererTeardownHost = {
            clearScene: true,
            isDestroyed: () => false,
            scene: { setQuantizedBatches: () => {}, setExternalGpuBytesProvider: () => {} },
            selectionHighlight: { clear: () => {} },
            bumpLiveTicket: () => {},
            getParkedPipeline: () => null,
            clearParkedPipeline: () => {},
            getPipeline: () => null,
            clearPipeline: () => {},
            gpuTessellation: { reset: () => {} },
            getPicker: () => null,
            clearPicker: () => {},
            pickingManager: { setPicker: () => {} },
            getDepthProbe: () => null,
            clearDepthProbe: () => {},
            getPostPasses: () => null,
            clearPostPasses: () => {},
            getRasterResolve: () => null,
            clearRasterResolve: () => {},
            hoverMeshes: { release: () => {} },
            hoverBatches: { clear: () => {} },
            entityLayers: { clear: () => {} },
            getSkyPass: () => null,
            clearSkyPass: () => {},
            getShadowPass: () => null,
            clearShadowPass: () => {},
            drawStream: { destroy: () => {} },
            getExternalTileLayer: () => externalTileLayer,
            clearExternalTileLayer: () => { externalTileLayer = null; },
            overlays: { destroy: () => {} },
            referenceImages: { destroy: () => {} },
            getPointCloudNextHandleId: () => nextHandleId,
            setPointCloudNextHandleId: (next) => { nextHandleId = next; },
            bumpPointCloudStreamEpoch: () => {},
            getPointCloudRenderer: () => pointCloudRenderer,
            clearPointCloudRenderer: () => { pointCloudRenderer = null; },
            pickSources: { noteEmbeddedChanged: () => {} },
            getDeviationComputer: () => null,
            gaussianLayer: { release: () => {} },
            raycastEngine: { clearCaches: () => {} },
            device: { destroy: () => {} },
            releaseGpuTiming: () => {},
            notifyLiveExit: () => {
                // Synchronous live-exit callback opens a point-cloud stream and installs a tile layer.
                pointCloudRenderer = {
                    handleIds: { current: () => 2 },
                    clear: () => { pointCloudCleared++; },
                };
                externalTileLayer = {
                    destroy: () => { intermediateLayerDestroyed++; },
                };
            },
            cancelQuantizedProbe: () => {},
        };

        teardownRendererResources(host);

        assert.equal(nextHandleId, 2, 'reentrant point-cloud watermark must be preserved');
        assert.equal(pointCloudCleared, 1, 'reentrant pointCloudRenderer must be cleared');
        assert.equal(pointCloudRenderer, null);
        assert.equal(intermediateLayerDestroyed, 1, 'reentrant externalTileLayer must be destroyed');
        assert.equal(externalTileLayer, null);
    });

    it('applyRendererOverlayTheme repaints installed clash-pair color overrides when GPU is ready', () => {
        const nextTheme: OverlayTheme = {
            ...DEFAULT_OVERLAY_THEME,
            selection: [0.1, 0.2, 0.3, 1],
            clashA: [0.9, 0.1, 0.1, 1],
            clashB: [0.1, 0.1, 0.9, 1],
        };
        const installed = new Map<number, [number, number, number, number]>([
            [10, [...DEFAULT_OVERLAY_THEME.clashA]],
            [20, [...DEFAULT_OVERLAY_THEME.clashB]],
            [30, [0.5, 0.5, 0.5, 1]],
        ]);
        let updatedSelection: unknown = null;
        let updatedTheme: unknown = null;
        let repaintedOverrides: Map<number, [number, number, number, number]> | null = null;
        let renderRequests = 0;

        const fakePipeline = {
            selectionColorUniform: { update: (c: OverlayTheme['selection']) => { updatedSelection = c; } },
        };
        const host: RendererThemeHost<typeof fakePipeline, object> = {
            previous: DEFAULT_OVERLAY_THEME,
            theme: nextTheme,
            getPipeline: () => fakePipeline,
            overlays: { setTheme: (t) => { updatedTheme = t; } },
            scene: {
                getColorOverrides: () => installed,
                setColorOverrides: (map) => { repaintedOverrides = map; },
            },
            getGPUDevice: () => ({}),
            requestRender: () => { renderRequests++; },
        };

        applyRendererOverlayTheme(host);

        assert.deepEqual(updatedSelection, nextTheme.selection);
        assert.equal(updatedTheme, nextTheme);
        assert.equal(renderRequests, 1);
        assert.ok(repaintedOverrides !== null);
        assert.deepEqual((repaintedOverrides as Map<number, [number, number, number, number]>).get(10), nextTheme.clashA);
        assert.deepEqual((repaintedOverrides as Map<number, [number, number, number, number]>).get(20), nextTheme.clashB);
        assert.deepEqual((repaintedOverrides as Map<number, [number, number, number, number]>).get(30), [0.5, 0.5, 0.5, 1]);
    });

    it('prepareRendererAuthoredOwner and prepareRendererTexturedOwner validate state and wire commit hooks', () => {
        const events: string[] = [];
        const host: RendererOwnerHost<object, object> = {
            deviceLost: false,
            device: { isInitialized: () => true, getDevice: () => ({}) },
            pipeline: {},
            scene: {
                prepareAuthoredOwner: () => ({
                    commit: () => events.push('scene.commit'),
                    dispose: () => events.push('scene.dispose'),
                }),
            },
            refreshPlacementBounds: () => events.push('refreshPlacementBounds'),
            invalidateBVHCache: () => events.push('invalidateBVHCache'),
            requestRender: () => events.push('requestRender'),
        };

        assert.throws(
            () => prepareRendererTexturedOwner((parts) => prepareRendererAuthoredOwner(host, parts), fakeMeshData()),
            /requires an image and UVs/,
        );

        // Polymorphic subclass override on Renderer.prepareAuthoredOwner must still be invoked by prepareTexturedOwner.
        let overrideCalls = 0;
        let receivedParts: readonly MeshData[] | null = null;
        const customHandle = { commit: () => {}, dispose: () => {} };
        class CustomRenderer extends Renderer {
            override prepareAuthoredOwner(parts: readonly MeshData[]) {
                overrideCalls++;
                receivedParts = parts;
                return customHandle;
            }
        }
        const subclass: CustomRenderer = Object.create(CustomRenderer.prototype);
        assert.throws(() => subclass.prepareTexturedOwner(fakeMeshData()), /requires an image and UVs/);
        assert.equal(overrideCalls, 0, 'invalid textured mesh must throw before invoking subclass override');

        const texturedMesh = fakeMeshData({
            uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
            texture: { rgba: new Uint8Array([255, 255, 255, 255]), width: 1, height: 1, repeatS: true, repeatT: true },
        });
        assert.equal(subclass.prepareTexturedOwner(texturedMesh), customHandle);
        assert.equal(overrideCalls, 1, 'prepareTexturedOwner must dispatch polymorphically through prepareAuthoredOwner');
        assert.deepEqual(receivedParts, [texturedMesh]);

        const staged = prepareRendererAuthoredOwner(host, [fakeMeshData()]);
        staged.commit();
        staged.dispose();
        assert.deepEqual(events, [
            'scene.commit',
            'refreshPlacementBounds',
            'invalidateBVHCache',
            'requestRender',
            'scene.dispose',
        ]);

        assert.throws(
            () => prepareRendererAuthoredOwner({ ...host, deviceLost: true }, [fakeMeshData()]),
            /device/i,
        );
    });

    it('replaceRendererExternalTileLayer destroys an intermediate layer installed synchronously during live exit', () => {
        let destroyedIntermediate = 0;
        let destroyedB = 0;
        const intermediateLayer = {
            destroy: () => { destroyedIntermediate++; },
            getResidentGpuBytes: () => 256,
        };
        const layerB = {
            destroy: () => { destroyedB++; },
            getResidentGpuBytes: () => 512,
        };

        let current: typeof layerB | null = null;
        let liveExited = 0;
        let renderRequests = 0;
        let bytesProvider: (() => number) | null = null;

        const host: RendererTileLayerHost<typeof layerB> = {
            getCurrent: () => current,
            setCurrent: (next) => { current = next; },
            getParkedPipeline: () => ({ destroy: () => {} }),
            scene: {
                setExternalGpuBytesProvider: (fn) => { bytesProvider = fn; },
            },
            setLiveRendering: async (enabled) => {
                if (!enabled) {
                    liveExited++;
                    // Synchronously install an intermediate layer before returning the promise.
                    current = intermediateLayer;
                }
                return true;
            },
            requestRender: () => { renderRequests++; },
        };

        replaceRendererExternalTileLayer(host, layerB);
        assert.equal(liveExited, 1);
        assert.equal(destroyedIntermediate, 1, 'intermediate layer installed by live-exit callback must be destroyed');
        assert.equal(current, layerB);
        assert.equal((bytesProvider as (() => number) | null)?.(), 512);
        assert.equal(renderRequests, 1);

        replaceRendererExternalTileLayer(host, null);
        assert.equal(destroyedB, 1);
        assert.equal(current, null);
        assert.equal(bytesProvider, null);
        assert.equal(renderRequests, 2);
    });
});
