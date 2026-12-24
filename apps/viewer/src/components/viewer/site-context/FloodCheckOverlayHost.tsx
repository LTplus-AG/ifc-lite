/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Suspense } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useLatch } from '@/lib/use-latch';
import { useViewerStore } from '@/store';

const FloodCheckOverlay = lazyChunk(() =>
  import('./FloodCheckOverlay').then((m) => ({ default: m.FloodCheckOverlay })),
);

/**
 * Cold-boot gate for `FloodCheckOverlay` so `@ifc-lite/flood-check` stays off
 * the startup bundle until a flood check runs or a site-context layer loads.
 * Latched once active so overlay teardown still runs when results clear.
 */
export function FloodCheckOverlayHost() {
  const active = useLatch(useViewerStore((s) => s.floodCheck !== null || s.siteContextModels.size > 0));
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <FloodCheckOverlay />
    </Suspense>
  );
}
