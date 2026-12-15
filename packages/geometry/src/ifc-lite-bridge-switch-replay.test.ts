/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Engine switches set on `IfcLiteBridge` are cached and replayed, each with its
 * own value, onto every handle `init()` builds: the first one, and the fresh one
 * built after an operation trapped and dropped the old handle (#1898). A bundle
 * that predates a switch binding keeps loading.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const wasm = vi.hoisted(() => {
  const calls: Array<[handle: number, name: string, value: unknown]> = [];
  const state = { legacy: false, handles: 0 };
  const parseGridLines = vi.fn((_content: string): Float32Array => new Float32Array());

  class MockIfcAPI {
    readonly handle = ++state.handles;
    constructor() {
      if (!state.legacy) return;
      // An older bundle: none of the switch bindings exist.
      Object.assign(this, {
        setMergeLayers: undefined,
        setComputeGeometryHashes: undefined,
        setTessellationQuality: undefined,
        setSkipSmallCuts: undefined,
      });
    }
    setMergeLayers(on: boolean) { calls.push([this.handle, 'setMergeLayers', on]); }
    setComputeGeometryHashes(tolerance?: number | null) {
      calls.push([this.handle, 'setComputeGeometryHashes', tolerance]);
    }
    setTessellationQuality(level?: string | null) {
      calls.push([this.handle, 'setTessellationQuality', level]);
    }
    setSkipSmallCuts(on: boolean) { calls.push([this.handle, 'setSkipSmallCuts', on]); }
    setSkipVoids(on: boolean) { calls.push([this.handle, 'setSkipVoids', on]); }
    parseGridLines(content: string) { return parseGridLines(content); }
    free() {}
  }

  return { init: vi.fn(async () => undefined), calls, state, parseGridLines, MockIfcAPI };
});

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: wasm.init,
  IfcAPI: wasm.MockIfcAPI,
}));

import { IfcLiteBridge } from './ifc-lite-bridge.js';

/** The calls `configure` makes a fresh handle receive, in replay order. */
const REPLAYED: Array<[string, unknown]> = [
  ['setMergeLayers', true],
  ['setComputeGeometryHashes', 0.002],
  ['setTessellationQuality', 'high'],
  ['setSkipSmallCuts', true],
  ['setSkipVoids', true],
];
const SWITCH_ORDER = REPLAYED.map(([name]) => name);

function callsOn(handle: number): Array<[string, unknown]> {
  return wasm.calls.filter(([h]) => h === handle).map(([, name, value]) => [name, value]);
}

function configure(bridge: IfcLiteBridge): void {
  bridge.setMergeLayers(true);
  bridge.setComputeGeometryHashes(0.002);
  bridge.setTessellationQuality('high');
  bridge.setSkipSmallCuts(true);
  bridge.setSkipVoids(true);
}

describe('IfcLiteBridge engine switch replay', () => {
  beforeEach(() => {
    wasm.calls.length = 0;
    wasm.state.legacy = false;
    wasm.parseGridLines.mockReset();
  });

  it('replays every switch set before init, in order, each with its own value', async () => {
    const bridge = new IfcLiteBridge();
    configure(bridge);
    expect(wasm.calls).toEqual([]);

    await bridge.init();
    const handle = wasm.state.handles;
    expect(callsOn(handle)).toEqual(REPLAYED);
    bridge.dispose();
  });

  it('replays the same values onto the fresh handle built after an operation traps', async () => {
    const bridge = new IfcLiteBridge();
    await bridge.init();
    configure(bridge);
    const first = wasm.state.handles;
    expect(callsOn(first).map(([name]) => name)).toEqual([...SWITCH_ORDER, ...SWITCH_ORDER]);

    wasm.parseGridLines.mockImplementationOnce(() => {
      throw new WebAssembly.RuntimeError('unreachable');
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => bridge.parseGridLines('IFC')).toThrow(WebAssembly.RuntimeError);
    } finally {
      error.mockRestore();
    }
    expect(bridge.isInitialized()).toBe(false);

    await bridge.init();
    const second = wasm.state.handles;
    expect(second).not.toBe(first);
    expect(callsOn(second)).toEqual(REPLAYED);
    bridge.dispose();
  });

  it('forwards a non-positive geometry-hash tolerance as disabled', async () => {
    const bridge = new IfcLiteBridge();
    await bridge.init();
    bridge.setComputeGeometryHashes(0);
    bridge.setComputeGeometryHashes(-1);
    expect(callsOn(wasm.state.handles).filter(([name]) => name === 'setComputeGeometryHashes'))
      .toEqual([['setComputeGeometryHashes', null], ['setComputeGeometryHashes', null], ['setComputeGeometryHashes', null]]);
    bridge.dispose();
  });

  it('keeps loading on a bundle without the switch bindings, warning only for requested ones', async () => {
    wasm.state.legacy = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const bridge = new IfcLiteBridge();
      bridge.setComputeGeometryHashes(null);
      bridge.setTessellationQuality(null);
      bridge.setSkipSmallCuts(false);
      await expect(bridge.init()).resolves.toBeUndefined();
      const OPTIONAL = /setComputeGeometryHashes|setTessellationQuality|setSkipSmallCuts/;
      const warnedFor = (re: RegExp) => warn.mock.calls.flat()
        .filter((arg) => typeof arg === 'string' && arg.includes(' not present') && re.test(arg)).length;
      // Only the merge-layers switch warns unrequested; the others stay quiet at their defaults.
      expect(warnedFor(/setMergeLayers/)).toBe(1);
      expect(warnedFor(OPTIONAL)).toBe(0);

      expect(() => configure(bridge)).not.toThrow();
      expect(warnedFor(OPTIONAL)).toBe(3);
      expect(callsOn(wasm.state.handles)).toEqual([['setSkipVoids', false], ['setSkipVoids', true]]);
      bridge.dispose();
    } finally {
      warn.mockRestore();
    }
  });
});
