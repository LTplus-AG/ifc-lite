/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight React contexts for the extension host and deferred runtime
 * activation, kept free of `@ifc-lite/extensions` and `ExtensionHostService`
 * runtime imports so boot hooks stay off the extension/acorn graph.
 */

import { createContext, useContext } from 'react';
import type { BimContext } from '@ifc-lite/sdk';
import type { ExtensionHostService } from '@/services/extensions/host.js';

export const ExtensionHostContext = createContext<ExtensionHostService | null>(null);

/** Activation is scoped to the provider serving the current component. */
type RuntimeActivator = () => Promise<BimContext | null>;
export const ViewerRuntimeActivationContext = createContext<RuntimeActivator | null>(null);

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
  return useContext(ViewerRuntimeActivationContext) !== null;
}

export const HAS_INSTALLED_EXTENSIONS_KEY = 'ifc-lite:has-installed-extensions';
export const HAS_CUSTOM_FLAVOR_KEY = 'ifc-lite:has-custom-flavor';

interface PendingActivation {
  resolve: () => void;
  reject: (error: unknown) => void;
}

let activeActivator: RuntimeActivator | null = null;
const pendingBeforeMount: PendingActivation[] = [];
let microtaskScheduled = false;

function drainPendingTo(activator: RuntimeActivator): void {
  const pending = pendingBeforeMount.splice(0);
  if (pending.length === 0) return;
  activator().then(
    () => { for (const waiter of pending) waiter.resolve(); },
    (error: unknown) => { for (const waiter of pending) waiter.reject(error); },
  );
}

/** Installed by `DeferredRuntimeProviders` while mounted in the viewer root. */
export function registerViewerRuntimeActivator(activator: RuntimeActivator | null): void {
  activeActivator = activator;
  if (activator) drainPendingTo(activator);
}

/**
 * Ensure the deferred SDK (`BimContext`) and extension host runtime have
 * loaded and committed into context before mounting a feature that calls
 * `useBim()` or `useExtensionHost()`.
 *
 * When invoked during initial render before `DeferredRuntimeProviders`'s
 * `useLayoutEffect` registers its activator (e.g., a persisted panel open on
 * cold boot), defers resolution by one microtask so the synchronous commit can
 * register first. In unit tests that mount `BimProvider` /
 * `ExtensionHostProvider` directly, resolves on that microtask.
 */
export function ensureViewerRuntime(): Promise<void> {
  if (activeActivator) return activeActivator().then(() => undefined);
  return new Promise<void>((resolve, reject) => {
    pendingBeforeMount.push({ resolve, reject });
    if (!microtaskScheduled) {
      microtaskScheduled = true;
      queueMicrotask(() => {
        microtaskScheduled = false;
        if (activeActivator) {
          drainPendingTo(activeActivator);
        } else {
          for (const waiter of pendingBeforeMount.splice(0)) waiter.resolve();
        }
      });
    }
  });
}
