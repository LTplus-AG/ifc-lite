/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, before } from 'node:test';
import assert from 'node:assert';
import { register } from 'node:module';
import { MessageChannel } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { dirname, relative } from 'node:path';

// node:test runs each file in its own process, so nothing here has loaded the
// root entry (and its point-cloud install) before `before()` imports core.
// A resolve hook records every module the runtime actually loads: the
// behaviour a bundler's tree-shaking starts from, with `import type` erased.
const SRC = dirname(fileURLToPath(import.meta.url));
const loaded = new Set<string>();
const sentinels = new Map<string, () => void>();
const { port1, port2 } = new MessageChannel();
port1.on('message', (url: string) => {
    loaded.add(url);
    sentinels.get(url)?.();
});
port1.unref();
register(
    'data:text/javascript,' + encodeURIComponent(
        'let port; export function initialize(d) { port = d.port; }'
        + ' export async function resolve(s, c, next) { const r = await next(s, c); port.postMessage(r.url); return r; }',
    ),
    { data: { port: port2 }, transferList: [port2] },
);

/** Import `specifier`, then wait until every resolve it caused has been reported. */
async function importAndSettle<T>(specifier: string): Promise<T> {
    const mod = await import(specifier) as T;
    // Messages arrive in order: once a later import's URL is seen, so are all of these.
    const sentinel = `data:text/javascript,export default ${Date.now()}${Math.random()}`.replace('.', '');
    const seen = new Promise<void>((resolve) => sentinels.set(sentinel, resolve));
    await import(sentinel);
    await seen;
    return mod;
}

function loadedSources(): Set<string> {
    return new Set([...loaded].filter((u) => u.startsWith('file:')).map((u) => relative(SRC, fileURLToPath(u))));
}

const POINT_CLOUD_MODULES = [
    'pointcloud/point-cloud-renderer.ts',
    'pointcloud/point-cloud-node.ts',
    'pointcloud/point-cloud-spatial-index.ts',
    'pointcloud/point-pipeline.ts',
    'pointcloud/point-shader.wgsl.ts',
    'edl-pass.ts',
    'deviation/deviation-computer.ts',
    'deviation/deviation-shader.wgsl.ts',
    'deviation/triangle-bvh.ts',
];

type CoreModule = typeof import('./core.js');
let core: CoreModule;
let coreLoaded = false;

describe('@ifc-lite/renderer/core', () => {
    // A missing or throwing entry is a failed assertion below, not a hook
    // error: without the entry there is nothing to observe, and that is RED.
    before(async () => {
        try { core = await importAndSettle<CoreModule>('./core.js'); coreLoaded = true; }
        catch (error) { console.log('core entry import failed:', error instanceof Error ? error.name : typeof error); }
    });

    it('loads no point-cloud renderer, point pipeline, EDL or deviation module', () => {
        assert.ok(coreLoaded, 'the core entry (./core.js) did not load');
        const sources = loadedSources();
        assert.ok(sources.has('renderer.ts') && sources.has('scene.ts'), 'the hook saw the Renderer load');
        assert.deepStrictEqual(POINT_CLOUD_MODULES.filter((m) => sources.has(m)), []);
    });

    it('publishes the root surface minus the point-cloud and deviation values', () => {
        assert.ok(coreLoaded, 'the core entry (./core.js) did not load');
        for (const name of ['PointCloudRenderer', 'PointRenderPipeline', 'computeDeviationStatistics']) {
            assert.strictEqual(name in core, false, `${name} must not be exported by core`);
        }
        assert.strictEqual(typeof core.Renderer, 'function');
        assert.strictEqual(typeof core.Picker, 'function');
        assert.strictEqual(typeof core.isRenderablePointCloud, 'function');
        assert.strictEqual(typeof core.loadCompactPages, 'function');
    });

    let coreRendererBeforeRoot: InstanceType<CoreModule['Renderer']>;
    let coreRendererInitializedBeforeRoot: InstanceType<CoreModule['Renderer']>;
    let lostCoreRendererBeforeRoot: InstanceType<CoreModule['Renderer']>;
    let fakeCanvas: HTMLCanvasElement;

    it('rejects point-cloud and deviation calls with a pointer to the root entry', async () => {
        assert.ok(coreLoaded, 'the core entry (./core.js) did not load');
        fakeCanvas = { width: 8, height: 8, getBoundingClientRect: () => ({ width: 8, height: 8 }) } as unknown as HTMLCanvasElement;
        const renderer = new core.Renderer(fakeCanvas);
        coreRendererBeforeRoot = renderer;
        coreRendererInitializedBeforeRoot = new core.Renderer(fakeCanvas);
        lostCoreRendererBeforeRoot = new core.Renderer(fakeCanvas);
        const unavailable = /not included in @ifc-lite\/renderer\/core/;
        assert.throws(() => renderer.setPointClouds([]), unavailable);
        assert.throws(() => renderer.addPointClouds([]), unavailable);
        assert.throws(() => renderer.beginPointCloudStream({ expressId: 1 }), unavailable);
        await assert.rejects(renderer.computeDeviations(), unavailable);
        await assert.rejects(renderer.readDeviationAssetStats(), unavailable);
        await assert.rejects(renderer.readDeviationDistances(), unavailable);
        assert.strictEqual(renderer.getPointCloudAssetCount(), 0);
        assert.strictEqual(renderer.getPointCloudPointCount(), 0);
        renderer.clearPointClouds();
    });

    // Last: importing the root installs point-cloud support for this process.
    it('the root entry does load them, so the check above is not vacuous', async () => {
        assert.ok(coreLoaded, 'the core entry (./core.js) did not load');
        const root = await importAndSettle<typeof import('./index.js')>('./index.js');
        const sources = loadedSources();
        assert.deepStrictEqual(POINT_CLOUD_MODULES.filter((m) => !sources.has(m)), []);
        assert.strictEqual(root.Renderer, core.Renderer, 'both entries publish one Renderer class');
        const renderer = new root.Renderer(fakeCanvas);
        assert.throws(() => renderer.setPointClouds([]), /Renderer not initialized/);
        // A Renderer constructed before the root entry was dynamically imported
        // also picks up point-cloud and deviation support lazily.
        assert.throws(() => coreRendererBeforeRoot.setPointClouds([]), /Renderer not initialized/);
        await assert.rejects(coreRendererBeforeRoot.computeDeviations(), (err: unknown) =>
            err instanceof Error && !/not included in @ifc-lite\/renderer\/core/.test(err.message),
        );

        // Option merging preserves prior keys on explicit undefined, snapshots
        // mutable caller buffers, preserves non-finite classMask words for
        // normalizeClassMask, and keeps recovery snapshots up to date.
        const fixedColor: [number, number, number, number] = [0.2, 0.4, 0.6, 1];
        const classMask = [0b101, Number.NaN];
        const deviationRange = { centerOffset: 0.01, halfRange: 0.05 };
        coreRendererInitializedBeforeRoot.setPointCloudOptions({
            pointSize: 8,
            fixedColor,
            classMask,
            deviationRange,
        });
        fixedColor[0] = 0.99;
        classMask[0] = 0;
        deviationRange.halfRange = 99;
        coreRendererInitializedBeforeRoot.setPointCloudOptions({
            colorMode: 'height',
            pointSize: undefined,
        });

        // A lost core-constructed renderer surfaces the device-lost error rather
        // than claiming init() was never called or caching an uninitialized
        // DeviationComputer during recovery.
        Object.assign(lostCoreRendererBeforeRoot, { deviceLost: true });
        assert.throws(() => lostCoreRendererBeforeRoot.setPointClouds([]), /device.*lost/i);
        assert.throws(() => lostCoreRendererBeforeRoot.beginPointCloudStream({ expressId: 1 }), /device.*lost/i);
        await assert.rejects(lostCoreRendererBeforeRoot.computeDeviations(), /device.*lost/i);
        assert.strictEqual(lostCoreRendererBeforeRoot['deviationComputer'], null);

        // Post-init lazy upgrade: calling computeDeviations() on an initialized
        // core-constructed renderer materializes both DeviationComputer and
        // PointCloudRenderer (replaying pending options) instead of throwing
        // "Renderer not initialised — call init() first.".
        let appliedOptions: Record<string, unknown> | null = null;
        let initializedComputer = false;
        const fakeGpuDevice = {};
        const supportMod = await import('./point-cloud-support.js');
        const originalSupport = supportMod.pointCloudSupport();
        assert.ok(originalSupport);
        try {
            supportMod.installPointCloudSupport({
                ...originalSupport,
                createPointCloudRenderer: () => ({
                    setOptions: (opts: Record<string, unknown>) => { appliedOptions = opts; },
                    hasAssets: () => false,
                    getAssetCount: () => 0,
                    getTotalPointCount: () => 0,
                    clear: () => {},
                }) as never,
                createDeviationComputer: () => ({
                    init: () => { initializedComputer = true; },
                    compute: async (_opts: unknown, ctx: { pointCloudRenderer: unknown }) => {
                        assert.ok(ctx.pointCloudRenderer, 'computeDeviations must materialize pointCloudRenderer');
                        return { chunksProcessed: 0, pointsProcessed: 0, elapsedMs: 0, bvhReused: false };
                    },
                }) as never,
            });
            Object.assign(coreRendererInitializedBeforeRoot, {
                pipeline: { getSampleCount: () => 1 },
                device: { isInitialized: () => true, getDevice: () => fakeGpuDevice, getFormat: () => 'bgra8unorm' },
            });
            const res = await coreRendererInitializedBeforeRoot.computeDeviations();
            assert.strictEqual(initializedComputer, true);
            assert.strictEqual(res.pointsProcessed, 0);
            assert.ok(appliedOptions);
            assert.strictEqual((appliedOptions as Record<string, unknown>).pointSize, 8);
            assert.strictEqual((appliedOptions as Record<string, unknown>).colorMode, 'height');
            assert.deepStrictEqual((appliedOptions as Record<string, unknown>).fixedColor, [0.2, 0.4, 0.6, 1]);
            const appliedMask = Array.from((appliedOptions as { classMask: ArrayLike<number> }).classMask);
            assert.strictEqual(appliedMask[0], 0b101);
            assert.ok(Number.isNaN(appliedMask[1]), 'non-finite classMask word must survive until normalizeClassMask');
            assert.deepStrictEqual((appliedOptions as Record<string, unknown>).deviationRange, { centerOffset: 0.01, halfRange: 0.05 });
        } finally {
            supportMod.installPointCloudSupport(originalSupport);
        }
    });
});
