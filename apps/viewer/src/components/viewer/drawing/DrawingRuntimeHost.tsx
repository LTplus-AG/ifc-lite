/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The 2D drawing runtime, with no view of its own (#5492): persistence mounts
 * once a model loads; `DrawingGenerationActive` loads lazily when Drawing,
 * Section, a saved drawing, or `ensureDrawingRuntime()` wakes it.
 */

import { Component, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import type { GeometryResult } from '@ifc-lite/geometry';
import { captureUnavailableChunk, lazyChunk } from '@/lib/lazy-chunk';
import { isChunkLoadError } from '@/lib/chunk-load-error';
import { recoverChunkLoad } from '@/lib/chunk-version-skew';
import { useLatch } from '@/lib/use-latch';
import { useViewerStore } from '@/store';
import { isDrawingPanelShown } from '@/lib/section-drawing-settled';
import { currentDrawingRuntime, failDrawingRuntimeWaiters, registerDrawingRuntimeActivator } from '@/lib/drawing/drawing-runtime';
import type { DrawingGenerationActiveProps } from './DrawingGenerationActive';

type DrawingGenerationComponent = ComponentType<DrawingGenerationActiveProps>;
let cachedEngine: DrawingGenerationComponent | null = null;
let inFlightEngine: Promise<DrawingGenerationComponent> | null = null;

function loadDrawingGeneration(): Promise<DrawingGenerationComponent> {
  if (cachedEngine) return Promise.resolve(cachedEngine);
  if (!inFlightEngine) {
    inFlightEngine = import('./DrawingGenerationActive').then(
      (m) => { cachedEngine = m.DrawingGenerationActive; inFlightEngine = null; return cachedEngine; },
      (error: unknown) => { inFlightEngine = null; throw error; },
    );
  }
  return inFlightEngine;
}

const DrawingPersistenceActive = lazyChunk(() =>
  import('./DrawingPersistenceActive').then((m) => ({ default: m.DrawingPersistenceActive })),
);

class DrawingEngineBoundary extends Component<{ children: ReactNode; onError: (error: Error) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  componentDidCatch(error: Error): void { this.props.onError(error); }
  render(): ReactNode { return this.state.failed ? null : this.props.children; }
}

interface DrawingRuntimeHostProps {
  mergedGeometry?: GeometryResult | null;
  computedIsolatedIds?: Set<number> | null;
}

export function DrawingRuntimeHost({ mergedGeometry, computedIsolatedIds }: DrawingRuntimeHostProps = {}) {
  const activeModelId = useViewerStore((s) => s.activeModelId);
  const hasModels = useViewerStore((s) => s.models.size > 0 || s.ifcDataStore !== null || (s.geometryResult?.meshes?.length ?? 0) > 0);
  const panelVisible = useViewerStore(isDrawingPanelShown);
  const activeTool = useViewerStore((s) => s.activeTool);
  const hasDrawing = useViewerStore((s) => s.drawing2D !== null);
  const [Engine, setEngine] = useState<DrawingGenerationComponent | null>(null);
  const [engineAttempt, setEngineAttempt] = useState(0);
  const mountedRef = useRef(true);
  const engineFailedRef = useRef(false);
  const needsEngine = panelVisible || activeTool === 'section' || hasDrawing;
  const prevNeedsEngineRef = useRef(needsEngine);

  const onEngineError = useCallback((error: Error) => {
    engineFailedRef.current = true;
    failDrawingRuntimeWaiters(error);
  }, []);

  const activateEngine = useCallback(async () => {
    const Comp = await loadDrawingGeneration();
    if (!mountedRef.current || currentDrawingRuntime() !== null) return;
    if (engineFailedRef.current) {
      engineFailedRef.current = false;
      setEngineAttempt((n) => n + 1);
    }
    setEngine(() => Comp);
  }, []);

  useLayoutEffect(() => {
    mountedRef.current = true;
    const unregister = registerDrawingRuntimeActivator(activateEngine);
    return () => { mountedRef.current = false; unregister(); };
  }, [activateEngine]);

  const hasMergedMeshes = (mergedGeometry?.meshes?.length ?? 0) > 0;
  const mountPersistence = useLatch(activeModelId !== null || hasModels || hasMergedMeshes || needsEngine || Engine !== null);

  useEffect(() => {
    const openedNow = needsEngine && !prevNeedsEngineRef.current;
    prevNeedsEngineRef.current = needsEngine;
    if (!needsEngine) {
      if (engineFailedRef.current) { engineFailedRef.current = false; setEngine(null); setEngineAttempt((n) => n + 1); }
      return;
    }
    if (Engine) {
      if (openedNow && engineFailedRef.current) { engineFailedRef.current = false; setEngineAttempt((n) => n + 1); }
      return;
    }
    let cancelled = false;
    void loadDrawingGeneration().then(
      (Comp) => { if (!cancelled) setEngine(() => Comp); },
      (error: unknown) => {
        if (cancelled) return;
        if (isChunkLoadError(error)) recoverChunkLoad(error);
        captureUnavailableChunk(error);
        console.error('[drawing] Failed to load drawing engine chunk:', error);
        failDrawingRuntimeWaiters(error);
      },
    );
    return () => { cancelled = true; };
  }, [needsEngine, Engine]);

  if (!mountPersistence && !Engine) return null;
  return (
    <>
      {mountPersistence && <Suspense fallback={null}><DrawingPersistenceActive mergedGeometry={mergedGeometry} /></Suspense>}
      {Engine && (
        <DrawingEngineBoundary key={engineAttempt} onError={onEngineError}>
          <Engine mergedGeometry={mergedGeometry} computedIsolatedIds={computedIsolatedIds} />
        </DrawingEngineBoundary>
      )}
    </>
  );
}
