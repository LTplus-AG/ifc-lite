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
  const state = { legacy: false, handles: 0, freed: [] as number[] };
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
    free() { state.freed.push(this.handle); }
  }

  return { init: vi.fn(async () => undefined), calls, state, parseGridLines, MockIfcAPI };
});

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: wasm.init,
  IfcAPI: wasm.MockIfcAPI,
}));

import { IfcLiteBridge } from './ifc-lite-bridge.js';

interface Switches {
  mergeLayers: boolean;
  tolerance: number;
  quality: 'low' | 'high';
  skipSmallCuts: boolean;
  skipVoids: boolean;
}

/**
 * Every pair of boolean switches differs in at least one config, and the other
 * values change between configs, so a value replayed onto the wrong switch shows.
 */
const CONFIGS: Switches[] = [
  { mergeLayers: true, tolerance: 0.002, quality: 'high', skipSmallCuts: false, skipVoids: true },
  { mergeLayers: false, tolerance: 0.01, quality: 'low', skipSmallCuts: true, skipVoids: false },
  { mergeLayers: true, tolerance: 0.05, quality: 'high', skipSmallCuts: true, skipVoids: false },
];

/** The calls a fresh handle receives for `s`, in replay order. */
function replayed(s: Switches): Array<[string, unknown]> {
  return [
    ['setMergeLayers', s.mergeLayers],
    ['setComputeGeometryHashes', s.tolerance],
    ['setTessellationQuality', s.quality],
    ['setSkipSmallCuts', s.skipSmallCuts],
    ['setSkipVoids', s.skipVoids],
  ];
}

function callsOn(handle: number): Array<[string, unknown]> {
  return wasm.calls.filter(([h]) => h === handle).map(([, name, value]) => [name, value]);
}

function configure(bridge: IfcLiteBridge, s: Switches): void {
  bridge.setMergeLayers(s.mergeLayers);
  bridge.setComputeGeometryHashes(s.tolerance);
  bridge.setTessellationQuality(s.quality);
  bridge.setSkipSmallCuts(s.skipSmallCuts);
  bridge.setSkipVoids(s.skipVoids);
}

describe('IfcLiteBridge engine switch replay', () => {
  beforeEach(() => {
    wasm.calls.length = 0;
    wasm.state.legacy = false;
    wasm.state.freed.length = 0;
    wasm.parseGridLines.mockReset();
  });

  it.each(CONFIGS)('replays every switch set before init, in order, each with its own value (%o)', async (s) => {
    const bridge = new IfcLiteBridge();
    configure(bridge, s);
    expect(wasm.calls).toEqual([]);

    await bridge.init();
    const handle = wasm.state.handles;
    expect(callsOn(handle)).toEqual(replayed(s));
    bridge.dispose();
  });

  it.each(CONFIGS)('replays the same values onto the fresh handle built after an operation traps (%o)', async (s) => {
    const bridge = new IfcLiteBridge();
    await bridge.init();
    const first = wasm.state.handles;
    const defaults: Array<[string, unknown]> = [
      ['setMergeLayers', false],
      ['setComputeGeometryHashes', null],
      ['setTessellationQuality', null],
      ['setSkipSmallCuts', false],
      ['setSkipVoids', false],
    ];
    expect(callsOn(first)).toEqual(defaults);
    configure(bridge, s);
    expect(callsOn(first)).toEqual([...defaults, ...replayed(s)]);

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
    expect(callsOn(second)).toEqual(replayed(s));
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

      // Request every optional switch (three warnings) and skip voids (the one binding this bundle has).
      expect(() => configure(bridge, { ...CONFIGS[0], skipSmallCuts: true })).not.toThrow();
      expect(warnedFor(OPTIONAL)).toBe(3);
      expect(callsOn(wasm.state.handles)).toEqual([['setSkipVoids', false], ['setSkipVoids', true]]);
      bridge.dispose();
    } finally {
      warn.mockRestore();
    }
  });

  // #13790 review: a TypeScript-private `handle` on the base would take this name from subclasses.
  it('lets a subclass declare its own handle member', async () => {
    class Tagged extends IfcLiteBridge {
      handle(): string { return 'own'; }
    }
    const bridge = new Tagged();
    expect(bridge.handle()).toBe('own');
    await bridge.init();
    expect(bridge.handle()).toBe('own');
    bridge.dispose();
  });

  // A forwarding Proxy around the bridge must still reach and free the handle
  // (a `#private` handle needs its brand on the receiver; #13790 review).
  it('frees the handle of a bridge used through a transparent Proxy', async () => {
    const bridge = new Proxy(new IfcLiteBridge(), {});
    await bridge.init();
    const first = wasm.state.handles;
    bridge.parseGridLines('IFC');
    expect(wasm.parseGridLines).toHaveBeenCalledWith('IFC');
    bridge.dispose();
    expect(wasm.state.freed).toEqual([first]);
    expect(bridge.isInitialized()).toBe(false);

    await bridge.init();
    const second = wasm.state.handles;
    expect(second).not.toBe(first);
    bridge.dispose();
    expect(wasm.state.freed).toEqual([first, second]);
  });
});
