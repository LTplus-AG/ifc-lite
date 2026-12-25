/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import {
  markActiveDrawingGenerationSettled,
  markActiveDrawingGenerationStarted,
} from '@/lib/drawing/active-canvas-snapshot';
import { DrawingGeometryPendingError, instancedDrainSettled } from '@/lib/drawing/drawing-instanced-presence';
import { MOVED_ATTEMPTS, ShapesMovedError } from '@/lib/geometry-backing/shapes-moved';
import { createDrawingRequestQueue, waitForDrawingDependency } from './drawingRequestQueue.js';

type DrawingStatus = 'idle' | 'generating' | 'ready' | 'error';

/** How long a cut waits for the render of a move. Shapes can also move without one, and are then cut again after this. */
const RENDER_WAIT_MS = 100;

interface DrawingRequestsParams {
  /** Cuts and publishes one drawing; writes a terminal status while `isCurrent()`. `held`: geometry is held, nothing was cut or written. */
  computeDrawing: (isRegenerate: boolean, isCurrent: () => boolean, signal: AbortSignal) => Promise<void | 'held'>;
  /** The drawing on screen, kept by a cancelled cut. */
  drawing: Drawing2D | null;
  setDrawingStatus: (status: DrawingStatus) => void;
  setDrawingError: (error: string | null) => void;
}

/**
 * Every drawing request through one queue, each chain ending in a terminal state.
 *
 * The queue ends a chain of superseding requests exactly once (see
 * `createDrawingRequestQueue`), and that one ending is where the BCF capture
 * pending flag every request raised is released. When the chain's current
 * run finishes, `computeDrawing` has already published its result, error or
 * empty state. When a cancel (last model removed, panel closed, unmount)
 * abandons it instead, nothing will publish, so the ending restores the status
 * here: `ready` over the kept drawing, or `idle`. That only applies if a cut
 * in the chain raised the "generating" overlay. A regenerate never raises it,
 * but it can inherit one from a first cut it superseded, so the overlay is
 * tracked for the chain, not per request (#9488).
 *
 * A current run that throws past `computeDrawing`'s own try/catch (anything
 * between raising the overlay and starting the cut) records its error here,
 * so the overlay comes down for callers that drop the rejection — the panel's
 * Regenerate and Retry buttons. A run that is no longer current writes
 * nothing: its chain already ended, or a newer request now owns the status.
 */
export function useDrawingRequests({
  computeDrawing, drawing, setDrawingStatus, setDrawingError,
}: DrawingRequestsParams) {
  const queueRef = useRef<ReturnType<typeof createDrawingRequestQueue> | null>(null);
  if (!queueRef.current) queueRef.current = createDrawingRequestQueue();
  const queue = queueRef.current;
  // Updated before the caller's effects run, so a cancel in them sees this commit's drawing.
  const drawingRef = useRef(drawing);
  useEffect(() => { drawingRef.current = drawing; });
  // A cut needs the inputs as they are when it starts, not those of the render that asked for it.
  const latestCompute = useRef(computeDrawing);
  const onNextCompute = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (latestCompute.current === computeDrawing) return;
    latestCompute.current = computeDrawing;
    onNextCompute.current?.();
  });
  /** A cut in the unended chain set 'generating'; only its ending lowers it. */
  const overlayRaised = useRef(false);
  const [isRegenerating, setIsRegenerating] = useState(false);

  const generateDrawing = useCallback((isRegenerate = false) => {
    markActiveDrawingGenerationStarted();
    return queue.request(async (isCurrent, signal) => {
      setIsRegenerating(isRegenerate);
      if (!isRegenerate) overlayRaised.current = true;
      try {
        // Instanced shards still queued: cut again once the queue moves, whether or not the panel
        // is open to re-request it; a queue that stops moving rejects (r4661532635).
        // Shapes or a model moved during the cut: cut again too, a few times, then say so (#14895, #15204).
        for (let moved = 0; ;) {
          const compute = latestCompute.current;
          try {
            const outcome = await compute(isRegenerate, isCurrent, signal);
            // An earlier attempt may have raised the overlay, and this one publishes nothing that lowers it.
            if (outcome === 'held' && isCurrent()) setDrawingStatus(drawingRef.current ? 'ready' : 'idle');
            break;
          } catch (error) {
            const shapesMoved = error instanceof ShapesMovedError;
            if (!shapesMoved && !(error instanceof DrawingGeometryPendingError)) throw error;
            if (!isCurrent()) return;
            if (shapesMoved && ++moved >= MOVED_ATTEMPTS) throw error;
            // After a move React renders the new placement first. An open view then asks for its own cut.
            if (!shapesMoved) await instancedDrainSettled(isCurrent);
            else if (latestCompute.current === compute) {
              let timer: ReturnType<typeof setTimeout> | undefined;
              await waitForDrawingDependency(new Promise<void>((resolve) => {
                onNextCompute.current = resolve;
                timer = setTimeout(resolve, RENDER_WAIT_MS);
              }), signal);
              clearTimeout(timer);
              onNextCompute.current = null;
            }
            if (!isCurrent()) return;
          }
        }
      } catch (error) {
        if (isCurrent()) setDrawingError(error instanceof Error ? error.message : 'Generation failed');
        throw error;
      } finally {
        setIsRegenerating(false);
      }
    }, (cancelled) => {
      markActiveDrawingGenerationSettled();
      if (cancelled) {
        setIsRegenerating(false);
        if (overlayRaised.current) setDrawingStatus(drawingRef.current ? 'ready' : 'idle');
      }
      overlayRaised.current = false;
    });
  }, [queue, setDrawingStatus, setDrawingError]);
  const doRegenerate = useCallback(() => generateDrawing(true), [generateDrawing]);

  return { queue, generateDrawing, doRegenerate, isRegenerating };
}
