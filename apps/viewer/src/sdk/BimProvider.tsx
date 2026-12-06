/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BimProvider — React context for the SDK's BimContext.
 *
 * Wraps useBimHost() and makes the `bim` object available to all children
 * via useBim(). This enables gradual migration: components can progressively
 * switch from direct Zustand store calls to SDK calls.
 *
 * Usage:
 *   <BimProvider>
 *     <App />
 *   </BimProvider>
 *
 *   // In any component:
 *   const bim = useBim();
 *   const walls = bim.query().byType('IfcWall').toArray();
 */

import { type ReactNode } from 'react';
import type { SdkStepWriter } from './sdk-step-writer.js';
import { useBimHost } from './useBimHost.js';
import { BimReactContext } from './bim-context.js';

export { BimReactContext, useBim, useOptionalBim } from './bim-context.js';

/** Provider that initializes the SDK and makes it available via useBim() */
export function BimProvider({ children, stepWriter }: { children: ReactNode; stepWriter?: SdkStepWriter }) {
  const bim = useBimHost(stepWriter);
  return (
    <BimReactContext.Provider value={bim}>
      {children}
    </BimReactContext.Provider>
  );
}
