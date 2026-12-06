/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy host for `BasepointOverlay`: keeps `ifc-origin` / `proj4` off boot
 * until the user enables model basepoints.
 */

import { Suspense } from 'react';
import { useViewerStore } from '@/store';
import { lazyChunk } from '@/lib/lazy-chunk';

const BasepointOverlay = lazyChunk(() =>
  import('./BasepointOverlay').then((m) => ({ default: m.BasepointOverlay })),
);

export function BasepointOverlayHost() {
  const showModelBasepoints = useViewerStore((s) => s.showModelBasepoints);
  if (!showModelBasepoints) return null;
  return (
    <Suspense fallback={null}>
      <BasepointOverlay />
    </Suspense>
  );
}
