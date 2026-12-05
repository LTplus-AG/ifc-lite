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
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { contiguousSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { __setOverlayWorkerFactoryForTest } from '@/lib/overlay-parse';
import { createEmptyFlatSymbolic } from '@/lib/overlay-parse/symbolic-flat';
import { useDrawingGeneration } from './useDrawingGeneration.js';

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

interface Scene { meshless?: boolean; plane?: Plane; hidden?: Set<number>; isolated?: Set<number> | null; visibility?: typeof TYPE_VISIBILITY }

async function drawingFor(scene: Scene = {}): Promise<Drawing2D> {
  const result = scene.meshless ? { ...geometry, meshes: [], totalVertices: 0, totalTriangles: 0 } : geometry;
  const previous = __setOverlayWorkerFactoryForTest(() => {
    const worker = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage(request: { id: number }) {
        setTimeout(() => worker.onmessage?.({ data: { id: request.id, ok: true, flat: FLAT } }), 0);
      },
      terminate() {},
    };
    return worker as unknown as Worker;
  });
  const store = { source: contiguousSourceBytes(new TextEncoder().encode('annotation drawing #12725')) } as unknown as IfcDataStore;
  useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore: store, geometryResult: result, loading: false } as never);
  const publications: Drawing2D[] = [];
  let run: (() => Promise<void>) | null = null;
  function Probe(): null {
    const hook = useDrawingGeneration({
      activeTool: 'select', geometryResult: result, ifcDataStore: store, sectionPlane: scene.plane ?? SECTION_PLANE, displayOptions: DISPLAY_OPTIONS,
      typeVisibility: scene.visibility ?? TYPE_VISIBILITY, combinedHiddenIds: scene.hidden ?? HIDDEN_IDS, combinedIsolatedIds: scene.isolated ?? null, computedIsolatedIds: null,
      models: new Map(), panelVisible: false, drawing: null,
      setDrawing: (d) => { if (d) publications.push(d); },
      setDrawingStatus: NOOP, setDrawingProgress: NOOP, setDrawingError: NOOP,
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
    await act(async () => { await run!(); });
  } finally {
    if (root) await act(async () => root!.unmount());
    container?.remove();
    __setOverlayWorkerFactoryForTest(previous);
  }
  assert.ok(publications.length > 0, 'a drawing was published');
  return publications.at(-1)!;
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

  it('keeps annotations out of a vertical section, where their plan-frame points would land in the wrong place', async () => {
    for (const axis of ['front', 'side'] as const) {
      const ids = entityIds(await drawingFor({ plane: { axis, position: 1, flipped: false } }));
      assert.ok(!ids.has(IN_SLAB), `${axis} section drew the annotation: ${JSON.stringify([...ids])}`);
    }
  });
});
