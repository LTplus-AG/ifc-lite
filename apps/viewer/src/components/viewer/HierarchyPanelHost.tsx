/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot facade for `HierarchyPanel`. On an empty workspace the left panel
 * starts collapsed; as soon as a model starts loading, exists in the store, or
 * the user opens the left panel, the full hierarchy tree chunk loads lazily
 * (in parallel with WASM parsing on `?model=` deep links).
 */

import { Suspense, useEffect, useState } from 'react';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';

const HierarchyPanel = lazyChunk(() =>
  import('./HierarchyPanel').then((m) => ({ default: m.HierarchyPanel })),
);

export function HierarchyPanelHost() {
  const loading = useViewerStore((s) => s.loading);
  const modelsSize = useViewerStore((s) => s.models.size);
  const hasLegacyDataStore = useViewerStore((s) => s.ifcDataStore !== null);
  const needsTree = loading || modelsSize > 0 || hasLegacyDataStore;
  const [activated, setActivated] = useState(needsTree);

  useEffect(() => {
    if (needsTree) setActivated(true);
  }, [needsTree]);

  if (!activated && !needsTree) {
    return <div className="h-full w-full bg-panel" />;
  }

  return (
    <ChunkErrorBoundary label="Hierarchy panel">
      <Suspense fallback={<div className="h-full w-full bg-panel" />}>
        <HierarchyPanel />
      </Suspense>
    </ChunkErrorBoundary>
  );
}
