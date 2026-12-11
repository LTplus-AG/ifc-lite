/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { initMock, initExtrasMock, freeMock } = vi.hoisted(() => ({
  initMock: vi.fn<() => Promise<void>>(async () => undefined),
  initExtrasMock: vi.fn<() => Promise<void>>(async () => undefined),
  freeMock: vi.fn<() => void>(),
}));

vi.mock('./node-wasm-bytes.js', () => ({
  readNodeWasmBytes: async () => new Uint8Array([0, 0x61, 0x73, 0x6d]),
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

describe('IfcLiteBridge / GeometryProcessor ensureExtras lifecycle', () => {
  beforeEach(() => {
    initMock.mockReset().mockResolvedValue(undefined);
    initExtrasMock.mockReset().mockResolvedValue(undefined);
    freeMock.mockReset();
  });

  it('loads extras after init() and no-ops after dispose()', async () => {
    const bridge = new IfcLiteBridge();
    expect(typeof bridge.ensureExtras).toBe('function');

    await bridge.init();
    await bridge.ensureExtras();
    expect(initMock).toHaveBeenCalledTimes(1);
    expect(initExtrasMock).toHaveBeenCalledTimes(1);

    bridge.dispose();
    await bridge.ensureExtras();
    expect(freeMock).toHaveBeenCalledTimes(1);
    expect(initExtrasMock).toHaveBeenCalledTimes(1);
  });

  it('caches pre-init ensureExtras() and replays it when init() runs', async () => {
    const bridge = new IfcLiteBridge();
    expect(typeof bridge.ensureExtras).toBe('function');

    await bridge.ensureExtras();
    expect(initExtrasMock).toHaveBeenCalledTimes(0);

    await bridge.init();
    expect(initMock).toHaveBeenCalledTimes(1);
    expect(initExtrasMock).toHaveBeenCalledTimes(1);

    bridge.dispose();
  });

  it('retries a pre-init extras request after initialization fails (#12992)', async () => {
    const bridge = new IfcLiteBridge();
    initExtrasMock.mockRejectedValueOnce(new Error('extras unavailable'));
    try {
      await bridge.ensureExtras();
      await expect(bridge.init()).rejects.toThrow('extras unavailable');
      await bridge.init();
      expect(initExtrasMock).toHaveBeenCalledTimes(2);
    } finally {
      bridge.dispose();
    }
  });

  it('records an extras request made between a failed core init and its retry (#12992)', async () => {
    const bridge = new IfcLiteBridge();
    initMock.mockRejectedValueOnce(new Error('core unavailable'));
    try {
      await expect(bridge.init()).rejects.toThrow('core unavailable');
      await bridge.ensureExtras();
      expect(initExtrasMock).not.toHaveBeenCalled();
      await bridge.init();
      expect(initExtrasMock).toHaveBeenCalledTimes(1);
    } finally {
      bridge.dispose();
    }
  });

  it('loads extras when called concurrently with in-flight init()', async () => {
    let releaseInit!: () => void;
    initMock.mockImplementationOnce(
      () => new Promise<void>((resolve) => { releaseInit = resolve; }),
    );
    const bridge = new IfcLiteBridge();
    expect(typeof bridge.ensureExtras).toBe('function');

    const pendingInit = bridge.init();
    const pendingExtras = bridge.ensureExtras();
    await pendingExtras;
    expect(initExtrasMock).toHaveBeenCalledTimes(1);

    releaseInit();
    await pendingInit;
    bridge.dispose();
  });

  it('skips loading extras when GeometryProcessor.init() is stubbed without initializing the bridge', async () => {
    const processor = new GeometryProcessor({ preferNative: false });
    expect(typeof processor.ensureExtras).toBe('function');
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
