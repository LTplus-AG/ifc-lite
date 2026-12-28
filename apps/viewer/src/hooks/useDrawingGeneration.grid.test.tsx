/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A mesh-less IfcGridAxis reaches the plan and the vertical section (#12776). The
 * cut-entity gate only keeps entities the cutter produced, so every axis used to be
 * dropped; the grid is now drawn from the symbolic stream's axes and their tag texts.
 *
 * Fixture (viewer Y-up, metres): a 2 m wall (id 1) cut by a plan at y = 1, or by a
 * front section at z = 1, plus symbolic axes supplied through the overlay worker seam.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { contiguousSourceBytes, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { __setOverlayWorkerFactoryForTest } from '@/lib/overlay-parse';
import { createEmptyFlatSymbolic } from '@/lib/overlay-parse/symbolic-flat';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { ZERO_ROTATION } from '@/lib/model-placement/rotation';
import { fixtureModel } from '@/test/store-fixture.js';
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

const AXIS = 20;
const TOP = 'IfcGridAxis';

/** Stream pairs are render (x, z), the plan cutter's frame. Each axis gets its two bubble texts, the glyph then the tag, as the stream writes them. */
function symbolic(owners: Array<{ id: number; type: string; worldY: number; from: [number, number]; via?: Array<[number, number]>; to: [number, number]; tag?: string }>) {
  const flat = createEmptyFlatSymbolic();
  flat.typeNames = ['IfcWall', TOP];
  const typeIndex = (t: string) => flat.typeNames.indexOf(t);
  const courses = owners.map((o) => [o.from, ...(o.via ?? []), o.to]);
  flat.polyPoints = Float32Array.from(courses.flat(2));
  flat.polyStart = Uint32Array.from(courses.reduce((starts, course) => [...starts, starts[starts.length - 1] + course.length], [0]));
  flat.polyOwner = Uint32Array.from(owners.map((o) => o.id));
  flat.polyWorldY = Float32Array.from(owners.map((o) => o.worldY));
  flat.polyFlags = new Uint8Array(owners.length);
  flat.polyType = Uint16Array.from(owners.map((o) => typeIndex(o.type)));
  const texts = owners.filter((o) => o.tag !== undefined).flatMap((o) => [[o, '\u25EF'], [o, o.tag!], [o, '\u25EF'], [o, o.tag!]] as const);
  flat.textContent = texts.map(([, c]) => c);
  flat.textAlignment = texts.map(() => 'center');
  flat.textOwner = Uint32Array.from(texts.map(([o]) => o.id));
  flat.textType = Uint16Array.from(texts.map(([o]) => typeIndex(o.type)));
  const zeros = new Float32Array(texts.length);
  flat.textX = zeros; flat.textY = zeros; flat.textDirX = zeros; flat.textDirY = zeros; flat.textHeight = zeros; flat.textTargetPx = zeros;
  flat.textWorldY = zeros; flat.textColor = new Float32Array(texts.length * 4);
  return flat;
}

const WALL_LINE = { id: WALL, type: 'IfcWall', worldY: 1, from: [0, -1] as [number, number], to: [2, -1] as [number, number] };
/** Along X at render z = 30, 5 m below the plan's cut: far outside any depth slab. */
const PLAN_AXIS = { id: AXIS, type: TOP, worldY: -5, from: [-3, 30] as [number, number], to: [12, 30] as [number, number], tag: 'A' };
/** Along render z, -40..40 at x = 1: it crosses the front section at z = 1 although its centroid is z = 0, outside no slab, and its elevation is -5. */
const CROSSING_AXIS = { id: AXIS, type: TOP, worldY: -5, from: [1, 40] as [number, number], to: [1, -40] as [number, number], tag: '1' };
/** Along X at render z = 30: parallel to the front section, never crossed. */
const PARALLEL_AXIS = { id: AXIS, type: TOP, worldY: 0, from: [-3, 30] as [number, number], to: [12, 30] as [number, number], tag: 'B' };

const FRONT: Plane = { axis: 'front', position: 50, flipped: false };
/** The side section cuts at render x = 1 and draws render z across. */
const SIDE: Plane = { axis: 'side', position: 50, flipped: false };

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
  /** The parsed store as a federated model with this id offset and displayed IFC translation. */
  owner?: { idOffset?: number; translation?: [number, number, number]; visible?: boolean };
  lensHidden?: Set<number>;
  /** The store the stream was parsed from, when the test needs its entities. */
  store?: IfcDataStore;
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
  const flatData = scene.flat ?? symbolic([WALL_LINE]);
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
  const store = scene.store ?? { source: contiguousSourceBytes(new TextEncoder().encode('grid drawing #12776')) } as unknown as IfcDataStore;
  useViewerStore.getState().clearDrawing2D();
  const models = new Map();
  const placements = new Map();
  if (scene.owner) {
    models.set('m', { ...fixtureModel('m', { idOffset: scene.owner.idOffset }), ifcDataStore: store, visible: scene.owner.visible ?? true });
    placements.set('m', { translation: scene.owner.translation ?? [0, 0, 0], rotation: ZERO_ROTATION, locked: false });
  }
  useViewerStore.setState({ models, activeModelId: null, ifcDataStore: store, geometryResult: result, loading: false, modelPlacement: { ...emptyPlacementState(), placements }, lensHiddenIds: scene.lensHidden ?? new Set() } as never);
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

const grid = async (axis: typeof PLAN_AXIS & { via?: Array<[number, number]> }, scene: Scene = {}) => (await drawingFor({ ...scene, flat: symbolic([WALL_LINE, axis]) })).gridSymbols ?? [];

describe('IfcGridAxis in the plan (#12776)', () => {
  it('draws a mesh-less axis with its tag and bubbles beside a normal wall cut', async () => {
    const drawing = await drawingFor({ flat: symbolic([WALL_LINE, PLAN_AXIS]) });
    assert.ok(drawing.lines.some((l) => l.entityId === WALL), 'the wall is still cut');
    const [symbol] = drawing.gridSymbols ?? [];
    assert.ok(symbol, 'the axis is drawn');
    assert.equal(symbol.tag, 'A');
    assert.deepEqual(symbol.line, { start: { x: -3, y: 30 }, end: { x: 12, y: 30 } });
    assert.equal(symbol.bubbles.length, 2);
    assert.ok(drawing.bounds.max.y >= 30 + symbol.bubbles[0].radius, 'the bounds hold the grid');
  });

  it('drops an axis hidden by id, keeping the wall', async () => {
    const hidden = await drawingFor({ flat: symbolic([WALL_LINE, PLAN_AXIS]), hidden: new Set([AXIS]) });
    // Empty, not absent: the drawing still owns the grid, so the annotation overlay does not add the axis back.
    assert.deepEqual(hidden.gridSymbols, []);
    assert.ok(hidden.lines.some((l) => l.entityId === WALL));
  });

  // apps/viewer/AGENTS.md (#8767): the grid is a reference layer, so isolation does not hide it.
  it('keeps the grid when the wall is isolated', async () => {
    const isolated = await drawingFor({ flat: symbolic([WALL_LINE, PLAN_AXIS]), isolated: new Set([WALL]) });
    assert.equal(isolated.gridSymbols?.length, 1);
  });

  it('tests hiding in the global id namespace of the model the grid was parsed from', async () => {
    const owner = { idOffset: 1000 };
    assert.deepEqual(await grid(PLAN_AXIS, { owner, hidden: new Set([AXIS + 1000]) }), []);
    assert.equal((await grid(PLAN_AXIS, { owner, hidden: new Set([AXIS]) })).length, 1);
  });

  it('drops the grid of a hidden model and an axis a lens hides', async () => {
    assert.deepEqual(await grid(PLAN_AXIS, { owner: { visible: false } }), []);
    assert.deepEqual(await grid(PLAN_AXIS, { owner: { idOffset: 1000 }, lensHidden: new Set([AXIS + 1000]) }), []);
  });

  // Hiding a storey hides the IfcGrid it contains, not the axes, which the spatial tree does not list.
  it('drops the axes of a grid hidden by its own id, as the 3D overlay does (#14108)', async () => {
    const bytes = await readFile(new URL('../../../../rust/processing/tests/fixtures/issue_14108_indexed_grid.ifc', import.meta.url));
    const store = await new IfcParser().parseColumnar(new Uint8Array(bytes).buffer, { disableWorkerScan: true });
    const gridId = 80, slabId = 96;
    const axes = [52, 55, 58, 62].map((id, i) => ({ ...PLAN_AXIS, id, from: [-3, 30 + i] as [number, number], to: [12, 30 + i] as [number, number], tag: `T${id}` }));
    const tags = async (hidden: number[], lensHidden: number[] = []) => {
      const { gridSymbols } = await drawingFor({
        flat: symbolic([WALL_LINE, ...axes]), store, owner: { idOffset: 1000 },
        hidden: new Set(hidden.map((id) => id + 1000)), lensHidden: new Set(lensHidden.map((id) => id + 1000)),
      });
      return gridSymbols?.map((symbol) => symbol.tag);
    };
    assert.deepEqual(await tags([slabId]), ['T52', 'T55', 'T58', 'T62']);
    assert.deepEqual(await tags([gridId, slabId]), []);
    assert.deepEqual(await tags([], [gridId]), []);
    assert.deepEqual(await tags([55]), ['T52', 'T58', 'T62']);
  });

  it('moves the grid with its model\'s displayed placement, like the cut meshes', async () => {
    const [symbol] = await grid(PLAN_AXIS, { owner: { translation: [10, -2, 0] } });
    // IFC +10 x and -2 y are render +10 x and +2 z: the plan's (x, z).
    assert.deepEqual(symbol?.line, { start: { x: 7, y: 32 }, end: { x: 22, y: 32 } });
  });

  it('draws one symbol for the same tag at the same place', async () => {
    const twin = { ...PLAN_AXIS, id: AXIS + 1 };
    assert.equal((await drawingFor({ flat: symbolic([WALL_LINE, PLAN_AXIS, twin]) })).gridSymbols?.length, 1);
  });

  // #14579: the axis was drawn as the chord between its ends, with its bubbles beside the chord.
  it('draws a curved axis along its course, with each bubble past the end it has there', async () => {
    const [symbol] = await grid({ ...PLAN_AXIS, from: [0, 30], via: [[0, 34], [10, 34]], to: [10, 30] });
    assert.deepEqual(symbol.line, { start: { x: 0, y: 30 }, end: { x: 10, y: 30 } });
    assert.deepEqual(symbol.via, [{ x: 0, y: 34 }, { x: 10, y: 34 }]);
    assert.deepEqual(symbol.bubbles.map(({ center }) => [center.x, center.y]), [[0, 29.6], [10, 29.6]]);
  });

  it('gives an axis that closes on itself one bubble', async () => {
    const [symbol] = await grid({ ...PLAN_AXIS, from: [0, 30], via: [[5, 35], [10, 30], [5, 25]], to: [0, 30] });
    assert.equal(symbol.bubbles.length, 1);
    assert.equal(symbol.via?.length, 3);
  });

  it('keeps the course of an axis the stream carries twice', async () => {
    const arc = { ...PLAN_AXIS, from: [0, 30] as [number, number], via: [[5, 35]] as Array<[number, number]>, to: [10, 30] as [number, number] };
    const symbols = (await drawingFor({ flat: symbolic([WALL_LINE, arc, arc]) })).gridSymbols;
    assert.deepEqual(symbols?.map(({ line, via }) => [line, via]), [[{ start: { x: 0, y: 30 }, end: { x: 10, y: 30 } }, [{ x: 5, y: 35 }]]]);
  });

  it('draws no grid when the model has none', async () => {
    assert.deepEqual((await drawingFor()).gridSymbols, []);
  });

  it('leaves the grid to the annotation overlay when symbolic representations are off', async () => {
    const drawing = await drawingFor({ flat: symbolic([WALL_LINE, PLAN_AXIS]), displayOptions: { ...DISPLAY_OPTIONS, useSymbolicRepresentations: false } });
    assert.equal(drawing.gridSymbols, undefined);
  });
});

describe('IfcGridAxis in a vertical section (#12776)', () => {
  it('puts a vertical line and a top bubble where the plane crosses an axis whose elevation is far from the cut', async () => {
    const drawing = await drawingFor({ flat: symbolic([WALL_LINE, CROSSING_AXIS]), plane: FRONT });
    const [symbol] = drawing.gridSymbols ?? [];
    assert.ok(symbol, 'the crossing axis is drawn');
    assert.equal(symbol.tag, '1');
    assert.equal(symbol.line.start.x, 1);
    assert.equal(symbol.line.end.x, 1);
    assert.equal(symbol.bubbles.length, 1);
    assert.equal(symbol.bubbles[0].center.x, 1);
    assert.ok(symbol.bubbles[0].center.y > symbol.line.end.y, 'the bubble sits above the line top');
    assert.ok(symbol.line.end.y >= 2, 'the line reaches the top of the cut');
  });

  it('mirrors the crossing on a flipped section', async () => {
    const [symbol] = await grid(CROSSING_AXIS, { plane: { ...FRONT, flipped: true } });
    assert.ok(symbol, 'the crossing axis is drawn');
    assert.equal(symbol.line.start.x, -1);
  });

  it('marks every place a curved axis crosses the plane, and not the crossing of its chord (#14579)', async () => {
    // Its ends lie on one side of the front section at z = 1, its bulge on the other.
    const arc = { ...CROSSING_AXIS, from: [0, -1] as [number, number], via: [[0, 3], [6, 3]] as Array<[number, number]>, to: [6, -1] as [number, number] };
    const symbols = await grid(arc, { plane: FRONT });
    assert.deepEqual(symbols.map((symbol) => symbol.line.start.x).sort((a, b) => a - b), [0, 6]);
  });

  it('draws nothing for an axis that does not cross the plane', async () => {
    assert.deepEqual(await grid(PARALLEL_AXIS, { plane: FRONT }), []);
    assert.deepEqual(await grid({ ...CROSSING_AXIS, from: [1, 90], to: [1, 50] }, { plane: FRONT }), []);
  });

  // The stream's second coordinate is render z itself, not its negation: an axis over z = 0.5..5
  // crosses the front section at z = 1, and its mirror over z = -5..-0.5 does not.
  it('tests the crossing at the render z the stream carries', async () => {
    assert.equal((await grid({ ...CROSSING_AXIS, from: [1, 0.5], to: [1, 5] }, { plane: FRONT })).length, 1);
    assert.deepEqual(await grid({ ...CROSSING_AXIS, from: [1, -5], to: [1, -0.5] }, { plane: FRONT }), []);
  });

  it('places the crossing on a side section at the axis render z, in the frame of the wall cut', async () => {
    const drawing = await drawingFor({ flat: symbolic([WALL_LINE, { ...PARALLEL_AXIS, from: [-3, 0.5], to: [12, 0.5] }]), plane: SIDE });
    const [symbol] = drawing.gridSymbols ?? [];
    assert.ok(symbol, 'the crossing axis is drawn');
    assert.equal(symbol.line.start.x, 0.5);
    const cutXs = drawing.lines.filter((l) => l.entityId === WALL).flatMap((l) => [l.line.start.x, l.line.end.x]);
    assert.ok(cutXs.length > 0, 'the wall is drawn');
    assert.ok(Math.abs(Math.min(...cutXs)) < 1e-6 && Math.abs(Math.max(...cutXs) - 2) < 1e-6, 'the wall spans render z 0..2 in the same frame');
  });
});
