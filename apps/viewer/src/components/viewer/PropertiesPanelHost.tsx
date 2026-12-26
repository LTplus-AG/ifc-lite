/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight cold-boot facade for `PropertiesPanel`. Renders the exact
 * empty-selection chrome synchronously with no model/selection present, and
 * loads the full 80+ module inspector lazily as soon as a model starts loading
 * or any entity/model is selected.
 */

import { Suspense } from 'react';
import { MousePointer2 } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { useTranslation } from '@/i18n';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useProductCopies } from '@/lib/product/recovery';
import { useLatch } from '@/lib/use-latch';
import { useViewerStore } from '@/store';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';

const PropertiesPanel = lazyChunk(() =>
  Promise.all([import('./PropertiesPanel'), ensureMutationAuthoringRuntime()]).then(([m]) => ({ default: m.PropertiesPanel })),
);

const useHasRecovery = import.meta.env.DEV ? () => useProductCopies(copies => copies.length > 0) : () => false;
const ProductEditor = import.meta.env.DEV ? lazyChunk(() =>
  import('./ProductEditor').then(m => ({ default: m.ProductEditor }))) : null;

/** Shown without a model, and as the stand-in while the full inspector loads. */
function PropertiesEmptyChrome({ multiModel, loading = false }: { multiModel: boolean; loading?: boolean }) {
  const { t } = useTranslation();
  return (
    <div data-panel-loading={loading ? '' : undefined} className="h-full flex flex-col border-l-2 border-border bg-background">
      <div className="p-3 border-b-2 border-border bg-card">
        <h2 className="font-bold uppercase tracking-wider text-xs text-foreground">{t('properties.panel.title')}</h2>
      </div>
      <EmptyState
        className="flex-1 bg-card"
        icon={<MousePointer2 className="size-8" />}
        title={t('properties.panel.emptyTitle')}
        description={multiModel ? t('properties.panel.emptyHintMultiModel') : t('properties.panel.emptyHintSingleModel')}
      />
    </div>
  );
}

export function PropertiesPanelHost() {
  const modelsSize = useViewerStore((s) => s.models.size);
  const hasLegacyDataStore = useViewerStore((s) => s.ifcDataStore !== null);
  const loading = useViewerStore((s) => s.loading);
  const hasSelection = useViewerStore(
    (s) =>
      s.selectedEntityId !== null ||
      s.selectedEntity !== null ||
      s.selectedModelId !== null ||
      s.selectedLandXmlSource !== null ||
      s.selectedEntities.length > 0 ||
      s.selectedEntitiesSet.size > 0,
  );
  const needsFullInspector = loading || modelsSize > 0 || hasLegacyDataStore || hasSelection;
  const hasRecovery = useHasRecovery();
  const activated = useLatch(needsFullInspector || hasRecovery);

  if (!activated) {
    return <PropertiesEmptyChrome multiModel={false} />;
  }

  return (
    <ChunkErrorBoundary label="Properties panel">
      <Suspense fallback={<PropertiesEmptyChrome multiModel={modelsSize > 1} loading />}>
        {ProductEditor ? <div className="flex h-full flex-col">
          <ProductEditor />
          <div className="min-h-0 flex-1"><PropertiesPanel /></div>
        </div> : <PropertiesPanel />}
      </Suspense>
    </ChunkErrorBoundary>
  );
}
