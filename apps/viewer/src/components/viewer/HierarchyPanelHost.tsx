/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-boot facade for `HierarchyPanel`. Renders the exact empty-workspace
 * chrome (including `TOUR_ANCHORS.hierarchyPanel`) synchronously until a model
 * starts loading, exists in the store, or the user unfolds the left panel.
 */

import { Suspense } from 'react';
import { LayoutTemplate } from 'lucide-react';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { EmptyState } from '@/components/ui/empty-state';
import { useTranslation } from '@/i18n';
import { lazyChunk } from '@/lib/lazy-chunk';
import { TOUR_ANCHORS, tourAnchor } from '@/lib/tours/anchors';
import { useLatch } from '@/lib/use-latch';
import { useViewerStore } from '@/store';

const HierarchyPanel = lazyChunk(() =>
  import('./HierarchyPanel').then((m) => ({ default: m.HierarchyPanel })),
);

function HierarchyEmptyChrome() {
  const { t } = useTranslation();
  return (
    <div {...tourAnchor(TOUR_ANCHORS.hierarchyPanel)} className="h-full flex flex-col bg-background">
      <div className="flex h-8 items-center px-3 border-b border-border">
        <h2 className="text-xs font-semibold text-foreground">{t('hierarchy.panel.title')}</h2>
      </div>
      <EmptyState
        className="flex-1 bg-background"
        icon={<LayoutTemplate className="size-8" />}
        title={t('hierarchy.panel.noModelTitle')}
        description={t('hierarchy.panel.noModelHint')}
      />
    </div>
  );
}

export function HierarchyPanelHost() {
  const loading = useViewerStore((s) => s.loading);
  const modelsSize = useViewerStore((s) => s.models.size);
  const hasLegacyDataStore = useViewerStore((s) => s.ifcDataStore !== null);
  const leftFoldLifted = useViewerStore((s) => s.startFoldLifted.left);
  const activated = useLatch(loading || modelsSize > 0 || hasLegacyDataStore || leftFoldLifted);

  if (!activated) {
    return <HierarchyEmptyChrome />;
  }

  return (
    <ChunkErrorBoundary label="Hierarchy panel">
      <Suspense fallback={<HierarchyEmptyChrome />}>
        <HierarchyPanel />
      </Suspense>
    </ChunkErrorBoundary>
  );
}
