/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A curve-only IfcAnnotation (Bonsai linework and dimensions) reaches the plan
 * (#12725). It has no mesh, so the cutter never produces it; the cut-entity
 * filter used to drop every one of its lines after the view-depth slab had
 * already kept it. The slab still decides which annotations show.
 *
 * Fixture (viewer Y-up, metres): a 2 m wall (id 1) cut by a plan at y = 1, plus
 * symbolic polylines supplied through the overlay worker seam.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, useMemo } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { contiguousSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { CoordinateInfo, GeometryResult, MeshData, RtcFrame } from '@ifc-lite/geometry';
import { useViewerStore, type FederatedModel } from '@/store';
import { __setOverlayWorkerFactoryForTest } from '@/lib/overlay-parse';
import { createEmptyFlatSymbolic } from '@/lib/overlay-parse/symbolic-flat';
import { convergeFederationRtcFrame } from './ingest/federationRtcRebase.js';
import { capturePreAlignment, realignFederationModels } from './ingest/federationRealign.js';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { placedViewGeometry } from '@/lib/model-placement/view-geometry';
import { useDrawingGeneration } from './useDrawingGeneration.js';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';

// The generator loads on first use. Warm it so the fixed waits below time the cut, not the module load.
await loadDrawing2DHeavy();

type Plane = { axis: 'down' | 'front' | 'side'; position: number; flipped: boolean };
const SECTION_PLANE: Plane = { axis: 'down', position: 50, flipped: false };
const DISPLAY_OPTIONS = {
  showHiddenLines: false,
  useSymbolicRepresentations: true,
  show3DOverlay: false,
  scale: 50,
  showConstructionProjection: false,
};
const TYPE_VISIBILITY = { spaces: true, spatialZones: true, openings: true, virtualElements: true, site: true, ifcAnnotations: true };
const HIDDEN_IDS = new Set<number>();
const NOOP = () => {};
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

const WALL = 1;
const IN_SLAB = 10; // elevation 0, 1 m below the cut
const TOO_DEEP = 11; // elevation -5, beyond the view depth
const ABOVE_CUT = 12; // elevation 2, above the cut
const NOT_ANNOTATION = 13; // an IfcDoor symbol nothing cuts

function wall(): MeshData {
  const positions = new Float32Array([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, 0, 0, 2, 2, 0, 2, 2, 2, 2, 0, 2, 2]);
  return {
    expressId: WALL, ifcType: 'IfcWall', modelIndex: 0, geometryClass: 0, positions, normals: new Float32Array(positions.length),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]),
    color: [0.5, 0.5, 0.5, 1],
  };
}

const zero = { x: 0, y: 0, z: 0 };
const geometry: GeometryResult = {
  meshes: [wall()], totalVertices: 8, totalTriangles: 12,
  coordinateInfo: { originShift: zero, originalBounds: { min: zero, max: { x: 2, y: 2, z: 2 } }, shiftedBounds: { min: zero, max: { x: 2, y: 2, z: 2 } }, hasLargeCoordinates: false },
};

/** One two-point polyline per owner, each a distinct x-range so the test can find it by geometry. */
function symbolic(owners: Array<{ id: number; type: string; worldY: number; x0: number }>) {
  const flat = createEmptyFlatSymbolic();
  flat.typeNames = ['IfcWall', 'IfcAnnotation', 'IfcDoor'];
  const typeIndex = (t: string) => flat.typeNames.indexOf(t);
  flat.polyPoints = Float32Array.from(owners.flatMap((o) => [o.x0, -2, o.x0 + 1, -2]));
  flat.polyStart = Uint32Array.from([0, ...owners.map((_, i) => (i + 1) * 2)]);
  flat.polyOwner = Uint32Array.from(owners.map((o) => o.id));
  flat.polyWorldY = Float32Array.from(owners.map((o) => o.worldY));
  flat.polyFlags = new Uint8Array(owners.length);
  flat.polyType = Uint16Array.from(owners.map((o) => typeIndex(o.type)));
  return flat;
}

const FLAT = symbolic([
  { id: WALL, type: 'IfcWall', worldY: 1, x0: 0 },
  { id: IN_SLAB, type: 'IfcAnnotation', worldY: 0, x0: 10 },
  { id: TOO_DEEP, type: 'IfcAnnotation', worldY: -5, x0: 20 },
  { id: ABOVE_CUT, type: 'IfcAnnotation', worldY: 2, x0: 30 },
  { id: NOT_ANNOTATION, type: 'IfcDoor', worldY: 0, x0: 40 },
]);

interface Scene {
  meshless?: boolean;
  zeroBounds?: boolean;
  flat?: ReturnType<typeof symbolic>;
  plane?: Plane;
  hidden?: Set<number>;
  isolated?: Set<number> | null;
  visibility?: typeof TYPE_VISIBILITY;
  displayOptions?: typeof DISPLAY_OPTIONS;
  panelVisible?: boolean;
}

interface DrawingOutcome {
  drawing: Drawing2D | null;
  status: string;
  error: string | null;
}

async function runDrawing(scene: Scene = {}): Promise<DrawingOutcome> {
  const coordinateInfo = scene.zeroBounds
    ? { ...geometry.coordinateInfo, originalBounds: { min: zero, max: zero }, shiftedBounds: { min: zero, max: zero } }
    : geometry.coordinateInfo;
  const result = scene.meshless ? { ...geometry, meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo } : { ...geometry, coordinateInfo };
  const flatData = scene.flat ?? FLAT;
  const previous = __setOverlayWorkerFactoryForTest(() => {
    const worker = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage(request: { id: number }) {
        setTimeout(() => worker.onmessage?.({ data: { id: request.id, ok: true, flat: flatData } }), 0);
      },
      terminate() {},
    };
    return worker as unknown as Worker;
  });
  const store = { source: contiguousSourceBytes(new TextEncoder().encode('annotation drawing #12725')) } as unknown as IfcDataStore;
  useViewerStore.getState().clearDrawing2D();
  useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore: store, geometryResult: result, loading: false } as never);
  let resolvePublished: (() => void) | null = null;
  const published = new Promise<void>((resolve) => { resolvePublished = resolve; });
  let run: (() => Promise<void>) | null = null;
  function Probe(): null {
    const hook = useDrawingGeneration({
      activeTool: 'select', geometryResult: result, ifcDataStore: store, sectionPlane: scene.plane ?? SECTION_PLANE, displayOptions: scene.displayOptions ?? DISPLAY_OPTIONS,
      typeVisibility: scene.visibility ?? TYPE_VISIBILITY, combinedHiddenIds: scene.hidden ?? HIDDEN_IDS, combinedIsolatedIds: scene.isolated ?? null, computedIsolatedIds: null,
      models: new Map(), panelVisible: scene.panelVisible ?? false, drawing: null,
      setDrawing: (d, plane) => { useViewerStore.getState().setDrawing2D(d, plane); if (d) resolvePublished?.(); },
      setDrawingStatus: (s) => { useViewerStore.getState().setDrawing2DStatus(s); },
      setDrawingProgress: NOOP,
      setDrawingError: (e) => { useViewerStore.getState().setDrawing2DError(e); },
    });
    run = hook.generateDrawing;
    return null;
  }
  // Each call owns its root and container, so repeated calls in one test leave nothing mounted.
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  try {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root!.render(<Probe />); });
    if (scene.panelVisible) {
      await act(async () => {
        await Promise.race([published, new Promise<void>((resolve) => setTimeout(resolve, 200))]);
      });
    } else {
      await act(async () => { await run!(); });
    }
  } finally {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    __setOverlayWorkerFactoryForTest(previous);
  }
  const { drawing2D, drawing2DStatus, drawing2DError } = useViewerStore.getState();
  return { drawing: drawing2D, status: drawing2DStatus, error: drawing2DError };
}

async function drawingFor(scene: Scene = {}): Promise<Drawing2D> {
  const { drawing } = await runDrawing(scene);
  assert.ok(drawing, 'a drawing was published');
  return drawing;
}

const entityIds = (d: Drawing2D) => new Set(d.lines.map((l) => l.entityId));

describe('IfcAnnotation linework in the plan (#12725)', () => {
  it('keeps a curve-only annotation inside the view-depth slab', async () => {
    const drawing = await drawingFor();
    const line = drawing.lines.find((l) => l.entityId === IN_SLAB);
    assert.ok(line, `the annotation line is drawn; entities ${JSON.stringify([...entityIds(drawing)])}`);
    assert.deepEqual(line.line, { start: { x: 10, y: -2 }, end: { x: 11, y: -2 } });
  });

  it('still culls annotations outside the slab', async () => {
    const ids = entityIds(await drawingFor());
    assert.ok(!ids.has(TOO_DEEP), 'beyond the view depth');
    assert.ok(!ids.has(ABOVE_CUT), 'above the cut');
  });

  it('still drops a non-annotation symbol nothing cuts', async () => {
    assert.ok(!entityIds(await drawingFor()).has(NOT_ANNOTATION));
  });

  it('drops an annotation hidden by id while the wall stays drawn', async () => {
    const ids = entityIds(await drawingFor({ hidden: new Set([IN_SLAB]) }));
    assert.ok(ids.has(WALL), 'the wall is still cut');
    assert.ok(!ids.has(IN_SLAB), 'the hidden annotation is not drawn');
  });

  it('drops an annotation isolation leaves out, and one the class toggle hides', async () => {
    const isolated = entityIds(await drawingFor({ isolated: new Set([WALL]) }));
    assert.ok(isolated.has(WALL) && !isolated.has(IN_SLAB), `isolated to the wall; got ${JSON.stringify([...isolated])}`);
    const classOff = entityIds(await drawingFor({ visibility: { ...TYPE_VISIBILITY, ifcAnnotations: false } }));
    assert.ok(classOff.has(WALL) && !classOff.has(IN_SLAB), `annotations toggled off; got ${JSON.stringify([...classOff])}`);
  });

  it('keeps a visible in-slab annotation when the only mesh is hidden', async () => {
    const ids = entityIds(await drawingFor({ hidden: new Set([WALL]) }));
    assert.ok(ids.has(IN_SLAB), `the annotation survives an empty mesh cut; got ${JSON.stringify([...ids])}`);
    assert.ok(!ids.has(WALL), 'the hidden wall is not drawn');
  });

  it('draws a visible in-slab annotation of a model with no mesh at all', async () => {
    const ids = entityIds(await drawingFor({ meshless: true }));
    assert.ok(ids.has(IN_SLAB), `a curve-only model still gets its annotation; got ${JSON.stringify([...ids])}`);
    assert.ok(!ids.has(TOO_DEEP) && !ids.has(NOT_ANNOTATION));
  });

  it('auto-generates plan annotations when the panel opens on an empty mesh set', async () => {
    const ids = entityIds(await drawingFor({ meshless: true, panelVisible: true }));
    assert.ok(ids.has(IN_SLAB), `panel auto-generation must bypass the empty-mesh early return; got ${JSON.stringify([...ids])}`);
    assert.ok(!ids.has(TOO_DEEP) && !ids.has(NOT_ANNOTATION));
  });

  it('draws annotations above Y = 0 on an annotation-only model whose shiftedBounds collapsed to zero', async () => {
    const elevated = symbolic([{ id: IN_SLAB, type: 'IfcAnnotation', worldY: 3, x0: 10 }]);
    const ids = entityIds(await drawingFor({ meshless: true, zeroBounds: true, flat: elevated, panelVisible: true }));
    assert.ok(ids.has(IN_SLAB), `elevated annotation must survive zero shiftedBounds; got ${JSON.stringify([...ids])}`);
  });

  it('clears the drawing and reports No visible geometry on an empty mesh set when no plan annotation qualifies', async () => {
    const hiddenAll = await runDrawing({ meshless: true, hidden: new Set([IN_SLAB]) });
    assert.equal(hiddenAll.drawing, null);
    assert.equal(hiddenAll.status, 'error');
    assert.equal(hiddenAll.error, 'No visible geometry');

    const symbolicOff = await runDrawing({ meshless: true, displayOptions: { ...DISPLAY_OPTIONS, useSymbolicRepresentations: false } });
    assert.equal(symbolicOff.drawing, null);
    assert.equal(symbolicOff.status, 'error');
    assert.equal(symbolicOff.error, 'No visible geometry');
  });

  it('keeps annotations out of a vertical section, where their plan-frame points would land in the wrong place', async () => {
    for (const axis of ['front', 'side'] as const) {
      const ids = entityIds(await drawingFor({ plane: { axis, position: 1, flipped: false } }));
      assert.ok(!ids.has(IN_SLAB), `${axis} section drew the annotation: ${JSON.stringify([...ids])}`);
    }
  });

  it('maps non-grid annotations into live horizontal and vertical slab space after RTC convergence and anchor switch without double-transforming grid axes (#15099)', async () => {
    const GRID_AXIS = 14;
    const makeFlatWithGrid = () => {
      const flat = createEmptyFlatSymbolic();
      flat.typeNames = ['IfcWall', 'IfcAnnotation', 'IfcGridAxis'];
      const ti = (t: string) => flat.typeNames.indexOf(t);
      const rows = [
        { id: IN_SLAB, type: 'IfcAnnotation', worldY: 0, pts: [10, -2, 11, -2] },
        { id: TOO_DEEP, type: 'IfcAnnotation', worldY: -5, pts: [20, -2, 21, -2] },
        { id: ABOVE_CUT, type: 'IfcAnnotation', worldY: 2, pts: [30, -2, 31, -2] },
        { id: GRID_AXIS, type: 'IfcGridAxis', worldY: 0, pts: [10, -4, 10, 4] },
      ];
      flat.polyPoints = Float32Array.from(rows.flatMap((r) => r.pts));
      flat.polyStart = Uint32Array.from([0, ...rows.map((_, i) => (i + 1) * 2)]);
      flat.polyOwner = Uint32Array.from(rows.map((r) => r.id));
      flat.polyWorldY = Float32Array.from(rows.map((r) => r.worldY));
      flat.polyFlags = new Uint8Array(rows.length);
      flat.polyType = Uint16Array.from(rows.map((r) => ti(r.type)));
      flat.textOwner = Uint32Array.from([GRID_AXIS]);
      flat.textType = Uint16Array.from([ti('IfcGridAxis')]);
      flat.textContent = ['A'];
      flat.textAlignment = ['center'];
      flat.textX = Float32Array.from([10]);
      flat.textY = Float32Array.from([-4]);
      flat.textWorldY = Float32Array.from([0]);
      flat.textDirX = Float32Array.from([1]);
      flat.textDirY = Float32Array.from([0]);
      flat.textHeight = Float32Array.from([0.4]);
      flat.textTargetPx = Float32Array.from([12]);
      flat.textColor = Float32Array.from([0, 0, 0, 1]);
      return flat;
    };

    const makeCoordInfo = (rtc: { x: number; y: number; z: number }): CoordinateInfo => ({
      originShift: zero,
      wasmRtcOffset: { ...rtc },
      wasmRtcFrame: { ...rtc, needsShift: true },
      originalBounds: { min: zero, max: { x: 2, y: 2, z: 2 } },
      shiftedBounds: { min: zero, max: { x: 2, y: 2, z: 2 } },
      hasLargeCoordinates: true,
    });

    const placementFor = (coordinateInfo: CoordinateInfo | undefined) => ({
      spatialReference: spatialReferenceFromIfc({
        projectedCRS: { id: 1, name: 'EPSG:2056' },
        mapConversion: { id: 2, sourceCRS: 0, targetCRS: 1, eastings: 0, northings: 0, orthogonalHeight: 0, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
        lengthUnitScale: 1,
        coordinateInfo,
      }),
      coordinateInfo,
    });

    const runAnchorSwitch = async (nativeRtc: { x: number; y: number; z: number }) => {
      const sharedRtc = { x: 2_683_000, y: 1_248_000, z: 400 };
      const storeA = {
        source: contiguousSourceBytes(new TextEncoder().encode(`anchorA-${nativeRtc.z}`)),
        spatialHierarchy: undefined,
      } as unknown as IfcDataStore;
      const storeB = {
        source: contiguousSourceBytes(new TextEncoder().encode(`modelB-${nativeRtc.z}`)),
        spatialHierarchy: undefined,
      } as unknown as IfcDataStore;
      const geomA: GeometryResult = {
        meshes: [{ ...wall(), expressId: 101 }], totalVertices: 8, totalTriangles: 12, coordinateInfo: makeCoordInfo(sharedRtc),
      };
      const geomB: GeometryResult = {
        meshes: [wall()], totalVertices: 8, totalTriangles: 12, coordinateInfo: makeCoordInfo(nativeRtc),
      };
      const preB = capturePreAlignment(geomB);
      const modelA: FederatedModel = {
        id: 'a', name: 'anchorA.ifc', ifcDataStore: storeA, geometryResult: geomA,
        visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 1, fileSize: 100, idOffset: 100, maxExpressId: 100,
        loadState: 'complete',
      };
      const modelB: FederatedModel = {
        id: 'b', name: 'modelB.ifc', ifcDataStore: storeB, geometryResult: geomB, preAlignment: preB,
        visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 2, fileSize: 100, idOffset: 0, maxExpressId: 100,
        loadState: 'complete', federationAlignmentStatus: 'same-crs',
      };

      const flatData = makeFlatWithGrid();
      const workerFrames: Array<RtcFrame | undefined> = [];
      const previous = __setOverlayWorkerFactoryForTest(() => {
        const worker = {
          onmessage: null as ((event: { data: unknown }) => void) | null,
          postMessage(request: { id: number; frame?: RtcFrame }) {
            workerFrames.push(request.frame);
            setTimeout(() => worker.onmessage?.({ data: { id: request.id, ok: true, flat: flatData } }), 0);
          },
          terminate() {},
        };
        return worker as unknown as Worker;
      });

      useViewerStore.getState().clearDrawing2D();
      useViewerStore.setState({
        models: new Map([['a', modelA], ['b', modelB]]),
        activeModelId: 'b',
        anchorModelIdOverride: null,
        ifcDataStore: null,
        geometryResult: null,
        loading: false,
        typeVisibility: { ...useViewerStore.getState().typeVisibility, ifcGrid: true },
      } as never);

      // 1. Converge B (live + preAlignment) onto A's shared 2,683,000 RTC frame.
      convergeFederationRtcFrame();
      const convergedB = useViewerStore.getState().models.get('b')!;
      assert.deepEqual(convergedB.nativeCoordinateInfo?.wasmRtcOffset, nativeRtc);
      assert.deepEqual(convergedB.geometryResult?.coordinateInfo.wasmRtcOffset, sharedRtc);

      // 2. Make B the federation anchor via realignFederationModels (B restores from converged preAlignment,
      //    so B stays on sharedRtc while nativeCoordinateInfo remains on nativeRtc).
      useViewerStore.setState({ anchorModelIdOverride: 'b' } as never);
      await realignFederationModels<FederatedModel>({
        models: () => [...useViewerStore.getState().models],
        anchorModelId: 'b',
        anchorModel: useViewerStore.getState().models.get('b')!,
        resolveGeoref: (_id, model) => placementFor(model.geometryResult?.coordinateInfo),
        georefEdits: () => new Map(),
        commit: (patches) => {
          for (const [id, patch] of patches) useViewerStore.getState().updateModel(id, patch);
        },
        isCurrent: () => true,
      });

      const liveB = useViewerStore.getState().models.get('b')!;
      assert.equal(liveB.federationAlignmentStatus, 'anchor');
      assert.equal(liveB.instanceAlignment, undefined);
      assert.deepEqual(liveB.geometryResult?.coordinateInfo.wasmRtcOffset, sharedRtc);
      assert.deepEqual(liveB.nativeCoordinateInfo?.wasmRtcOffset, nativeRtc);

      const liveModels = useViewerStore.getState().models;
      let run: (() => Promise<void>) | null = null;
      function Probe(): null {
        const hook = useDrawingGeneration({
          activeTool: 'select',
          geometryResult: liveB.geometryResult!,
          ifcDataStore: storeB,
          sectionPlane: SECTION_PLANE,
          displayOptions: DISPLAY_OPTIONS,
          typeVisibility: TYPE_VISIBILITY,
          combinedHiddenIds: HIDDEN_IDS,
          combinedIsolatedIds: null,
          computedIsolatedIds: null,
          models: liveModels,
          panelVisible: false,
          drawing: null,
          setDrawing: (d, plane) => { useViewerStore.getState().setDrawing2D(d, plane); },
          setDrawingStatus: (s) => { useViewerStore.getState().setDrawing2DStatus(s); },
          setDrawingProgress: NOOP,
          setDrawingError: (e) => { useViewerStore.getState().setDrawing2DError(e); },
        });
        run = hook.generateDrawing;
        return null;
      }

      let root: Root | null = null;
      let container: HTMLElement | null = null;
      try {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        await act(async () => { root!.render(<Probe />); });
        await act(async () => { await run!(); });
      } finally {
        if (root) await act(async () => root!.unmount());
        container?.remove();
        __setOverlayWorkerFactoryForTest(previous);
        useViewerStore.setState({ models: new Map(), activeModelId: null, anchorModelIdOverride: null } as never);
      }

      const drawing = useViewerStore.getState().drawing2D;
      assert.ok(drawing, 'plan drawing published after B became anchor');
      return { drawing, workerFrames };
    };

    // Case 1: Horizontal RTC delta (+100 m X, equal height 400).
    // Wall lives at [100..102], annotation native x=[10..11] -> live [110..111], grid native x=10 -> live 110 (not 10, not 210).
    const horiz = await runAnchorSwitch({ x: 2_683_100, y: 1_248_000, z: 400 });
    assert.deepEqual(horiz.workerFrames[0], { x: 2_683_100, y: 1_248_000, z: 400, needsShift: true });
    const horizWallXs = horiz.drawing.lines.filter((l) => l.entityId === WALL).flatMap((l) => [l.line.start.x, l.line.end.x]);
    assert.ok(horizWallXs.length > 0 && Math.min(...horizWallXs) >= 100 && Math.max(...horizWallXs) <= 102,
      `cut wall must land in live [100..102], got ${JSON.stringify(horizWallXs)}`);
    const horizLine = horiz.drawing.lines.find((l) => l.entityId === IN_SLAB);
    assert.ok(horizLine, 'in-slab annotation present on horizontal shift');
    assert.deepEqual(horizLine.line, { start: { x: 110, y: -2 }, end: { x: 111, y: -2 } });
    assert.ok(!horiz.drawing.lines.some((l) => l.entityId === TOO_DEEP));
    assert.ok(!horiz.drawing.lines.some((l) => l.entityId === ABOVE_CUT));
    const gridSym = horiz.drawing.gridSymbols?.find((g) => g.entityId === GRID_AXIS);
    assert.ok(gridSym, 'grid axis present on plan drawing');
    assert.equal(gridSym.line.start.x, 110, 'grid axis mapped once into live frame (not 10, not double-transformed 210)');
    assert.equal(gridSym.line.end.x, 110);

    // Case 2: Horizontal + vertical RTC delta (+100 m X, +10 m elevation).
    // Live wall spans y=[10..12] (cut at y=11); native worldY=0 maps to live y=10 (inside [-1.2, 0] slab),
    // while TOO_DEEP (worldY=-5 -> 5) and ABOVE_CUT (worldY=2 -> 12) remain culled.
    const vert = await runAnchorSwitch({ x: 2_683_100, y: 1_248_000, z: 410 });
    assert.deepEqual(vert.workerFrames[0], { x: 2_683_100, y: 1_248_000, z: 410, needsShift: true });
    const vertLine = vert.drawing.lines.find((l) => l.entityId === IN_SLAB);
    assert.ok(vertLine, 'vertical RTC delta must shift annotation worldY into the live view-depth slab instead of culling it');
    assert.deepEqual(vertLine.line, { start: { x: 110, y: -2 }, end: { x: 111, y: -2 } });
    assert.ok(!vert.drawing.lines.some((l) => l.entityId === TOO_DEEP), 'too-deep annotation still culled after vertical shift');
    assert.ok(!vert.drawing.lines.some((l) => l.entityId === ABOVE_CUT), 'above-cut annotation still culled after vertical shift');
    const vertGrid = vert.drawing.gridSymbols?.find((g) => g.entityId === GRID_AXIS);
    assert.ok(vertGrid, 'grid axis present after vertical shift');
    assert.equal(vertGrid.line.start.x, 110);
  });

  it('keeps geometry, non-grid annotations, and grid axes on one placement when a live move happens mid-cut (#15099)', async () => {
    const GRID_AXIS = 14;
    const flatData = createEmptyFlatSymbolic();
    flatData.typeNames = ['IfcWall', 'IfcAnnotation', 'IfcGridAxis'];
    const ti = (t: string) => flatData.typeNames.indexOf(t);
    const rows = [
      { id: IN_SLAB, type: 'IfcAnnotation', worldY: 0, pts: [10, -2, 11, -2] },
      { id: GRID_AXIS, type: 'IfcGridAxis', worldY: 0, pts: [10, -4, 10, 4] },
    ];
    flatData.polyPoints = Float32Array.from(rows.flatMap((r) => r.pts));
    flatData.polyStart = Uint32Array.from([0, 2, 4]);
    flatData.polyOwner = Uint32Array.from(rows.map((r) => r.id));
    flatData.polyWorldY = Float32Array.from(rows.map((r) => r.worldY));
    flatData.polyFlags = new Uint8Array(rows.length);
    flatData.polyType = Uint16Array.from(rows.map((r) => ti(r.type)));
    flatData.textOwner = Uint32Array.from([GRID_AXIS]);
    flatData.textType = Uint16Array.from([ti('IfcGridAxis')]);
    flatData.textContent = ['A'];
    flatData.textAlignment = ['center'];
    flatData.textX = Float32Array.from([10]);
    flatData.textY = Float32Array.from([-4]);
    flatData.textWorldY = Float32Array.from([0]);
    flatData.textDirX = Float32Array.from([1]);
    flatData.textDirY = Float32Array.from([0]);
    flatData.textHeight = Float32Array.from([0.4]);
    flatData.textTargetPx = Float32Array.from([12]);
    flatData.textColor = Float32Array.from([0, 0, 0, 1]);

    const storeB = {
      source: contiguousSourceBytes(new TextEncoder().encode('mid-cut-placement-15099')),
      spatialHierarchy: undefined,
    } as unknown as IfcDataStore;
    const geomB: GeometryResult = {
      meshes: [wall()], totalVertices: 8, totalTriangles: 12,
      coordinateInfo: structuredClone(geometry.coordinateInfo),
    };
    const modelB: FederatedModel = {
      id: 'b', name: 'modelB.ifc', ifcDataStore: storeB, geometryResult: geomB,
      visible: true, collapsed: false, schemaVersion: 'IFC4', loadedAt: 1, fileSize: 100, idOffset: 0, maxExpressId: 100,
      loadState: 'complete',
    };

    const previous = __setOverlayWorkerFactoryForTest(() => {
      const worker = {
        onmessage: null as ((event: { data: unknown }) => void) | null,
        postMessage(request: { id: number }) {
          setTimeout(() => worker.onmessage?.({ data: { id: request.id, ok: true, flat: flatData } }), 0);
        },
        terminate() {},
      };
      return worker as unknown as Worker;
    });

    useViewerStore.getState().clearDrawing2D();
    useViewerStore.setState({
      models: new Map([['b', modelB]]),
      activeModelId: 'b',
      ifcDataStore: null,
      geometryResult: null,
      loading: false,
      typeVisibility: { ...useViewerStore.getState().typeVisibility, ifcGrid: true },
    } as never);

    // Sub-case A: imperative cut with no drawing view open (panelVisible: false). The cut the move interrupts is not
    // published (mixed: wall=[0..2], annotation=[10..11], grid=35); it is cut again at the new placement (#15204).
    const imperativePublished: Drawing2D[] = [];
    let imperativeMoved = false;
    let runImperative: (() => Promise<void>) | null = null;
    function ImperativeProbe(): null {
      const hook = useDrawingGeneration({
        activeTool: 'select',
        geometryResult: geomB,
        placeGeometry: () => placedViewGeometry(geomB),
        ifcDataStore: storeB,
        sectionPlane: SECTION_PLANE,
        displayOptions: DISPLAY_OPTIONS,
        typeVisibility: TYPE_VISIBILITY,
        combinedHiddenIds: HIDDEN_IDS,
        combinedIsolatedIds: null,
        computedIsolatedIds: null,
        models: useViewerStore.getState().models,
        panelVisible: false,
        drawing: null,
        setDrawing: (d, plane) => {
          if (d) imperativePublished.push(d);
          useViewerStore.getState().setDrawing2D(d, plane);
        },
        setDrawingStatus: (s) => { useViewerStore.getState().setDrawing2DStatus(s); },
        setDrawingProgress: (prog) => {
          if (!imperativeMoved && prog >= 20) {
            imperativeMoved = true;
            useViewerStore.getState().openReposition(['b']);
            useViewerStore.getState().previewModelTranslation([25, 0, 0]);
          }
        },
        setDrawingError: (e) => { useViewerStore.getState().setDrawing2DError(e); },
      });
      runImperative = hook.generateDrawing;
      return null;
    }

    let root: Root | null = null;
    let container: HTMLElement | null = null;
    try {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root!.render(<ImperativeProbe />); });
      // Outside act: the second attempt needs the render the move causes, and act holds renders back until it ends.
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
      await runImperative!();
    } finally {
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
      if (root) await act(async () => root!.unmount());
      container?.remove();
      useViewerStore.getState().closeReposition();
      useViewerStore.getState().clearDrawing2D();
    }

    assert.equal(imperativeMoved, true, 'imperative cut saw mid-cut live translation preview');
    assert.equal(imperativePublished.length, 1, 'only the cut made at the new placement is published');
    const [imperative] = imperativePublished;
    const imperativeWallXs = imperative.lines.filter((l) => l.entityId === WALL).flatMap((l) => [l.line.start.x, l.line.end.x]);
    assert.deepEqual([Math.min(...imperativeWallXs), Math.max(...imperativeWallXs)], [25, 27]);
    assert.equal(imperative.lines.find((l) => l.entityId === IN_SLAB)?.line.start.x, 35);
    assert.equal(imperative.gridSymbols?.find((g) => g.entityId === GRID_AXIS)?.line.start.x, 35);

    // Sub-case B: open panel (panelVisible: true, mirroring DrawingGenerationActive's placedViewGeometry).
    const published: Drawing2D[] = [];
    let movedMidCut = false;
    let resolveSettled: (() => void) | null = null;
    const settled = new Promise<void>((resolve) => { resolveSettled = resolve; });

    function Probe(): null {
      // Mirrors DrawingGenerationActive: re-derives placed geometry whenever modelPlacement changes.
      const placement = useViewerStore((s) => s.modelPlacement);
      const liveModels = useViewerStore((s) => s.models);
      const placedGeom = useMemo(() => {
        void placement;
        return placedViewGeometry(geomB);
      }, [placement]);
      useDrawingGeneration({
        activeTool: 'select',
        geometryResult: placedGeom,
        ifcDataStore: storeB,
        sectionPlane: SECTION_PLANE,
        displayOptions: DISPLAY_OPTIONS,
        typeVisibility: TYPE_VISIBILITY,
        combinedHiddenIds: HIDDEN_IDS,
        combinedIsolatedIds: null,
        computedIsolatedIds: null,
        models: liveModels,
        panelVisible: true,
        drawing: null,
        setDrawing: (d, plane) => {
          if (d) {
            published.push(d);
            if (movedMidCut) resolveSettled?.();
          }
          useViewerStore.getState().setDrawing2D(d, plane);
        },
        setDrawingStatus: (s) => { useViewerStore.getState().setDrawing2DStatus(s); },
        setDrawingProgress: (prog) => {
          // Trigger a live move once mid-cut (after placeDrawingSymbolicLines, before drawingWithGrid).
          if (!movedMidCut && prog >= 20) {
            movedMidCut = true;
            useViewerStore.getState().openReposition(['b']);
            useViewerStore.getState().previewModelTranslation([25, 0, 0]);
          }
        },
        setDrawingError: (e) => { useViewerStore.getState().setDrawing2DError(e); },
      });
      return null;
    }

    root = null;
    container = null;
    try {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      await act(async () => { root!.render(<Probe />); });
      await act(async () => {
        await Promise.race([settled, new Promise<void>((resolve) => setTimeout(resolve, 600))]);
      });
    } finally {
      if (root) await act(async () => root!.unmount());
      container?.remove();
      __setOverlayWorkerFactoryForTest(previous);
      useViewerStore.getState().closeReposition();
      useViewerStore.setState({ models: new Map(), activeModelId: null } as never);
    }

    assert.equal(movedMidCut, true, 'live translation preview fired mid-cut');
    assert.ok(published.length >= 1, 'a consistent drawing was published after the mid-cut move');
    for (const d of published) {
      const wallXs = d.lines.filter((l) => l.entityId === WALL).flatMap((l) => [l.line.start.x, l.line.end.x]);
      const ann = d.lines.find((l) => l.entityId === IN_SLAB);
      const grid = d.gridSymbols?.find((g) => g.entityId === GRID_AXIS);
      assert.ok(wallXs.length > 0 && ann && grid, 'wall, annotation, and grid all present');
      const wallMinX = Math.min(...wallXs);
      assert.equal(ann.line.start.x - wallMinX, 10, 'annotation never lags behind cut wall');
      assert.equal(grid.line.start.x - wallMinX, 10, 'grid never jumps ahead of cut wall/annotation');
    }
    const finalDrawing = published[published.length - 1];
    const finalWallXs = finalDrawing.lines.filter((l) => l.entityId === WALL).flatMap((l) => [l.line.start.x, l.line.end.x]);
    assert.equal(Math.min(...finalWallXs), 25, 'final wall cut reflects the live +25 m move');
    assert.equal(Math.max(...finalWallXs), 27);
    assert.deepEqual(finalDrawing.lines.find((l) => l.entityId === IN_SLAB)?.line, { start: { x: 35, y: -2 }, end: { x: 36, y: -2 } });
    assert.equal(finalDrawing.gridSymbols?.find((g) => g.entityId === GRID_AXIS)?.line.start.x, 35);
  });
});
