/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    captureRendererColorFrame,
    clearRendererSection2DExtraOverlays,
    clearRendererSection2DOverlay,
    destroyRenderer,
    getRendererGPUDevice,
    getRendererSectionPlaneFrames,
    hasRendererSection2DOverlay,
    isRendererReady,
    setRendererClashContactLines,
    setRendererClashIntersectionSolid,
    setRendererClashOverlapBox,
    setRendererGpuInstancing,
    setRendererLineOverlay,
    uploadRendererAnnotationFills3D,
    uploadRendererAnnotationTexts3D,
    uploadRendererSection2DOverlay,
} from './renderer-overlays-and-readiness.js';
import type { SectionFrameInput, SectionPlaneFrame } from './section-plane-frames.js';

describe('renderer-overlays-and-readiness', () => {
    it('setRendererGpuInstancing requests a render before updating scene and preserves return value', () => {
        const order: string[] = [];
        const ok = setRendererGpuInstancing(
            {
                requestRender: () => { order.push('requestRender'); },
                scene: {
                    setGpuInstancing: (enabled, minOccurrences) => {
                        order.push(`setGpuInstancing:${enabled}:${minOccurrences}`);
                        return false;
                    },
                },
            },
            true,
            12,
        );
        assert.equal(ok, false);
        assert.deepEqual(order, ['requestRender', 'setGpuInstancing:true:12']);
    });

    it('getRendererSectionPlaneFrames returns empty when no section frame exists and merges overrides otherwise', () => {
        let seenInput: SectionFrameInput | null = null;
        const stubFrame: SectionPlaneFrame = {
            id: 'primary',
            primary: true,
            enabled: true,
            flipped: false,
            normal: [0, 1, 0],
            distance: 0,
            anchor: [0, 0, 0],
            corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
        };
        const resolve = (input: SectionFrameInput): SectionPlaneFrame[] => {
            seenInput = input;
            return [stubFrame];
        };

        assert.deepEqual(getRendererSectionPlaneFrames(null, undefined, resolve), []);
        assert.equal(seenInput, null);

        const base: SectionFrameInput = {
            primary: null,
            extras: [],
            bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
            buildingRotation: 0.5,
        };
        const out = getRendererSectionPlaneFrames(base, { primary: { axis: 'down', position: 25, enabled: true }, extras: [] }, resolve);
        assert.deepEqual(out, [stubFrame]);
        assert.deepEqual(seenInput, {
            ...base,
            primary: { axis: 'down', position: 25, enabled: true },
            extras: [],
        });
    });

    it('isRendererReady and getRendererGPUDevice enforce device-loss gating and short-circuit order', () => {
        const gpu = { label: 'live-gpu' } as GPUDevice;
        const calls: string[] = [];
        const makeHost = (ready: boolean, deviceLost: boolean, initialized: boolean, pipeline: object | null) => ({
            device: {
                isInitialized: () => { calls.push('isInitialized'); return initialized; },
                getDevice: () => { calls.push('getDevice'); return gpu; },
            },
            isReadyFlag: () => { calls.push('isReadyFlag'); return ready; },
            isDeviceLost: () => { calls.push('isDeviceLost'); return deviceLost; },
            getPipeline: () => { calls.push('getPipeline'); return pipeline; },
        });

        assert.equal(isRendererReady(makeHost(true, false, true, {})), true);
        assert.deepEqual(calls, ['isReadyFlag', 'isDeviceLost', 'isInitialized', 'getPipeline']);

        // Lost device must report not ready AND return null GPUDevice even while initialized=true.
        calls.length = 0;
        const lostHost = makeHost(true, true, true, {});
        assert.equal(isRendererReady(lostHost), false);
        assert.deepEqual(calls, ['isReadyFlag', 'isDeviceLost']);

        calls.length = 0;
        assert.equal(getRendererGPUDevice(lostHost), null);
        assert.deepEqual(calls, ['isInitialized', 'isDeviceLost']);

        // Uninitialized short-circuits before checking deviceLost or returning a handle.
        calls.length = 0;
        assert.equal(getRendererGPUDevice(makeHost(true, false, false, {})), null);
        assert.deepEqual(calls, ['isInitialized']);

        // Healthy initialized device returns the live GPUDevice.
        calls.length = 0;
        assert.equal(getRendererGPUDevice(makeHost(true, false, true, {})), gpu);
        assert.deepEqual(calls, ['isInitialized', 'isDeviceLost', 'getDevice']);
    });

    it('captureRendererColorFrame gates eligibility in destroyed -> deviceLost -> initialized order and forwards requestRender', async () => {
        const calls: string[] = [];
        const owner = {};
        const received: Array<{ owner: object; eligible: boolean; diagnostic: boolean }> = [];
        const fakeRequestFrame = async (
            o: object,
            eligible: boolean,
            requestRender: () => void,
            diagnostic = false,
        ) => {
            received.push({ owner: o, eligible, diagnostic });
            if (eligible) requestRender();
            return null;
        };

        await captureRendererColorFrame(
            owner,
            {
                device: { isInitialized: () => { calls.push('isInitialized'); return true; } },
                isDestroyed: () => { calls.push('isDestroyed'); return true; },
                isDeviceLost: () => { calls.push('isDeviceLost'); return false; },
                requestRender: () => { calls.push('requestRender'); },
            },
            true,
            fakeRequestFrame,
        );
        assert.deepEqual(calls, ['isDestroyed']);
        assert.deepEqual(received, [{ owner, eligible: false, diagnostic: true }]);

        calls.length = 0;
        received.length = 0;
        await captureRendererColorFrame(
            owner,
            {
                device: { isInitialized: () => { calls.push('isInitialized'); return true; } },
                isDestroyed: () => { calls.push('isDestroyed'); return false; },
                isDeviceLost: () => { calls.push('isDeviceLost'); return false; },
                requestRender: () => { calls.push('requestRender'); },
            },
            false,
            fakeRequestFrame,
        );
        assert.deepEqual(calls, ['isDestroyed', 'isDeviceLost', 'isInitialized', 'requestRender']);
        assert.deepEqual(received, [{ owner, eligible: true, diagnostic: false }]);
    });

    it('destroyRenderer invalidates init generation, marks destroyed, cancels capture, tears down, and rejects waiters in exact order', () => {
        const events: string[] = [];
        destroyRenderer({
            bumpInitGeneration: () => { events.push('bumpInitGeneration'); },
            setDestroyed: (d) => { events.push(`setDestroyed:${d}`); },
            cancelColorFrame: () => { events.push('cancelColorFrame'); },
            disconnectCanvasCssSize: () => { events.push('disconnectCanvasCssSize'); },
            teardown: () => { events.push('teardown'); },
            rejectReadyWaiters: () => { events.push('rejectReadyWaiters'); },
        });
        assert.deepEqual(events, [
            'bumpInitGeneration',
            'setDestroyed:true',
            'cancelColorFrame',
            'disconnectCanvasCssSize',
            'teardown',
            'rejectReadyWaiters',
        ]);
    });

    it('overlay forwarding helpers delegate all section-2D, line, clash, and annotation calls cleanly', () => {
        const calls: string[] = [];
        const overlays = {
            uploadSection2DOverlay: (_p: unknown, _l: unknown, axis: string, pos: number, _r: unknown, flipped?: boolean, _c?: unknown, planeId?: string) => {
                calls.push(`upload2d:${axis}:${pos}:${flipped}:${planeId ?? ''}`);
            },
            clearSection2DOverlay: (planeId?: string) => { calls.push(`clear2d:${planeId ?? ''}`); },
            clearSection2DExtraOverlays: (keep: readonly string[] = []) => { calls.push(`clearExtra:${keep.join(',')}`); },
            setLineOverlay: (ch: string, v: unknown) => { calls.push(`line:${ch}:${v === null ? 'null' : 'set'}`); },
            setClashOverlapBox: (b: unknown) => { calls.push(`box:${b === null ? 'null' : 'set'}`); },
            setClashContactLines: (l: unknown) => { calls.push(`contact:${l === null ? 'null' : 'set'}`); },
            setClashIntersectionSolid: (s: unknown) => { calls.push(`solid:${s === null ? 'null' : 'set'}`); },
            uploadAnnotationFills3D: (f: readonly unknown[]) => { calls.push(`fills:${f.length}`); },
            uploadAnnotationTexts3D: (t: readonly unknown[]) => { calls.push(`texts:${t.length}`); },
            hasSection2DOverlay: () => true,
        };

        uploadRendererSection2DOverlay(overlays, [], [], 'front', 40, undefined, undefined, undefined, 'p2');
        clearRendererSection2DOverlay(overlays, 'p2');
        clearRendererSection2DExtraOverlays(overlays, ['p1']);
        setRendererLineOverlay(overlays, 'grid', null);
        setRendererClashOverlapBox(overlays, null);
        setRendererClashContactLines(overlays, null);
        setRendererClashIntersectionSolid(overlays, null);
        uploadRendererAnnotationFills3D(overlays, []);
        uploadRendererAnnotationTexts3D(overlays, []);
        assert.equal(hasRendererSection2DOverlay(overlays), true);

        assert.deepEqual(calls, [
            'upload2d:front:40:false:p2',
            'clear2d:p2',
            'clearExtra:p1',
            'line:grid:null',
            'box:null',
            'contact:null',
            'solid:null',
            'fills:0',
            'texts:0',
        ]);
    });
});
