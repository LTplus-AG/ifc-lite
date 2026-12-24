/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The PDF view dialog's source bundle. Resident geometry reads it synchronously,
 * as before. Released CPU geometry (#10264) is read back first, asynchronously;
 * a failure leaves no source (nothing to export), never an empty drawing.
 *
 * Both paths re-run on the released-geometry revision, which moves when CPU
 * geometry is released (a resident source cached before then must not be
 * exported from emptied arrays) and when a backing becomes available (an
 * open dialog that could not read back retries on its own, without reopening).
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useViewerStore } from '@/store';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import {
  gpuParametricGlobalRevision,
  hasPendingGpuParametricBlobs,
  hasRetainedGpuParametricBlobs,
  subscribeGpuParametricBlobs,
} from '@/store/gpuParametricQueue';
import { readViewPdfSource, viewPdfModelIds } from '@/lib/export/view-pdf/view-pdf-export-source';
import { useReleasedGeometryRevision } from '@/lib/geometry-backing/use-released-geometry-revision';
import { drawsStoredMeshes, ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { geometryReleased, withReleasedExportGeometry } from '@/utils/instancedExport';

type ViewPdfSource = ReturnType<typeof readViewPdfSource>;
/** `loading`: reading released geometry back; `unavailable`: its backing cannot answer yet. */
export type ViewPdfSourceStatus = 'none' | 'ready' | 'loading' | 'unavailable';

interface ViewPdfSourceResult { source: ViewPdfSource | null; status: ViewPdfSourceStatus; /** Why it is `unavailable`, when there is something to do about it. */ reason?: string }

/** `triggers` are invalidation keys only; the values are read from the store. */
export function useViewPdfSource(open: boolean, triggers: readonly unknown[]): ViewPdfSourceResult {
  const revision = useReleasedGeometryRevision();
  // A turn or a move changes what the sheet shows, and a turn rewrites the meshes already read in place (#14770).
  const placement = useViewerStore((s) => s.modelPlacement), content = useViewerStore((s) => s.geometryContentVersion);
  // So do exploded storeys and the moves of elements. Those wait for a render to reach the shapes: read once more when they have (#14845).
  const lifts = useViewerStore((s) => s.appliedEntityLevelOffsets), moving = useViewerStore((s) => Boolean(s.pendingMeshTranslations?.size || s.pendingMeshRotations?.size));
  // A model without geometry yet, be it one whose stored scene is drawn already or was withdrawn (#14752): the sheet would be empty.
  const opening = useViewerStore((s) => [...s.models.values()].some((model) => model.visible && !model.geometryResult && model.loadState === 'streaming-geometry'));
  const gpuRevision = useSyncExternalStore(subscribeGpuParametricBlobs, gpuParametricGlobalRevision);
  const hasGpuBatches = Boolean(getGlobalRenderer()?.getScene()?.hasGpuTessellatedBatches?.());
  const gpuPending = hasPendingGpuParametricBlobs();
  const hasGpuGeometry = hasGpuBatches || hasRetainedGpuParametricBlobs();
  const needsAsyncReadback = geometryReleased() || hasGpuGeometry || [...useViewerStore.getState().models.values()].some(drawsStoredMeshes);
  const resident = useMemo(
    () => (open && !gpuPending && !opening && !needsAsyncReadback ? readViewPdfSource(useViewerStore.getState()) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- invalidation triggers, values read from getState().
    [open, revision, placement, content, lifts, moving, gpuRevision, gpuPending, needsAsyncReadback, opening, ...triggers],
  );
  // A token per request, minted during render: a source read for an older request (a previous
  // visibility, backing or view revision) is never returned, not even for the render before its
  // effect runs. Until the current request's source arrives the dialog sees `loading`.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- same invalidation triggers as the resident source.
  const request = useMemo(() => ({}), [open, revision, placement, content, lifts, moving, gpuRevision, gpuPending, needsAsyncReadback, opening, ...triggers]);
  const [released, setReleased] = useState<ViewPdfSourceResult & { request: object }>();
  const shouldRead = open && !gpuPending && !opening && needsAsyncReadback;
  // Drop the previous mesh buffers as soon as the dialog closes or the view changes.
  if (released && (!shouldRead || released.request !== request)) setReleased(undefined);

  // Coalesce superseded readbacks: keep at most one PDF readback active on `withReleasedExportGeometry`
  // and replace any queued request with the latest token so obsolete GPU copies are skipped.
  const latestRequestRef = useRef<object | null>(null);
  const inFlightRef = useRef(false);
  const queuedRequestRef = useRef<object | null>(null);

  useEffect(() => {
    if (!shouldRead) {
      latestRequestRef.current = null;
      queuedRequestRef.current = null;
      return undefined;
    }
    latestRequestRef.current = request;
    const startRead = (req: object): void => {
      inFlightRef.current = true;
      withReleasedExportGeometry(
        (context) => readViewPdfSource(useViewerStore.getState(), context),
        viewPdfModelIds(useViewerStore.getState()),
        undefined,
        { isCurrent: () => latestRequestRef.current === req },
      ).then(
        (prepared) => {
          if (latestRequestRef.current === req && prepared !== undefined) {
            setReleased({ request: req, source: prepared, status: 'ready' });
          }
        },
        (error: unknown) => {
          console.error('[PdfViewExport] released geometry could not be read back', error);
          if (latestRequestRef.current === req) {
            setReleased({ request: req, source: null, status: 'unavailable', reason: error instanceof ModelShapesUnreadableError ? error.message : undefined });
          }
        },
      ).finally(() => {
        inFlightRef.current = false;
        const next = queuedRequestRef.current;
        queuedRequestRef.current = null;
        if (next && latestRequestRef.current === next) {
          startRead(next);
        }
      });
    };
    if (inFlightRef.current) {
      queuedRequestRef.current = request;
    } else {
      startRead(request);
    }
    return () => {
      if (latestRequestRef.current === request) latestRequestRef.current = null;
      if (queuedRequestRef.current === request) queuedRequestRef.current = null;
    };
  }, [request, shouldRead]);

  if (open && (gpuPending || opening)) return { source: null, status: 'loading' };
  if (resident) return { source: resident, status: 'ready' };
  if (!shouldRead) return { source: null, status: 'none' };
  return released?.request === request ? released : { source: null, status: 'loading' };
}
