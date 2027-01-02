/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker-pool startup and progress logs stay quiet by default in Node, write to
 * stderr under IFC_DEBUG=true, and keep `console.log` in windowless browser
 * worker bundles with a process shim.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoordinateHandler } from './coordinate-handler.js';
import { processParallel } from './geometry-parallel.js';
import type { GeometryWorkerRequest } from './geometry-worker-protocol.js';

class StubPoolWorker extends EventTarget implements Worker {
  onmessage: Worker['onmessage'] = null;
  onmessageerror: Worker['onmessageerror'] = null;
  onerror: Worker['onerror'] = null;
  terminate = vi.fn();

  postMessage(message: GeometryWorkerRequest) {
    const reply = (data: unknown) => this.onmessage?.(new MessageEvent('message', { data }));
    if (message.type === 'init') {
      queueMicrotask(() => reply({ type: 'ready' }));
      return;
    }
    if (message.type === 'prepass-streaming') {
      queueMicrotask(() => {
        const emit = (event: object) => reply({ type: 'prepass-stream', event });
        emit({ type: 'meta', rtcOffset: new Float64Array(3), needsShift: false, unitScale: 1 });
        emit({ type: 'entity-index', ids: Uint32Array.of(1), starts: Uint32Array.of(0), lengths: Uint32Array.of(13) });
        emit({
          type: 'styles',
          styleIds: new Uint32Array(),
          styleColors: new Uint8Array(),
          voidKeys: new Uint32Array(),
          voidCounts: new Uint32Array(),
          voidValues: new Uint32Array(),
        });
        emit({ type: 'jobs', jobs: Uint32Array.of(1, 0, 13) });
        emit({ type: 'complete', totalJobs: 1 });
      });
      return;
    }
    if (message.type === 'stream-end') {
      queueMicrotask(() => reply({ type: 'complete', totalMeshes: 0 }));
    }
  }
}

const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);

async function runPool() {
  for await (const _event of processParallel(
    new Uint8Array(64),
    new CoordinateHandler(),
    undefined,
    undefined,
    {
      workerFactory: () => new StubPoolWorker(),
      workerWasm: wasm,
      workerCountOverride: 1,
      outOfCore: false,
    },
  )) {
    // drain
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('geometry worker-pool Node diagnostic routing', () => {
  it('stays quiet in Node by default and writes pool logs to stderr only under IFC_DEBUG=true', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const prev = process.env.IFC_DEBUG;

    try {
      delete process.env.IFC_DEBUG;
      await runPool();
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();

      process.env.IFC_DEBUG = 'true';
      await runPool();
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('[stream] processParallel start'));
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('[stream] meta @'));
    } finally {
      if (prev === undefined) delete process.env.IFC_DEBUG;
      else process.env.IFC_DEBUG = prev;
    }
  });

  it('keeps console.log in a windowless browser worker bundle with a process shim', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const g = globalThis as Record<string, unknown>;
    const hadWindow = 'window' in g;
    const prevWindow = g.window;
    const prevProcess = g.process;

    try {
      delete g.window;
      g.process = { versions: { node: '22.0.0' }, env: { IFC_DEBUG: 'true' } };
      await runPool();
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('[stream] processParallel start'));
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      g.process = prevProcess;
      if (hadWindow) g.window = prevWindow;
      else delete g.window;
    }
  });
});
