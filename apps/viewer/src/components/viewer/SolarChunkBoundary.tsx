/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Suspense, type ReactNode } from 'react';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';

export function SolarChunkBoundary({ toolbar = null, children }: { toolbar?: ReactNode; children: ReactNode }) {
  return (
    <ChunkErrorBoundary label="Solar analysis" renderFallback={fallback => (
      <>
        {toolbar}
        <div className="pointer-events-auto absolute inset-x-2 bottom-12 z-20 mx-auto max-w-sm rounded-md border bg-background shadow-lg">
          {fallback}
        </div>
      </>
    )}>
      <Suspense fallback={toolbar}>{children}</Suspense>
    </ChunkErrorBoundary>
  );
}
