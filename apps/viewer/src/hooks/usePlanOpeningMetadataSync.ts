/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Re-attaches generated plan opening symbols when effective opening metadata
 * (`OperationType`, `PartitioningType`, or `IfcRelDefinesByType`) changes via
 * mutations (#12672), without triggering a geometry recut on unrelated edits.
 */

import { useCallback, useEffect, useRef } from 'react';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import { useViewerStore } from '@/store';
import { markActiveDrawingGenerationCompleted, replaceCapturableDrawing } from '@/lib/drawing/active-canvas-snapshot';
import type { AuthoredSymbols, PlanOpeningSymbols } from '@/lib/drawing/plan-opening-symbols';

interface PlanOpeningSnapshot<Plane> {
  baseDrawing: Drawing2D;
  attachedDrawing: Drawing2D;
  planSymbols: PlanOpeningSymbols;
  authored: AuthoredSymbols;
  plane: Plane;
  recordTrueNorth: (drawing: Drawing2D) => void;
  metadataKey: string;
  seenAttached: boolean;
}

export function usePlanOpeningMetadataSync<Plane>(
  drawing: Drawing2D | null,
  setDrawing: (d: Drawing2D | null, generatedAt?: Plane) => void,
) {
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const snapshotRef = useRef<PlanOpeningSnapshot<Plane> | null>(null);

  const publish = useCallback(
    (
      baseDrawing: Drawing2D,
      planSymbols: PlanOpeningSymbols,
      authored: AuthoredSymbols,
      plane: Plane,
      recordTrueNorth: (drawing: Drawing2D) => void,
    ) => {
      const attached = planSymbols.attach(baseDrawing, authored);
      snapshotRef.current = planSymbols.hasOpenings()
        ? {
            baseDrawing,
            attachedDrawing: attached,
            planSymbols,
            authored,
            plane,
            recordTrueNorth,
            metadataKey: planSymbols.metadataKey(authored),
            seenAttached: false,
          }
        : null;
      recordTrueNorth(attached);
      setDrawing(attached, plane);
      markActiveDrawingGenerationCompleted(attached);
    },
    [setDrawing],
  );

  useEffect(() => {
    const snap = snapshotRef.current;
    if (!snap) return;
    if (drawing === snap.attachedDrawing) {
      snap.seenAttached = true;
    } else {
      if (snap.seenAttached) snapshotRef.current = null;
      return;
    }
    const nextKey = snap.planSymbols.metadataKey(snap.authored);
    if (nextKey === snap.metadataKey) return;
    const previousAttached = snap.attachedDrawing;
    const rebuilt = snap.planSymbols.attach(snap.baseDrawing, snap.authored);
    snap.recordTrueNorth(rebuilt);
    snap.metadataKey = nextKey;
    snap.attachedDrawing = rebuilt;
    snap.seenAttached = false;
    const state = useViewerStore.getState();
    const isStoreBacked = state.drawing2D === previousAttached;
    if (isStoreBacked && setDrawing === state.setDrawing2D) {
      // Production path: replace only `drawing2D` so an in-flight cut's
      // `'generating'` status or a failed cut's `'error'`/message stays intact.
      useViewerStore.setState({ drawing2D: rebuilt });
    } else {
      const { drawing2DStatus, drawing2DError } = state;
      setDrawing(rebuilt, snap.plane);
      if (isStoreBacked) {
        const after = useViewerStore.getState();
        if (after.drawing2D === rebuilt && (after.drawing2DStatus !== drawing2DStatus || after.drawing2DError !== drawing2DError)) {
          useViewerStore.setState({ drawing2DStatus, drawing2DError });
        }
      }
    }
    replaceCapturableDrawing(previousAttached, rebuilt);
  }, [drawing, mutationVersion, mutationViews, setDrawing]);

  return publish;
}
