/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `WorkerParserOptions.workerUrl` is documented as overriding the worker URL
 * for a single `parseColumnar` call. It used to be read nowhere: only the
 * constructor's `workerUrl` reached `new Worker(...)`, so a per-call URL was
 * silently replaced by the default bundled worker (or a spare one).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkerParser } from './worker-parser.js';

class FakeWorker {
  postMessage = vi.fn();
  terminate = vi.fn();
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onmessageerror: (() => void) | null = null;
}

let originalWorker: unknown;
let workerCtor: ReturnType<typeof vi.fn>;

beforeEach(() => {
  originalWorker = (globalThis as Record<string, unknown>).Worker;
  workerCtor = vi.fn().mockImplementation(function () {
    return new FakeWorker();
  });
  (globalThis as Record<string, unknown>).Worker = workerCtor as unknown as typeof Worker;
});

afterEach(() => {
  (globalThis as Record<string, unknown>).Worker = originalWorker;
  vi.restoreAllMocks();
});

describe('WorkerParser.parseColumnar workerUrl option', () => {
  it('spawns the worker from the per-call workerUrl', () => {
    const parser = new WorkerParser();
    void parser.parseColumnar(new SharedArrayBuffer(8), { workerUrl: '/custom/parser.worker.js' }).catch(() => {});
    expect(workerCtor).toHaveBeenCalledTimes(1);
    expect(workerCtor.mock.calls[0][0]).toBe('/custom/parser.worker.js');
    parser.terminate();
  });

  it('prefers the per-call workerUrl over the constructor one', () => {
    const parser = new WorkerParser({ workerUrl: '/ctor/parser.worker.js' });
    void parser.parseColumnar(new SharedArrayBuffer(8), { workerUrl: '/call/parser.worker.js' }).catch(() => {});
    expect(workerCtor.mock.calls[0][0]).toBe('/call/parser.worker.js');
    parser.terminate();
  });

  it('still uses the constructor workerUrl when the call has none', () => {
    const parser = new WorkerParser({ workerUrl: '/ctor/parser.worker.js' });
    void parser.parseColumnar(new SharedArrayBuffer(8)).catch(() => {});
    expect(workerCtor.mock.calls[0][0]).toBe('/ctor/parser.worker.js');
    parser.terminate();
  });
});
