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

import { Suspense, useState } from 'react';
import type { GeometryResult } from '@ifc-lite/geometry';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';
import { useDrawing2DPersistence } from '@/hooks/useDrawing2DPersistence';
import { useDrawingMarkupRestoreOnLoad } from '@/hooks/useDrawingMarkupRestoreOnLoad';
import { isDrawingPanelShown } from '@/lib/section-drawing-settled';

const DrawingGenerationActive = lazyChunk(() =>
  import('./DrawingGenerationActive').then((m) => ({ default: m.DrawingGenerationActive })),
);

interface DrawingRuntimeHostProps {
  mergedGeometry?: GeometryResult | null;
  computedIsolatedIds?: Set<number> | null;
}

export function DrawingRuntimeHost({ mergedGeometry, computedIsolatedIds }: DrawingRuntimeHostProps = {}) {
  // Both restores run with no drawing view mounted — safe together, see
  // `useDrawingMarkupRestoreOnLoad`'s module doc (#4153 vs #4159).
  useDrawing2DPersistence();
  useDrawingMarkupRestoreOnLoad();

  const panelVisible = useViewerStore(isDrawingPanelShown);
  const activeTool = useViewerStore((s) => s.activeTool);
  const hasDrawing = useViewerStore((s) => s.drawing2D !== null);
  const needsEngine = panelVisible || activeTool === 'section' || hasDrawing;
  const [activated, setActivated] = useState(false);
  if (needsEngine && !activated) setActivated(true);
  if (!activated) return null;

  return (
    <Suspense fallback={null}>
      <DrawingGenerationActive
        mergedGeometry={mergedGeometry}
        computedIsolatedIds={computedIsolatedIds}
      />
    </Suspense>
  );
}
