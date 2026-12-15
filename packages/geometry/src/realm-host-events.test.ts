/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { notifyWasmRuntimeUnrecoverable } from './wasm-runtime-trap.js';
import { notifyIfWasmAssetUnavailable } from './wasm-asset-error.js';
import { postWorkerHeartbeat } from './in-call-heartbeat.js';

/**
 * What the geometry package asks of the realm it runs in, pinned when its
 * `globalThis` / `self` casts were replaced by checked reads (#13378): a host
 * broadcast needs BOTH `dispatchEvent` and `CustomEvent`, and a worker post reads
 * `self.postMessage` once and calls it with `self` as its receiver, whether `self`
 * is an object or a callable shim.
 */

const SKEW = "Response has unsupported MIME type 'text/plain' expected 'application/wasm'";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('host broadcasts need dispatchEvent AND CustomEvent', () => {
  it('a realm with dispatchEvent but no CustomEvent gets no runtime-trap broadcast, and no warning', () => {
    const dispatchEvent = vi.fn(() => true);
    vi.stubGlobal('dispatchEvent', dispatchEvent);
    vi.stubGlobal('CustomEvent', undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(() => notifyWasmRuntimeUnrecoverable(new Error('unreachable'))).not.toThrow();
    expect(dispatchEvent.mock.calls.length, 'broadcasts').toBe(0);
    expect(warn.mock.calls.length, 'warnings').toBe(0);
  });

  it('a realm with dispatchEvent but no CustomEvent still classifies asset skew, without broadcasting or warning', () => {
    const dispatchEvent = vi.fn(() => true);
    vi.stubGlobal('dispatchEvent', dispatchEvent);
    vi.stubGlobal('CustomEvent', undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(notifyIfWasmAssetUnavailable(SKEW)).toBe(true);
    expect(dispatchEvent.mock.calls.length, 'broadcasts').toBe(0);
    expect(warn.mock.calls.length, 'warnings').toBe(0);
  });

  it('a realm with both broadcasts once per notifier, on globalThis', () => {
    const receivers: unknown[] = [];
    const dispatchEvent = vi.fn(function (this: unknown) { receivers.push(this); return true; });
    vi.stubGlobal('dispatchEvent', dispatchEvent);

    notifyWasmRuntimeUnrecoverable(new Error('unreachable'));
    expect(notifyIfWasmAssetUnavailable(SKEW)).toBe(true);

    expect(dispatchEvent).toHaveBeenCalledTimes(2);
    expect(receivers).toEqual([globalThis, globalThis]);
  });
});

describe('worker posts', () => {
  it('the in-call heartbeat posts one progress ping to self.postMessage, with self as the receiver', () => {
    const calls: { receiver: unknown; args: unknown[] }[] = [];
    const scope = {
      postMessage(...args: unknown[]) { calls.push({ receiver: this, args }); },
    };
    vi.stubGlobal('self', scope);

    postWorkerHeartbeat();

    expect(calls).toEqual([{ receiver: scope, args: [{ type: 'progress', processedJobs: 0, totalJobs: 0 }] }]);
  });

  it('a callable worker scope with a postMessage method still receives the post', () => {
    const receivers: unknown[] = [];
    const scope = Object.assign(function workerShim() {}, {
      postMessage(this: unknown) { receivers.push(this); },
    });
    vi.stubGlobal('self', scope);

    postWorkerHeartbeat();

    expect(receivers.length, 'posts').toBe(1);
    expect(receivers[0] === scope, 'receiver is the scope').toBe(true);
  });

  it('reads self.postMessage once per post, so an instrumenting accessor sees the post', () => {
    let reads = 0;
    let posts = 0;
    const scope = {
      get postMessage() {
        reads++;
        // One-shot instrumentation: only the first read hands out the counting wrapper.
        return reads === 1 ? () => { posts++; } : () => {};
      },
    };
    vi.stubGlobal('self', scope);

    postWorkerHeartbeat();

    expect(reads, 'postMessage reads').toBe(1);
    expect(posts, 'posts seen by the wrapper').toBe(1);
  });
});
