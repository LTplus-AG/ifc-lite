/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ExtensionHostProvider` — React context for the viewer's extension
 * host service.
 *
 * Sits inside `<BimProvider>` so it can pull the live `BimContext`
 * out of the existing SDK plumbing. The service is constructed once
 * on mount, initialised lazily (we kick `init()` on the first commit
 * and surface the loaded statuses to listeners), and disposed on
 * unmount — though in practice the viewer lives for the whole tab
 * session so unmount is rare.
 *
 * Components consume the service via `useExtensionHost()` (everything
 * the user can do) or the specialised hooks
 * `useSlotContributions(slot)` and `useInstalledExtensions()`.
 */

import { type ReactNode } from 'react';
import { useBim } from './bim-context.js';
import { ExtensionHostContext } from './extension-host-context.js';
import { useExtensionHostLifecycle } from './viewer-runtime-impl.js';

export { ExtensionHostContext, useExtensionHost, useOptionalExtensionHost } from './extension-host-context.js';

interface ExtensionHostProviderProps {
  children: ReactNode;
}

export function ExtensionHostProvider({ children }: ExtensionHostProviderProps) {
  const bim = useBim();
  const { service } = useExtensionHostLifecycle(bim, false);

  return (
    <ExtensionHostContext.Provider value={service}>
      {children}
    </ExtensionHostContext.Provider>
  );
}
