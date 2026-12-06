/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounts the flood check viewport overlay only while it has something to own:
 * a flood check run (pending, done or failed) or a draped hazard map. Without
 * either it renders nothing, so the flood-check package stays out of startup.
 */

import { Suspense } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';
import { visibleSiteContextModels } from '@/store/slices/siteContextSlice';

const FloodCheckOverlay = lazyChunk(() => import('./FloodCheckOverlay').then((m) => ({ default: m.FloodCheckOverlay })));

export function FloodCheckOverlayHost() {
  const active = useViewerStore((s) => s.floodCheck !== null
    || visibleSiteContextModels(s.siteContextModels, s.models).some(([, info]) => info.hazard !== undefined));
  if (!active) return null;
  return <Suspense fallback={null}><FloodCheckOverlay /></Suspense>;
}
