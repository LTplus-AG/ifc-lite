/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { initMock, initExtrasMock, freeMock } = vi.hoisted(() => ({
  initMock: vi.fn(async () => undefined),
  initExtrasMock: vi.fn(async () => undefined),
  freeMock: vi.fn(),
}));

vi.mock('@ifc-lite/wasm', () => {
  class FakeIfcAPI {
    setMergeLayers(): void {}
    setComputeGeometryHashes(): void {}
    setTessellationQuality(): void {}
    setSkipSmallCuts(): void {}
    setSkipVoids(): void {}
    free(): void {
      freeMock();
    }
  }
  return {
    default: initMock,
    initExtras: initExtrasMock,
    IfcAPI: FakeIfcAPI,
  };
});

import { GeometryProcessor, IfcLiteBridge } from './index.js';

describe('IfcLiteBridge / GeometryProcessor ensureExtras lifecycle guard', () => {
  beforeEach(() => {
    initMock.mockClear();
    initExtrasMock.mockClear();
    freeMock.mockClear();
  });

  it('no-ops before init() and after dispose(), and loads extras once initialized', async () => {
    const bridge = new IfcLiteBridge();
    await bridge.ensureExtras();
    expect(initExtrasMock).toHaveBeenCalledTimes(0);

    await bridge.init();
    await bridge.ensureExtras();
    expect(initMock).toHaveBeenCalledTimes(1);
    expect(initExtrasMock).toHaveBeenCalledTimes(1);

    bridge.dispose();
    await bridge.ensureExtras();
    expect(freeMock).toHaveBeenCalledTimes(1);
    expect(initExtrasMock).toHaveBeenCalledTimes(1);
  });

  it('skips loading extras when GeometryProcessor.init() is stubbed without initializing the bridge', async () => {
    const processor = new GeometryProcessor({ preferNative: false });
    const initSpy = vi.spyOn(processor, 'init').mockResolvedValue(undefined);
    try {
      await processor.init();
      await processor.ensureExtras();
      expect(initExtrasMock).toHaveBeenCalledTimes(0);
    } finally {
      initSpy.mockRestore();
      processor.dispose();
    }
  });
});
