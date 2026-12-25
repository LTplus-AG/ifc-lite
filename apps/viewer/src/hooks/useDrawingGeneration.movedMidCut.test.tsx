/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A model that moves while a drawing is cut and no drawing view is open (#15204). Nothing on screen asks for the drawing
 * again then, so the request itself has to: the caller gets the drawing at the new place, or an error, and never the
 * one from before the move.
 *
 * Runs the real runtime host and the assistant's `drawing.generate`. Fixture (viewer Y-up, metres): a wall at x 0..2 and
 * an annotation line that starts at x 10, so the two stand 10 m apart wherever the model is.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { contiguousSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { GeometryResult } from '@ifc-lite/geometry';
import { cleanup, render, waitFor } from '@/test/render.js';
import { useViewerStore, type FederatedModel } from '@/store';
import { __setOverlayWorkerFactoryForTest } from '@/lib/overlay-parse';
import { createEmptyFlatSymbolic } from '@/lib/overlay-parse/symbolic-flat';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import { publishDrawingRuntime } from '@/lib/drawing/drawing-runtime';
import { analyticsDrawingAppearanceOperations } from '@/lib/agent-tools/operations/analytics-drawing-appearance';
import type { OperationExecutionContext } from '@/lib/agent-tools/operations/contract';
import { DrawingRuntimeHost } from '@/components/viewer/drawing/DrawingRuntimeHost';

await loadDrawing2DHeavy();

const WALL = 1, ANNOTATION = 10;
const initialState = useViewerStore.getState();
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const zero = { x: 0, y: 0, z: 0 };
let previousWorker: ReturnType<typeof __setOverlayWorkerFactoryForTest>;
let stopMoving = () => {};

function wallGeometry(): GeometryResult {
  const positions = new Float32Array([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, 0, 0, 2, 2, 0, 2, 2, 2, 2, 0, 2, 2]);
  const bounds = { min: zero, max: { x: 2, y: 2, z: 2 } };
  return {
    meshes: [{
      expressId: WALL, ifcType: 'IfcWall', modelIndex: 0, geometryClass: 0, positions, normals: new Float32Array(positions.length),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]),
      color: [0.5, 0.5, 0.5, 1],
    }],
    totalVertices: 8, totalTriangles: 12,
    coordinateInfo: { originShift: zero, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
  };
}

function annotationLine() {
  const flat = createEmptyFlatSymbolic();
  flat.typeNames = ['IfcAnnotation'];
  flat.polyPoints = Float32Array.from([10, -2, 11, -2]);
  flat.polyStart = Uint32Array.from([0, 2]);
  flat.polyOwner = Uint32Array.from([ANNOTATION]);
  flat.polyWorldY = Float32Array.from([0]);
  flat.polyFlags = new Uint8Array(1);
  flat.polyType = Uint16Array.from([0]);
  return flat;
}

/** Move the model by `x` metres in the open reposition session. */
function moveTo(x: number): void {
  if (!useViewerStore.getState().modelPlacement.preview) useViewerStore.getState().openReposition(['b']);
  useViewerStore.getState().previewModelTranslation([x, 0, 0]);
}

/** Call `move` when a cut reports progress past the symbols, `times` times. */
function moveDuringCuts(times: number, move: (count: number) => void): () => number {
  let count = 0, busy = false;
  stopMoving = useViewerStore.subscribe((state, before) => {
    if (busy || count >= times || state.drawing2DProgress === before.drawing2DProgress || state.drawing2DProgress < 20) return;
    busy = true;
    move(++count);
    busy = false;
  });
  return () => count;
}

const generate = analyticsDrawingAppearanceOperations.find((operation) => operation.id === 'drawing.generate')!;
const context = { commit: <T,>(write: () => T) => write(), commitAsync: <T,>(write: () => Promise<T>) => write() } as unknown as OperationExecutionContext;
const requestDrawing = (regenerate: boolean) => generate.execute({ regenerate }, context);

function places(drawing: Drawing2D | null) {
  assert.ok(drawing, 'a drawing');
  const wall = drawing.lines.filter((line) => line.entityId === WALL).flatMap(({ line }) => [line.start.x, line.end.x]);
  return { wall: [Math.min(...wall), Math.max(...wall)], annotation: drawing.lines.find((line) => line.entityId === ANNOTATION)?.line.start.x };
}

const AT_START = { wall: [0, 2], annotation: 10 };
const MOVED = { wall: [25, 27], annotation: 35 };

beforeEach(async () => {
  const geometry = wallGeometry();
  const flat = annotationLine();
  previousWorker = __setOverlayWorkerFactoryForTest(() => {
    const worker = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage(request: { id: number }) { setTimeout(() => worker.onmessage?.({ data: { id: request.id, ok: true, flat } }), 0); },
      terminate() {},
    };
    return worker as unknown as Worker;
  });
  const model: FederatedModel = {
    id: 'b', name: 'b.ifc', geometryResult: geometry, visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 1,
    ifcDataStore: { source: contiguousSourceBytes(new TextEncoder().encode('moved mid-cut #15204')) } as unknown as IfcDataStore,
    fileSize: 100, idOffset: 0, maxExpressId: 100, loadState: 'complete',
  };
  act(() => {
    useViewerStore.setState({
      models: new Map([['b', model]]), activeModelId: 'b', ifcDataStore: null, geometryResult: null, loading: false, activeTool: 'select',
      sectionPlane: { ...initialState.sectionPlane, axis: 'down', position: 50, flipped: false, custom: undefined },
      drawing2DDisplayOptions: { ...initialState.drawing2DDisplayOptions, useSymbolicRepresentations: true },
    });
    useViewerStore.getState().clearDrawing2D();
  });
  render(<DrawingRuntimeHost mergedGeometry={geometry} />);
  // The host gives a model that becomes active its own display options, here the defaults, as soon as its lazy part has loaded.
  await waitFor(() => !useViewerStore.getState().drawing2DDisplayOptions.useSymbolicRepresentations, 'the display options of the model');
  act(() => useViewerStore.getState().updateDrawing2DDisplayOptions({ useSymbolicRepresentations: true, showConstructionProjection: false, show3DOverlay: false }));
  // act holds renders back until it ends, and a cut that starts again needs the render the move causes.
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
});

afterEach(() => {
  stopMoving();
  stopMoving = () => {};
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  cleanup();
  publishDrawingRuntime(null);
  __setOverlayWorkerFactoryForTest(previousWorker);
  act(() => useViewerStore.setState(initialState, true));
});

describe('a model that moves while a drawing is cut with no drawing view open (#15204)', () => {
  it('the first drawing is made at the new place', async () => {
    const moves = moveDuringCuts(1, () => moveTo(25));
    await requestDrawing(false);
    assert.equal(moves(), 1, 'the model moved during the cut');
    assert.deepEqual(places(useViewerStore.getState().drawing2D), MOVED);
    assert.equal(useViewerStore.getState().drawing2DStatus, 'ready');
  });

  it('regenerating does not give back the drawing from before the move', async () => {
    await requestDrawing(false);
    const before = useViewerStore.getState().drawing2D;
    assert.deepEqual(places(before), AT_START);
    const moves = moveDuringCuts(1, () => moveTo(25));
    await requestDrawing(true);
    assert.equal(moves(), 1, 'the model moved during the cut');
    assert.notEqual(useViewerStore.getState().drawing2D, before);
    assert.deepEqual(places(useViewerStore.getState().drawing2D), MOVED);
  });

  it('a model that does not come to rest ends in an error', async () => {
    await requestDrawing(false);
    const moves = moveDuringCuts(Infinity, (count) => moveTo(count));
    await assert.rejects(requestDrawing(true), { code: 'STATE_CHANGED' });
    assert.ok(moves() > 1, 'it was cut more than once');
    assert.equal(useViewerStore.getState().drawing2DStatus, 'error');
    assert.ok(useViewerStore.getState().drawing2DError);
  });

  it('a model that was moved before the cut is drawn in one piece', async () => {
    moveTo(25);
    await requestDrawing(false);
    assert.deepEqual(places(useViewerStore.getState().drawing2D), MOVED);
  });

  it('a request that ends without a new drawing is an error, not the earlier drawing', async () => {
    await requestDrawing(false);
    publishDrawingRuntime({ geometryResult: null, sourceCoordinateInfo: undefined, generateDrawing: async () => {}, isRegenerating: false });
    await assert.rejects(requestDrawing(true), { code: 'STATE_CHANGED' });
  });
});
