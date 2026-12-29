/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  analyzeContextShadows,
  certifyGeodeticControls,
  clipContextTerrain,
  computeContextEarthworks,
  defaultMetadataDecoder,
  evaluateGeoidGridPoints,
  extrudeContextMassing,
  loadContextRuntime,
  planContextCorridor,
  resolveContextCoverage,
} from './metadata-runtime.js';
import { contextWasmPath, skipWithoutContextWasm } from '../../test/context-wasm.js';

const skip = skipWithoutContextWasm();

describe('metadata-runtime cache recovery and byte limits', () => {
  it('clears cached promise when WASM initialization rejects so subsequent calls retry', async () => {
    // First attempt with invalid WASM bytes must reject.
    const firstAttempt = loadContextRuntime({ bytes: new Uint8Array([0, 1, 2, 3]) });
    const firstError = await firstAttempt.catch((error: unknown) => error);
    expect(firstError).toBeInstanceOf(Error);

    // A subsequent call must start a fresh attempt rather than replaying the poisoned promise.
    const secondAttempt = loadContextRuntime({ bytes: new Uint8Array([0, 1, 2, 3]) });
    expect(secondAttempt).not.toBe(firstAttempt);
    const secondError = await secondAttempt.catch((error: unknown) => error);
    expect(secondError).toBeInstanceOf(Error);
    expect(secondError).not.toBe(firstError);
  });

  it.skipIf(skip)('loads the built runtime after a failed initialization', async () => {
    await expect(loadContextRuntime({ bytes: new Uint8Array([0, 1, 2, 3]) })).rejects.toThrow();
    const runtime = await loadContextRuntime({ bytes: new Uint8Array(readFileSync(contextWasmPath)) });
    expect(typeof runtime.certify_geodetic_controls).toBe('function');
  });

  it('enforces 32 MiB request limits aligned with Rust context core', async () => {
    const oversizedJson = 'x'.repeat(32 * 1024 * 1024 + 1);
    await expect(computeContextEarthworks(oversizedJson)).rejects.toThrow(RangeError);
    await expect(analyzeContextShadows(oversizedJson)).rejects.toThrow(RangeError);
    await expect(evaluateGeoidGridPoints(new Uint8Array(32 * 1024 * 1024 + 1), undefined, '[]')).rejects.toThrow(RangeError);
  });

  // #14219: the core throws a plain string, so `error.message` read `undefined`.
  it.skipIf(skip).each([
    ['computeContextEarthworks', () => computeContextEarthworks('not json')],
    ['analyzeContextShadows', () => analyzeContextShadows('not json')],
    ['certifyGeodeticControls', () => certifyGeodeticControls('not json')],
    ['planContextCorridor', () => planContextCorridor('not json')],
    ['extrudeContextMassing', () => extrudeContextMassing('not json')],
    ['clipContextTerrain', () => clipContextTerrain('not json')],
    ['resolveContextCoverage', () => resolveContextCoverage('not json')],
    ['evaluateGeoidGridPoints', () => evaluateGeoidGridPoints(new Uint8Array(4), undefined, '[]')],
    ['defaultMetadataDecoder', () => defaultMetadataDecoder()({ extensionJson: '{}', bytes: new Uint8Array(), spansJson: 'not json' })],
  ] as const)('%s rejects with an Error that carries the reason from the core', async (_name, call) => {
    const error = await call().then(() => undefined, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    expect(error).toHaveProperty('message', expect.stringMatching(/\S/));
  });

  it.skipIf(skip)('keeps the text of a core refusal', async () => {
    const noSamples = JSON.stringify({ meshes: [], samples: [], sun_steps: [] });
    await expect(analyzeContextShadows(noSamples)).rejects.toThrow('solar shadow analysis requires 1..50000 sample points');
  });
});
