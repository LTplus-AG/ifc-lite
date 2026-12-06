/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight React contexts for the extension host and deferred runtime
 * activation, kept free of `@ifc-lite/extensions` and `ExtensionHostService`
 * runtime imports so boot hooks stay off the extension/acorn graph.
 */

import { createContext, useContext } from 'react';
import type { ExtensionHostService } from '@/services/extensions/host.js';

export const ExtensionHostContext = createContext<ExtensionHostService | null>(null);

/** True inside the live viewer root even while the extension/SDK runtime is still deferred. */
export const ViewerRuntimePresentContext = createContext(false);

export function useExtensionHost(): ExtensionHostService {
  const ctx = useContext(ExtensionHostContext);
  if (!ctx) {
    throw new Error('useExtensionHost() must be used within an <ExtensionHostProvider>');
  }
  return ctx;
}

export function useOptionalExtensionHost(): ExtensionHostService | null {
  return useContext(ExtensionHostContext);
}

export function useViewerRuntimePresent(): boolean {
  return useContext(ViewerRuntimePresentContext);
}

type RuntimeActivator = () => Promise<void>;
let activeActivator: RuntimeActivator | null = null;

/** Installed by `DeferredRuntimeProviders` while mounted in the viewer root. */
export function registerViewerRuntimeActivator(activator: RuntimeActivator | null): void {
  activeActivator = activator;
}

/**
 * Ensure the deferred SDK (`BimContext`) and extension host runtime have
 * loaded and committed into context before mounting a feature that calls
 * `useBim()` or `useExtensionHost()`. Resolves immediately in unit tests
 * that mount `BimProvider` / `ExtensionHostProvider` directly.
 */
export function ensureViewerRuntime(): Promise<void> {
  return activeActivator ? activeActivator() : Promise.resolve();
}
