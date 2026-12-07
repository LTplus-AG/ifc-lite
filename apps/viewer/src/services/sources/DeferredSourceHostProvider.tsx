/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light `SourceHostProvider` used by `ViewerRoot`: constructs an empty
 * `SourceHost` synchronously (pure state init, StrictMode-safe) and loads the
 * built-in cloud providers (`registered-providers.ts`) lazily when the Sources
 * panel, write-back dialog/action, registry handoff, agent coordination tools,
 * loaded `sourceTags`, host-supplied `additionalProviders`, or an OAuth
 * callback actually need them.
 */

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { isChunkLoadError } from '@/lib/chunk-load-error';
import { recoverChunkLoad } from '@/lib/chunk-version-skew';
import { useViewerStore } from '@/store';
import { SourceHost, type FileSourceProviderFactory } from './source-host';
import { attachCoordinationSources } from '../coordination-hosts';
import {
  SourceHostContext,
  SourceHostVersionContext,
  registerBuiltInSourceProvidersLoader,
} from './source-host-context';

export type BuiltInProvidersModuleLoader = () => Promise<{
  BUILT_IN_PROVIDER_FACTORIES: readonly FileSourceProviderFactory[];
}>;

const defaultProvidersLoader: BuiltInProvidersModuleLoader = () => import('./registered-providers');

function hasOAuthCallbackParams(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.has('code') && params.has('state');
}

function storeNeedsBuiltInProviders(): boolean {
  const s = useViewerStore.getState();
  return s.sourcesPanelVisible || s.sourceTags.size > 0;
}

export interface AttachSourceHostOptions {
  deferBuiltIns?: boolean;
  additionalProviders?: readonly FileSourceProviderFactory[];
  loadProviders?: BuiltInProvidersModuleLoader;
  onHydrated?: () => void;
}

/** Shared commit-time lifecycle for both eager (`SourceHostProvider`) and deferred hosts. */
export function useAttachSourceHost(
  host: SourceHost,
  options: AttachSourceHostOptions = {},
): void {
  const {
    deferBuiltIns = false,
    additionalProviders,
    loadProviders = defaultProvidersLoader,
    onHydrated,
  } = options;
  const extraRef = useRef<readonly FileSourceProviderFactory[]>(additionalProviders ? [...additionalProviders] : []);
  const loadedRef = useRef(false);
  const pendingRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(false);
  const onHydratedRef = useRef(onHydrated);
  onHydratedRef.current = onHydrated;
  const loadProvidersRef = useRef(loadProviders);
  loadProvidersRef.current = loadProviders;

  useLayoutEffect(() => {
    mountedRef.current = true;
    const detach = attachCoordinationSources(host);
    if (!deferBuiltIns) {
      return () => {
        mountedRef.current = false;
        detach();
      };
    }

    const ensure = (): Promise<void> => {
      if (loadedRef.current) return Promise.resolve();
      pendingRef.current ??= loadProvidersRef.current().then(
        ({ BUILT_IN_PROVIDER_FACTORIES }) => {
          if (loadedRef.current) return;
          // Built-ins go first, preserving `SourceHostProvider`'s duplicate-name precedence.
          BUILT_IN_PROVIDER_FACTORIES.forEach((factory, index) => {
            host.registerFactory(factory, `built-in provider #${index + 1}`);
          });
          extraRef.current.forEach((factory, index) => {
            host.registerFactory(factory, `host-supplied provider #${index + 1}`);
          });
          loadedRef.current = true;
          if (mountedRef.current) onHydratedRef.current?.();
        },
        (error: unknown) => {
          pendingRef.current = null;
          throw error;
        },
      );
      return pendingRef.current;
    };

    const hydrateInBackground = () => {
      void ensure().catch((error: unknown) => {
        console.warn('[sources] Failed to load built-in cloud providers:', error);
        if (isChunkLoadError(error)) recoverChunkLoad();
      });
    };

    registerBuiltInSourceProvidersLoader(host, ensure);
    if (hasOAuthCallbackParams() || extraRef.current.length > 0 || storeNeedsBuiltInProviders()) {
      hydrateInBackground();
    }
    const unsubscribe = useViewerStore.subscribe((next, prev) => {
      if (
        !loadedRef.current
        && ((next.sourcesPanelVisible && !prev.sourcesPanelVisible)
          || (next.sourceTags.size > 0 && prev.sourceTags.size === 0))
      ) {
        hydrateInBackground();
      }
    });

    return () => {
      mountedRef.current = false;
      unsubscribe();
      detach();
      registerBuiltInSourceProvidersLoader(host, null);
    };
  }, [host, deferBuiltIns]);
}

export function DeferredSourceHostProvider({
  children,
  additionalProviders,
  loadProviders,
}: {
  children: ReactNode;
  additionalProviders?: readonly FileSourceProviderFactory[];
  loadProviders?: BuiltInProvidersModuleLoader;
}) {
  // Pure state init: zero side effects under React 19 `<StrictMode>` double invocation.
  const [host] = useState(() => new SourceHost());
  const [version, setVersion] = useState(0);

  useAttachSourceHost(host, {
    deferBuiltIns: true,
    additionalProviders,
    loadProviders,
    onHydrated: () => setVersion((v) => v + 1),
  });

  return (
    <SourceHostVersionContext value={version}>
      <SourceHostContext value={host}>
        {children}
      </SourceHostContext>
    </SourceHostVersionContext>
  );
}
