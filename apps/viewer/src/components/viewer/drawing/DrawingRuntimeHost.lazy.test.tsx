/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral tests for lazy `DrawingRuntimeHost` activation, `ensureDrawingRuntime`
 * lifecycle/error handling, persisted `sectionConfig` restore while dormant, and
 * `useBCF` ref synchronization. Imports only pre-existing modules (revert-oracle safe).
 */
import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StrictMode, act, useEffect } from 'react';
import type { GeometryResult } from '@ifc-lite/geometry';
import { cleanup, render, waitFor } from '@/test/render.js';
import { useViewerStore, type FederatedModel } from '@/store';
import * as drawingRuntime from '@/lib/drawing/drawing-runtime.js';
import { clearGlobalRefs, getGlobalCanvas, getGlobalRenderer, setGlobalCanvasRef, setGlobalRendererRef } from '@/hooks/useBCF.js';
import { clearAllDrawing2DEntries, saveDrawing2DEntry } from '@/store/slices/drawing2DSlice.persistence.js';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity';
import { DrawingRuntimeHost } from './DrawingRuntimeHost.js';

type LazyDrawingRuntimeApi = typeof drawingRuntime & {
  ensureDrawingRuntime?: () => Promise<drawingRuntime.DrawingRuntime>;
  registerDrawingRuntimeActivator?: (activator: (() => Promise<void>) | null) => () => void;
};

const api = drawingRuntime as LazyDrawingRuntimeApi;
const initialState = useViewerStore.getState();

function stubGeometry(maxCoord = 10): GeometryResult {
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: maxCoord, y: maxCoord, z: maxCoord } };
  return {
    meshes: [], totalTriangles: 0, totalVertices: 0,
    coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
  } as GeometryResult;
}

afterEach(() => {
  cleanup();
  drawingRuntime.publishDrawingRuntime(null);
  clearGlobalRefs();
  clearAllDrawing2DEntries();
  act(() => useViewerStore.setState(initialState, true));
});

describe('deferred DrawingRuntimeHost and shared canvas refs', () => {
  it('stays dormant on cold boot, activates on section tool, and never publishes null on geometry updates', async () => {
    const g1 = stubGeometry(10);
    const g2 = stubGeometry(20);
    act(() => useViewerStore.setState({
      models: new Map(), activeModelId: null, activeTool: 'select', drawing2D: null, geometryResult: g1,
    }));

    let nullBetweenEffects = 0;
    let liveSeen = false;
    function SiblingEffectProbe() {
      const geom = useViewerStore((s) => s.geometryResult);
      const rt = drawingRuntime.useDrawingRuntime();
      useEffect(() => {
        if (liveSeen && drawingRuntime.currentDrawingRuntime() === null) nullBetweenEffects += 1;
      }, [geom]);
      return <span data-max={rt.geometryResult?.coordinateInfo?.shiftedBounds?.max.x ?? -1} />;
    }

    const container = render(<StrictMode><SiblingEffectProbe /><DrawingRuntimeHost /></StrictMode>);
    assert.equal(drawingRuntime.currentDrawingRuntime(), null, 'cold boot keeps drawing generation dormant');

    act(() => useViewerStore.setState({ activeTool: 'section' }));
    await waitFor(
      () => drawingRuntime.currentDrawingRuntime()?.geometryResult?.coordinateInfo?.shiftedBounds?.max.x === 10,
      'section activation publishes live runtime',
    );
    liveSeen = true;

    act(() => useViewerStore.setState({ geometryResult: g2 }));
    await waitFor(
      () => drawingRuntime.currentDrawingRuntime()?.geometryResult?.coordinateInfo?.shiftedBounds?.max.x === 20,
      'geometry update publishes next runtime',
    );
    assert.equal(nullBetweenEffects, 0, 'updating dependencies never transiently clears published runtime between effects');
    assert.equal(container.querySelector('span')?.getAttribute('data-max'), '20');
  });

  it('ensureDrawingRuntime wakes dormant host under StrictMode, handles unmount without unhandledrejection, and retries after failure', async () => {
    assert.equal(typeof api.ensureDrawingRuntime, 'function');
    assert.equal(typeof api.registerDrawingRuntimeActivator, 'function');

    act(() => useViewerStore.setState({ models: new Map(), activeModelId: null, activeTool: 'select', drawing2D: null }));
    render(<StrictMode><DrawingRuntimeHost /></StrictMode>);
    assert.equal(drawingRuntime.currentDrawingRuntime(), null);
    const live = await api.ensureDrawingRuntime!();
    assert.equal(live, drawingRuntime.currentDrawingRuntime());
    cleanup();
    drawingRuntime.publishDrawingRuntime(null);

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      let release!: () => void;
      const unregister = api.registerDrawingRuntimeActivator!(() => new Promise<void>((resolve) => { release = resolve; }));
      const pending = api.ensureDrawingRuntime!();
      unregister();
      await assert.rejects(pending, /unavailable/);
      release();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(unhandled.length, 0, 'unmounting mid-activation emits no unhandledRejection');

      let attempts = 0;
      const unregRetry = api.registerDrawingRuntimeActivator!(async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('transient chunk failure');
        drawingRuntime.publishDrawingRuntime({
          geometryResult: null, sourceCoordinateInfo: undefined, generateDrawing: async () => {}, isRegenerating: false,
        });
      });
      await assert.rejects(api.ensureDrawingRuntime!(), /transient chunk failure/);
      assert.notEqual(await api.ensureDrawingRuntime!(), null);
      assert.equal(attempts, 2);
      unregRetry();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('restores persisted sectionConfig on reload while dormant and does not overwrite a later BCF/SDK cut', async () => {
    const file = new File([new Uint8Array(64).fill(7)], 'saved-cut.ifc', { type: 'application/octet-stream' });
    const hash = (await placementSourceIdentity(file))!;
    const geom = stubGeometry(10);
    saveDrawing2DEntry(hash, {
      measure2DResults: [], polygonArea2DResults: [], textAnnotations2D: [], cloudAnnotations2D: [],
      drawing2DDisplayOptions: useViewerStore.getState().drawing2DDisplayOptions,
      sectionConfig: { plane: { axis: 'x', position: 8, flipped: true }, projectionDepth: 10, includeHiddenLines: false, creaseAngle: 30, scale: 100 },
    });
    const model: FederatedModel = {
      id: 'm1', name: 'saved-cut.ifc', ifcDataStore: null, geometryResult: geom,
      visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 1, fileSize: 64, idOffset: 0, maxExpressId: 1, sourceFile: file,
    };
    act(() => useViewerStore.setState({ models: new Map([['m1', model]]), activeModelId: 'm1', activeTool: 'select', drawing2D: null }));

    render(<DrawingRuntimeHost mergedGeometry={geom} />);
    await waitFor(
      () => useViewerStore.getState().sectionPlane.axis === 'side' && useViewerStore.getState().sectionPlane.position === 80,
      'persisted sectionConfig restores immediately on reload without opening section/drawing',
    );
    assert.equal(useViewerStore.getState().sectionPlane.enabled, true);
    assert.equal(useViewerStore.getState().sectionPlane.flipped, true);
    assert.equal(drawingRuntime.currentDrawingRuntime(), null, 'drawing generation engine stayed dormant during persistence restore');

    act(() => useViewerStore.setState((s) => ({
      sectionPlane: { ...s.sectionPlane, axis: 'front', position: 25, flipped: false, enabled: true },
      activeTool: 'section',
    })));
    await waitFor(() => drawingRuntime.currentDrawingRuntime() !== null, 'section activation publishes live runtime');
    assert.equal(useViewerStore.getState().sectionPlane.axis, 'front');
    assert.equal(useViewerStore.getState().sectionPlane.position, 25);
  });

  it('keeps canvas and renderer refs synchronized through useBCF re-exports', () => {
    const canvas = document.createElement('canvas');
    const fakeRenderer = {} as never;
    setGlobalCanvasRef({ current: canvas });
    setGlobalRendererRef({ current: fakeRenderer });
    assert.equal(getGlobalCanvas(), canvas);
    assert.equal(getGlobalRenderer(), fakeRenderer);
    clearGlobalRefs();
    assert.equal(getGlobalCanvas(), null);
    assert.equal(getGlobalRenderer(), null);
  });
});
