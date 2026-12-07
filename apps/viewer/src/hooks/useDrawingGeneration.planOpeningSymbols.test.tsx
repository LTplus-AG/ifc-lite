/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A plan cut draws door swings, not door bodies, on screen and in the SVG and
 * DXF export; the drawing keeps the bodies for tags, snapping and the 3D cap. The headless `generateFloorPlan` did (behind `openingSymbols`);
 * the viewer's own cut never did.
 *
 * Fixture (viewer Y-up, metres): a 6 m wall (id 100, z 0..0.2) holding three
 * doors, as the wasm pipeline emits them (`localToWorld` placement, local X
 * along the wall). Doors 10 (right) and 12 (left) state OperationType on the
 * occurrence; door 11 only on its IfcDoorType (right; the AC20-FZK-Haus shape).
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { exportToDXF, exportToSVG, parseDxf, withoutSymbolizedBodies, type Drawing2D } from '@ifc-lite/drawing-2d';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { settle } from '@/test/render.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { __setOverlayWorkerFactoryForTest } from '@/lib/overlay-parse';
import { createEmptyFlatSymbolic } from '@/lib/overlay-parse/symbolic-flat';
import {
  hasActiveDrawingCanvas,
  isDrawingGenerationPending,
  markActiveDrawingCanvasRendered,
  markActiveDrawingGenerationSettled,
  markActiveDrawingGenerationStarted,
  registerActiveDrawingCanvas,
} from '@/lib/drawing/active-canvas-snapshot';
import { getDefaultDrawing2DState } from '@/store/slices/drawing2DSlice';
import { useDrawingGeneration } from './useDrawingGeneration.js';

function box(expressId: number, ifcType: string, min: [number, number, number], max: [number, number, number], extra: Partial<MeshData> = {}): MeshData {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
    3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2,
  ]);
  return { expressId, ifcType, modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [0.5, 0.5, 0.5, 1], geometryClass: 0, ...extra };
}

const door = (id: number, x: number): MeshData =>
  box(id, 'IfcDoor', [x, 0, 0.1], [x + 0.9, 2.1, 0.2], { localToWorld: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0.2, 0, 0, 0, 1] });

const WALL = 100;
const RIGHT_DOOR = 10;
const LEFT_DOOR = 12;
const TYPED_RIGHT_DOOR = 11;
const geometryResult: GeometryResult = {
  meshes: [box(WALL, 'IfcWall', [0, 0, 0], [6, 2.5, 0.2]), door(RIGHT_DOOR, 1), door(LEFT_DOOR, 2.5), door(TYPED_RIGHT_DOOR, 4)],
  totalTriangles: 48,
  totalVertices: 32,
  coordinateInfo: {
    originShift: { x: 0, y: 0, z: 0 },
    originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 6, y: 2.5, z: 0.2 } },
    shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 6, y: 2.5, z: 0.2 } },
    hasLargeCoordinates: false,
  },
};

const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCDOOR('0Door00000000000000010',$,'Right',$,$,$,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_RIGHT.,$);
#12=IFCDOOR('0Door00000000000000012',$,'Left',$,$,$,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_LEFT.,$);
#11=IFCDOOR('0Door00000000000000011',$,'Typed',$,$,$,$,$,2.1,0.9,$,$,$);
#30=IFCDOORTYPE('0DoorType000000000000030',$,'Type',$,$,$,$,$,$,.DOOR.,.SINGLE_SWING_RIGHT.,.T.,$);
#31=IFCRELDEFINESBYTYPE('0Rel000000000000000031',$,$,$,(#11),#30);
ENDSEC;
END-ISO-10303-21;`;

let runGenerate: (() => Promise<void>) | null = null;
let lastDrawing: Drawing2D | null = null;
let publishCount = 0;

function Harness(): null {
  const sectionPlane = useViewerStore((s) => s.sectionPlane);
  const displayOptions = useViewerStore((s) => s.drawing2DDisplayOptions);
  const models = useViewerStore((s) => s.models);
  const drawing = useViewerStore((s) => s.drawing2D);
  const { generateDrawing } = useDrawingGeneration({
    activeTool: 'select',
    geometryResult,
    ifcDataStore: null,
    sectionPlane,
    displayOptions,
    combinedHiddenIds: new Set<number>(),
    combinedIsolatedIds: null,
    computedIsolatedIds: null,
    models,
    panelVisible: false,
    typeVisibility: { spaces: true, spatialZones: true, openings: true, virtualElements: true, site: true, ifcAnnotations: true },
    drawing,
    setDrawing: (d, plane) => { publishCount++; lastDrawing = d; useViewerStore.getState().setDrawing2D(d, plane); },
    setDrawingStatus: () => {},
    setDrawingProgress: () => {},
    setDrawingError: () => {},
  });
  runGenerate = generateDrawing;
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(async () => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(STEP).buffer, { disableWorkerScan: true });
  useViewerStore.setState({ drawing2DDisplayOptions: getDefaultDrawing2DState().drawing2DDisplayOptions, ifcDataStore: store });
  await settle();
  lastDrawing = null;
  publishCount = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(<Harness />); });
});

afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
  container = null;
});

async function generate(axis: 'down' | 'front', worldPosition: number, max: number): Promise<Drawing2D> {
  await act(async () => {
    useViewerStore.getState().setSectionPlaneAxis(axis);
    useViewerStore.getState().setSectionPlanePosition((worldPosition / max) * 100);
  });
  assert.ok(runGenerate, 'harness rendered');
  await act(async () => { await runGenerate!(); });
  assert.ok(lastDrawing, 'a drawing was produced');
  return lastDrawing;
}

/** Which end of the door its hinge is at: -1 near the lower plan x of the symbol, 1 near the upper. */
function hingeSide(drawing: Drawing2D, id: number): number {
  const symbol = drawing.planSymbols?.find((s) => s.entityId === id);
  assert.ok(symbol, `door ${id} has a plan symbol`);
  const xs = symbol.lines.flatMap((l) => [l.start.x, l.end.x]);
  const params = symbol.symbol.parameters as { hingePoint: { x: number } };
  return Math.sign(params.hingePoint.x - (Math.min(...xs) + Math.max(...xs)) / 2);
}

it('a plan cut draws each door as its stated swing, the type swing when the occurrence states none', async () => {
  const drawing = await generate('down', 1.2, 2.5);
  assert.deepEqual((drawing.planSymbols ?? []).map((s) => s.entityId).sort(), [RIGHT_DOOR, TYPED_RIGHT_DOOR, LEFT_DOOR]);
  assert.equal(hingeSide(drawing, RIGHT_DOOR), -hingeSide(drawing, LEFT_DOOR), 'left and right swings hinge at opposite ends');
  assert.equal(hingeSide(drawing, TYPED_RIGHT_DOOR), hingeSide(drawing, RIGHT_DOOR), 'the type\'s right swing is drawn as right');
  assert.ok(drawing.cutPolygons.some((p) => p.entityId === WALL), 'the wall is still cut');
  const doors = (d: Drawing2D) => [...d.cutPolygons, ...d.lines].filter((p) => [RIGHT_DOOR, TYPED_RIGHT_DOOR, LEFT_DOOR].includes(p.entityId));
  assert.ok(doors(drawing).length > 0, 'the bodies stay for tags, snapping and the 3D cap');
  assert.equal(doors(withoutSymbolizedBodies(drawing)).length, 0, 'a symbolized door is not drawn twice');
});

it('the SVG and DXF export of a plan carry the door swings', async () => {
  const drawing = await generate('down', 1.2, 2.5);
  assert.match(exportToSVG(drawing), /data-symbol="door"/);
  assert.equal(exportToSVG(drawing), exportToSVG(withoutSymbolizedBodies(drawing)), 'the exporter leaves the bodies out itself');
  const dxf = parseDxf(exportToDXF(drawing));
  assert.ok(dxf.entities.some((e) => e.layer === 'IFC-SYMBOLS'), 'DXF has an IFC-SYMBOLS layer');
});

it('a section cut has no plan symbols', async () => {
  const drawing = await generate('front', 0.15, 0.2);
  assert.equal(drawing.planSymbols, undefined);
});

it('lets an authored door symbol win in a federated model when ifcDataStore is null (#12672)', async () => {
  const store = useViewerStore.getState().ifcDataStore!;
  const flat = createEmptyFlatSymbolic();
  flat.typeNames = ['IfcDoor'];
  flat.polyPoints = Float32Array.from([1, 0, 1.9, 0.9]);
  flat.polyStart = Uint32Array.from([0, 2]);
  flat.polyOwner = Uint32Array.from([RIGHT_DOOR]);
  flat.polyWorldY = Float32Array.from([1.2]);
  flat.polyFlags = Uint8Array.from([0]);
  flat.polyType = Uint16Array.from([0]);

  const previous = __setOverlayWorkerFactoryForTest(() => {
    const worker = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage(request: { id: number }) {
        queueMicrotask(() => worker.onmessage?.({ data: { id: request.id, ok: true, flat } }));
      },
      terminate() {},
    };
    return worker as unknown as Worker;
  });

  try {
    const fed = { ...fixtureModel('fed-a'), idOffset: 0, maxExpressId: 200, visible: true, ifcDataStore: store, geometryResult };
    await act(async () => {
      useViewerStore.setState({
        ifcDataStore: null,
        activeModelId: fed.id,
        models: new Map([[fed.id, fed]]),
        loading: false,
        drawing2DDisplayOptions: { ...getDefaultDrawing2DState().drawing2DDisplayOptions, useSymbolicRepresentations: true },
      });
    });
    const drawing = await generate('down', 1.2, 2.5);
    assert.deepEqual(
      (drawing.planSymbols ?? []).map((s) => s.entityId).sort(),
      [TYPED_RIGHT_DOOR, LEFT_DOOR],
      'authored door #10 must not also receive a generated swing',
    );
    assert.ok(
      drawing.lines.some((l) => l.entityId === RIGHT_DOOR),
      'authored door #10 retains its authored symbolic linework in the hybrid drawing',
    );
  } finally {
    __setOverlayWorkerFactoryForTest(previous);
  }
});

it('re-attaches plan symbols when setAttribute changes door OperationType without recutting on unrelated edits (#12672)', async () => {
  const store = useViewerStore.getState().ifcDataStore!;
  useViewerStore.getState().registerMutationView('__legacy__', new MutablePropertyView(store.properties, '__legacy__'));
  const initial = await generate('down', 1.2, 2.5);
  const initialRightSide = hingeSide(initial, RIGHT_DOOR);
  const initialLeftSide = hingeSide(initial, LEFT_DOOR);
  assert.equal(initialRightSide, -initialLeftSide);
  const afterInitialPublishes = publishCount;

  // Unrelated property edit must not trigger a recut or republish.
  await act(async () => {
    useViewerStore.getState().setAttribute('__legacy__', WALL, 'Name', 'RenamedWall');
  });
  await settle();
  assert.equal(publishCount, afterInitialPublishes, 'unrelated attribute edit must not republish or recut');

  // Changing door OperationType flips its swing automatically without a manual regenerate.
  await act(async () => {
    useViewerStore.getState().setAttribute('__legacy__', RIGHT_DOOR, 'OperationType', 'SINGLE_SWING_LEFT');
  });
  await settle();
  assert.ok(lastDrawing, 'updated drawing published');
  assert.equal(hingeSide(lastDrawing, RIGHT_DOOR), initialLeftSide, 'door #10 swing flipped to left after setAttribute');
  assert.equal(publishCount, afterInitialPublishes + 1, 're-attached symbols once without extra churn');

  // If a regeneration is already pending, a metadata refresh must not clear the pending capture gate.
  markActiveDrawingGenerationStarted();
  try {
    await act(async () => {
      useViewerStore.getState().setAttribute('__legacy__', RIGHT_DOOR, 'OperationType', 'SINGLE_SWING_RIGHT');
    });
    await settle();
    assert.equal(isDrawingGenerationPending(), true, 'metadata refresh does not clear pending generation capture gate');
  } finally {
    markActiveDrawingGenerationSettled();
  }
});

it('preserves drawing2DStatus, drawing2DError, and uncapturable state during metadata-only symbol refresh (#12672)', async () => {
  const store = useViewerStore.getState().ifcDataStore!;
  useViewerStore.getState().registerMutationView('__legacy__', new MutablePropertyView(store.properties, '__legacy__'));

  // Re-mount using the exact production setDrawing2D action (as DrawingRuntimeHost wires it).
  let prodGenerate: (() => Promise<void>) | null = null;
  function ProdHarness(): null {
    const sectionPlane = useViewerStore((s) => s.sectionPlane);
    const displayOptions = useViewerStore((s) => s.drawing2DDisplayOptions);
    const models = useViewerStore((s) => s.models);
    const drawing = useViewerStore((s) => s.drawing2D);
    const setDrawing = useViewerStore((s) => s.setDrawing2D);
    const { generateDrawing } = useDrawingGeneration({
      activeTool: 'select',
      geometryResult,
      ifcDataStore: null,
      sectionPlane,
      displayOptions,
      combinedHiddenIds: new Set<number>(),
      combinedIsolatedIds: null,
      computedIsolatedIds: null,
      models,
      panelVisible: false,
      typeVisibility: { spaces: true, spatialZones: true, openings: true, virtualElements: true, site: true, ifcAnnotations: true },
      drawing,
      setDrawing,
      setDrawingStatus: useViewerStore.getState().setDrawing2DStatus,
      setDrawingProgress: () => {},
      setDrawingError: useViewerStore.getState().setDrawing2DError,
    });
    prodGenerate = generateDrawing;
    return null;
  }

  await act(async () => { root!.render(<ProdHarness />); });
  await act(async () => {
    useViewerStore.getState().setSectionPlaneAxis('down');
    useViewerStore.getState().setSectionPlanePosition((1.2 / 2.5) * 100);
  });
  await act(async () => { await prodGenerate!(); });
  const initial = useViewerStore.getState().drawing2D;
  assert.ok(initial, 'initial plan published to store');
  const initialLeftSide = hingeSide(initial, LEFT_DOOR);

  // Register a fake painted canvas so we can observe the capture gate directly.
  const canvas = { width: 100, height: 100, toDataURL: () => 'data:image/png;base64,' } as unknown as HTMLCanvasElement;
  const unregister = registerActiveDrawingCanvas(canvas, initial);
  try {
    // Simulate a subsequent cut failing: earlier drawing remains on screen, status is 'error',
    // error text is preserved, and the stale bitmap is uncapturable.
    markActiveDrawingGenerationStarted();
    useViewerStore.getState().setDrawing2DError('Cut failed');
    markActiveDrawingGenerationSettled();

    const seenStatuses: Array<{ status: string; error: string | null }> = [];
    const unsub = useViewerStore.subscribe((s) => {
      seenStatuses.push({ status: s.drawing2DStatus, error: s.drawing2DError });
    });
    try {
      await act(async () => {
        useViewerStore.getState().setAttribute('__legacy__', RIGHT_DOOR, 'OperationType', 'SINGLE_SWING_LEFT');
      });
      await settle();
    } finally {
      unsub();
    }

    const updated = useViewerStore.getState().drawing2D;
    assert.ok(updated, 'updated drawing remains in store');
    assert.equal(hingeSide(updated, RIGHT_DOOR), initialLeftSide, 'door #10 swing still refreshed');
    assert.equal(useViewerStore.getState().drawing2DStatus, 'error', 'failed cut status must not be overwritten to ready');
    assert.equal(useViewerStore.getState().drawing2DError, 'Cut failed', 'failed cut error message must be preserved');
    assert.ok(
      seenStatuses.every((s) => s.status === 'error' && s.error === 'Cut failed'),
      'drawing2DStatus/drawing2DError must never momentarily flash to ready/null',
    );
    markActiveDrawingCanvasRendered(canvas, updated, true);
    assert.equal(hasActiveDrawingCanvas(), false, 'failed cut must stay uncapturable after metadata refresh');

    // Simulate an in-flight regeneration: status stays 'generating' and capture remains gated.
    markActiveDrawingGenerationStarted();
    useViewerStore.getState().setDrawing2DStatus('generating');
    await act(async () => {
      useViewerStore.getState().setAttribute('__legacy__', RIGHT_DOOR, 'OperationType', 'SINGLE_SWING_RIGHT');
    });
    await settle();
    assert.equal(useViewerStore.getState().drawing2DStatus, 'generating', 'pending cut status must stay generating');
    assert.equal(isDrawingGenerationPending(), true, 'pending capture gate must stay active');
  } finally {
    markActiveDrawingGenerationSettled();
    unregister();
  }
});
