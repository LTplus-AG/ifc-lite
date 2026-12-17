/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import {
    addRendererMeshes,
    applyRendererEdlOptions,
    fitRendererCameraToView,
    guardedRendererHighlightUpload,
    loadRendererGeometry,
    restoreRendererForPointClouds,
    setRendererModelRotation,
    setRendererModelTranslation,
    type RendererEdlOptions,
    type RendererGeometryUploadHost,
} from './renderer-uploads-and-clouds.js';
import type { ModelBoundsBox } from './model-bounds-tracker.js';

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

describe('renderer-uploads-and-clouds', () => {
    it('loadRendererGeometry and addRendererMeshes enforce device-lost guard, init checks, and live bounds sync', () => {
        const events: string[] = [];
        const appendedIds: number[][] = [];
        let bounds: ModelBoundsBox | null = null;
        let seenBounds: ModelBoundsBox | null = null;
        let lost = true;
        let initialized = false;
        const fakeDevice = { id: 'gpu-dev' };
        const fakePipeline = { id: 'pipe' };

        const host: RendererGeometryUploadHost<typeof fakePipeline, typeof fakeDevice> = {
            isDeviceLost: () => lost,
            device: { isInitialized: () => initialized, getDevice: () => fakeDevice },
            getPipeline: () => (initialized ? fakePipeline : null),
            scene: {
                appendToBatches: (meshes, _dev, _pipe, isStreaming) => {
                    appendedIds.push(meshes.map((m) => m.expressId));
                    events.push(`append:${meshes.length}:${isStreaming}`);
                },
                getModelTranslation: () => [1, 2, 3],
            },
            modelBoundsTracker: {
                updateFromMeshes: (meshes, getTranslation) => {
                    const tr = getTranslation(0);
                    bounds = { min: { x: tr[0], y: tr[1], z: tr[2] }, max: { x: tr[0] + meshes.length, y: 10, z: 10 } };
                    events.push('updateFromMeshes');
                },
            },
            getModelBounds: () => bounds,
            camera: {
                setSceneBounds: (b) => {
                    seenBounds = b;
                    events.push('setSceneBounds');
                },
            },
            reportUploadLoss: () => events.push('reportUploadLoss'),
        };

        // #4885: device-lost must short-circuit even before checking initialization or empty arrays.
        assert.deepEqual(loadRendererGeometry(host, []), { ok: false, reason: 'device-lost' });
        assert.deepEqual(addRendererMeshes(host, []), { ok: false, reason: 'device-lost' });

        // Zombie-initialized device with a nonempty batch must also return device-lost without appending.
        initialized = true;
        assert.deepEqual(loadRendererGeometry(host, [fakeMeshData({ expressId: 7 })]), { ok: false, reason: 'device-lost' });
        assert.deepEqual(addRendererMeshes(host, [fakeMeshData({ expressId: 8 })]), { ok: false, reason: 'device-lost' });
        assert.deepEqual(events, []);
        assert.deepEqual(appendedIds, []);

        // Uninitialized renderer throws once device is not lost.
        lost = false;
        initialized = false;
        assert.throws(() => loadRendererGeometry(host, [fakeMeshData()]), /Renderer not initialized/);
        assert.throws(() => addRendererMeshes(host, [fakeMeshData()]), /Renderer not initialized/);

        // Initialized renderer appends batches, updates bounds, then pushes the live bounds to camera.
        initialized = true;
        assert.deepEqual(loadRendererGeometry(host, []), { ok: true, value: undefined });
        assert.deepEqual(addRendererMeshes(host, []), { ok: true, value: undefined });
        assert.deepEqual(events, []);
        assert.deepEqual(appendedIds, []);

        assert.deepEqual(loadRendererGeometry(host, [fakeMeshData()]), { ok: true, value: undefined });
        assert.deepEqual(events, ['append:1:false', 'updateFromMeshes', 'setSceneBounds']);
        assert.deepEqual(appendedIds, [[1]]);
        assert.deepEqual(seenBounds, { min: { x: 1, y: 2, z: 3 }, max: { x: 2, y: 10, z: 10 } });

        events.length = 0;
        appendedIds.length = 0;
        assert.deepEqual(addRendererMeshes(host, [fakeMeshData(), fakeMeshData({ expressId: 2 })], true), { ok: true, value: undefined });
        assert.deepEqual(events, ['append:2:true', 'updateFromMeshes', 'setSceneBounds']);
        assert.deepEqual(appendedIds, [[1, 2]]);
        assert.deepEqual(seenBounds, { min: { x: 1, y: 2, z: 3 }, max: { x: 3, y: 10, z: 10 } });
    });

    it('fitRendererCameraToView positions camera from bounds and no-ops when null', () => {
        let pos: [number, number, number] | null = null;
        let target: [number, number, number] | null = null;
        const camera = {
            setPosition: (x: number, y: number, z: number) => { pos = [x, y, z]; },
            setTarget: (x: number, y: number, z: number) => { target = [x, y, z]; },
        };

        fitRendererCameraToView(null, camera);
        assert.equal(pos, null);
        assert.equal(target, null);

        fitRendererCameraToView({ min: { x: 0, y: 2, z: 4 }, max: { x: 10, y: 6, z: 8 } }, camera);
        // center = (5, 4, 6), size = 10, distance = 15
        assert.deepEqual(pos, [12.5, 11.5, 21]);
        assert.deepEqual(target, [5, 4, 6]);
    });

    it('applyRendererEdlOptions clamps strength and radiusPx and requests render', () => {
        const edl: RendererEdlOptions = { enabled: true, strength: 1.0, radiusPx: 2.0, highQuality: false };
        let renders = 0;

        applyRendererEdlOptions(edl, { strength: 10, radiusPx: 0.25, highQuality: true }, () => { renders++; });
        assert.deepEqual(edl, { enabled: true, strength: 3, radiusPx: 1, highQuality: true });
        assert.equal(renders, 1);

        applyRendererEdlOptions(edl, { enabled: false, strength: -5, radiusPx: 9 }, () => { renders++; });
        assert.deepEqual(edl, { enabled: false, strength: 0, radiusPx: 4, highQuality: true });
        assert.equal(renders, 2);
    });

    it('guardedRendererHighlightUpload returns value on success and warns once per kind on error', () => {
        const warned = new Set<string>();
        const origWarn = console.warn;
        let warnCalls = 0;
        console.warn = () => { warnCalls++; };
        try {
            const host = {
                isDeviceLost: () => false,
                reportUploadLoss: () => {},
                warnedHighlightUploads: warned,
            };

            assert.equal(guardedRendererHighlightUpload(host, 'hover', () => 42), 42);
            assert.equal(warnCalls, 0);

            assert.equal(guardedRendererHighlightUpload(host, 'hover', () => { throw new Error('boom'); }), undefined);
            assert.equal(guardedRendererHighlightUpload(host, 'hover', () => { throw new Error('boom2'); }), undefined);
            assert.equal(warnCalls, 1, 'repeated failures of the same kind must warn only once');
            assert.equal(warned.has('hover'), true);
        } finally {
            console.warn = origWarn;
        }
    });

    it('setRendererModelTranslation and setRendererModelRotation preserve validation order and no-op skipping', () => {
        const events: string[] = [];
        let sceneMoved = false;
        let sceneRotated = false;
        let validateThrows = true;
        const bounds: ModelBoundsBox = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };

        const host = {
            getPointCloudRenderer: () => ({
                validateModelTranslation: () => {
                    events.push('validate');
                    if (validateThrows) throw new Error('invalid translation');
                },
                setModelTranslation: () => { events.push('points.setModelTranslation'); },
            }),
            scene: {
                setModelTranslation: () => { events.push('scene.setModelTranslation'); return sceneMoved; },
                setModelRotation: () => { events.push('scene.setModelRotation'); return sceneRotated; },
            },
            gaussianLayer: { setModelTranslation: () => events.push('gaussian.setModelTranslation') },
            raycastEngine: { modelMoved: () => events.push('raycast.modelMoved') },
            modelBoundsTracker: { expandForPointClouds: () => {}, recompute: () => events.push('bounds.recompute') },
            getModelBounds: () => bounds,
            camera: { setSceneBounds: () => events.push('camera.setSceneBounds') },
            clearCaches: () => events.push('clearCaches'),
            requestRender: () => events.push('requestRender'),
        };

        assert.throws(() => setRendererModelTranslation(host, 0, [1, 2, 3]), /invalid translation/);
        assert.deepEqual(events, ['validate']);

        events.length = 0;
        validateThrows = false;
        sceneMoved = false;
        setRendererModelTranslation(host, 0, [1, 2, 3]);
        assert.deepEqual(events, ['validate', 'scene.setModelTranslation', 'points.setModelTranslation', 'gaussian.setModelTranslation']);

        events.length = 0;
        sceneMoved = true;
        setRendererModelTranslation(host, 0, [4, 5, 6]);
        assert.deepEqual(events, [
            'validate',
            'scene.setModelTranslation',
            'points.setModelTranslation',
            'gaussian.setModelTranslation',
            'raycast.modelMoved',
            'bounds.recompute',
            'camera.setSceneBounds',
            'requestRender',
        ]);

        events.length = 0;
        sceneRotated = false;
        assert.equal(setRendererModelRotation(host, 0, 0.5, [0, 0, 0]), false);
        assert.deepEqual(events, ['scene.setModelRotation']);

        events.length = 0;
        sceneRotated = true;
        assert.equal(setRendererModelRotation(host, 0, 0.5, [0, 0, 0]), true);
        assert.deepEqual(events, ['scene.setModelRotation', 'clearCaches', 'bounds.recompute', 'camera.setSceneBounds', 'requestRender']);
    });

    it('restoreRendererForPointClouds exits live rendering only when parkedPipeline and drawable points exist', () => {
        let liveExits = 0;
        let parked: object | null = null;
        let pointCount = 0;

        const host = {
            getParkedPipeline: () => parked,
            getPointCloudPointCount: () => pointCount,
            setLiveRendering: async (enabled: boolean) => {
                if (!enabled) liveExits++;
                return true;
            },
        };

        restoreRendererForPointClouds(host);
        assert.equal(liveExits, 0);

        parked = {};
        restoreRendererForPointClouds(host);
        assert.equal(liveExits, 0, 'empty point cloud stream must not interrupt Live');

        pointCount = 12;
        restoreRendererForPointClouds(host);
        assert.equal(liveExits, 1);
    });

    it('loadRendererGeometry and addRendererMeshes capture pipeline after mesh access so reentrant pipeline swaps take effect', () => {
        const livePipeline = { id: 'live' };
        const restoredPipeline = { id: 'restored' };
        let activePipeline: typeof livePipeline | null = livePipeline;
        const usedPipelines: string[] = [];

        const host: RendererGeometryUploadHost<typeof livePipeline, object> = {
            isDeviceLost: () => false,
            device: { isInitialized: () => true, getDevice: () => ({}) },
            getPipeline: () => activePipeline,
            scene: {
                appendToBatches: (_meshes, _dev, pipe) => { usedPipelines.push(pipe.id); },
                getModelTranslation: () => [0, 0, 0],
            },
            modelBoundsTracker: { updateFromMeshes: () => {} },
            getModelBounds: () => null,
            camera: { setSceneBounds: () => {} },
            reportUploadLoss: () => {},
        };

        const mesh = fakeMeshData();
        const reentrantGeometry = {
            get meshes() {
                activePipeline = restoredPipeline;
                return [mesh];
            },
            totalTriangles: 1,
            totalVertices: 3,
            coordinateInfo: {
                originShift: { x: 0, y: 0, z: 0 },
                originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
                shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
                hasLargeCoordinates: false,
            },
        };
        assert.deepEqual(loadRendererGeometry(host, reentrantGeometry), { ok: true, value: undefined });
        assert.deepEqual(usedPipelines, ['restored']);

        activePipeline = livePipeline;
        usedPipelines.length = 0;
        const reentrantMeshes = new Proxy([mesh], {
            get(target, prop, receiver) {
                if (prop === 'length') activePipeline = restoredPipeline;
                return Reflect.get(target, prop, receiver);
            },
        });
        assert.deepEqual(addRendererMeshes(host, reentrantMeshes), { ok: true, value: undefined });
        assert.deepEqual(usedPipelines, ['restored']);

        // Reentrant teardown clearing pipeline stays inside the upload guard.
        activePipeline = livePipeline;
        const teardownGeometry = {
            ...reentrantGeometry,
            get meshes() {
                activePipeline = null;
                return [mesh];
            },
        };
        const loadTeardown = loadRendererGeometry(host, teardownGeometry);
        assert.equal(loadTeardown.ok, false);
        if (!loadTeardown.ok) assert.equal(loadTeardown.reason, 'error');

        activePipeline = livePipeline;
        const teardownMeshes = new Proxy([mesh], {
            get(target, prop, receiver) {
                if (prop === 'length') activePipeline = null;
                return Reflect.get(target, prop, receiver);
            },
        });
        const addTeardown = addRendererMeshes(host, teardownMeshes);
        assert.equal(addTeardown.ok, false);
        if (!addTeardown.ok) assert.equal(addTeardown.reason, 'error');
    });
});
