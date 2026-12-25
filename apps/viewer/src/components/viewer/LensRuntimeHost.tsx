/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The active lens's scene effect, mounted once for the viewer's lifetime (#5877).
 *
 * A lens stays active after its panel closes: its colours and hides are scene
 * state, not panel state. `useLens` (evaluation plus the sync of the lens's
 * hidden ids into the shared `hiddenEntities` channel) is therefore mounted
 * here, beside the layout, rather than in `LensPanel`. Cold boots with no
 * active lens defer loading `useLens` (and `@ifc-lite/lens` / `@ifc-lite/rules`
 * evaluation) until a lens is first activated, then stay latched for the rest
 * of the session so deactivation teardown always runs.
 */

import { Suspense } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useLatch } from '@/lib/use-latch';
import { useViewerStore } from '@/store';

const ActiveLensRuntime = lazyChunk(() =>
  import('./ActiveLensRuntime').then((m) => ({ default: m.ActiveLensRuntime })),
);

/** A component rather than a bare `useLens()` in `ViewerLayout`, so a lens
 *  recompute re-renders nothing but this null host. */
export function LensRuntimeHost() {
  const active = useLatch(useViewerStore((s) => s.activeLensId !== null));
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <ActiveLensRuntime />
    </Suspense>
  );
}
