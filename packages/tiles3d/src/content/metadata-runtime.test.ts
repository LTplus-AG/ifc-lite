/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  analyzeContextShadows,
  computeContextEarthworks,
  evaluateGeoidGridPoints,
  loadContextRuntime,
} from './metadata-runtime.js';

const hasRuntime = existsSync(new URL('../metadata-wasm/ifc_lite_context_bg.wasm', import.meta.url));

describe('metadata-runtime cache recovery and byte limits', () => {
  it.skipIf(!hasRuntime)('clears cached promise when WASM initialization rejects so subsequent calls recover', async () => {
    // First attempt with invalid WASM bytes must reject.
    await expect(loadContextRuntime({ bytes: new Uint8Array([0, 1, 2, 3]) })).rejects.toThrow();
    // Subsequent default load must succeed rather than replaying the poisoned rejection.
    const runtime = await loadContextRuntime();
    expect(typeof runtime.certify_geodetic_controls).toBe('function');
  });

  it('enforces 32 MiB request limits aligned with Rust context core', async () => {
    const oversizedJson = 'x'.repeat(32 * 1024 * 1024 + 1);
    await expect(computeContextEarthworks(oversizedJson)).rejects.toThrow(RangeError);
    await expect(analyzeContextShadows(oversizedJson)).rejects.toThrow(RangeError);
    await expect(evaluateGeoidGridPoints(new Uint8Array(32 * 1024 * 1024 + 1), undefined, '[]')).rejects.toThrow(RangeError);
  });
});
