/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createContext, useContext } from 'react';
import type { SourceHost } from './source-host';

export const SourceHostContext = createContext<SourceHost | null>(null);

export function useSourceHost(): SourceHost {
  const host = useContext(SourceHostContext);
  if (!host) throw new Error('useSourceHost must be used within <SourceHostProvider>');
  return host;
}

export function useOptionalSourceHost(): SourceHost | null {
  return useContext(SourceHostContext);
}

type BuiltInLoader = () => Promise<void>;
let activeBuiltInLoader: BuiltInLoader | null = null;

/** Installed by `DeferredSourceHostProvider` while the viewer is mounted. */
export function registerBuiltInSourceProvidersLoader(loader: BuiltInLoader | null): void {
  activeBuiltInLoader = loader;
}

/** Ensure built-in cloud source providers have been loaded and registered. */
export function ensureBuiltInSourceProviders(): Promise<void> {
  return activeBuiltInLoader ? activeBuiltInLoader() : Promise.resolve();
}
