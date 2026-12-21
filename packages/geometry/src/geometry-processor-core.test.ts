/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const wasmMocks = vi.hoisted(() => {
  const calls: Array<{ method: string; args: unknown[] }> = [];

  class MockIfcAPI {
    setMergeLayers(v: boolean) { calls.push({ method: 'setMergeLayers', args: [v] }); }
    setTessellationQuality(v: string | null) { calls.push({ method: 'setTessellationQuality', args: [v] }); }
    setSkipSmallCuts(v: boolean) { calls.push({ method: 'setSkipSmallCuts', args: [v] }); }
    setSkipVoids(v: boolean) { calls.push({ method: 'setSkipVoids', args: [v] }); }
    setComputeGeometryHashes(v: number | null) { calls.push({ method: 'setComputeGeometryHashes', args: [v] }); }
    free() { calls.push({ method: 'free', args: [] }); }
  }

  return {
    init: vi.fn(async () => undefined),
    calls,
    MockIfcAPI,
  };
});

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: wasmMocks.init,
  IfcAPI: wasmMocks.MockIfcAPI,
}));

import { DEFAULT_GEOM_HASH_TOLERANCE, GeometryProcessor } from './index.js';

describe('GeometryProcessorCore settings and lifecycle', () => {
  beforeEach(() => {
    wasmMocks.init.mockClear();
    wasmMocks.calls.length = 0;
  });

  it('replays eager constructor settings on init() and reflects them in meshingSettings()', async () => {
    const processor = new GeometryProcessor({
      preferNative: false,
      mergeLayers: true,
      enableInstancing: false,
      tessellationQuality: 'low',
      skipSmallCuts: true,
      skipVoids: true,
      gpuParametricClassMask: 0x5,
    });

    expect(processor.getApi()).toBeNull();
    expect(processor.getTessellationQuality()).toBe('low');

    processor.enableGeometryHashes();
    expect(processor.meshingSettings()).toEqual({
      mergeLayers: true,
      enableInstancing: false,
      tessellationQuality: 'low',
      skipSmallCuts: true,
      skipVoids: true,
      geometryHashTolerance: DEFAULT_GEOM_HASH_TOLERANCE,
      gpuParametric: true,
      gpuParametricClassMask: 0x5,
    });

    await processor.init();
    expect(processor.getApi()).not.toBeNull();
    expect(wasmMocks.calls).toEqual(
      expect.arrayContaining([
        { method: 'setMergeLayers', args: [true] },
        { method: 'setTessellationQuality', args: ['low'] },
        { method: 'setSkipSmallCuts', args: [true] },
        { method: 'setSkipVoids', args: [true] },
        { method: 'setComputeGeometryHashes', args: [DEFAULT_GEOM_HASH_TOLERANCE] },
      ]),
    );

    processor.setTessellationQuality('high');
    expect(processor.getTessellationQuality()).toBe('high');
    expect(processor.meshingSettings().tessellationQuality).toBe('high');

    processor.dispose();
    expect(processor.getApi()).toBeNull();
  });

  it('rejects processPath() when not running in native desktop mode', async () => {
    const processor = new GeometryProcessor({ preferNative: false });
    await expect(processor.processPath('/tmp/model.ifc')).rejects.toThrow(
      'Path-based geometry processing is only available in native desktop builds',
    );
  });
});
