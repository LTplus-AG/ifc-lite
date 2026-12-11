/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Two touching walls of one plain `IfcMaterial` join in the viewer's plan cut, as layered walls do. The
 * geometry carries `materialId` only for the layers of a layer set of two or more layers, so the viewer
 * resolves the element's own association from its model. These run the real hook over parsed STEP.
 */

import '@/test/setup-dom.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '../store/index.js';
import { fixtureModel } from '@/test/store-fixture';
import { parseIfcBytes } from '@/test/georef-check-fixture';
import { loadDrawing2DHeavy } from '../lib/drawing/load-drawing-2d-heavy.js';
import { useDrawingGeneration } from './useDrawingGeneration.js';

await loadDrawing2DHeavy();

type XZ = [number, number];

/** A vertical prism over the convex plan `footprint` (x, z), from y = 0 to 3, with NO `materialId`. */
function prism(expressId: number, footprint: XZ[], modelIndex = 0): MeshData {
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
  } as MeshData;
}

/** Two walls at a mitred L: #1 along x, #2 along z. */
const WALL_1: XZ[] = [[0, 0], [4, 0], [4, 0.2], [0.2, 0.2]];
const WALL_2: XZ[] = [[0, 0], [0.2, 0.2], [0.2, 4], [0, 4]];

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
${body}
ENDSEC;
END-ISO-10303-21;
`);
}

/** Run the real hook once, over `meshes` seeded against `stores` (model id -> store, id offset), and publish its drawing. */
async function plan(meshes: MeshData[], stores: ReadonlyArray<readonly [IfcDataStore, number]>): Promise<Drawing2D> {
  useViewerStore.setState({
    models: new Map(stores.map(([store, idOffset], i) => [`m${i}`, { ...fixtureModel(`m${i}`), ifcDataStore: store, idOffset, maxExpressId: 100 }])),
    activeModelId: 'm0',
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
      activeTool: 'select', geometryResult: geometry, ifcDataStore: null,
      sectionPlane: { axis: 'down', position: 50, flipped: false },
      displayOptions: { showHiddenLines: false, useSymbolicRepresentations: false, show3DOverlay: false, scale: 50, showConstructionProjection: false },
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

const LAYER = (id: number, material: number) => `#${id}=IFCMATERIALLAYER(#${material},0.2,$,$,$,$,$);`;

describe('plan cut joins of walls of one plain material', () => {
  const lay = async (body: string) => plan([prism(1, WALL_1), prism(2, WALL_2)], [[await parseIfcBytes(step(`${WALLS}\n${body}`)), 0]]);

  it('joins two walls associated with one IfcMaterial', async () => {
    assert.ok(joined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1,#2),#5);`)));
  });

  it('joins two walls with one-layer IfcMaterialLayerSets of one material', async () => {
    assert.ok(joined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n${LAYER(7, 5)}\n#8=IFCMATERIALLAYERSET((#7),'Single',$);\n#9=IFCRELASSOCIATESMATERIAL('0000000000000000000009',$,$,$,(#1,#2),#8);`)));
  });

  it('joins walls whose material comes from their shared type', async () => {
    assert.ok(joined(await lay(`#3=IFCWALLTYPE('0000000000000000000003',$,'T',$,$,$,$,$,$,.STANDARD.);
#4=IFCRELDEFINESBYTYPE('0000000000000000000004',$,$,$,(#1,#2),#3);
#5=IFCMATERIAL('Brick',$,$);
#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#3),#5);`)));
  });

  it('prefers the occurrence material to its type\'s', async () => {
    // #1 carries its own brick, #2 inherits the type's concrete: two materials, no join.
    assert.ok(!joined(await lay(`#3=IFCWALLTYPE('0000000000000000000003',$,'T',$,$,$,$,$,$,.STANDARD.);
#4=IFCRELDEFINESBYTYPE('0000000000000000000004',$,$,$,(#1,#2),#3);
#5=IFCMATERIAL('Brick',$,$);
#6=IFCMATERIAL('Concrete',$,$);
#7=IFCRELASSOCIATESMATERIAL('0000000000000000000007',$,$,$,(#1),#5);
#8=IFCRELASSOCIATESMATERIAL('0000000000000000000008',$,$,$,(#3),#6);`)));
  });

  it('keeps the joint between walls of two different materials', async () => {
    assert.ok(!joined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n#6=IFCMATERIAL('Concrete',$,$);
#7=IFCRELASSOCIATESMATERIAL('0000000000000000000007',$,$,$,(#1),#5);
#8=IFCRELASSOCIATESMATERIAL('0000000000000000000008',$,$,$,(#2),#6);`)));
  });

  it('keeps the joint of walls of a material list, whose materials are several', async () => {
    assert.ok(!joined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n#6=IFCMATERIAL('Mortar',$,$);
#7=IFCMATERIALLIST((#5,#6));
#8=IFCRELASSOCIATESMATERIAL('0000000000000000000008',$,$,$,(#1,#2),#7);`)));
  });

  it('keeps the joint of walls with a constituent set of several materials', async () => {
    assert.ok(!joined(await lay(`#5=IFCMATERIAL('Brick',$,$);\n#6=IFCMATERIAL('Mortar',$,$);
#7=IFCMATERIALCONSTITUENT('a',$,#5,$,$);
#8=IFCMATERIALCONSTITUENT('b',$,#6,$,$);
#9=IFCMATERIALCONSTITUENTSET('Set',$,(#7,#8));
#10=IFCRELASSOCIATESMATERIAL('0000000000000000000010',$,$,$,(#1,#2),#9);`)));
  });

  it('keeps the joint of walls with no material', async () => {
    assert.ok(!joined(await lay('')));
  });

  it('never joins walls of two models, even of the same material', async () => {
    const body = `${WALLS}\n#5=IFCMATERIAL('Brick',$,$);\n#6=IFCRELASSOCIATESMATERIAL('0000000000000000000006',$,$,$,(#1,#2),#5);`;
    const drawing = await plan(
      [prism(1, WALL_1, 0), prism(1001, WALL_2, 1)],
      [[await parseIfcBytes(step(body)), 0], [await parseIfcBytes(step(body)), 1000]],
    );
    assert.equal(drawing.cutPolygons.length, 2);
    assert.ok(drawing.cutPolygons.every((p) => p.outline === undefined));
  });
});
