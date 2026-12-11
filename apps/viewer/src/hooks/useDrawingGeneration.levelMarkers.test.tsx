/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Storey level markers on vertical sections through `useDrawingGeneration`,
 * including cache-reopened models where `spatialHierarchy` is absent or has an
 * empty `storeyElevations` map (rebuilt without STEP source attributes).
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IfcTypeEnum } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { contiguousSourceBytes, type IfcDataStore } from '@ifc-lite/parser';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { drawingFitBounds } from '@/lib/drawing/fit-bounds';
import { useDrawingGeneration } from './useDrawingGeneration.js';
import { drawingWithLevelMarkers } from './drawingLevelMarkers.js';

const FRONT_SECTION = { axis: 'front' as const, position: 50, flipped: false };
const DISPLAY_OPTIONS = {
  showHiddenLines: false,
  useSymbolicRepresentations: false,
  show3DOverlay: false,
  scale: 100,
  showConstructionProjection: false,
};
const TYPE_VISIBILITY = {
  spaces: true,
  spatialZones: true,
  openings: true,
  virtualElements: true,
  site: true,
  ifcAnnotations: true,
};
const HIDDEN_IDS = new Set<number>();
const NOOP = () => {};

let root: Root | null = null;
let container: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
  useViewerStore.setState({ geometryResult: null, ifcDataStore: null, models: new Map(), mutationViews: new Map() });
});

function wallMesh(): MeshData {
  // Wall spanning x: 0..10, y: 0..8, z: -1..1 (cut at z = 0 for position 50%).
  const [x0, y0, z0, x1, y1, z1] = [0, 0, -1, 10, 8, 1];
  const positions = new Float32Array([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  return {
    expressId: 1,
    ifcType: 'IFCWALL',
    modelIndex: 0,
    geometryClass: 0,
    positions,
    normals: new Float32Array(positions.length),
    indices: new Uint32Array([
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
      0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
    ]),
    color: [0.5, 0.5, 0.5, 1],
  };
}

function geometry(originShiftY = 100): GeometryResult {
  return {
    meshes: [wallMesh()],
    totalVertices: 8,
    totalTriangles: 12,
    coordinateInfo: {
      originShift: { x: 0, y: originShiftY, z: 0 },
      originalBounds: { min: { x: 0, y: originShiftY, z: -1 }, max: { x: 10, y: originShiftY + 8, z: 1 } },
      shiftedBounds: { min: { x: 0, y: 0, z: -1 }, max: { x: 10, y: 8, z: 1 } },
      hasLargeCoordinates: false,
    },
  };
}

interface RawEntity {
  type: string;
  attributes: unknown[];
}

function buildStore(options: {
  withHierarchy: 'full' | 'empty' | 'absent';
  unitScale?: number;
  useEntitiesFallback?: boolean;
  namePrefix?: string;
}): IfcDataStore {
  const unitScale = options.unitScale ?? 1;
  const [ground, first, roof] = ['Ground', 'First', 'Roof'].map((name) => `${options.namePrefix ?? ''}${name}`);
  const inv = 1 / unitScale;
  // Building placed at Z = 100 m; storeys at local Z = 0 m, 3.1 m, 6.2 m (last has null Elevation).
  const raw = new Map<number, RawEntity>([
    [10, { type: 'IFCCARTESIANPOINT', attributes: [[0, 0, 100 * inv]] }],
    [11, { type: 'IFCAXIS2PLACEMENT3D', attributes: [10, null, null] }],
    [12, { type: 'IFCLOCALPLACEMENT', attributes: [null, 11] }],
    [20, { type: 'IFCCARTESIANPOINT', attributes: [[0, 0, 0]] }],
    [21, { type: 'IFCAXIS2PLACEMENT3D', attributes: [20, null, null] }],
    [22, { type: 'IFCLOCALPLACEMENT', attributes: [12, 21] }],
    [23, { type: 'IFCBUILDINGSTOREY', attributes: ['g0', null, ground, null, null, 22, null, null, null, 0] }],
    [30, { type: 'IFCCARTESIANPOINT', attributes: [[0, 0, 3.1 * inv]] }],
    [31, { type: 'IFCAXIS2PLACEMENT3D', attributes: [30, null, null] }],
    [32, { type: 'IFCLOCALPLACEMENT', attributes: [12, 31] }],
    [33, { type: 'IFCBUILDINGSTOREY', attributes: ['g1', null, first, null, null, 32, null, null, null, 3.1 * inv] }],
    [40, { type: 'IFCCARTESIANPOINT', attributes: [[0, 0, 6.2 * inv]] }],
    [41, { type: 'IFCAXIS2PLACEMENT3D', attributes: [40, null, null] }],
    [42, { type: 'IFCLOCALPLACEMENT', attributes: [12, 41] }],
    [43, { type: 'IFCBUILDINGSTOREY', attributes: ['g2', null, roof, null, null, 42, null, null, null, null] }],
  ]);

  const names = new Map<number, string>([[23, ground], [33, first], [43, roof]]);
  const storeyIds = [23, 33, 43];
  const byType = new Map<string, number[]>(options.useEntitiesFallback ? [] : [['IFCBUILDINGSTOREY', storeyIds]]);
  const storeyElevations = options.withHierarchy === 'full'
    ? new Map<number, number>([[23, 0], [33, 3.1], [43, 6.2]])
    : new Map<number, number>();

  const store = {
    source: contiguousSourceBytes(new Uint8Array(0)),
    ...(options.useEntitiesFallback ? { sourceKind: 'tabular' as const } : {}),
    lengthUnitScale: options.unitScale,
    entityIndex: { byId: new Map(), byType },
    entities: {
      expressId: storeyIds,
      getName: (id: number) => names.get(id) ?? '',
      getTypeName: (id: number) => (names.has(id) ? 'IfcBuildingStorey' : 'Unknown'),
      getByType: (type: IfcTypeEnum) => (type === IfcTypeEnum.IfcBuildingStorey ? storeyIds : []),
    },
    getEntity: (id: number) => raw.get(id) ?? null,
    ...(options.withHierarchy === 'absent'
      ? {}
      : {
          spatialHierarchy: {
            project: { expressId: 1, type: IfcTypeEnum.IfcProject, name: 'P', children: [], elements: [] },
            byStorey: new Map(),
            byBuilding: new Map(),
            bySite: new Map(),
            bySpace: new Map(),
            storeyElevations,
            storeyHeights: new Map(),
            elementToStorey: new Map(),
            getStoreyElements: () => [],
            getStoreyForElement: () => null,
            getContainingSpace: () => null,
            getPath: () => [],
          },
        }),
  };
  return store as unknown as IfcDataStore;
}

async function runGeneration(
  store: IfcDataStore,
  mutationView?: MutablePropertyView,
  models?: Map<string, { id: string; name: string; ifcDataStore: IfcDataStore; visible: boolean }>,
): Promise<Drawing2D> {
  if (root) {
    await act(async () => root!.unmount());
    root = null;
    container?.remove();
    container = null;
  }
  const publications: Drawing2D[] = [];
  const ownerId = models ? [...models.keys()].find((id) => models.get(id)?.ifcDataStore === store) ?? 'legacy' : 'legacy';
  act(() => {
    useViewerStore.setState({
      geometryResult: geometry(100),
      ifcDataStore: store,
      models: (models ?? new Map()) as ReturnType<typeof useViewerStore.getState>['models'],
      mutationViews: mutationView ? new Map([[ownerId, mutationView]]) : new Map(),
    });
  });
  let run: (() => Promise<void>) | null = null;
  function Probe(): null {
    const geometryResult = useViewerStore((state) => state.geometryResult);
    const ifcDataStore = useViewerStore((state) => state.ifcDataStore);
    const models = useViewerStore((state) => state.models);
    const hook = useDrawingGeneration({
      activeTool: 'select',
      geometryResult,
      ifcDataStore,
      sectionPlane: FRONT_SECTION,
      displayOptions: DISPLAY_OPTIONS,
      typeVisibility: TYPE_VISIBILITY,
      combinedHiddenIds: HIDDEN_IDS,
      combinedIsolatedIds: null,
      computedIsolatedIds: null,
      models,
      panelVisible: true,
      drawing: null,
      setDrawing: (d) => { if (d) publications.push(d); },
      setDrawingStatus: NOOP,
      setDrawingProgress: NOOP,
      setDrawingError: NOOP,
    });
    run = hook.generateDrawing;
    return null;
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<Probe />));
  await act(async () => { await run!(); });
  assert.ok(publications.length > 0, 'expected useDrawingGeneration to publish a drawing');
  return publications[publications.length - 1];
}

describe('useDrawingGeneration level markers on cache-reopened stores (#12707)', () => {
  it('emits identical level markers when spatialHierarchy is absent as when it is populated', async () => {
    const withHierarchy = await runGeneration(buildStore({ withHierarchy: 'full' }));
    const withoutHierarchy = await runGeneration(buildStore({ withHierarchy: 'absent' }));
    assert.deepEqual(
      withoutHierarchy.levelMarkers?.map((m) => [m.label, Number(m.y.toFixed(6))]),
      [['Ground ±0.00', 0], ['First +3.10', 3.1], ['Roof +6.20', 6.2]],
    );
    assert.deepEqual(withoutHierarchy.levelMarkers, withHierarchy.levelMarkers);
  });

  it('falls back to tabular effective entities and respects project lengthUnitScale when storeyElevations is empty', async () => {
    const mm = await runGeneration(buildStore({
      withHierarchy: 'empty',
      unitScale: 0.001,
      useEntitiesFallback: true,
    }));
    assert.deepEqual(
      mm.levelMarkers?.map((m) => [m.label, Number(m.y.toFixed(6))]),
      [['Ground ±0.00', 0], ['First +3100.00', 3.1], ['Roof +6200.00', 6.2]],
    );
  });

  it('omits tombstoned storeys when enumerating effective entities without spatialHierarchy', async () => {
    const view = new MutablePropertyView(null, 'legacy');
    view.deleteEntity(33);
    const out = await runGeneration(buildStore({ withHierarchy: 'absent' }), view);
    assert.deepEqual(
      out.levelMarkers?.map((m) => [m.label, Number(m.y.toFixed(6))]),
      [['Ground ±0.00', 0], ['Roof +6.20', 6.2]],
    );
  });

  it('uses the effective Elevation mutation for marker labels while keeping placement line height separate', async () => {
    const view = new MutablePropertyView(null, 'legacy');
    view.setPositionalAttribute(33, 9, 4.5);
    const out = await runGeneration(buildStore({ withHierarchy: 'full' }), view);
    assert.deepEqual(
      out.levelMarkers?.map((m) => [m.label, Number(m.y.toFixed(6))]),
      [['Ground ±0.00', 0], ['First +4.50', 3.1], ['Roof +6.20', 6.2]],
    );
  });

  it('labels a null-Elevation storey at its edited placement height, not the parse-time one', async () => {
    const moved = new MutablePropertyView(null, 'legacy');
    moved.setPositionalAttribute(40, 0, [0, 0, 7.5]);
    const chainEdit = await runGeneration(buildStore({ withHierarchy: 'full' }), moved);
    assert.deepEqual(
      chainEdit.levelMarkers?.map((m) => [m.label, Number(m.y.toFixed(6))]),
      [['Ground ±0.00', 0], ['First +3.10', 3.1], ['Roof +7.50', 7.5]],
    );
    const repointed = new MutablePropertyView(null, 'legacy');
    repointed.setPositionalAttribute(43, 5, '#32');
    const placementEdit = await runGeneration(buildStore({ withHierarchy: 'full' }), repointed);
    assert.deepEqual(
      placementEdit.levelMarkers?.map((m) => [m.label, Number(m.y.toFixed(6))]),
      [['Ground ±0.00', 0], ['First +3.10', 3.1], ['Roof +3.10', 3.1]],
    );
  });

  it('anchors markers to the framed building, so detached objects on either side stay out of Fit', () => {
    const rect = (x0: number, y0: number, x1: number, y1: number) =>
      [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    const detached = (entityId: number, x: number) => ({
      line: { start: { x, y: 0 }, end: { x: x + 1, y: 1 } }, category: 'projection', visibility: 'visible',
      entityId, ifcType: 'IfcBuildingElementProxy', modelIndex: 0,
    });
    const drawing = {
      config: { plane: { axis: 'z', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: false, creaseAngle: 30, scale: 100 },
      cutPolygons: [{ polygon: { outer: rect(0, 0, 10, 8), holes: [] }, entityId: 1, ifcType: 'IfcWall', modelIndex: 0, isCut: true }],
      lines: [detached(2, -101), detached(3, 100)],
      projectionPolygons: [],
      bounds: { min: { x: -101, y: 0 }, max: { x: 101, y: 8 } },
    } as unknown as Drawing2D;
    const marked = drawingWithLevelMarkers(drawing, buildStore({ withHierarchy: 'full' }), geometry(100));
    assert.equal(marked.levelMarkers?.length, 3);
    for (const marker of marked.levelMarkers ?? []) {
      assert.equal(marker.line.end.x, 10, 'datum ends at the framed building, not the detached object at x=101');
      assert.ok(marker.line.start.x > -1, `datum starts beside the building, got ${marker.line.start.x}`);
    }
    const fit = drawingFitBounds(marked);
    assert.equal(fit.max.x, 10);
    assert.ok(fit.min.x > -5, `Fit must not reach the detached object at x=-101, got min.x ${fit.min.x}`);
  });

  it('anchors markers outside a nearby design-grid axis, not a far site axis (#12776)', () => {
    const rect = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 8 }, { x: 0, y: 8 }];
    const axis = (entityId: number, x: number) => ({
      entityId, tag: String(entityId), tagHeight: 0.3,
      line: { start: { x, y: 0 }, end: { x, y: 8 } }, bubbles: [{ center: { x, y: 8.4 }, radius: 0.4 }],
    });
    const drawing = {
      config: { plane: { axis: 'z', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: false, creaseAngle: 30, scale: 100 },
      cutPolygons: [{ polygon: { outer: rect, holes: [] }, entityId: 1, ifcType: 'IfcWall', modelIndex: 0, isCut: true }],
      lines: [],
      projectionPolygons: [],
      gridSymbols: [axis(10, -1), axis(11, 12), axis(12, -80)],
      bounds: { min: { x: -80.4, y: 0 }, max: { x: 12.4, y: 8.8 } },
    } as unknown as Drawing2D;
    const marked = drawingWithLevelMarkers(drawing, buildStore({ withHierarchy: 'full' }), geometry(100));
    assert.equal(marked.levelMarkers?.length, 3);
    for (const marker of marked.levelMarkers ?? []) {
      assert.equal(marker.line.end.x, 12.4, 'datum reaches the axis beyond the east facade');
      assert.ok(marker.line.start.x <= -1.4, `datum starts left of the west axis bubble, got ${marker.line.start.x}`);
      assert.ok(marker.line.start.x > -10, `the site axis at x=-80 does not drag the markers out, got ${marker.line.start.x}`);
    }
    assert.ok(drawingFitBounds(marked).min.x > -10, 'Fit stays on the building and its nearby grid');
  });

  it('anchors markers outside a nearby axis whose bubble sits far above the cut, at a taller scene\'s top (#13210)', () => {
    const rect = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 8 }, { x: 0, y: 8 }];
    const drawing = {
      config: { plane: { axis: 'z', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: false, creaseAngle: 30, scale: 100 },
      cutPolygons: [{ polygon: { outer: rect, holes: [] }, entityId: 1, ifcType: 'IfcWall', modelIndex: 0, isCut: true }],
      lines: [],
      projectionPolygons: [],
      // A section's grid line spans the scene's elevation; a 60 m tower elsewhere puts the bubble at 60.4.
      gridSymbols: [{ entityId: 10, tag: 'A', tagHeight: 0.3, line: { start: { x: -1, y: 0 }, end: { x: -1, y: 60 } }, bubbles: [{ center: { x: -1, y: 60.4 }, radius: 0.4 }] }],
      bounds: { min: { x: -1.4, y: 0 }, max: { x: 10, y: 60.8 } },
    } as unknown as Drawing2D;
    const marked = drawingWithLevelMarkers(drawing, buildStore({ withHierarchy: 'full' }), geometry(100));
    assert.equal(marked.levelMarkers?.length, 3);
    for (const marker of marked.levelMarkers ?? []) {
      assert.ok(marker.line.start.x <= -1.4, `datum starts left of the west axis, got ${marker.line.start.x}`);
    }
    assert.ok(drawingFitBounds(marked).max.y < 20, 'Fit does not climb to the bubble at the scene top');
  });

  it('measures the grid reach from the building, so one axis does not chain in the next (#13210)', () => {
    const rect = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 8 }, { x: 0, y: 8 }];
    const axis = (entityId: number, x: number) => ({
      entityId, tag: String(entityId), tagHeight: 0.3,
      line: { start: { x, y: 0 }, end: { x, y: 8 } }, bubbles: [{ center: { x, y: 8.4 }, radius: 0.4 }],
    });
    const drawing = {
      config: { plane: { axis: 'z', position: 0, flipped: false }, projectionDepth: 10, includeHiddenLines: false, creaseAngle: 30, scale: 100 },
      cutPolygons: [{ polygon: { outer: rect, holes: [] }, entityId: 1, ifcType: 'IfcWall', modelIndex: 0, isCut: true }],
      lines: [],
      projectionPolygons: [],
      // x = 12 is within a quarter of the 10 m building; x = 14.5 only within a quarter of the frame grown by it.
      gridSymbols: [axis(10, 12), axis(11, 14.5)],
      bounds: { min: { x: 0, y: 0 }, max: { x: 14.9, y: 8.8 } },
    } as unknown as Drawing2D;
    const marked = drawingWithLevelMarkers(drawing, buildStore({ withHierarchy: 'full' }), geometry(100));
    assert.equal(marked.levelMarkers?.length, 3);
    for (const marker of marked.levelMarkers ?? []) assert.equal(marker.line.end.x, 12.4, 'datum reaches the near axis only');
  });

  it('resolves overlay-created storeys and their placement references on cache-reopened models', async () => {
    const view = new MutablePropertyView(null, 'legacy');
    view.createEntity('IfcBuildingStorey', ['g9', null, 'Mezzanine', null, null, '#32', null, null, null, 4.5]);
    const out = await runGeneration(buildStore({ withHierarchy: 'absent' }), view);
    const mezzanine = out.levelMarkers?.find((m) => m.name === 'Mezzanine');
    assert.ok(mezzanine, `expected overlay-created Mezzanine marker in ${JSON.stringify(out.levelMarkers?.map((m) => m.label))}`);
    assert.equal(mezzanine.label, 'Mezzanine +4.50');
    assert.equal(Number(mezzanine.y.toFixed(6)), 3.1);
  });

  it('skips storey markers when the owning active model is hidden in a federated session', async () => {
    const storeA = buildStore({ withHierarchy: 'full' });
    const storeB = buildStore({ withHierarchy: 'full', namePrefix: 'B-' });
    const hiddenModels = new Map([
      ['model-a', { id: 'model-a', name: 'A', ifcDataStore: storeA, visible: false }],
      ['model-b', { id: 'model-b', name: 'B', ifcDataStore: storeB, visible: true }],
    ]);
    const hiddenOut = await runGeneration(storeA, undefined, hiddenModels);
    assert.equal(hiddenOut.levelMarkers?.length ?? 0, 0, 'hidden active model must not inject its level markers');

    const visibleModels = new Map([
      ['model-a', { id: 'model-a', name: 'A', ifcDataStore: storeA, visible: true }],
      ['model-b', { id: 'model-b', name: 'B', ifcDataStore: storeB, visible: true }],
    ]);
    const visibleOut = await runGeneration(storeA, undefined, visibleModels);
    assert.deepEqual(
      visibleOut.levelMarkers?.map((m) => m.label),
      ['Ground ±0.00', 'First +3.10', 'Roof +6.20'],
      'visible active model must keep its own level markers, not model B\'s',
    );
  });
});
