/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light `SourceHostProvider` used by `ViewerRoot`: constructs an empty
 * `SourceHost` synchronously, registers any host-supplied `additionalProviders`,
 * and loads the built-in cloud providers (`registered-providers.ts`) lazily
 * when the Sources panel, write-back dialog, registry handoff, or an OAuth
 * callback actually needs them.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { SourceHost, type FileSourceProviderFactory } from './source-host';
import { attachCoordinationSources } from '../coordination-hosts';
import {
  SourceHostContext,
  registerBuiltInSourceProvidersLoader,
} from './source-host-context';

function hasOAuthCallbackParams(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.has('code') && params.has('state');
}

export function useAttachSourceHost(host: SourceHost, deferBuiltIns: boolean): void {
  useEffect(() => {
    if (deferBuiltIns) {
      let loaded = false;
      let pending: Promise<void> | null = null;
      const ensure = () => {
        if (loaded) return Promise.resolve();
        pending ??= import('./registered-providers').then(
          ({ BUILT_IN_PROVIDER_FACTORIES }) => {
            loaded = true;
            BUILT_IN_PROVIDER_FACTORIES.forEach((factory, index) => {
              host.registerFactory(factory, `built-in provider #${index + 1}`);
            });
          },
          (error: unknown) => {
            pending = null;
            throw error;
          },
        );
        return pending;
      };
      registerBuiltInSourceProvidersLoader(ensure);
      if (hasOAuthCallbackParams()) {
        void ensure().catch((error: unknown) => console.warn('[sources] Failed to load cloud providers for OAuth callback:', error));
      }
      const detach = attachCoordinationSources(host);
      return () => {
        detach();
        registerBuiltInSourceProvidersLoader(null);
      };
    }
    return attachCoordinationSources(host);
  }, [host, deferBuiltIns]);
}

export function DeferredSourceHostProvider({
  children,
  additionalProviders,
}: {
  children: ReactNode;
  additionalProviders?: readonly FileSourceProviderFactory[];
}) {
  const [host] = useState(() => {
    const instance = new SourceHost();
    additionalProviders?.forEach((factory, index) => {
      instance.registerFactory(factory, `host-supplied provider #${index + 1}`);
    });
    return instance;
  });

  useAttachSourceHost(host, true);

  return (
    <SourceHostContext value={host}>
      {children}
    </SourceHostContext>
  );
}
