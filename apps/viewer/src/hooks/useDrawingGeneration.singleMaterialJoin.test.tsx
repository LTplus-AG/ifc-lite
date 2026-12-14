/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Two touching walls of one plain `IfcMaterial` join in the viewer's plan cut, as layered walls do
 * (issue #13315). The geometry carries `materialId` only for the layers of a layer set of two or
 * more layers, so the viewer resolves the element's own association from its model (including live
 * `mutationViews`). These run the real hook over parsed STEP and source-less server stores.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { addMaterialLayerSetToStore, addMaterialToStore, assignMaterialInStore, readRelatedLists, resolveAuthoringAnchor } from '@ifc-lite/create';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { ServerEntityIndex, type DataModel } from '@ifc-lite/server-client';
import { useViewerStore } from '../store/index.js';
import { fixtureModel } from '@/test/store-fixture';
import { parseIfcBytes } from '@/test/georef-check-fixture';
import { waitFor } from '@/test/render.js';
import { loadDrawing2DHeavy } from '../lib/drawing/load-drawing-2d-heavy.js';
import { __setOverlayWorkerFactoryForTest } from '../lib/overlay-parse/index.js';
import { createEmptyFlatSymbolic } from '../lib/overlay-parse/symbolic-flat.js';
import { createSectionPlane } from '../lib/section/section-plane-set.js';
import { convertServerDataModel, type ServerParseResult } from '../utils/serverDataModel.js';
import { sourceWatermark } from '../utils/source-watermark.js';
import { usePlanCutDrawing, type PlanCutRequest, type PlanCutResult } from '../components/viewer/plan/usePlanCut.js';
import { useDrawingGeneration } from './useDrawingGeneration.js';
import { useExtraSectionCaps } from './useExtraSectionCaps.js';

await loadDrawing2DHeavy();

const initialStoreState = useViewerStore.getState();
afterEach(() => useViewerStore.setState(initialStoreState, true));

type XZ = [number, number];

/** A vertical prism over the convex plan `footprint` (x, z), from y = 0 to 3. */
function prism(expressId: number, footprint: XZ[], modelIndex = 0, materialId?: number): MeshData {
  const n = footprint.length;
  const positions = new Float32Array([...footprint.flatMap(([x, z]) => [x, 0, z]), ...footprint.flatMap(([x, z]) => [x, 3, z])]);
  const indices: number[] = [];
  for (let i = 1; i + 1 < n; i++) indices.push(0, i + 1, i, n, n + i, n + i + 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, j, n + j, i, n + j, n + i);
  }
  return {
    expressId, ifcType: 'IfcWall', modelIndex, positions, normals: new Float32Array(positions.length),
    indices: new Uint32Array(indices), color: [0.7, 0.7, 0.7, 1], geometryClass: 0,
    ...(materialId !== undefined ? { materialId } : {}),
  } as MeshData;
}

/** Two walls at a mitred L: #1 along x, #2 along z. */
const WALL_1: XZ[] = [[0, 0], [4, 0], [4, 0.2], [0.2, 0.2]];
const WALL_2: XZ[] = [[0, 0], [0.2, 0.2], [0.2, 4], [0, 4]];

/** Two halves of one sliced 0.2 m wall along x: brick outer half + air-gap inner half. */
const SLICE_A: XZ[] = [[0, 0], [4, 0], [4, 0.1], [0, 0.1]];
const SLICE_B: XZ[] = [[0, 0.1], [4, 0.1], [4, 0.2], [0, 0.2]];

const PROJECT = `#90=IFCPROJECT('0000000000000000000090',$,'P',$,$,$,$,$,$);`;
const WALLS = `#1=IFCWALL('0000000000000000000001',$,'A',$,$,$,$,$,$);
#2=IFCWALL('0000000000000000000002',$,'B',$,$,$,$,$,$);`;

function step(body: string): Uint8Array {
  return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${PROJECT}
${body}
ENDSEC;
END-ISO-10303-21;
`);
}

const SERVER_PARSE_RESULT: ServerParseResult = {
  cache_key: 'test',
  metadata: { schema_version: 'IFC4' },
  stats: { total_time_ms: 1, parse_time_ms: 1, geometry_time_ms: 0, total_vertices: 0, total_triangles: 0 },
};

function serverStore(
  entities: Array<{ entity_id: number; type_name: string; has_geometry: boolean }>,
  relationships: DataModel['relationships'],
  materials: DataModel['materials'],
): IfcDataStore {
  const model: DataModel = {
    entities: ServerEntityIndex.fromRows([
      { entity_id: 1000, type_name: 'IFCPROJECT', has_geometry: false },
      ...entities,
    ]),
    propertySets: new Map(),
    quantitySets: new Map(),
    relationships,
    classifications: [],
    materials,
    documents: [],
    spatialHierarchy: {
      nodes: [{ entity_id: 1000, parent_id: 0, level: 0, path: 'P', type_name: 'IFCPROJECT', name: 'P', children_ids: [], element_ids: [] }],
      project_id: 1000,
      element_to_storey: new Map(),
      element_to_building: new Map(),
      element_to_site: new Map(),
      element_to_space: new Map(),
    },
  };
  return convertServerDataModel(model, SERVER_PARSE_RESULT, { size: 1 }, []);
}

interface PlanOptions {
  legacyStore?: IfcDataStore | null;
  mutationViews?: Map<string, MutablePropertyView>;
  useSymbolicRepresentations?: boolean;
}

/** Run the real hook once, over `meshes` seeded against `stores` (or `legacyStore`), and publish its drawing. */
async function plan(
  meshes: MeshData[],
  stores: ReadonlyArray<readonly [IfcDataStore, number]>,
  options: PlanOptions = {},
): Promise<Drawing2D> {
  const { legacyStore = null, mutationViews = new Map<string, MutablePropertyView>(), useSymbolicRepresentations = false } = options;
  useViewerStore.setState({
    models: new Map(stores.map(([store, idOffset], i) => [`m${i}`, { ...fixtureModel(`m${i}`), ifcDataStore: store, idOffset, maxExpressId: sourceWatermark(store) }])),
    activeModelId: stores.length > 0 ? 'm0' : null,
    mutationViews,
  });
  const geometry: GeometryResult = {
    meshes, totalTriangles: meshes.length * 12, totalVertices: meshes.length * 8,
    coordinateInfo: {
      originShift: { x: 0, y: 0, z: 0 },
      originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 3, z: 5 } },
      shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 3, z: 5 } },
      hasLargeCoordinates: false,
    },
  };
  let drawing: Drawing2D | null = null;
  let run: (() => Promise<void>) | null = null;
  function Harness(): null {
    run = useDrawingGeneration({
      activeTool: 'select', geometryResult: geometry, ifcDataStore: legacyStore,
      sectionPlane: { axis: 'down', position: 50, flipped: false },
      displayOptions: { showHiddenLines: false, useSymbolicRepresentations, show3DOverlay: false, scale: 50, showConstructionProjection: false },
      combinedHiddenIds: new Set<number>(), combinedIsolatedIds: null, computedIsolatedIds: null,
      models: new Map(stores.map((_, i) => [`m${i}`, { id: `m${i}`, visible: true }])),
      panelVisible: false,
      typeVisibility: { spaces: true, spatialZones: true, openings: true, virtualElements: true, site: true, ifcAnnotations: true },
      drawing: null, setDrawing: (d) => { drawing = d; },
      setDrawingStatus: () => {}, setDrawingProgress: () => {}, setDrawingError: () => {},
    }).generateDrawing;
    return null;
  }
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  try {
    await act(async () => { root = createRoot(container); root.render(<Harness />); });
    await act(async () => { await run!(); });
    assert.ok(drawing, 'the hook published a drawing');
    return drawing;
  } finally {
    if (root) await act(async () => { root!.unmount(); });
    container.remove();
  }
}

/** The walls' cuts are one region: both polygons stroke an outline that skips the mitre. */
const joined = (drawing: Drawing2D): boolean => drawing.cutPolygons.length === 2 && drawing.cutPolygons.every((p) => p.outline !== undefined);
/** Both walls are cut, and neither strokes a joined outline (the mitre line stays). */
const unjoined = (drawing: Drawing2D): boolean => drawing.cutPolygons.length === 2 && drawing.cutPolygons.every((p) => p.outline === undefined);

const LAYER = (id: number, material: number) => `#${id}=IFCMATERIALLAYER(#${material},0.2,$,$,$,$,$);`;

describe('plan cut joins of walls of one plain material (#13315)', () => {
  const lay = async (body: string) => plan([prism(1, WALL_1), prism(2, WALL_2)], [[await parseIfcBytes(step(`${WALLS}\n${body}`)), 0]]);

  it('joins two walls associated with one IfcMaterial', async () => {
    assert.ok(joined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1,#2),#5);`)));
  });

  it('joins two walls with one-layer IfcMaterialLayerSets of one material', async () => {
    assert.ok(joined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n${LAYER(7, 5)}\n#8=IFCMATERIALLAYERSET((#7),'Single',$);\n#9=IFCRELASSOCIATESMATERIAL('0000000000000000000009',$,$,$,(#1,#2),#8);`)));
  });

  it('joins two walls with one-layer IfcMaterialLayerSetUsage of one material', async () => {
    assert.ok(joined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n${LAYER(7, 5)}\n#8=IFCMATERIALLAYERSET((#7),'Single',$);
#9=IFCMATERIALLAYERSETUSAGE(#8,.AXIS2.,.POSITIVE.,-0.1,$);
#10=IFCRELASSOCIATESMATERIAL('0000000000000000000010',$,$,$,(#1,#2),#9);`)));
  });

  it('joins walls whose material comes from their shared type', async () => {
    assert.ok(joined(await lay(`#3=IFCWALLTYPE('0000000000000000000003',$,'T',$,$,$,$,$,$,.STANDARD.);
#4=IFCRELDEFINESBYTYPE('0000000000000000000004',$,$,$,(#1,#2),#3);
#5=IFCMATERIAL('Brick',$,$);
#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#3),#5);`)));
  });

  it('joins walls with a single-material IfcMaterialProfileSet and keeps joint for multi-material profile set', async () => {
    assert.ok(joined(await lay(`#5=IFCMATERIAL('Steel',$,$);
#6=IFCRECTANGLEPROFILEDEF(.AREA.,'P',$,0.2,3.);
#7=IFCMATERIALPROFILE('p',$,#5,#6,$,$);
#8=IFCMATERIALPROFILESET('S',$,(#7),$);
#9=IFCRELASSOCIATESMATERIAL('0000000000000000000009',$,$,$,(#1,#2),#8);`)));
    assert.ok(unjoined(await lay(`#5=IFCMATERIAL('Steel',$,$);\n#6=IFCMATERIAL('Concrete',$,$);
#7=IFCRECTANGLEPROFILEDEF(.AREA.,'P',$,0.2,3.);
#8=IFCMATERIALPROFILE('a',$,#5,#7,$,$);\n#9=IFCMATERIALPROFILE('b',$,#6,#7,$,$);
#10=IFCMATERIALPROFILESET('S',$,(#8,#9),$);
#11=IFCRELASSOCIATESMATERIAL('0000000000000000000011',$,$,$,(#1,#2),#10);`)));
  });

  it('prefers the occurrence material to its type\'s', async () => {
    // #1 carries its own brick, #2 inherits the type's concrete: two materials, no join.
    assert.ok(unjoined(await lay(`#3=IFCWALLTYPE('0000000000000000000003',$,'T',$,$,$,$,$,$,.STANDARD.);
#4=IFCRELDEFINESBYTYPE('0000000000000000000004',$,$,$,(#1,#2),#3);
#5=IFCMATERIAL('Brick',$,$);
#6=IFCMATERIAL('Concrete',$,$);
#7=IFCRELASSOCIATESMATERIAL('0000000000000000000007',$,$,$,(#1),#5);
#8=IFCRELASSOCIATESMATERIAL('0000000000000000000008',$,$,$,(#3),#6);`)));
  });

  it('keeps the joint between walls of two different materials', async () => {
    assert.ok(unjoined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n#6=IFCMATERIAL('Concrete',$,$);
#7=IFCRELASSOCIATESMATERIAL('0000000000000000000007',$,$,$,(#1),#5);
#8=IFCRELASSOCIATESMATERIAL('0000000000000000000008',$,$,$,(#2),#6);`)));
  });

  it('keeps the joint of walls with multiple material associations', async () => {
    assert.ok(unjoined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n#6=IFCMATERIAL('Render',$,$);
#7=IFCRELASSOCIATESMATERIAL('0000000000000000000007',$,$,$,(#1,#2),#5);
#8=IFCRELASSOCIATESMATERIAL('0000000000000000000008',$,$,$,(#1,#2),#6);`)));
  });

  it('keeps the joint of walls of a material list, whose materials are several', async () => {
    assert.ok(unjoined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n#6=IFCMATERIAL('Mortar',$,$);
#7=IFCMATERIALLIST((#5,#6));
#8=IFCRELASSOCIATESMATERIAL('0000000000000000000008',$,$,$,(#1,#2),#7);`)));
  });

  it('keeps the joint of walls with a partial or unresolved material list', async () => {
    assert.ok(unjoined(await lay(`#5=IFCMATERIAL('Brick',$,$);
#7=IFCMATERIALLIST((#5,$));
#8=IFCRELASSOCIATESMATERIAL('0000000000000000000008',$,$,$,(#1,#2),#7);`)));
    assert.ok(unjoined(await lay(`#5=IFCMATERIAL('Brick',$,$);
#7=IFCMATERIALLIST((#5,#999));
#8=IFCRELASSOCIATESMATERIAL('0000000000000000000008',$,$,$,(#1,#2),#7);`)));
  });

  it('keeps the joint of walls with a constituent set of several materials', async () => {
    assert.ok(unjoined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n#6=IFCMATERIAL('Mortar',$,$);
#7=IFCMATERIALCONSTITUENT('a',$,#5,$,$);
#8=IFCMATERIALCONSTITUENT('b',$,#6,$,$);
#9=IFCMATERIALCONSTITUENTSET('Set',$,(#7,#8));
#10=IFCRELASSOCIATESMATERIAL('0000000000000000000010',$,$,$,(#1,#2),#9);`)));
  });

  it('keeps the line between a brick layer and an air-gap layer in a sliced wall', async () => {
    const store = await parseIfcBytes(step(`#1=IFCWALL('0000000000000000000001',$,'A',$,$,$,$,$,$);
#5=IFCMATERIAL('Brick',$,$);
#7=IFCMATERIALLAYER(#5,0.1,.F.,$,$,$,$);
#8=IFCMATERIALLAYER($,0.1,.T.,$,$,$,$);
#9=IFCMATERIALLAYERSET((#7,#8),'Brick+Air',$);
#10=IFCRELASSOCIATESMATERIAL('0000000000000000000010',$,$,$,(#1),#9);`));
    const drawing = await plan([prism(1, SLICE_A, 0, 5), prism(1, SLICE_B, 0)], [[store, 0]]);
    assert.ok(unjoined(drawing));
  });

  it('keeps the joint when an unsliced air-gap wall meets a plain brick wall', async () => {
    assert.ok(unjoined(await lay(`#5=IFCMATERIAL('Brick',$,$);
#7=IFCMATERIALLAYER(#5,0.1,.F.,$,$,$,$);
#8=IFCMATERIALLAYER($,0.1,.T.,$,$,$,$);
#9=IFCMATERIALLAYERSET((#7,#8),'Brick+Air',$);
#10=IFCRELASSOCIATESMATERIAL('0000000000000000000010',$,$,$,(#1),#9);
#11=IFCRELASSOCIATESMATERIAL('0000000000000000000011',$,$,$,(#2),#5);`)));
  });

  it('keeps the joint of walls with no material', async () => {
    assert.ok(unjoined(await lay('')));
  });

  it('joins a plain-material wall with a matching layer slice of a layered wall in a federated model', async () => {
    const store = await parseIfcBytes(step(`${WALLS}
#5=IFCMATERIAL('Brick',$,$);
#6=IFCMATERIAL('Concrete',$,$);
#7=IFCMATERIALLAYER(#5,0.2,$,$,$,$,$);
#8=IFCMATERIALLAYER(#6,0.2,$,$,$,$,$);
#9=IFCMATERIALLAYERSET((#7,#8),'Composite',$);
#10=IFCRELASSOCIATESMATERIAL('0000000000000000000010',$,$,$,(#1),#5);
#11=IFCRELASSOCIATESMATERIAL('0000000000000000000011',$,$,$,(#2),#9);`));
    const drawing = await plan([prism(1001, WALL_1, 0), prism(1002, WALL_2, 0, 1005)], [[store, 1000]]);
    assert.ok(joined(drawing));
  });

  it('joins walls in legacy single-model mode when models map is empty', async () => {
    const store = await parseIfcBytes(step(`${WALLS}\n#5=IFCMATERIAL('Brick',$,$);\n#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1,#2),#5);`));
    const drawing = await plan([prism(1, WALL_1), prism(2, WALL_2)], [], { legacyStore: store });
    assert.ok(joined(drawing));
  });

  it('tracks live mutationViews edits: breaks join after reassignment and joins overlay-authored walls', async () => {
    const reassignedStore = await parseIfcBytes(step(`${WALLS}
#5=IFCMATERIAL('Brick',$,$);
#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1,#2),#5);`));
    const reassignView = new MutablePropertyView(reassignedStore.properties, 'm0');
    const reassignEditor = new StoreEditor(reassignedStore, reassignView);
    const reassignAnchor = resolveAuthoringAnchor(reassignedStore, reassignView);
    const { materialId: concreteId } = addMaterialToStore(reassignEditor, reassignAnchor, { Name: 'Concrete' });
    assignMaterialInStore(reassignEditor, reassignAnchor, concreteId, [2], readRelatedLists(reassignedStore, 'IfcRelAssociatesMaterial', reassignView));
    const afterReassign = await plan([prism(1, WALL_1), prism(2, WALL_2)], [[reassignedStore, 0]], {
      mutationViews: new Map([['m0', reassignView]]),
    });
    assert.ok(unjoined(afterReassign));

    const authoredStore = await parseIfcBytes(step(''));
    const authoredView = new MutablePropertyView(authoredStore.properties, 'm0');
    const authoredEditor = new StoreEditor(authoredStore, authoredView);
    const authoredAnchor = resolveAuthoringAnchor(authoredStore, authoredView);
    const w1 = authoredEditor.addEntity('IfcWall', ['0000000000000000000101', null, 'AuthA', null, null, null, null, null, null]).expressId;
    const w2 = authoredEditor.addEntity('IfcWall', ['0000000000000000000102', null, 'AuthB', null, null, null, null, null, null]).expressId;
    const { materialId: authoredMat } = addMaterialToStore(authoredEditor, authoredAnchor, { Name: 'Brick' });
    const { layerSetId } = addMaterialLayerSetToStore(authoredEditor, authoredAnchor, {
      MaterialLayers: [{ Material: authoredMat, LayerThickness: 0.2 }],
      LayerSetName: 'Single',
    });
    assignMaterialInStore(authoredEditor, authoredAnchor, layerSetId, [w1, w2], readRelatedLists(authoredStore, 'IfcRelAssociatesMaterial', authoredView));
    const authoredDrawing = await plan([prism(1000 + w1, WALL_1), prism(1000 + w2, WALL_2)], [[authoredStore, 1000]], {
      mutationViews: new Map([['m0', authoredView]]),
    });
    assert.ok(joined(authoredDrawing));
  });

  it('excludes symbolized federated elements in global id space before joining', async () => {
    const store = await parseIfcBytes(step(`${WALLS}
#5=IFCMATERIAL('Brick',$,$);
#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1,#2),#5);`));
    const flat = createEmptyFlatSymbolic();
    flat.typeNames = ['IfcWall'];
    flat.polyPoints = Float32Array.from([0, 0, 4, 0]);
    flat.polyStart = Uint32Array.from([0, 2]);
    flat.polyOwner = Uint32Array.from([1]);
    flat.polyWorldY = Float32Array.from([1.5]);
    flat.polyFlags = new Uint8Array(1);
    flat.polyType = Uint16Array.from([0]);
    const prevWorker = __setOverlayWorkerFactoryForTest(() => {
      const worker = {
        onmessage: null as ((event: { data: unknown }) => void) | null,
        postMessage(request: { id: number }) {
          setTimeout(() => worker.onmessage?.({ data: { id: request.id, ok: true, flat } }), 0);
        },
        terminate() {},
      };
      return worker as unknown as Worker;
    });
    try {
      const drawing = await plan([prism(1001, WALL_1), prism(1002, WALL_2)], [[store, 1000]], {
        useSymbolicRepresentations: true,
      });
      assert.equal(drawing.cutPolygons.length, 1);
      assert.equal(drawing.cutPolygons[0].entityId, 1002);
      assert.equal(drawing.cutPolygons[0].outline, undefined);
    } finally {
      __setOverlayWorkerFactoryForTest(prevWorker);
    }
  });

  it('joins plain IfcMaterial walls on source-less server stores and keeps multi-material sets separate', async () => {
    const baseEntities = [
      { entity_id: 1, type_name: 'IFCWALL', has_geometry: true },
      { entity_id: 2, type_name: 'IFCWALL', has_geometry: true },
    ];
    const singleServer = serverStore(
      [...baseEntities, { entity_id: 5, type_name: 'IFCMATERIAL', has_geometry: false }],
      [
        { rel_type: 'IFCRELASSOCIATESMATERIAL', relating_id: 5, related_id: 1, rel_id: 6 },
        { rel_type: 'IFCRELASSOCIATESMATERIAL', relating_id: 5, related_id: 2, rel_id: 7 },
      ],
      [
        { element_id: 1, association_id: 6, definition_id: 5, member_count: 1, kind: 'IfcMaterial', layer_index: 0, material_name: 'Brick', material_name_present: true, material_id: 5 },
        { element_id: 2, association_id: 7, definition_id: 5, member_count: 1, kind: 'IfcMaterial', layer_index: 0, material_name: 'Brick', material_name_present: true, material_id: 5 },
      ],
    );
    assert.ok(joined(await plan([prism(1, WALL_1), prism(2, WALL_2)], [[singleServer, 0]])));

    const listServer = serverStore(
      [
        ...baseEntities,
        { entity_id: 5, type_name: 'IFCMATERIAL', has_geometry: false },
        { entity_id: 6, type_name: 'IFCMATERIAL', has_geometry: false },
        { entity_id: 7, type_name: 'IFCMATERIALLIST', has_geometry: false },
      ],
      [
        { rel_type: 'IFCRELASSOCIATESMATERIAL', relating_id: 7, related_id: 1, rel_id: 8 },
        { rel_type: 'IFCRELASSOCIATESMATERIAL', relating_id: 7, related_id: 2, rel_id: 9 },
      ],
      [
        { element_id: 1, association_id: 8, definition_id: 7, member_count: 2, kind: 'IfcMaterialList', layer_index: 0, material_name: 'Brick', material_name_present: true, material_id: 5 },
        { element_id: 1, association_id: 8, definition_id: 7, member_count: 2, kind: 'IfcMaterialList', layer_index: 1, material_name: 'Mortar', material_name_present: true, material_id: 6 },
        { element_id: 2, association_id: 9, definition_id: 7, member_count: 2, kind: 'IfcMaterialList', layer_index: 0, material_name: 'Brick', material_name_present: true, material_id: 5 },
        { element_id: 2, association_id: 9, definition_id: 7, member_count: 2, kind: 'IfcMaterialList', layer_index: 1, material_name: 'Mortar', material_name_present: true, material_id: 6 },
      ],
    );
    assert.ok(unjoined(await plan([prism(1, WALL_1), prism(2, WALL_2)], [[listServer, 0]])));

    const layerSetServer = serverStore(
      [
        ...baseEntities,
        { entity_id: 5, type_name: 'IFCMATERIAL', has_geometry: false },
        { entity_id: 6, type_name: 'IFCMATERIAL', has_geometry: false },
        { entity_id: 7, type_name: 'IFCMATERIALLAYERSET', has_geometry: false },
      ],
      [
        { rel_type: 'IFCRELASSOCIATESMATERIAL', relating_id: 7, related_id: 1, rel_id: 8 },
        { rel_type: 'IFCRELASSOCIATESMATERIAL', relating_id: 7, related_id: 2, rel_id: 9 },
      ],
      [
        { element_id: 1, association_id: 8, definition_id: 7, member_count: 2, kind: 'IfcMaterialLayerSet', layer_index: 0, material_name: 'Brick', material_name_present: true, material_id: 5, thickness: 0.1 },
        { element_id: 1, association_id: 8, definition_id: 7, member_count: 2, kind: 'IfcMaterialLayerSet', layer_index: 1, material_name: 'Insulation', material_name_present: true, material_id: 6, thickness: 0.1 },
        { element_id: 2, association_id: 9, definition_id: 7, member_count: 2, kind: 'IfcMaterialLayerSet', layer_index: 0, material_name: 'Brick', material_name_present: true, material_id: 5, thickness: 0.1 },
        { element_id: 2, association_id: 9, definition_id: 7, member_count: 2, kind: 'IfcMaterialLayerSet', layer_index: 1, material_name: 'Insulation', material_name_present: true, material_id: 6, thickness: 0.1 },
      ],
    );
    assert.ok(unjoined(await plan([prism(1, WALL_1), prism(2, WALL_2)], [[layerSetServer, 0]])));
  });

  it('never joins walls of two models, even of the same material', async () => {
    const body = `${WALLS}\n#5=IFCMATERIAL('Brick',$,$);\n#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1,#2),#5);`;
    const drawing = await plan(
      [prism(1, WALL_1, 0), prism(1001, WALL_2, 1)],
      [[await parseIfcBytes(step(body)), 0], [await parseIfcBytes(step(body)), 1000]],
    );
    assert.ok(unjoined(drawing));
  });

  it('auto-regenerates an open drawing on live material reassignment without geometry remesh', async () => {
    const store = await parseIfcBytes(step(`${WALLS}
#5=IFCMATERIAL('Brick',$,$);
#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1,#2),#5);`));
    const view = new MutablePropertyView(store.properties, 'm0');
    const editor = new StoreEditor(store, view);
    const anchor = resolveAuthoringAnchor(store, view);
    const geometry: GeometryResult = {
      meshes: [prism(1, WALL_1), prism(2, WALL_2)],
      totalTriangles: 24,
      totalVertices: 16,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 3, z: 5 } },
        shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 3, z: 5 } },
        hasLargeCoordinates: false,
      },
    };
    const modelMap = new Map([['m0', { ...fixtureModel('m0'), ifcDataStore: store, idOffset: 0, maxExpressId: sourceWatermark(store) }]]);
    useViewerStore.setState({
      models: modelMap,
      activeModelId: 'm0',
      mutationViews: new Map([['m0', view]]),
      editEnabled: true,
    });
    const noop = () => {};
    const stableSectionPlane = { axis: 'down' as const, position: 50, flipped: false };
    const stableDisplayOptions = { showHiddenLines: false, useSymbolicRepresentations: false, show3DOverlay: false, scale: 50, showConstructionProjection: false };
    const stableHiddenIds = new Set<number>();
    const stableModels = new Map([['m0', { id: 'm0', visible: true }]]);
    const stableTypeVisibility = { spaces: true, spatialZones: true, openings: true, virtualElements: true, site: true, ifcAnnotations: true };
    let latest: Drawing2D | null = null;
    let publishCount = 0;
    const handleSetDrawing = (d: Drawing2D | null) => {
      latest = d;
      if (d) publishCount++;
    };
    function LiveHarness(): null {
      useDrawingGeneration({
        activeTool: 'select',
        geometryResult: geometry,
        ifcDataStore: null,
        sectionPlane: stableSectionPlane,
        displayOptions: stableDisplayOptions,
        combinedHiddenIds: stableHiddenIds,
        combinedIsolatedIds: null,
        computedIsolatedIds: null,
        models: stableModels,
        panelVisible: true,
        typeVisibility: stableTypeVisibility,
        drawing: latest,
        setDrawing: handleSetDrawing,
        setDrawingStatus: noop,
        setDrawingProgress: noop,
        setDrawingError: noop,
      });
      return null;
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    let root: Root | null = null;
    try {
      await act(async () => { root = createRoot(container); root.render(<LiveHarness />); });
      await waitFor(() => publishCount === 1 && latest !== null, 'initial live drawing did not publish');
      assert.ok(joined(latest!));

      await act(async () => {
        view.setAttribute(1, 'Name', 'RenamedWall', 'A');
        useViewerStore.getState().bumpMutationVersion();
      });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(publishCount, 1, 'unrelated attribute edit must not trigger a recut');

      await act(async () => {
        const { materialId: concreteId } = addMaterialToStore(editor, anchor, { Name: 'Concrete' });
        assignMaterialInStore(editor, anchor, concreteId, [2], readRelatedLists(store, 'IfcRelAssociatesMaterial', view));
        useViewerStore.getState().bumpMutationVersion();
      });
      await waitFor(() => publishCount === 2, 'material reassignment did not trigger automatic redraw');
      assert.ok(unjoined(latest!));
    } finally {
      if (root) await act(async () => { root!.unmount(); });
      container.remove();
    }
  });

  it('keeps a surviving shadowed IfcRelAssociatesMaterial edge until all duplicates are deleted', async () => {
    const store = await parseIfcBytes(step(`${WALLS}
#5=IFCMATERIAL('Brick',$,$);
#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1,#2),#5);
#7=IFCRELASSOCIATESMATERIAL('0000000000000000000007',$,$,$,(#1,#2),#5);`));
    const view = new MutablePropertyView(store.properties, 'm0');
    view.deleteEntity(6);
    assert.ok(joined(await plan([prism(1, WALL_1), prism(2, WALL_2)], [[store, 0]], {
      mutationViews: new Map([['m0', view]]),
    })));
    view.deleteEntity(7);
    assert.ok(unjoined(await plan([prism(1, WALL_1), prism(2, WALL_2)], [[store, 0]], {
      mutationViews: new Map([['m0', view]]),
    })));
  });

  it('joins plain-material walls in usePlanCutDrawing and keeps joint for different materials', async () => {
    const runPlanCut = async (body: string) => {
      const store = await parseIfcBytes(step(`${WALLS}\n${body}`));
      const meshes = [prism(1, WALL_1), prism(2, WALL_2)];
      useViewerStore.setState({
        models: new Map([['m0', { ...fixtureModel('m0'), ifcDataStore: store, idOffset: 0, maxExpressId: sourceWatermark(store) }]]),
        activeModelId: 'm0',
      });
      let latest: PlanCutResult | null = null;
      const request: PlanCutRequest = {
        key: `plan-${body.length}-${Math.random()}`,
        scope: 'm0:1',
        meshes,
        cutY: 1.5,
        map: (x, z) => [x, z],
      };
      function PlanHarness(): null {
        latest = usePlanCutDrawing(request);
        return null;
      }
      const container = document.createElement('div');
      document.body.appendChild(container);
      let root: Root | null = null;
      try {
        await act(async () => { root = createRoot(container); root.render(<PlanHarness />); });
        await waitFor(() => latest !== null && !latest.loading && latest.polygons.length === 2, 'plan cut did not settle');
        return latest!;
      } finally {
        if (root) await act(async () => { root!.unmount(); });
        container.remove();
      }
    };

    const same = await runPlanCut(`#5=IFCMATERIAL('Brick',$,$);\n#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1,#2),#5);`);
    assert.equal(same.polygons.length, 2);
    assert.ok(same.polygons.every((p) => p.outline !== undefined));

    const diff = await runPlanCut(`#5=IFCMATERIAL('Brick',$,$);\n#6=IFCMATERIAL('Concrete',$,$);
#7=IFCRELASSOCIATESMATERIAL('0000000000000000000007',$,$,$,(#1),#5);
#8=IFCRELASSOCIATESMATERIAL('0000000000000000000008',$,$,$,(#2),#6);`);
    assert.equal(diff.polygons.length, 2);
    assert.ok(diff.polygons.every((p) => p.outline === undefined));
  });

  it('joins plain-material walls in useExtraSectionCaps and updates on live material reassignment', async () => {
    const store = await parseIfcBytes(step(`${WALLS}
#5=IFCMATERIAL('Brick',$,$);
#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1,#2),#5);`));
    const view = new MutablePropertyView(store.properties, 'm0');
    const editor = new StoreEditor(store, view);
    const anchor = resolveAuthoringAnchor(store, view);
    const geometry: GeometryResult = {
      meshes: [prism(1, WALL_1), prism(2, WALL_2)],
      totalTriangles: 24,
      totalVertices: 16,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 3, z: 5 } },
        shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 3, z: 5 } },
        hasLargeCoordinates: false,
      },
    };
    const basePlane = createSectionPlane('B', useViewerStore.getState().sectionPlane);
    const inactivePlane = { ...basePlane, axis: 'down' as const, position: 50, enabled: true };
    const defaultDisplay = useViewerStore.getState().drawing2DDisplayOptions;
    useViewerStore.setState({
      models: new Map([['m0', { ...fixtureModel('m0'), ifcDataStore: store, idOffset: 0, maxExpressId: sourceWatermark(store) }]]),
      activeModelId: 'm0',
      mutationViews: new Map([['m0', view]]),
      activeTool: 'section',
      drawing2DDisplayOptions: { ...defaultDisplay, show3DOverlay: true },
      inactiveSectionPlanes: [inactivePlane],
      sectionExtraCaps: {},
      editEnabled: true,
    });
    function ExtraCapsHarness(): null {
      useExtraSectionCaps(geometry, null);
      return null;
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    let root: Root | null = null;
    try {
      await act(async () => { root = createRoot(container); root.render(<ExtraCapsHarness />); });
      await waitFor(
        () => (useViewerStore.getState().sectionExtraCaps[inactivePlane.id]?.cutPolygons.length ?? 0) === 2,
        'extra section cap did not compute',
      );
      const initialCap = useViewerStore.getState().sectionExtraCaps[inactivePlane.id]!;
      assert.equal(initialCap.cutPolygons.length, 2);
      assert.ok(initialCap.cutPolygons.every((p) => p.outline !== undefined));

      const initialSig = initialCap.signature;
      await act(async () => {
        const { materialId: concreteId } = addMaterialToStore(editor, anchor, { Name: 'Concrete' });
        assignMaterialInStore(editor, anchor, concreteId, [2], readRelatedLists(store, 'IfcRelAssociatesMaterial', view));
        useViewerStore.getState().bumpMutationVersion();
      });
      await waitFor(() => {
        const next = useViewerStore.getState().sectionExtraCaps[inactivePlane.id];
        return Boolean(next && next.signature !== initialSig && next.cutPolygons.length === 2);
      }, 'extra section cap did not refresh after material edit');
      const refreshedCap = useViewerStore.getState().sectionExtraCaps[inactivePlane.id]!;
      assert.equal(refreshedCap.cutPolygons.length, 2);
      assert.ok(refreshedCap.cutPolygons.every((p) => p.outline === undefined));
    } finally {
      if (root) await act(async () => { root!.unmount(); });
      container.remove();
    }
  });
});
