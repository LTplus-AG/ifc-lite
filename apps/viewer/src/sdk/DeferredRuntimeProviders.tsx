/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light provider shell for `ViewerRoot`: keeps `@ifc-lite/sdk`,
 * `LocalBackendCore`, `@ifc-lite/bcf`, `jszip`, `@ifc-lite/extensions`, and
 * `acorn` completely off the initial boot bundle until:
 *   1. A feature that needs `useBim()` / `useExtensionHost()` activates
 *      (`ensureViewerRuntime()`), OR
 *   2. An external tool posts to `BroadcastChannel('ifc-lite')`, OR
 *   3. The browser has previously installed extensions or a custom flavor.
 *
 * The provider elements around `children` never change shape, so activating
 * the runtime never unmounts or remounts `ViewerLayout` or the WebGPU canvas.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { isChunkLoadError } from '@/lib/chunk-load-error';
import { recoverChunkLoad } from '@/lib/chunk-version-skew';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { ensureDefinitionLibraryRuntime } from '@/lib/validation/definition-library.entry';
import { BimReactContext } from './bim-context.js';
import {
  ExtensionHostContext,
  HAS_CUSTOM_FLAVOR_KEY,
  HAS_INSTALLED_EXTENSIONS_KEY,
  ViewerRuntimePresentContext,
  registerViewerRuntimeActivator,
} from './extension-host-context.js';
import type { BroadcastRequestReplay } from './useBimHost.js';
import type { ViewerRuntimeBootProps, ViewerRuntimeHandles } from './viewer-runtime-impl.js';

const BROADCAST_CHANNEL = 'ifc-lite';
const EXTENSION_IDB_NAMES = new Set(['ifc-lite-extensions', 'ifc-lite-flavors']);

function isSdkRequest(data: unknown): boolean {
  return Boolean(data && typeof data === 'object' && 'id' in data && 'namespace' in data && 'method' in data);
}

type ViewerRuntimeBootComponent = (props: ViewerRuntimeBootProps) => null;
export type ViewerRuntimeLoader = () => Promise<{ ViewerRuntimeBoot: ViewerRuntimeBootComponent }>;

const loadDefaultRuntime: ViewerRuntimeLoader = () =>
  Promise.all([import('./viewer-runtime-impl.js'), ensureMutationAuthoringRuntime(), ensureDefinitionLibraryRuntime()]).then(([m]) => m);

interface RuntimeWaiter {
  resolve: () => void;
  reject: (error: unknown) => void;
}

function readStorageHint(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch (error) {
    console.warn('[DeferredRuntimeProviders] Could not read runtime-boot hint:', error);
    return null;
  }
}

function writeStorageHint(key: string, value: '0' | '1'): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch (error) {
    console.warn('[DeferredRuntimeProviders] Could not persist runtime-boot hint:', error);
  }
}

function browserNeedsExtensionRuntime(): boolean {
  return readStorageHint(HAS_INSTALLED_EXTENSIONS_KEY) === '1'
    || readStorageHint(HAS_CUSTOM_FLAVOR_KEY) === '1';
}

function storageHintsUnset(): boolean {
  return readStorageHint(HAS_INSTALLED_EXTENSIONS_KEY) === null
    || readStorageHint(HAS_CUSTOM_FLAVOR_KEY) === null;
}

export function DeferredRuntimeProviders({
  children,
  loadRuntime = loadDefaultRuntime,
}: {
  children: ReactNode;
  loadRuntime?: ViewerRuntimeLoader;
}) {
  const [BootComponent, setBootComponent] = useState<ViewerRuntimeBootComponent | null>(null);
  const [handles, setHandles] = useState<ViewerRuntimeHandles | null>(null);
  const mountedRef = useRef(true);
  const readyRef = useRef(false);
  const broadcastReadyRef = useRef(false);
  const loadPromiseRef = useRef<Promise<void> | null>(null);
  const waitersRef = useRef<RuntimeWaiter[]>([]);
  const queuedMessagesRef = useRef<unknown[]>([]);
  const probeChannelRef = useRef<BroadcastChannel | null>(null);

  const handleUpdate = useCallback((next: ViewerRuntimeHandles | null) => {
    setHandles(next);
  }, []);

  const handleBroadcastReady = useCallback((replay: BroadcastRequestReplay) => {
    broadcastReadyRef.current = true;
    probeChannelRef.current?.close();
    probeChannelRef.current = null;
    const queued = queuedMessagesRef.current.splice(0);
    for (const payload of queued) replay(payload);
  }, []);

  const startLoad = useCallback(() => {
    if (loadPromiseRef.current || readyRef.current) return;
    loadPromiseRef.current = loadRuntime().then(
      (mod) => {
        if (!mountedRef.current) {
          loadPromiseRef.current = null;
          return;
        }
        setBootComponent(() => mod.ViewerRuntimeBoot);
      },
      (error: unknown) => {
        loadPromiseRef.current = null;
        queuedMessagesRef.current.length = 0;
        if (!mountedRef.current) return;
        const pending = waitersRef.current.splice(0);
        if (pending.length > 0) {
          for (const waiter of pending) waiter.reject(error);
        } else {
          console.warn('[DeferredRuntimeProviders] Failed to load deferred viewer runtime:', error);
          if (isChunkLoadError(error)) recoverChunkLoad();
        }
      },
    );
  }, [loadRuntime]);

  // Resolve waiters only AFTER React commits the non-null context values so
  // lazy consumers awaiting `ensureViewerRuntime()` always see `useBim()` and
  // `useExtensionHost()` populated on their very first render.
  useLayoutEffect(() => {
    readyRef.current = handles !== null;
    if (handles !== null && waitersRef.current.length > 0) {
      const pending = waitersRef.current.splice(0);
      for (const waiter of pending) waiter.resolve();
    }
  }, [handles]);

  // Register the imperative activator synchronously during commit so lazy
  // children that called `ensureViewerRuntime()` during initial render drain
  // immediately instead of no-oping. Defer unmount drain by one microtask so
  // React 19 StrictMode's synchronous unmount+remount never resolves waiters early.
  useLayoutEffect(() => {
    mountedRef.current = true;
    const waiters = waitersRef.current;
    const activate = () => {
      if (readyRef.current) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        waiters.push({ resolve, reject });
        startLoad();
      });
    };
    registerViewerRuntimeActivator(activate);
    return () => {
      mountedRef.current = false;
      registerViewerRuntimeActivator(null);
      queueMicrotask(() => {
        if (!mountedRef.current) {
          for (const waiter of waiters.splice(0)) waiter.resolve();
        }
      });
    };
  }, [startLoad]);

  // Keep a passive BroadcastChannel probe open until ViewerBimHost attaches
  // its own listener (`handleBroadcastReady`), buffering every message that
  // arrives while the runtime chunk loads. Also honor persisted extension/flavor
  // hints and run a one-time IndexedDB existence check for pre-hint upgrades.
  useEffect(() => {
    let cancelled = false;
    if (browserNeedsExtensionRuntime()) {
      startLoad();
    } else if (storageHintsUnset() && typeof indexedDB !== 'undefined') {
      if (typeof indexedDB.databases === 'function') {
        void indexedDB.databases().then((dbs) => {
          if (cancelled) return;
          if (dbs.some((db) => db.name && EXTENSION_IDB_NAMES.has(db.name))) {
            startLoad();
          } else {
            if (readStorageHint(HAS_INSTALLED_EXTENSIONS_KEY) === null) {
              writeStorageHint(HAS_INSTALLED_EXTENSIONS_KEY, '0');
            }
            if (readStorageHint(HAS_CUSTOM_FLAVOR_KEY) === null) {
              writeStorageHint(HAS_CUSTOM_FLAVOR_KEY, '0');
            }
          }
        }).catch((error: unknown) => {
          console.warn('[DeferredRuntimeProviders] Could not inspect IndexedDB extension stores:', error);
        });
      } else {
        // Older browsers lacking `indexedDB.databases()` run one boot check so
        // pre-hint upgrades keep their extensions/flavor and stamp `'0'`/`'1'`.
        startLoad();
      }
    }

    if (!broadcastReadyRef.current && typeof BroadcastChannel !== 'undefined') {
      try {
        const channel = new BroadcastChannel(BROADCAST_CHANNEL);
        channel.onmessage = (event) => {
          if (!isSdkRequest(event.data)) return;
          queuedMessagesRef.current.push(event.data);
          startLoad();
        };
        probeChannelRef.current = channel;
      } catch (error) {
        console.warn('[DeferredRuntimeProviders] BroadcastChannel unavailable:', error);
      }
    }
    return () => {
      cancelled = true;
      probeChannelRef.current?.close();
      probeChannelRef.current = null;
    };
  }, [startLoad]);

  return (
    <ViewerRuntimePresentContext.Provider value={true}>
      <BimReactContext.Provider value={handles?.bim ?? null}>
        <ExtensionHostContext.Provider value={handles?.extensions ?? null}>
          {BootComponent && (
            <BootComponent onUpdate={handleUpdate} onBroadcastReady={handleBroadcastReady} />
          )}
          {children}
        </ExtensionHostContext.Provider>
      </BimReactContext.Provider>
    </ViewerRuntimePresentContext.Provider>
  );
}
