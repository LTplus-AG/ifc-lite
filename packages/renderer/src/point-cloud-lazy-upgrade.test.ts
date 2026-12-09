/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

type CoreModule = typeof import('./core.js');
type RootModule = typeof import('./index.js');

function fakeCanvas(): HTMLCanvasElement {
  return {
    width: 64,
    height: 64,
    getBoundingClientRect: () => ({ width: 64, height: 64 }),
  } as never;
}

function makeLostRenderer(RendererCtor: RootModule['Renderer']) {
  const renderer = new RendererCtor(fakeCanvas());
  renderer['deviceLost'] = true;
  renderer['deviceLostGeneration'] = renderer['initGeneration'];
  renderer['scene']['discardGpuResourcesForRecovery'] = () => {};
  renderer['scene']['restoreGpuResourcesAfterRecovery'] = () => {};
  renderer['refreshPlacementBounds'] = () => {};
  renderer['teardown'] = () => {
    renderer['ready'] = false;
    renderer['pipeline'] = null;
    renderer['pointCloudRenderer'] = null;
  };
  return renderer;
}

describe('@ifc-lite/renderer/core lazy point-cloud upgrade and recovery', () => {
  let core: CoreModule;
  let root: RootModule;
  let coreRendererBeforeRoot: InstanceType<CoreModule['Renderer']>;
  let coreRendererInitializedBeforeRoot: InstanceType<CoreModule['Renderer']>;
  let lostCoreRendererBeforeRoot: InstanceType<CoreModule['Renderer']>;

  it('exposes point-cloud helpers on core and rejects point-cloud/deviation calls before root installs support', async () => {
    core = await import('./core.js');

    for (const name of ['PointCloudRenderer', 'PointRenderPipeline', 'computeDeviationStatistics']) {
      assert.strictEqual(name in core, false, `${name} must not be exported by core`);
    }
    assert.strictEqual(typeof core.Renderer, 'function');
    assert.strictEqual(typeof core.Picker, 'function');
    assert.strictEqual(typeof core.isRenderablePointCloud, 'function');
    assert.strictEqual(typeof core.loadCompactPages, 'function');

    coreRendererBeforeRoot = new core.Renderer(fakeCanvas());
    coreRendererInitializedBeforeRoot = new core.Renderer(fakeCanvas());
    lostCoreRendererBeforeRoot = new core.Renderer(fakeCanvas());

    const unavailable = /not included in @ifc-lite\/renderer\/core/;
    assert.throws(() => coreRendererBeforeRoot.setPointClouds([]), unavailable);
    assert.throws(() => coreRendererBeforeRoot.addPointClouds([]), unavailable);
    assert.throws(() => coreRendererBeforeRoot.beginPointCloudStream({ expressId: 1 }), unavailable);
    await assert.rejects(coreRendererBeforeRoot.computeDeviations(), unavailable);
    await assert.rejects(coreRendererBeforeRoot.readDeviationAssetStats(), unavailable);
    await assert.rejects(coreRendererBeforeRoot.readDeviationDistances(), unavailable);
    assert.strictEqual(coreRendererBeforeRoot.getPointCloudAssetCount(), 0);
    assert.strictEqual(coreRendererBeforeRoot.getPointCloudPointCount(), 0);
    coreRendererBeforeRoot.clearPointClouds();
  });

  it('upgrades pre-root Renderer instances when root loads, snapshots pending options, and guards device loss', async () => {
    root = await import('./index.js');
    assert.strictEqual(root.Renderer, core.Renderer, 'both entries publish one Renderer class');

    assert.throws(() => coreRendererBeforeRoot.setPointClouds([]), /Renderer not initialized/);
    await assert.rejects(coreRendererBeforeRoot.computeDeviations(), (err: unknown) =>
      err instanceof Error && !/not included in @ifc-lite\/renderer\/core/.test(err.message),
    );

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

    Object.assign(lostCoreRendererBeforeRoot, { deviceLost: true });
    assert.throws(() => lostCoreRendererBeforeRoot.setPointClouds([]), /device.*lost/i);
    assert.throws(() => lostCoreRendererBeforeRoot.beginPointCloudStream({ expressId: 1 }), /device.*lost/i);
    await assert.rejects(lostCoreRendererBeforeRoot.computeDeviations(), /device.*lost/i);
    assert.strictEqual(lostCoreRendererBeforeRoot['deviationComputer'], null);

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
      const opts = appliedOptions as Record<string, unknown>;
      assert.strictEqual(opts.pointSize, 8);
      assert.strictEqual(opts.colorMode, 'height');
      assert.deepStrictEqual(opts.fixedColor, [0.2, 0.4, 0.6, 1]);
      const appliedMask = Array.from((opts.classMask as ArrayLike<number>));
      assert.strictEqual(appliedMask[0], 0b101);
      assert.ok(Number.isNaN(appliedMask[1]), 'non-finite classMask word must survive until normalizeClassMask');
      assert.deepStrictEqual(opts.deviationRange, { centerOffset: 0.01, halfRange: 0.05 });
    } finally {
      supportMod.installPointCloudSupport(originalSupport);
    }
  });

  it('merges setPointCloudOptions updates across failed/retried and in-flight device recovery', async () => {
    const renderer = makeLostRenderer(root.Renderer);
    renderer['pointCloudRenderer'] = {
      hasAssets: () => true,
      getOptions: () => ({ colorMode: 'rgb' as const, pointSize: 7, previewStride: 3 }),
      setOptions: () => {},
    } as never;
    renderer['initOnce'] = async () => { throw new Error('first replacement failed'); };

    const errorMock = mock.method(console, 'error', () => undefined);
    let replacementOptions: Record<string, unknown> | undefined;
    try {
      assert.strictEqual((await renderer.recoverDevice()).ok, false);
      renderer.setPointCloudOptions({ colorMode: 'height', pointSize: undefined });
      renderer['initOnce'] = async () => {
        renderer['pipeline'] = {} as never;
        Object.assign(renderer['device'], { device: {}, context: {} });
        renderer['pointCloudRenderer'] = {
          hasAssets: () => false,
          getOptions: () => ({}),
          setOptions: (next: Record<string, unknown>) => { replacementOptions = next; },
        } as never;
      };
      assert.deepStrictEqual(await renderer.recoverDevice(), { ok: true, omissions: ['point-clouds'] });
      assert.strictEqual(replacementOptions?.colorMode, 'height');
      assert.strictEqual(replacementOptions?.pointSize, 7);
      assert.strictEqual(replacementOptions?.previewStride, 3);
    } finally {
      errorMock.mock.restore();
    }

    const inFlightRenderer = makeLostRenderer(root.Renderer);
    inFlightRenderer['pointCloudRenderer'] = {
      hasAssets: () => true,
      getOptions: () => ({ colorMode: 'rgb' as const, pointSize: 5 }),
      setOptions: () => {},
    } as never;
    let inFlightOptions: Record<string, unknown> | undefined;
    inFlightRenderer['initOnce'] = async () => {
      inFlightRenderer.setPointCloudOptions({ colorMode: 'classification', pointSize: 9 });
      inFlightRenderer['pipeline'] = {} as never;
      Object.assign(inFlightRenderer['device'], { device: {}, context: {} });
      inFlightRenderer['pointCloudRenderer'] = {
        hasAssets: () => false,
        getOptions: () => ({}),
        setOptions: (next: Record<string, unknown>) => { inFlightOptions = next; },
      } as never;
    };
    assert.deepStrictEqual(await inFlightRenderer.recoverDevice(), { ok: true, omissions: ['point-clouds'] });
    assert.strictEqual(inFlightOptions?.colorMode, 'classification');
    assert.strictEqual(inFlightOptions?.pointSize, 9);
  });
});
