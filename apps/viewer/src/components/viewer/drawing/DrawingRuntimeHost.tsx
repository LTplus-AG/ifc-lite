/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The 2D drawing runtime, with no view of its own (#5492): markup and sheet
 * persistence stay mounted unconditionally so model loads restore saved
 * annotations; drawing generation and extra section caps mount lazily via
 * `DrawingGenerationActive` once the Drawing panel opens, the Section tool
 * activates, or a drawing is present.
 */

import { Suspense, useEffect, useState } from 'react';
import type { GeometryResult } from '@ifc-lite/geometry';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';
import { isDrawingPanelShown } from '@/lib/section-drawing-settled';

const DrawingPersistenceActive = lazyChunk(() =>
  import('./DrawingPersistenceActive').then((m) => ({ default: m.DrawingPersistenceActive })),
);

const DrawingGenerationActive = lazyChunk(() =>
  import('./DrawingGenerationActive').then((m) => ({ default: m.DrawingGenerationActive })),
);

interface DrawingRuntimeHostProps {
  mergedGeometry?: GeometryResult | null;
  computedIsolatedIds?: Set<number> | null;
}

export function DrawingRuntimeHost({ mergedGeometry, computedIsolatedIds }: DrawingRuntimeHostProps = {}) {
  const activeModelId = useViewerStore((s) => s.activeModelId);
  const hasModels = useViewerStore((s) => s.models.size > 0);
  const panelVisible = useViewerStore(isDrawingPanelShown);
  const activeTool = useViewerStore((s) => s.activeTool);
  const hasDrawing = useViewerStore((s) => s.drawing2D !== null);
  const needsEngine = panelVisible || activeTool === 'section' || hasDrawing;
  const needsPersistence = activeModelId !== null || hasModels || needsEngine;

  const [persistenceActivated, setPersistenceActivated] = useState(needsPersistence);
  const [engineActivated, setEngineActivated] = useState(needsEngine);

  useEffect(() => {
    if (needsPersistence) setPersistenceActivated(true);
  }, [needsPersistence]);

  useEffect(() => {
    if (needsEngine) setEngineActivated(true);
  }, [needsEngine]);

  const mountPersistence = persistenceActivated || needsPersistence;
  const mountEngine = engineActivated || needsEngine;
  if (!mountPersistence && !mountEngine) return null;

  return (
    <>
      {mountPersistence && (
        <Suspense fallback={null}>
          <DrawingPersistenceActive />
        </Suspense>
      )}
      {mountEngine && (
        <Suspense fallback={null}>
          <DrawingGenerationActive
            mergedGeometry={mergedGeometry}
            computedIsolatedIds={computedIsolatedIds}
          />
        </Suspense>
      )}
    </>
  );
}
