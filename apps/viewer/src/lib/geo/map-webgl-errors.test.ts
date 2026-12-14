/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  describeMapInitFailure,
  isMapWebglInitFailureMessage,
  isWebglContextCreationError,
  reconstructMapInitFailure,
  watchContextCreationStatus,
} from './map-webgl-support.js';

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

  it('captures non-empty capture-phase webglcontextcreationerror statusMessage and stops cleanly', () => {
    const listeners: Array<{ type: string; listener: (ev: Event) => void; capture: boolean }> = [];
    let removed = false;
    const container = {
      addEventListener(type: string, listener: (ev: Event) => void, capture: boolean) {
        listeners.push({ type, listener, capture });
      },
      removeEventListener(type: string, listener: (ev: Event) => void, capture: boolean) {
        removed = listeners.length === 1
          && listeners[0]?.type === type
          && listeners[0].listener === listener
          && listeners[0].capture === capture;
      },
    };
    const watcher = watchContextCreationStatus(container);
    const entry = listeners[0];
    assert.ok(entry);
    assert.equal(listeners.length, 1);
    assert.equal(entry.type, 'webglcontextcreationerror');
    assert.equal(entry.capture, true);
    assert.equal(watcher.statusMessage(), null);
    const makeEvent = (statusMessage: string) =>
      Object.assign(new Event('webglcontextcreationerror'), { statusMessage });
    entry.listener(makeEvent(''));
    assert.equal(watcher.statusMessage(), null);
    entry.listener(makeEvent('GPU process disabled'));
    assert.equal(watcher.statusMessage(), 'GPU process disabled');
    watcher.stop();
    assert.equal(removed, true);
  });

  it('reconstructs GPUInitializationError and rejects quoted WebGL2 substrings', () => {
    const err = reconstructMapInitFailure('Missing OES_packed_depth_stencil');
    assert.equal(err.name, 'GPUInitializationError');
    assert.equal((err as Error & { statusMessage: string | null }).statusMessage, 'Missing OES_packed_depth_stencil');
    assert.ok(err.message.startsWith('WebGL2 is required to display this map'));

    assert.equal(isWebglContextCreationError(err), true);
    assert.equal(isWebglContextCreationError(new Error('WebGL2 is required to display this map')), true);
    assert.equal(isWebglContextCreationError('TileCache: WebGL2 is required to display this map, so aborting'), false);
    assert.equal(isWebglContextCreationError(''), false);
  });

  it('extracts status and eventType for v6 and v5 failures and warns without payload on invalid JSON', () => {
    const v6 = reconstructMapInitFailure('Context lost on tab');
    assert.deepEqual(describeMapInitFailure(v6), {
      status: 'Context lost on tab',
      eventType: 'webglcontextcreationerror',
    });
    assert.deepEqual(describeMapInitFailure(reconstructMapInitFailure(null)), {});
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
