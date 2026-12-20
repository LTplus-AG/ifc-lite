/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GPUInitializationError } from 'maplibre-gl';

import {
  describeMapInitFailure,
  isMapWebglInitFailureMessage,
  isWebglContextCreationError,
} from './map-webgl-support.js';

/** MapLibre's own refusal, as its `_setupPainter` throws it. */
function refusal(statusMessage: string | null): GPUInitializationError {
  const creationEvent = statusMessage === null ? null : Object.assign(new Event('webglcontextcreationerror'), { statusMessage });
  return new GPUInitializationError({}, creationEvent);
}

function withWarnSpy<T>(fn: (calls: unknown[][]) => T): T {
  const calls: unknown[][] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { calls.push(args); };
  try {
    return fn(calls);
  } finally {
    console.warn = original;
  }
}

describe('map-webgl-errors failure-shape recognition', () => {
  it('accepts anchored bare, LocationMap, and v5 JSON init failure messages while rejecting substrings', () => {
    assert.equal(isMapWebglInitFailureMessage('Failed to initialize WebGL'), true);
    assert.equal(isMapWebglInitFailureMessage('Failed to initialize WebGL (pre-flight probe)'), true);
    assert.equal(isMapWebglInitFailureMessage('  Failed to initialize WebGL (context lost)  '), true);
    assert.equal(
      isMapWebglInitFailureMessage(JSON.stringify({ type: 'webglcontextcreationerror', message: 'Failed to initialize WebGL' })),
      true,
    );
    assert.equal(isMapWebglInitFailureMessage('Failed to initialize WebGL renderer for the overlay'), false);
    assert.equal(
      isMapWebglInitFailureMessage(JSON.stringify({ type: 'other', message: 'Failed to initialize WebGL' })),
      false,
    );
    withWarnSpy((calls) => {
      assert.equal(isMapWebglInitFailureMessage('{bad-secret-payload'), false);
      assert.equal(calls.length, 1);
      assert.ok(String(calls[0]?.[0]).includes('did not parse as JSON'));
      assert.equal(calls[0]?.some((arg) => String(arg).includes('bad-secret-payload')), false);
    });
  });

  it('recognises MapLibre\'s GPUInitializationError and rejects quoted WebGL2 substrings', () => {
    assert.equal(isWebglContextCreationError(refusal('Missing OES_packed_depth_stencil')), true);
    assert.equal(isWebglContextCreationError(new Error('WebGL2 is required to display this map')), true);
    assert.equal(isWebglContextCreationError('TileCache: WebGL2 is required to display this map, so aborting'), false);
    assert.equal(isWebglContextCreationError(''), false);
  });

  it('extracts status and eventType for v6 and v5 failures and warns without payload on invalid JSON', () => {
    assert.deepEqual(describeMapInitFailure(refusal('Context lost on tab')), {
      status: 'Context lost on tab',
      eventType: 'webglcontextcreationerror',
    });
    assert.deepEqual(describeMapInitFailure(refusal(null)), {});
    assert.deepEqual(
      describeMapInitFailure(new Error(JSON.stringify({ statusMessage: 'No DX11', type: 'webglcontextcreationerror' }))),
      { status: 'No DX11', eventType: 'webglcontextcreationerror' },
    );
    withWarnSpy((calls) => {
      assert.deepEqual(describeMapInitFailure('{not-json-token'), {});
      assert.equal(calls.length, 1);
      assert.equal(calls[0]?.some((arg) => String(arg).includes('not-json-token')), false);
    });
  });
});
