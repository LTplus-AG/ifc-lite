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
 *   3. The browser has previously installed extensions (`ifc-lite:has-installed-extensions`).
 *
 * The provider elements around `children` never change shape, so activating
 * the runtime never unmounts or remounts `ViewerLayout` or the WebGPU canvas.
 */

import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { BimReactContext } from './bim-context.js';
import {
  ExtensionHostContext,
  ViewerRuntimePresentContext,
  registerViewerRuntimeActivator,
} from './extension-host-context.js';
import type { ViewerRuntimeHandles } from './viewer-runtime-impl.js';

const BROADCAST_CHANNEL = 'ifc-lite';
const HAS_INSTALLED_EXTENSIONS_KEY = 'ifc-lite:has-installed-extensions';
const HAS_CUSTOM_FLAVOR_KEY = 'ifc-lite:has-custom-flavor';

const ViewerRuntimeBoot = lazyChunk(() =>
  Promise.all([import('./viewer-runtime-impl.js'), ensureMutationAuthoringRuntime()]).then(([m]) => ({
    default: m.ViewerRuntimeBoot,
  })),
);

function browserNeedsExtensionRuntime(): boolean {
  try {
    return typeof localStorage !== 'undefined' && (
      localStorage.getItem(HAS_INSTALLED_EXTENSIONS_KEY) === '1' ||
      localStorage.getItem(HAS_CUSTOM_FLAVOR_KEY) === '1'
    );
  } catch (error) {
    console.warn('[DeferredRuntimeProviders] Could not read runtime-boot hint:', error);
    return false;
  }
}

export function DeferredRuntimeProviders({ children }: { children: ReactNode }) {
  const [activated, setActivated] = useState(browserNeedsExtensionRuntime);
  const [handles, setHandles] = useState<ViewerRuntimeHandles | null>(null);
  const waitersRef = useRef<Array<() => void>>([]);
  const readyRef = useRef(false);

  const handleUpdate = useCallback((next: ViewerRuntimeHandles | null) => {
    setHandles(next);
  }, []);

  // Resolve waiters only AFTER React commits the non-null context values so
  // lazy consumers awaiting `ensureViewerRuntime()` always see `useBim()` and
  // `useExtensionHost()` populated on their very first render.
  useLayoutEffect(() => {
    readyRef.current = handles !== null;
    if (handles !== null && waitersRef.current.length > 0) {
      const pending = waitersRef.current.splice(0);
      for (const resolve of pending) resolve();
    }
  }, [handles]);

  useEffect(() => {
    const waiters = waitersRef.current;
    const activate = () => {
      if (readyRef.current) return Promise.resolve();
      return new Promise<void>((resolve) => {
        waiters.push(resolve);
        setActivated(true);
      });
    };
    registerViewerRuntimeActivator(activate);

    let channel: BroadcastChannel | null = null;
    if (!activated && typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(BROADCAST_CHANNEL);
        channel.onmessage = (event) => {
          const payload = event.data;
          channel?.close();
          channel = null;
          void activate().then(() => {
            try {
              const relay = new BroadcastChannel(BROADCAST_CHANNEL);
              relay.postMessage(payload);
              relay.close();
            } catch (error) {
              console.warn('[DeferredRuntimeProviders] Failed to forward initial BroadcastChannel message:', error);
            }
          });
        };
      } catch (error) {
        console.warn('[DeferredRuntimeProviders] BroadcastChannel unavailable:', error);
      }
    }
    return () => {
      channel?.close();
      registerViewerRuntimeActivator(null);
      const pending = waiters.splice(0);
      for (const resolve of pending) resolve();
    };
  }, [activated]);

  return (
    <ViewerRuntimePresentContext.Provider value={true}>
      <BimReactContext.Provider value={handles?.bim ?? null}>
        <ExtensionHostContext.Provider value={handles?.extensions ?? null}>
          {activated && (
            <Suspense fallback={null}>
              <ViewerRuntimeBoot onUpdate={handleUpdate} />
            </Suspense>
          )}
          {children}
        </ExtensionHostContext.Provider>
      </BimReactContext.Provider>
    </ViewerRuntimePresentContext.Provider>
  );
}
