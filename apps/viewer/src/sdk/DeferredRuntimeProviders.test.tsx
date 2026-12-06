/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { StrictMode, Suspense, lazy, useEffect, useLayoutEffect, type ComponentType, type ReactNode } from 'react';
import type { BimContext } from '@ifc-lite/sdk';
import type { ExtensionHostService } from '@/services/extensions/host.js';
import { cleanup, render, waitFor } from '@/test/render.js';

type BroadcastReplay = (data: unknown) => void;
type LoaderMod = { ViewerRuntimeBoot: (props: { onUpdate: (h: unknown) => void; onBroadcastReady?: (replay: BroadcastReplay) => void }) => null };
type DeferredProvidersType = ComponentType<{ children: ReactNode; loadRuntime?: () => Promise<LoaderMod> }>;

let DeferredRuntimeProviders: DeferredProvidersType | undefined;
let ensureViewerRuntime: (() => Promise<void>) | undefined;
let useBim: (() => BimContext) | undefined;
let useOptionalBim: (() => BimContext | null) | undefined;
let useExtensionHost: (() => ExtensionHostService) | undefined;
let useOptionalExtensionHost: (() => ExtensionHostService | null) | undefined;
try {
  ({ DeferredRuntimeProviders } = await import('./DeferredRuntimeProviders.js') as { DeferredRuntimeProviders: DeferredProvidersType });
  ({ ensureViewerRuntime, useExtensionHost, useOptionalExtensionHost } = await import('./extension-host-context.js'));
  ({ useBim, useOptionalBim } = await import('./bim-context.js'));
} catch (error) {
  console.error('[DeferredRuntimeProviders.test] modules unavailable:', error instanceof Error ? error.message : error);
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function fakeHandles(): { bim: BimContext; extensions: ExtensionHostService; revision: number } {
  return { bim: {} as BimContext, extensions: {} as ExtensionHostService, revision: 1 };
}

function makeFakeBoot(handles = fakeHandles(), onHostBroadcast?: (data: unknown) => void) {
  return function FakeRuntimeBoot({ onUpdate, onBroadcastReady }: { onUpdate: (h: unknown) => void; onBroadcastReady?: (replay: BroadcastReplay) => void }): null {
    useLayoutEffect(() => { onUpdate(handles); }, [onUpdate]);
    useLayoutEffect(() => () => onUpdate(null), [onUpdate]);
    useEffect(() => {
      let cancelled = false;
      const ch = onHostBroadcast ? new BroadcastChannel('ifc-lite') : null;
      if (ch && onHostBroadcast) ch.onmessage = (event) => onHostBroadcast(event.data);
      if (onBroadcastReady) {
        queueMicrotask(() => {
          if (!cancelled) onBroadcastReady((payload) => onHostBroadcast?.(payload));
        });
      }
      return () => { cancelled = true; ch?.close(); };
    }, [onBroadcastReady]);
    return null;
  };
}

describe('DeferredRuntimeProviders', () => {
  it('waits until non-null handles commit before resolving ensureViewerRuntime()', async () => {
    assert.ok(DeferredRuntimeProviders && ensureViewerRuntime && useOptionalBim && useOptionalExtensionHost);
    const gate = deferred<LoaderMod>();
    let loads = 0;
    const handles = fakeHandles();
    let seenBim: BimContext | null = null;
    let seenExt: ExtensionHostService | null = null;
    function Probe() {
      seenBim = useOptionalBim!();
      seenExt = useOptionalExtensionHost!();
      return <span data-ready={seenBim && seenExt ? 'yes' : 'no'} />;
    }

    render(<DeferredRuntimeProviders loadRuntime={() => { loads += 1; return gate.promise; }}><Probe /></DeferredRuntimeProviders>);
    assert.equal(loads, 0, 'cold boot does not load the runtime module');
    let resolved = false;
    const waiting = ensureViewerRuntime().then(() => { resolved = true; });
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(loads, 1);
    assert.equal(resolved, false, 'waiter must not resolve before handles commit');

    gate.resolve({ ViewerRuntimeBoot: makeFakeBoot(handles) });
    await waiting;
    assert.equal(resolved, true);
    assert.equal(seenBim, handles.bim);
    assert.equal(seenExt, handles.extensions);
  });

  it('activates when a persisted lazy child calls ensureViewerRuntime() during initial StrictMode render', async () => {
    assert.ok(DeferredRuntimeProviders && ensureViewerRuntime && useBim && useExtensionHost);
    const gate = deferred<LoaderMod>();
    const handles = fakeHandles();
    const LazyChild = lazy(async () => {
      await ensureViewerRuntime!();
      return {
        default: function MountedChild() {
          const bim = useBim!();
          const ext = useExtensionHost!();
          return <span data-mounted={bim === handles.bim && ext === handles.extensions ? 'ok' : 'bad'} />;
        },
      };
    });

    const ui = render(
      <StrictMode>
        <DeferredRuntimeProviders loadRuntime={() => gate.promise}>
          <Suspense fallback={<span data-fallback="1" />}><LazyChild /></Suspense>
        </DeferredRuntimeProviders>
      </StrictMode>,
    );
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(ui.querySelector('[data-fallback="1"]'), 'lazy child stays suspended while runtime loads');
    gate.resolve({ ViewerRuntimeBoot: makeFakeBoot(handles) });
    await waitFor(() => ui.querySelector('[data-mounted="ok"]') !== null, 'lazy child mounts with populated contexts');
  });

  it('ignores non-request BroadcastChannel events and locally replays multiple SdkRequests under StrictMode', async () => {
    assert.ok(DeferredRuntimeProviders);
    const gate = deferred<LoaderMod>();
    let loads = 0;
    const received: unknown[] = [];
    render(
      <StrictMode>
        <DeferredRuntimeProviders loadRuntime={() => { loads += 1; return gate.promise; }}>
          <span />
        </DeferredRuntimeProviders>
      </StrictMode>,
    );

    const sender = new BroadcastChannel('ifc-lite');
    try {
      sender.postMessage({ type: 'selection:changed', data: [1] });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(loads, 0, 'SdkEvent notifications from other tabs must not wake the deferred runtime');

      const req1 = { id: 'r1', namespace: 'viewer', method: 'getSelection', args: [] };
      const req2 = { id: 'r2', namespace: 'viewer', method: 'getSelection', args: [] };
      sender.postMessage(req1);
      sender.postMessage(req2);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(loads, 1);
      assert.equal(received.length, 0, 'host not listening before chunk resolves');
      gate.resolve({ ViewerRuntimeBoot: makeFakeBoot(fakeHandles(), (msg) => received.push(msg)) });
      await waitFor(() => received.length === 2, 'both buffered SdkRequests replayed locally under StrictMode');
      assert.deepEqual(received, [req1, req2]);
    } finally {
      sender.close();
    }
  });

  it('rejects waiters when runtime chunk load fails and allows a subsequent retry to succeed', async () => {
    assert.ok(DeferredRuntimeProviders && ensureViewerRuntime);
    let attempt = 0;
    const loadRuntime = () => {
      attempt += 1;
      return attempt === 1
        ? Promise.reject(new Error('network failure'))
        : Promise.resolve({ ViewerRuntimeBoot: makeFakeBoot() });
    };
    render(<DeferredRuntimeProviders loadRuntime={loadRuntime}><span /></DeferredRuntimeProviders>);
    await assert.rejects(() => ensureViewerRuntime!(), /network failure/);
    await ensureViewerRuntime();
    assert.equal(attempt, 2);
  });

  it('resolves ensureViewerRuntime() promptly when no DeferredRuntimeProviders is mounted', async () => {
    assert.ok(ensureViewerRuntime);
    await ensureViewerRuntime();
  });

  it('boots runtime once when indexedDB exists without databases() and hints are unset', async () => {
    assert.ok(DeferredRuntimeProviders);
    const prev = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    let loads = 0;
    Object.defineProperty(globalThis, 'indexedDB', { value: {}, configurable: true, writable: true });
    try {
      render(<DeferredRuntimeProviders loadRuntime={() => { loads += 1; return Promise.resolve({ ViewerRuntimeBoot: makeFakeBoot() }); }}><span /></DeferredRuntimeProviders>);
      await waitFor(() => loads === 1, 'fallback boot triggers when indexedDB.databases() is absent');
    } finally {
      if (prev) Object.defineProperty(globalThis, 'indexedDB', prev);
      else delete (globalThis as { indexedDB?: unknown }).indexedDB;
    }
  });
});
