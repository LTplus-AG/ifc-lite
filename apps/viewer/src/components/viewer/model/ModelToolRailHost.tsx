/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy host for the Model workspace tool rail (#6232). Stays off the cold boot
 * bundle while the user is in View mode and mounts once `workspaceMode === 'model'`.
 */

import { Suspense } from 'react';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';

const ModelToolRail = lazyChunk(() =>
  Promise.all([import('./ModelToolRail'), ensureMutationAuthoringRuntime()]).then(([m]) => ({ default: m.ModelToolRail })),
);

export function ModelToolRailHost() {
  const active = useViewerStore((s) => s.workspaceMode === 'model');
  if (!active) return null;
  return (
    <Suspense fallback={null}>
      <ModelToolRail />
    </Suspense>
  );
}
