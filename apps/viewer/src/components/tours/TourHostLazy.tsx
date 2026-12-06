/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy host for `TourHost`: keeps the tour registry, tour definitions, and
 * spotlight/card UI off boot until a tour is actually started.
 */

import { Suspense } from 'react';
import { useTourStore } from '@/lib/tours/tour-store';
import { lazyChunk } from '@/lib/lazy-chunk';

const TourHost = lazyChunk(() => import('./TourHost').then((m) => ({ default: m.TourHost })));

export function TourHostLazy() {
  const active = useTourStore((s) => s.status !== 'idle' && s.tourId !== null);
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <TourHost />
    </Suspense>
  );
}
