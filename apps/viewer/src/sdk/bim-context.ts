/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight React context for `@ifc-lite/sdk`'s `BimContext`, kept separate
 * from `BimProvider.tsx` / `useBimHost.ts` so consumers and boot hosts do not
 * statically pull the SDK, local backend adapters, BCF or export code into the
 * initial bundle.
 */

import { createContext, useContext } from 'react';
import type { BimContext } from '@ifc-lite/sdk';

/**
 * Exported as a rendering-test seam, same rationale as `ExtensionHostContext`:
 * tests supply a stub `BimContext` through this context instead of `mock.module`.
 */
export const BimReactContext = createContext<BimContext | null>(null);

/** Access the BimContext from any component inside a `<BimProvider>`. */
export function useBim(): BimContext {
  const ctx = useContext(BimReactContext);
  if (!ctx) {
    throw new Error('useBim() must be used within a <BimProvider>');
  }
  return ctx;
}

/** Same as `useBim`, returning `null` while the deferred runtime has not yet activated. */
export function useOptionalBim(): BimContext | null {
  return useContext(BimReactContext);
}
