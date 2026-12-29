/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createContext, useContext } from 'react';
import { isChunkLoadError } from '@/lib/chunk-load-error';
import { recoverChunkLoad } from '@/lib/chunk-version-skew';
import type { SourceHost } from './source-host';

export const SourceHostContext = createContext<SourceHost | null>(null);
/** Monotonic counter bumped whenever a deferred `SourceHost` finishes registering built-in providers. */
export const SourceHostVersionContext = createContext(0);

export function useSourceHost(): SourceHost {
  const host = useContext(SourceHostContext);
  useContext(SourceHostVersionContext);
  if (!host) throw new Error('useSourceHost must be used within <SourceHostProvider>');
  return host;
}

export function useOptionalSourceHost(): SourceHost | null {
  const host = useContext(SourceHostContext);
  useContext(SourceHostVersionContext);
  return host;
}

export function useSourceHostVersion(): number {
  return useContext(SourceHostVersionContext);
}

type BuiltInLoader = () => Promise<void>;
interface PendingHydration {
  host?: SourceHost | null;
  resolve: () => void;
  reject: (error: unknown) => void;
}

const hostLoaders = new WeakMap<SourceHost, BuiltInLoader>();
let activeBuiltInLoader: BuiltInLoader | null = null;
const pendingBeforeMount: PendingHydration[] = [];
let microtaskScheduled = false;

function drainMatchingWaiters(targetHost: SourceHost, loader: BuiltInLoader): void {
  const matched: PendingHydration[] = [];
  for (let i = pendingBeforeMount.length - 1; i >= 0; i--) {
    const waiter = pendingBeforeMount[i];
    if (!waiter.host || waiter.host === targetHost) {
      matched.push(waiter);
      pendingBeforeMount.splice(i, 1);
    }
  }
  if (matched.length === 0) return;
  loader().then(
    () => { for (const waiter of matched) waiter.resolve(); },
    (error: unknown) => { for (const waiter of matched) waiter.reject(error); },
  );
}

/**
 * Bind or clear the deferred built-in provider loader for `host`.
 * Installed synchronously during `useLayoutEffect` commit so render-time or
 * child-effect `ensureBuiltInSourceProviders()` calls drain onto the live host
 * even under React 19 `<StrictMode>`.
 */
export function registerBuiltInSourceProvidersLoader(
  host: SourceHost,
  loader: BuiltInLoader | null,
): void {
  if (loader) {
    hostLoaders.set(host, loader);
    activeBuiltInLoader = loader;
    drainMatchingWaiters(host, loader);
    return;
  }
  const previous = hostLoaders.get(host);
  hostLoaders.delete(host);
  if (previous && activeBuiltInLoader === previous) {
    activeBuiltInLoader = null;
  }
}

function isPrepopulatedHost(host?: SourceHost | null): boolean {
  return Boolean(host && (host.list().length > 0 || host.getRegistrationFailures().length > 0));
}

/**
 * Ensure built-in cloud source providers have been loaded and registered.
 * When invoked during initial render or StrictMode remount before the provider's
 * `useLayoutEffect` commits, queues for one microtask so the live host binds first.
 * Rejects if no provider host commits (or after unmount) so callers never mistake
 * an unmounted host for an empty provider list.
 */
export function ensureBuiltInSourceProviders(host?: SourceHost | null): Promise<void> {
  const direct = host ? hostLoaders.get(host) : activeBuiltInLoader;
  if (direct) return direct();
  if (isPrepopulatedHost(host)) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    pendingBeforeMount.push({ host, resolve, reject });
    if (!microtaskScheduled) {
      microtaskScheduled = true;
      queueMicrotask(() => {
        microtaskScheduled = false;
        for (const waiter of pendingBeforeMount.splice(0)) {
          const loader = waiter.host ? hostLoaders.get(waiter.host) : activeBuiltInLoader;
          if (loader) {
            loader().then(waiter.resolve, waiter.reject);
          } else if (isPrepopulatedHost(waiter.host)) {
            waiter.resolve();
          } else {
            waiter.reject(new Error('Built-in source provider host is not mounted.'));
          }
        }
      });
    }
  });
}

/**
 * Trigger deferred built-in cloud source provider hydration in the background,
 * logging failures and triggering chunk-skew recovery if a deploy rotated assets.
 */
export function ensureBuiltInSourceProvidersInBackground(
  host?: SourceHost | null,
  context = 'Failed to load built-in cloud providers:',
): void {
  void ensureBuiltInSourceProviders(host).catch((error: unknown) => {
    console.warn(`[sources] ${context}`, error);
    if (isChunkLoadError(error)) recoverChunkLoad(error);
  });
}
