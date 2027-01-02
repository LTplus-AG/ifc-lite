/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import '@/lib/placement-edit.boot';
import { after, before, describe, it } from 'node:test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as collab from '@ifc-lite/collab';
import { joiner, ownerShare, roomYjs } from '@/test/collab-room-harness.js';
import { createRoomSpatialContext } from '@/lib/collab/room-spatial-context.js';
import { buildGeometryResultFromMeshes } from '@/lib/collab/geometry-sync.js';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { placementPoints } from '@/lib/collab/placement-point.js';
import { liveCollabAttempt } from '@/lib/collab/session-attempt.js';
import { prepareShareSeed } from '@/lib/collab/share-scope.js';
import { roomSlotPath } from '@/lib/collab/model-slot-ref.js';
import { disposeRemeshClient, requestRemesh, setRemeshClientFactory } from '@/lib/remesh/remesh-service.js';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake.js';
import assert from 'node:assert/strict';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { GeometryResult, RtcFrame } from '@ifc-lite/geometry';
import { installInProcessOverlayWorker } from '@/test/overlay-worker-shim.js';
import { __setOverlayWorkerFactoryForTest } from '@/lib/overlay-parse/index.js';
import { roomDrawingContextKey, roomDrawingSymbolic } from '@/lib/collab/room-drawing-symbolic.js';
import { resolveCachedSymbolicLines, type DrawingSymbolicCacheEntry } from '@/hooks/drawingGenerationTypes.js';
import { emptyPlacementState, importPlacements } from './state.js';
import { placeMutatedSymbolic, placeRoomChainSymbolic } from './symbolic-placement-transform.js';
import { joinProjects, LATER } from '../../../../../packages/parser/test/support/joined-projects.js';
import {
  placeRoomSymbolic,
  registerRoomSymbolicSource,
  roomSymbolicSource,
  type RoomSymbolicSource,
} from '@/lib/collab/room-symbolic-source.js';
import { composeHybridDrawing } from '@/hooks/drawingHybridCompose.js';
import { resolvePlacementLocalToWorld } from '@/lib/drawing/opening-infos.js';
import {
  __resetSymbolicAnnotationsCacheForTests,
  __symbolicAnnotationsSourceKeyForTests,
  ensureParseFor,
  getParseFor,
} from '@/hooks/symbolic-parse-cache.js';
import { createEmptyFlatSymbolic, type FlatSymbolic } from '@/lib/overlay-parse/symbolic-flat.js';
import { useViewerStore } from '@/store/index.js';
import type { FederatedModel } from '@/store/types.js';

interface FixtureOptions {
  storeyYaw?: number;
  storeyAxisZ?: 1 | -1;
  millimetres?: boolean;
  siteOffset?: [number, number, number];
  extraData?: string;
}

function makePlanFixture({
  storeyYaw = 0,
  storeyAxisZ = 1,
  millimetres = false,
  siteOffset = [0, 0, 0],
  extraData = '',
}: FixtureOptions = {}): string {
  const s = millimetres ? 1000 : 1;
  const sc = Math.cos(storeyYaw), ss = Math.sin(storeyYaw);
  const unitLine = millimetres
    ? '#21=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);'
    : '#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('plan-rotation.ifc','2026-12-26T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10,#15),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#15=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,#16,$);
#16=IFCAXIS2PLACEMENT2D(#17,$);
#17=IFCCARTESIANPOINT((0.,0.));
#18=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Plan','Plan',*,*,*,*,#15,$,.PLAN_VIEW.,$);
#20=IFCUNITASSIGNMENT((#21));
${unitLine}
#30=IFCSITE('0000000000000000000030',$,'Site',$,$,#31,$,$,.ELEMENT.,$,$,$,$,$);
#31=IFCLOCALPLACEMENT($,#32);
#32=IFCAXIS2PLACEMENT3D(#33,$,$);
#33=IFCCARTESIANPOINT((${siteOffset[0] * s},${siteOffset[1] * s},${siteOffset[2] * s}));
#35=IFCBUILDING('0000000000000000000035',$,'B',$,$,#36,$,$,.ELEMENT.,$,$,$);
#36=IFCLOCALPLACEMENT(#31,#37);
#37=IFCAXIS2PLACEMENT3D(#38,$,$);
#38=IFCCARTESIANPOINT((0.,0.,0.));
#40=IFCBUILDINGSTOREY('0000000000000000000040',$,'GF',$,$,#41,$,$,.ELEMENT.,0.);
#41=IFCLOCALPLACEMENT(#36,#42);
#42=IFCAXIS2PLACEMENT3D(#43,#44,#45);
#43=IFCCARTESIANPOINT((${1 * s},${2 * s},0.));
#44=IFCDIRECTION((0.,0.,${storeyAxisZ}.));
#45=IFCDIRECTION((${sc},${ss},0.));
#46=IFCRELAGGREGATES('0000000000000000000046',$,$,$,#1,(#30));
#47=IFCRELAGGREGATES('0000000000000000000047',$,$,$,#30,(#35));
#48=IFCRELAGGREGATES('0000000000000000000048',$,$,$,#35,(#40));

#50=IFCWALL('0000000000000000000050',$,'Wall1',$,$,#51,#55,$);
#51=IFCLOCALPLACEMENT(#41,#52);
#52=IFCAXIS2PLACEMENT3D(#53,#54,#59);
#53=IFCCARTESIANPOINT((${2 * s},${1 * s},0.));
#54=IFCDIRECTION((0.,0.,1.));
#59=IFCDIRECTION((1.,0.,0.));
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#56,#58));
#56=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#57));
#57=IFCEXTRUDEDAREASOLID(#571,#11,#54,${3 * s});
#571=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${4 * s},${0.2 * s});
#58=IFCSHAPEREPRESENTATION(#18,'Plan','Curve2D',(#581));
#581=IFCPOLYLINE((#582,#583));
#582=IFCCARTESIANPOINT((0.,0.));
#583=IFCCARTESIANPOINT((${4 * s},0.));

#60=IFCOPENINGELEMENT('0000000000000000000060',$,'Open1',$,$,#61,$,$);
#61=IFCLOCALPLACEMENT(#51,#62);
#62=IFCAXIS2PLACEMENT3D(#63,#64,#65);
#63=IFCCARTESIANPOINT((${2 * s},0.,${0.9 * s}));
#64=IFCDIRECTION((0.,0.,1.));
#65=IFCDIRECTION((1.,0.,0.));
#66=IFCRELVOIDSELEMENT('0000000000000000000066',$,$,$,#50,#60);

#70=IFCWINDOW('0000000000000000000070',$,'Win1',$,$,#71,#75,$,${1.2 * s},${1 * s},.WINDOW.,.SINGLE_PANEL.,$);
#71=IFCLOCALPLACEMENT(#61,#72);
#72=IFCAXIS2PLACEMENT3D(#73,#74,#79);
#73=IFCCARTESIANPOINT((0.,0.,0.));
#74=IFCDIRECTION((0.,0.,1.));
#79=IFCDIRECTION((1.,0.,0.));
#75=IFCPRODUCTDEFINITIONSHAPE($,$,(#76,#78));
#76=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#77));
#77=IFCEXTRUDEDAREASOLID(#771,#11,#74,${1.2 * s});
#771=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${1 * s},${0.1 * s});
#78=IFCSHAPEREPRESENTATION(#18,'Plan','Curve2D',(#781));
#781=IFCPOLYLINE((#782,#783,#784));
#782=IFCCARTESIANPOINT((${-0.5 * s},0.));
#783=IFCCARTESIANPOINT((${0.5 * s},0.));
#784=IFCCARTESIANPOINT((${0.5 * s},${0.3 * s}));
#791=IFCRELFILLSELEMENT('0000000000000000000791',$,$,$,#60,#70);

#750=IFCWINDOW('0000000000000000000750',$,'StoreyWin',$,$,#751,#755,$,${1.2 * s},${1 * s},.WINDOW.,.SINGLE_PANEL.,$);
#751=IFCLOCALPLACEMENT(#41,#752);
#752=IFCAXIS2PLACEMENT3D(#753,#754,#759);
#753=IFCCARTESIANPOINT((${8 * s},${1 * s},${0.9 * s}));
#754=IFCDIRECTION((0.,0.,1.));
#759=IFCDIRECTION((1.,0.,0.));
#755=IFCPRODUCTDEFINITIONSHAPE($,$,(#758));
#758=IFCSHAPEREPRESENTATION(#18,'Plan','Curve2D',(#7581));
#7581=IFCPOLYLINE((#7582,#7583));
#7582=IFCCARTESIANPOINT((${-0.5 * s},0.));
#7583=IFCCARTESIANPOINT((${0.5 * s},0.));

#80=IFCBUILDINGELEMENTPROXY('0000000000000000000080',$,'Nested1',$,$,#81,#85,$,$);
#81=IFCLOCALPLACEMENT(#71,#82);
#82=IFCAXIS2PLACEMENT3D(#83,#84,#89);
#83=IFCCARTESIANPOINT((${0.5 * s},${0.2 * s},0.));
#84=IFCDIRECTION((0.,0.,1.));
#89=IFCDIRECTION((1.,0.,0.));
#85=IFCPRODUCTDEFINITIONSHAPE($,$,(#88));
#88=IFCSHAPEREPRESENTATION(#18,'Plan','Curve2D',(#881));
#881=IFCPOLYLINE((#882,#883));
#882=IFCCARTESIANPOINT((0.,0.));
#883=IFCCARTESIANPOINT((${0.4 * s},0.));

#850=IFCANNOTATION('0000000000000000000850',$,'WallNote',$,$,#851,#855);
#851=IFCLOCALPLACEMENT(#51,#852);
#852=IFCAXIS2PLACEMENT3D(#853,#854,#859);
#853=IFCCARTESIANPOINT((${2 * s},${0.5 * s},0.));
#854=IFCDIRECTION((0.,0.,1.));
#859=IFCDIRECTION((1.,0.,0.));
#855=IFCPRODUCTDEFINITIONSHAPE($,$,(#858));
#858=IFCSHAPEREPRESENTATION(#18,'Annotation','GeometricCurveSet',(#8581));
#8581=IFCPOLYLINE((#8582,#8583));
#8582=IFCCARTESIANPOINT((0.,0.));
#8583=IFCCARTESIANPOINT((${1 * s},0.));

#90=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000090',$,$,$,(#50,#70,#750,#80,#850),#40);
${extraData ? `${extraData}\n` : ''}ENDSEC;
END-ISO-10303-21;
`;
}

type Segment = [[number, number], [number, number]];

function segmentsOf(
  lines: ReadonlyArray<{ entityId?: number; line: { start: { x: number; y: number }; end: { x: number; y: number } } }>,
  entityId: number,
): Segment[] {
  return lines
    .filter((l) => l.entityId === entityId)
    .map((l) => [[l.line.start.x, l.line.start.y], [l.line.end.x, l.line.end.y]]);
}

function assertSegmentsNear(actual: Segment[], expected: Segment[], label: string, eps = 1e-3): void {
  assert.equal(actual.length, expected.length, `${label}: segment count mismatch (${JSON.stringify(actual)} vs ${JSON.stringify(expected)})`);
  for (let i = 0; i < expected.length; i++) {
    for (const endIdx of [0, 1] as const) {
      for (const coordIdx of [0, 1] as const) {
        const diff = Math.abs(actual[i][endIdx][coordIdx] - expected[i][endIdx][coordIdx]);
        assert.ok(
          diff <= eps,
          `${label} seg[${i}][${endIdx}][${coordIdx}]: got ${actual[i][endIdx][coordIdx]}, expected ${expected[i][endIdx][coordIdx]} (diff ${diff})`,
        );
      }
    }
  }
}

async function mountOwnModel(modelId: string, opts: FixtureOptions = {}, rtcFrame?: RtcFrame) {
  const bytes = new TextEncoder().encode(makePlanFixture(opts));
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(store.properties ?? null, modelId);
  const editor = new StoreEditor(store, view);
  const geometryResult = {
    meshes: [],
    coordinateInfo: {
      originShift: { x: 0, y: 0, z: 0 },
      shiftedBounds: { min: { x: -20, y: -20, z: -20 }, max: { x: 20, y: 20, z: 20 } },
      ...(rtcFrame ? { wasmRtcFrame: rtcFrame } : {}),
    },
  } as unknown as GeometryResult;
  const model = {
    id: modelId,
    name: 'plan-rotation.ifc',
    ifcDataStore: store,
    geometryResult,
    visible: true,
    collapsed: false,
    schemaVersion: 'IFC4',
    loadedAt: 1,
    fileSize: bytes.byteLength,
    idOffset: 0,
    maxExpressId: 1000,
    loadState: 'complete',
  } as unknown as FederatedModel;
  useViewerStore.setState({
    editEnabled: true,
    models: new Map([[modelId, model]]),
    activeModelId: modelId,
    ifcDataStore: null,
    geometryResult,
    mutationViews: new Map([[modelId, view]]),
    storeEditors: new Map([[modelId, editor]]),
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationVersion: 0,
  });
  return { store, view, editor, model };
}

describe('2D plan symbolic rotation across placement chains (#14913)', () => {
  const fetchBefore = globalThis.fetch;
  const streaming = WebAssembly.instantiateStreaming;
  const initial = useViewerStore.getState();
  const shim = installInProcessOverlayWorker();
  before(() => {
    globalThis.fetch = async (input, init) => {
      const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
      return url.startsWith('file:')
        ? new Response(await readFile(fileURLToPath(url)), { headers: { 'content-type': 'application/wasm' } })
        : fetchBefore(input, init);
    };
    Reflect.deleteProperty(WebAssembly, 'instantiateStreaming');
  });
  after(() => {
    useViewerStore.setState(initial, true);
    globalThis.fetch = fetchBefore;
    WebAssembly.instantiateStreaming = streaming;
    shim.restore();
    __resetSymbolicAnnotationsCacheForTests();
  });

  it('own session: turns hosted window, nested child, annotation, and synthetic opening frame with wall, supports follow-up window turn and undo', async () => {
    const { store, view } = await mountOwnModel('own-1');
    const rtc = { mode: 'standalone' as const, key: 'standalone' as const, frame: undefined };

    const keyBase = roomDrawingContextKey(store, rtc);
    const baseSym = await roomDrawingSymbolic(store, rtc);
    assertSegmentsNear(segmentsOf(baseSym.lines, 50), [[[3, -3], [7, -3]]], 'baseline wall');
    assertSegmentsNear(segmentsOf(baseSym.lines, 70), [[[4.5, -3], [5.5, -3]], [[5.5, -3], [5.5, -3.3]]], 'baseline window');
    assertSegmentsNear(segmentsOf(baseSym.lines, 750), [[[8.5, -3], [9.5, -3]]], 'baseline storey window');
    assertSegmentsNear(segmentsOf(baseSym.lines, 80), [[[5.5, -3.2], [5.9, -3.2]]], 'baseline nested');

    // Turn wall #50 by +90 deg around IFC (3,3) -> drawing (3,-3).
    assert.ok(useViewerStore.getState().rotateEntity('own-1', 50, Math.PI / 2).ok);
    const keyAfterWall = roomDrawingContextKey(store, rtc);
    assert.notEqual(keyAfterWall, keyBase, 'roomDrawingContextKey must invalidate on placement rotation');

    const afterWall = await roomDrawingSymbolic(store, rtc);
    assertSegmentsNear(segmentsOf(afterWall.lines, 50), [[[3, -3], [3, -7]]], 'turned wall');
    assertSegmentsNear(segmentsOf(afterWall.lines, 70), [[[3, -4.5], [3, -5.5]], [[3, -5.5], [2.7, -5.5]]], 'hosted window turns with wall');
    assertSegmentsNear(segmentsOf(afterWall.lines, 80), [[[2.8, -5.5], [2.8, -5.9]]], 'nested child turns with wall');
    assertSegmentsNear(segmentsOf(afterWall.lines, 750), [[[8.5, -3], [9.5, -3]]], 'storey-placed window stays put');

    // Hybrid composition keeps the rotated window vertical (not horizontal).
    const fakeCut: Drawing2D = {
      lines: [
        { line: { start: { x: 2.95, y: -5.5 }, end: { x: 3.05, y: -4.5 } }, category: 'cut', visibility: 'visible', entityId: 70, ifcType: 'IfcWindow', modelIndex: 0, depth: 0 },
      ],
      cutPolygons: [],
      projectionPolygons: [],
      bounds: { min: { x: 0, y: -7 }, max: { x: 10, y: 0 } },
      config: { plane: { axis: 'y', position: 1.2, flipped: false } } as Drawing2D['config'],
      stats: { cutLineCount: 1, hiddenLineCount: 0, projectionLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 0, processingTimeMs: 0 },
    };
    const hybrid = composeHybridDrawing({
      result: fakeCut, symbolicLines: afterWall.lines, flipped: false, custom: false,
      inAnnotationSlab: () => true, annotationInPlan: () => false, toGlobal: (id) => id,
    });
    const hybridWin = segmentsOf(hybrid.drawing.lines, 70);
    assertSegmentsNear(hybridWin, [[[3, -4.5], [3, -5.5]], [[3, -5.5], [2.7, -5.5]]], 'opening tick preserves centre stroke');
    assert.ok(Math.abs(hybridWin[0][0][0] - hybridWin[0][1][0]) < 1e-3, `hybrid window frame must be vertical after +90deg wall turn, got ${JSON.stringify(hybridWin)}`);
    assert.ok(Math.abs(Math.abs(hybridWin[0][0][1] - hybridWin[0][1][1]) - 1) < 1e-3, 'hybrid window frame spans 1m along Y');

    const shifted = composeHybridDrawing({
      result: fakeCut, symbolicLines: afterWall.lines.map(line => ({
        ...line, line: { ...line.line, start: { ...line.line.start, x: line.line.start.x + 1 },
          end: { ...line.line.end, x: line.line.end.x + 1 } },
      })), flipped: false, custom: false,
      inAnnotationSlab: () => true, annotationInPlan: () => false, toGlobal: id => id,
    });
    assertSegmentsNear(segmentsOf(shifted.drawing.lines, 70), [
      [[3.15, -4.5], [3.15, -5.5]], [[3.15, -5.5], [2.85, -5.5]],
    ], 'retain bounds centring when plan and body origins differ');

    // Synthetic opening frame reader (resolvePlacementLocalToWorld) reflects the mutated wall turn.
    const l2w = resolvePlacementLocalToWorld(store, 70, new Map());
    assert.ok(l2w, 'window localToWorld resolves');
    // Local +X of window is now IFC +Y -> Y-up -Z = (0, 0, -1): column 0 is [m0, m4, m8] = [0, 0, -1].
    assert.ok(Math.abs(l2w[0]) < 1e-3 && Math.abs(l2w[8] + 1) < 1e-3, `window localToWorld +X must point along -Z after +90deg turn, got [${l2w[0]}, ${l2w[4]}, ${l2w[8]}]`);

    // 3D/2D symbolic annotation overlay also rotates IfcAnnotation #850 placed relative to wall #50.
    // Baseline #850: (5,-3.5)->(6,-3.5). After wall +90deg around (3,-3): (2.5,-5)->(2.5,-6).
    __resetSymbolicAnnotationsCacheForTests();
    await Promise.all(ensureParseFor([{ store, mutationView: view }]));
    const parsedOverlay = getParseFor({ store, mutationView: view });
    assert.ok(parsedOverlay, 'overlay parse completed');
    const noteLines = [...parsedOverlay.byStorey.values(), { lines: parsedOverlay.loose }]
      .flatMap((b) => b.lines)
      .filter((l) => l.ownerId === 850)
      .map((l): Segment => [[l.line.start.x, l.line.start.y], [l.line.end.x, l.line.end.y]]);
    assertSegmentsNear(noteLines, [[[2.5, -5], [2.5, -6]]], 'IfcAnnotation overlay rotates with wall');

    // Follow-up window turn (+90 deg -> total +180 deg around rotated window pivot (3, -5)).
    assert.ok(useViewerStore.getState().rotateEntity('own-1', 70, Math.PI / 2).ok);
    const afterWin = await roomDrawingSymbolic(store, rtc);
    assertSegmentsNear(segmentsOf(afterWin.lines, 70), [[[3.5, -5], [2.5, -5]], [[2.5, -5], [2.5, -4.7]]], 'follow-up window turn composes with wall turn');
    assertSegmentsNear(segmentsOf(afterWin.lines, 80), [[[2.5, -4.8], [2.1, -4.8]]], 'nested child composes wall + window turns');

    // Undo window turn, then undo wall turn -> returns to exact baseline.
    useViewerStore.getState().undo('own-1');
    const afterUndoWin = await roomDrawingSymbolic(store, rtc);
    assertSegmentsNear(segmentsOf(afterUndoWin.lines, 70), [[[3, -4.5], [3, -5.5]], [[3, -5.5], [2.7, -5.5]]], 'undo window turn restores wall-turned window');
    useViewerStore.getState().undo('own-1');
    assert.equal(roomDrawingContextKey(store, rtc), keyBase, 'undoing all placement edits restores baseline context key');
    const afterUndo = await roomDrawingSymbolic(store, rtc);
    assertSegmentsNear(segmentsOf(afterUndo.lines, 50), [[[3, -3], [7, -3]]], 'undo restores wall');
    assertSegmentsNear(segmentsOf(afterUndo.lines, 70), [[[4.5, -3], [5.5, -3]], [[5.5, -3], [5.5, -3.3]]], 'undo restores window');
    assertSegmentsNear(segmentsOf(afterUndo.lines, 80), [[[5.5, -3.2], [5.9, -3.2]]], 'undo restores nested child');

    // Redo wall turn -> rotates again.
    useViewerStore.getState().redo('own-1');
    const afterRedo = await roomDrawingSymbolic(store, rtc);
    assertSegmentsNear(segmentsOf(afterRedo.lines, 70), [[[3, -4.5], [3, -5.5]], [[3, -5.5], [2.7, -5.5]]], 'redo restores turned window');
  });

  it('own session: handles initially rotated storey, rotating a storey, inverted storey, millimetres, and georeferenced RTC frame', async () => {
    const rtc = { mode: 'standalone' as const, key: 'standalone' as const, frame: undefined };

    // 1. Initially rotated storey (+90 deg in file), then turn wall #50 by +90 deg -> wall world yaw = 180 deg.
    const { store: rotStore } = await mountOwnModel('rot-storey', { storeyYaw: Math.PI / 2 });
    assert.ok(useViewerStore.getState().rotateEntity('rot-storey', 50, Math.PI / 2).ok);
    const rotSym = await roomDrawingSymbolic(rotStore, rtc);
    assertSegmentsNear(segmentsOf(rotSym.lines, 50), [[[0, -4], [-4, -4]]], 'wall on +90deg storey turned +90deg');
    assertSegmentsNear(segmentsOf(rotSym.lines, 70), [[[-1.5, -4], [-2.5, -4]], [[-2.5, -4], [-2.5, -3.7]]], 'window on +90deg storey turned +90deg');

    // 2. Rotate storey #40 itself by +90 deg -> wall, window, AND storey-placed window #750 all turn around storey (1,-2).
    const { store: turnStorey } = await mountOwnModel('turn-storey');
    assert.ok(useViewerStore.getState().rotateEntity('turn-storey', 40, Math.PI / 2).ok);
    const storeySym = await roomDrawingSymbolic(turnStorey, rtc);
    // Wall #50 was at (3,-3), (7,-3). Around (1,-2) by +90deg IFC: (2,-1)->(0,-4), (6,-1)->(0,-8).
    assertSegmentsNear(segmentsOf(storeySym.lines, 50), [[[0, -4], [0, -8]]], 'wall turns with storey');
    assertSegmentsNear(segmentsOf(storeySym.lines, 70), [[[0, -5.5], [0, -6.5]], [[0, -6.5], [-0.3, -6.5]]], 'window turns with storey');
    // Storey window #750 was at local (8,1) -> IFC (9,3) -> drawing (9,-3). Rotated +90 around (1,2): (0,10) -> (0,-10).
    assertSegmentsNear(segmentsOf(storeySym.lines, 750), [[[0, -9.5], [0, -10.5]]], 'storey-placed window turns with storey');

    // 3. Inverted storey (Axis = (0,0,-1)): local +90deg turn on wall rotates -90deg in model axes!
    const { store: invStore } = await mountOwnModel('inv-storey', { storeyAxisZ: -1 });
    assert.ok(useViewerStore.getState().rotateEntity('inv-storey', 50, Math.PI / 2).ok);
    const invSym = await roomDrawingSymbolic(invStore, rtc);
    // Baseline wall on inverted storey (Z=-1 -> local +Y is IFC -Y): storey (1,2)+(2,-1)=(3,1) IFC -> (3,-1) drawing.
    // Local +90deg on Z=-1 turns wall -90deg in IFC XY: local +X -> IFC -Y (drawing +Y), local +Y (IFC -Y) -> IFC -X (drawing -X)!
    assertSegmentsNear(segmentsOf(invSym.lines, 50), [[[3, -1], [3, 3]]], 'wall on inverted storey turns opposite in model axes');
    assertSegmentsNear(segmentsOf(invSym.lines, 70), [[[3, 0.5], [3, 1.5]], [[3, 1.5], [2.7, 1.5]]], 'window on inverted storey follows wall');

    // 4. Millimetre file + 500 km georeferenced site with explicit RTC frame.
    const siteOffset: [number, number, number] = [500_000, 200_000, 0];
    const rtcFrame: RtcFrame = { x: 500_000, y: 200_000, z: 0, needsShift: true };
    const explicitRtc = { mode: 'explicit' as const, key: 'explicit:500000,200000,0,true', frame: rtcFrame };
    const { store: geoStore } = await mountOwnModel('geo-mm', { millimetres: true, siteOffset }, rtcFrame);
    assert.ok(useViewerStore.getState().rotateEntity('geo-mm', 50, Math.PI / 2).ok);
    const geoSym = await roomDrawingSymbolic(geoStore, explicitRtc);
    assertSegmentsNear(segmentsOf(geoSym.lines, 70), [[[3, -4.5], [3, -5.5]], [[3, -5.5], [2.7, -5.5]]], 'mm + georeferenced RTC window turn');
  });

  it('follows turns and their inverses in a subscribed room and each fresh reconstruction (#14913)', async t => {
    const bytes = new TextEncoder().encode(makePlanFixture());
    const { store } = await mountOwnModel('plan');
    const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    const slot = collab.modelSlotRef('m0');
    await ownerShare(doc, blobs, [{
      modelId: 'plan', name: 'plan.ifc', store, isIfcx: false, meshes: [], idOffset: 0,
      schemaVersion: 'IFC4', fileName: 'plan.ifc', portableStepSource: bytes,
    }], new Map([['plan', slot]]));
    const path = (id: number) => roomSlotPath(slot, store.entities.getGlobalId(id));
    const rest: collab.LocalPlacement = { location: [0, 0, 0] };
    for (const id of [40, 50, 70]) {
      assert.ok(collab.hasEntity(doc, path(id)));
      collab.setPlacementBaseline(doc, path(id), rest);
      collab.setEntityPlacement(doc, path(id), rest);
    }
    const live = joiner(doc, blobs, 'plan-live');
    t.after(() => live.reconstructor.teardown());
    await live.reconstructor.reconstruct();
    live.reconstructor.attachLive();
    const data = (person: typeof live) => person.store.state().models.values().next().value!.ifcDataStore!;
    const directions: [number, number, number][] = [[1, 0, 0], [0, 1, 0], [-1, 0, 0]];
    // Expected IFC pivot and directed local X, measured from the authored
    // placements. A remesh publishes the new child pivot in renderer axes.
    const a = [0, 0, 0, 5, 3, 1, 0] as const;
    const b = [0, 1, 0, 3, 5, 0, 1] as const;
    const c = [0, 1, 1, 3, 5, -1, 0] as const;
    const d = [0, 2, 1, 1, 3, 0, -1] as const;
    const e = [1, 0, 0, 0, 6, 0, 1] as const;
    for (const [index, [storey, wall, win, x, y, dx, dy]] of [a, b, c, d, c, b, a, e, a].entries()) {
      const action = [0, 50, 70, 50, -1, -1, -1, 40, -1][index];
      if (action === -1) useViewerStore.getState().undo('plan');
      else if (action) assert.ok(useViewerStore.getState().rotateEntity('plan', action, Math.PI / 2).ok);
      const expected = [[40, storey], [50, wall], [70, win]] as const;
      const displayed = (person: typeof live) => {
        const source = roomSymbolicSource(data(person));
        if (!source) return false;
        const pivot = source.points?.get(70);
        return pivot && pivot[0] === x && pivot[2] === -y && expected.every(([id, turns]) => {
          const ref = source.placements.get(id)?.refDirection;
          return ref && ref.every((value, axis) => Math.abs(value - directions[turns][axis]) < 1e-6);
        });
      };
      doc.transact(() => {
        for (const [id, turns] of expected) {
          collab.setEntityPlacement(doc, path(id), { ...rest, refDirection: directions[turns] });
        }
        collab.setPlacementPoint(doc, path(40), [1, 0, -2]);
        collab.setPlacementPoint(doc, path(50), storey ? [0, 0, -4] : [3, 0, -3]);
        collab.setPlacementPoint(doc, path(70), [x, 0.9, -y]);
      });
      // Wait for the displayed binding. current() would read the next export
      // snapshot even if the live follower never installed this change.
      for (const until = Date.now() + 15_000; !displayed(live);) {
        assert.ok(Date.now() < until, 'room did not follow edit ' + index);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      const late = joiner(doc, blobs, 'plan-late-' + index);
      try {
        await late.reconstructor.reconstruct();
        for (const person of [null, live, late]) {
          if (person) assert.ok(displayed(person), 'recipient has the expected turn and pivot');
          const remote = person ? data(person) : store;
          const source = roomSymbolicSource(remote);
          const windowId = person ? source?.ownerIds.get(70) : 70;
          const handle = person ? source?.ownerIds.get(80) : 80;
          assert.ok(windowId && handle);
          const drawing = await roomDrawingSymbolic(remote, person ? undefined : {
            mode: 'standalone', key: 'standalone', frame: undefined,
          });
          const at = (u: number, v: number): [number, number] => [x + dx * u - dy * v, -y - dy * u - dx * v];
          const label = (!person ? 'owner ' : person === live ? 'live ' : 'late ') + index;
          assertSegmentsNear(segmentsOf(drawing.lines, windowId), [
            [at(-0.5, 0), at(0.5, 0)], [at(0.5, 0), at(0.5, 0.3)],
          ], label + ' window');
          assertSegmentsNear(segmentsOf(drawing.lines, handle), [[at(0.5, 0.2), at(0.9, 0.2)]], label + ' handle');
          const frame = resolvePlacementLocalToWorld(remote, windowId, new Map());
          assert.ok(frame);
          assertSegmentsNear([[[frame[3], frame[11]], [frame[0], frame[8]]]], [[[x, -y], [dx, -dy]]], label + ' frame');
          assert.ok(Math.abs(frame[7] - 0.9) < 1e-5);
        }
      } finally {
        late.reconstructor.teardown();
      }
    }
  });

  it('portable placement snapshots: composes wall turn, follow-up window turn despite remeshed pivot, storey turn, model-axis move, and undo', async () => {
    const bytes = new TextEncoder().encode(makePlanFixture());
    const portableStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const roomStore = { source: new Uint8Array(0) } as unknown as IfcDataStore;
    const rtc = { mode: 'standalone' as const, key: 'standalone' as const, frame: undefined };

    const makeRoom = (opts: {
      storeyYaw?: number;
      wallYaw?: number;
      wallMove?: [number, number, number];
      winYaw?: number;
      winMove?: [number, number, number];
      remeshedWinPoint?: [number, number, number];
    }): RoomSymbolicSource => ({
      dataStore: portableStore,
      source: portableStore.source,
      seededIds: new Set([40, 50, 60, 70, 750, 80, 850]),
      ownerIds: new Map([[40, 140], [50, 150], [60, 160], [70, 170], [750, 1750], [80, 180], [850, 1850]]),
      baselines: new Map([
        [40, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
        [50, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
        [70, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
        [750, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
        [80, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
      ]),
      placements: new Map([
        [40, { location: [0, 0, 0], refDirection: [Math.cos(opts.storeyYaw ?? 0), Math.sin(opts.storeyYaw ?? 0), 0] }],
        [50, { location: opts.wallMove ?? [0, 0, 0], refDirection: [Math.cos(opts.wallYaw ?? 0), Math.sin(opts.wallYaw ?? 0), 0] }],
        [70, { location: opts.winMove ?? [0, 0, 0], refDirection: [Math.cos(opts.winYaw ?? 0), Math.sin(opts.winYaw ?? 0), 0] }],
        [750, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
        [80, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
      ]),
      // Simulates owner remeshing after wall turn: window's live CRDT point was overwritten to the new rotated pivot (3, 0.9, -5)!
      points: new Map([
        [40, [1, 0, -2]],
        [50, [3, 0, -3]],
        [70, opts.remeshedWinPoint ?? [3, 0.9, -5]],
        [750, [9, 0.9, -3]],
        [80, [2.8, 0.9, -5.5]],
      ]),
      movesAlongModel: true,
      structuredPsets: new Map(),
      structuredQuantities: new Map(),
      structuredAttributes: new Map(),
    });

    // 1. Wall turned +90deg -> window & nested child turn with wall; storey-placed window stays put.
    registerRoomSymbolicSource(roomStore, makeRoom({ wallYaw: Math.PI / 2 }));
    const wallTurned = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(wallTurned.lines, 150), [[[3, -3], [3, -7]]], 'room wall turned +90');
    assertSegmentsNear(segmentsOf(wallTurned.lines, 170), [[[3, -4.5], [3, -5.5]], [[3, -5.5], [2.7, -5.5]]], 'room window turns with wall');
    assertSegmentsNear(segmentsOf(wallTurned.lines, 180), [[[2.8, -5.5], [2.8, -5.9]]], 'room nested child turns with wall');
    assertSegmentsNear(segmentsOf(wallTurned.lines, 1750), [[[8.5, -3], [9.5, -3]]], 'room storey-placed window stays put');

    // Synthetic opening frame on a room store (no STEP chain on roomStore itself) also reflects the wall turn!
    const roomL2W = resolvePlacementLocalToWorld(roomStore, 170, new Map());
    assert.ok(roomL2W, 'room window localToWorld resolves through RoomSymbolicSource');
    assert.ok(Math.abs(roomL2W[0]) < 1e-3 && Math.abs(roomL2W[8] + 1) < 1e-3, `room window localToWorld +X points along -Z, got [${roomL2W[0]}, ${roomL2W[4]}, ${roomL2W[8]}]`);

    // 2. Late joiner / follow-up window turn (+90deg on top of wall +90deg), WITH remeshed points.get(70) = [3, 0.9, -5]:
    // Must compose baseline pivots cleanly, NOT rotate original plan points around the newer remeshed pivot!
    registerRoomSymbolicSource(roomStore, makeRoom({ wallYaw: Math.PI / 2, winYaw: Math.PI / 2, remeshedWinPoint: [3, 0.9, -5] }));
    const wallAndWin = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(wallAndWin.lines, 170), [[[3.5, -5], [2.5, -5]], [[2.5, -5], [2.5, -4.7]]], 'room wall+90 then win+90 ignores remeshed pivot');
    assertSegmentsNear(segmentsOf(wallAndWin.lines, 180), [[[2.5, -4.8], [2.1, -4.8]]], 'room nested child composes wall+90 and win+90');

    // Undo the parent turn before its replacement point arrives. The only
    // point in this older room still describes the previous wall rotation.
    const stale = makeRoom({ wallYaw: 0, winYaw: Math.PI / 2 });
    stale.points = new Map<number, [number, number, number]>([[70, [3, 0.9, -5]]]);
    registerRoomSymbolicSource(roomStore, stale);
    const undoHost = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(undoHost.lines, 170), [[[5, -2.5], [5, -3.5]], [[5, -3.5], [4.7, -3.5]]], 'ignore stale point after host undo');

    // 3. Wall turned +90deg AND window moved +1m along model +X -> stays in model +X matching 3D!
    registerRoomSymbolicSource(roomStore, makeRoom({ wallYaw: Math.PI / 2, winMove: [1, 0, 0] }));
    const wallTurnWinMove = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(wallTurnWinMove.lines, 170), [[[4, -4.5], [4, -5.5]], [[4, -5.5], [3.7, -5.5]]], 'room wall+90 + window model +X move');

    // 4. Storey turned +90deg AND wall turned +90deg -> composes both pivots!
    registerRoomSymbolicSource(roomStore, makeRoom({ storeyYaw: Math.PI / 2, wallYaw: Math.PI / 2 }));
    const storeyAndWall = await roomDrawingSymbolic(roomStore, rtc);
    // Window baseline (5,-3) -> wall +90 around (3,-3) = (3,-5) -> storey +90 around (1,-2) = (-2,-4)!
    // Segment (-0.5,0)->(0.5,0)->(0.5,0.3) rotated +180deg around (-2,-4): (-1.5,-4)->(-2.5,-4)->(-2.5,-3.7)
    assertSegmentsNear(segmentsOf(storeyAndWall.lines, 170), [[[-1.5, -4], [-2.5, -4]], [[-2.5, -4], [-2.5, -3.7]]], 'room storey+90 & wall+90');

    // 5. Undo in room (wall CRDT placement back to baseline) -> returns to exact baseline.
    registerRoomSymbolicSource(roomStore, makeRoom({ wallYaw: 0 }));
    const roomUndone = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(roomUndone.lines, 170), [[[4.5, -3], [5.5, -3]], [[5.5, -3], [5.5, -3.3]]], 'room undo restores window baseline');

    // 6. Circles/arcs and text directions on a child element also rotate with parent wall turn.
    const flat = createEmptyFlatSymbolic();
    flat.typeNames = ['IfcWindow'];
    flat.circleCenterX = Float32Array.from([5]);
    flat.circleCenterY = Float32Array.from([-3]);
    flat.circleRadius = Float32Array.from([0.9]);
    flat.circleStartAngle = Float32Array.from([0]);
    flat.circleEndAngle = Float32Array.from([Math.PI / 2]);
    flat.circleOwner = Uint32Array.from([70]);
    flat.circleWorldY = Float32Array.from([0.9]);
    flat.circleFlags = Uint8Array.from([0]);
    flat.circleType = Uint16Array.from([0]);
    flat.textContent = ['W1'];
    flat.textAlignment = ['center'];
    flat.textX = Float32Array.from([5]);
    flat.textY = Float32Array.from([-3]);
    flat.textDirX = Float32Array.from([1]);
    flat.textDirY = Float32Array.from([0]);
    flat.textHeight = Float32Array.from([0.2]);
    flat.textTargetPx = Float32Array.from([0]);
    flat.textColor = Float32Array.from([0, 0, 0, 1]);
    flat.textOwner = Uint32Array.from([70]);
    flat.textWorldY = Float32Array.from([0.9]);
    flat.textType = Uint16Array.from([0]);
    const placed = placeRoomSymbolic(flat, makeRoom({ wallYaw: Math.PI / 2 }));
    assert.ok(Math.abs(placed.circleCenterX[0] - 3) < 1e-3 && Math.abs(placed.circleCenterY[0] + 5) < 1e-3, 'arc center rotates around wall pivot');
    assert.ok(Math.abs(placed.circleStartAngle[0] + Math.PI / 2) < 1e-3 && Math.abs(placed.circleEndAngle[0] - 0) < 1e-3, 'arc angles rotate with wall');
    assert.ok(Math.abs(placed.textX[0] - 3) < 1e-3 && Math.abs(placed.textY[0] + 5) < 1e-3, 'text origin rotates around wall pivot');
    assert.ok(Math.abs(placed.textDirX[0]) < 1e-3 && Math.abs(placed.textDirY[0] + 1) < 1e-3, 'text direction rotates with wall');

    // 7. Initially rotated storey (+90deg in portable STEP) + wall turned +90deg -> wall world yaw = 180deg.
    const rotBytes = new TextEncoder().encode(makePlanFixture({ storeyYaw: Math.PI / 2 }));
    const rotPortable = await new IfcParser().parseColumnar(rotBytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const rotRoomStore = { source: new Uint8Array(0) } as unknown as IfcDataStore;
    registerRoomSymbolicSource(rotRoomStore, {
      ...makeRoom({ wallYaw: Math.PI / 2 }),
      dataStore: rotPortable,
      source: rotPortable.source,
      points: new Map([[40, [1, 0, -2]], [50, [0, 0, -4]], [70, [-2, 0.9, -4]]]),
    });
    const rotRoomSym = await roomDrawingSymbolic(rotRoomStore, rtc);
    assertSegmentsNear(segmentsOf(rotRoomSym.lines, 170), [[[-1.5, -4], [-2.5, -4]], [[-2.5, -4], [-2.5, -3.7]]], 'room window on +90deg storey turned +90deg');

    // 8. Georeferenced room model (500 km site offset) uses its explicit RTC frame for both symbolic extraction and pivot composition.
    const geoBytes = new TextEncoder().encode(makePlanFixture({ millimetres: true, siteOffset: [500_000, 200_000, 0] }));
    const geoPortable = await new IfcParser().parseColumnar(geoBytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const geoRoomStore = { source: new Uint8Array(0) } as unknown as IfcDataStore;
    const geoRoomBase: RoomSymbolicSource = {
      ...makeRoom({ wallYaw: Math.PI / 2, winYaw: Math.PI / 2, remeshedWinPoint: [3, 0.9, -5] }),
      dataStore: geoPortable,
      source: geoPortable.source,
      rtcFrame: { x: 500_000, y: 200_000, z: 0, needsShift: true },
    };
    registerRoomSymbolicSource(geoRoomStore, geoRoomBase);
    const geoRecovered = await roomDrawingSymbolic(geoRoomStore);
    assertSegmentsNear(segmentsOf(geoRecovered.lines, 170), [[[3.5, -5], [2.5, -5]], [[2.5, -5], [2.5, -4.7]]], 'georeferenced room aligns symbolic extraction and pivots in explicit RTC frame');

    // 9. Guest-originated wall turn (+90deg yaw-only on WALL, zero translation, zero child edit, no remesh -> original baseline points):
    // wall (#150), window (#170), and nested handle (#180) all rotate cleanly in 2D plan for live peers and late joiners.
    registerRoomSymbolicSource(roomStore, makeRoom({ wallYaw: Math.PI / 2, remeshedWinPoint: [5, 0.9, -3] }));
    const guestWallTurn = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(guestWallTurn.lines, 150), [[[3, -3], [3, -7]]], 'guest-originated wall turn rotates wall in 2D');
    assertSegmentsNear(segmentsOf(guestWallTurn.lines, 170), [[[3, -4.5], [3, -5.5]], [[3, -5.5], [2.7, -5.5]]], 'guest-originated wall turn rotates window in 2D');
    assertSegmentsNear(segmentsOf(guestWallTurn.lines, 180), [[[2.8, -5.5], [2.8, -5.9]]], 'guest-originated wall turn rotates handle in 2D');
  });

  it('composes host +90° turn with model +90° rotation in fallback opening localToWorld', async () => {
    const raw = makePlanFixture();
    const bytes = new TextEncoder().encode(raw);
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'm-rot');
    view.setPositionalAttribute(59, 0, [0, 1, 0]);
    const modelEntry = {
      id: 'm-rot', name: 'rot.ifc', ifcDataStore: store, geometryResult: { meshes: [] },
      visible: true, collapsed: false, schemaVersion: 'IFC4', fileSize: bytes.byteLength, loadedAt: 0, idOffset: 0, maxExpressId: 200,
    } as unknown as FederatedModel;
    useViewerStore.setState({
      models: new Map([['m-rot', modelEntry]]),
      mutationViews: new Map([['m-rot', view]]),
      modelPlacement: importPlacements(emptyPlacementState(), new Map([
        ['m-rot', { translation: [0, 0, 0], rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] }, locked: false }],
      ])),
      editEnabled: true,
    });
    const ltw = resolvePlacementLocalToWorld(store, 70, new Map(), view, 'm-rot');
    assert.ok(ltw, 'fallback opening localToWorld resolves');
    // Host +90° turns +X -> -Z; model +90° turns -Z -> -X: column 0 = [ltw[0], ltw[4], ltw[8]] = [-1, 0, 0].
    assert.ok(Math.abs(ltw[0]! - (-1)) < 1e-4 && Math.abs(ltw[4]!) < 1e-4 && Math.abs(ltw[8]!) < 1e-4, `expected -X axis, got [${ltw[0]}, ${ltw[4]}, ${ltw[8]}]`);
  });

  it('invalidates key and rotates symbolic plan when ObjectPlacement is relinked via @5', async () => {
    const rtc = { mode: 'standalone' as const, key: 'standalone' as const, frame: undefined };
    const relinkStep = makePlanFixture().replace('ENDSEC;\nEND-ISO-10303-21;', [
      '#990=IFCCARTESIANPOINT((2.,1.,0.));',
      '#991=IFCDIRECTION((0.,0.,1.));',
      '#992=IFCDIRECTION((0.,1.,0.));',
      '#993=IFCAXIS2PLACEMENT3D(#990,#991,#992);',
      '#994=IFCLOCALPLACEMENT(#41,#993);',
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n'));
    const relinkBytes = new TextEncoder().encode(relinkStep);
    const relinkStore = await new IfcParser().parseColumnar(relinkBytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const relinkView = new MutablePropertyView(null, 'm-relink');
    useViewerStore.setState({
      models: new Map([['m-relink', {
        id: 'm-relink', name: 'relink.ifc', ifcDataStore: relinkStore, geometryResult: { meshes: [] },
        visible: true, collapsed: false, schemaVersion: 'IFC4', fileSize: relinkBytes.byteLength, loadedAt: 0, idOffset: 0, maxExpressId: 1000,
      } as unknown as FederatedModel]]),
      mutationViews: new Map([['m-relink', relinkView]]),
      modelPlacement: emptyPlacementState(),
    });
    const beforeRelinkKey = roomDrawingContextKey(relinkStore, rtc);
    relinkView.setPositionalAttribute(50, 5, '#994');
    const afterRelinkKey = roomDrawingContextKey(relinkStore, rtc);
    assert.notEqual(afterRelinkKey, beforeRelinkKey, '@5 positional ObjectPlacement relink must change drawing cache key');
    const relinkSym = await roomDrawingSymbolic(relinkStore, rtc);
    assertSegmentsNear(segmentsOf(relinkSym.lines, 50), [[[3, -3], [3, -7]]], '@5 relink rotates the relinked wall');
  });

  it('parses and keys room IfcAnnotation overlay in explicit source.rtcFrame', async () => {
    __resetSymbolicAnnotationsCacheForTests();
    const offsetBytes = new TextEncoder().encode(makePlanFixture({ siteOffset: [500_000, 0, 0] }));
    const offsetPortable = await new IfcParser().parseColumnar(offsetBytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const overlayRoomStore = {
      source: new Uint8Array(0),
      entities: { count: 0 },
      spatialHierarchy: { storeyElevations: new Map(), elementToStorey: new Map() },
    } as unknown as IfcDataStore;
    const rtcFrameA: RtcFrame = { x: 500_010, y: 0, z: 0, needsShift: true };
    const rtcFrameB: RtcFrame = { x: 500_000, y: 0, z: 0, needsShift: true };
    const makeOverlayRoom = (rtcFrame: RtcFrame): RoomSymbolicSource => ({
      dataStore: offsetPortable,
      source: offsetPortable.source,
      seededIds: new Set([40, 50, 70, 80, 850]),
      ownerIds: new Map([[40, 140], [50, 150], [70, 170], [80, 180], [850, 1850]]),
      placements: new Map([[50, { location: [0, 0, 0], refDirection: [0, 1, 0] }]]),
      baselines: new Map([[50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
      rtcFrame,
      structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
    });
    registerRoomSymbolicSource(overlayRoomStore, makeOverlayRoom(rtcFrameA));
    const keyA = __symbolicAnnotationsSourceKeyForTests(overlayRoomStore);
    await Promise.all(ensureParseFor([overlayRoomStore]));
    const parsedA = getParseFor(overlayRoomStore);
    assert.ok(parsedA, 'room annotation overlay parses in explicit rtcFrame');
    const roomNoteLines = [...parsedA.byStorey.values(), { lines: parsedA.loose }]
      .flatMap((b) => b.lines)
      .filter((l) => l.ownerId === 1850)
      .map((l): Segment => [[l.line.start.x, l.line.start.y], [l.line.end.x, l.line.end.y]]);
    assertSegmentsNear(roomNoteLines, [[[-7.5, -5], [-7.5, -6]]], 'room annotation overlay rotates around producer-frame pivot');
    registerRoomSymbolicSource(overlayRoomStore, makeOverlayRoom(rtcFrameB));
    const keyB = __symbolicAnnotationsSourceKeyForTests(overlayRoomStore);
    assert.notEqual(keyB, keyA, 'room annotation cache key must vary with explicit rtcFrame');
  });

  it('does not cache worker failure or turned geometry under a stale pre-edit key', async () => {
    const rtc = { mode: 'standalone' as const, key: 'standalone' as const, frame: undefined };
    const freshBytes = new TextEncoder().encode(makePlanFixture());
    const freshStore = await new IfcParser().parseColumnar(freshBytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const prevFactory = __setOverlayWorkerFactoryForTest(() => {
      const worker = {
        onmessage: null as ((event: MessageEvent) => void) | null,
        onerror: null as ((event: ErrorEvent) => void) | null,
        onmessageerror: null as (() => void) | null,
        postMessage() { queueMicrotask(() => worker.onerror?.({ message: 'simulated worker failure' } as ErrorEvent)); },
        terminate() {},
      };
      return worker as unknown as Worker;
    });
    const failedSym = await roomDrawingSymbolic(freshStore, rtc);
    assert.equal(failedSym.lines.length, 0);
    __setOverlayWorkerFactoryForTest(prevFactory);
    const recoveredSym = await roomDrawingSymbolic(freshStore, rtc);
    assert.ok(recoveredSym.lines.length > 0, 'worker failure must not permanently poison drawing flat cache');

    const raceBytes = new TextEncoder().encode(makePlanFixture());
    const raceStore = await new IfcParser().parseColumnar(raceBytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const raceView = new MutablePropertyView(null, 'm-race');
    useViewerStore.setState({
      models: new Map([['m-race', {
        id: 'm-race', name: 'race.ifc', ifcDataStore: raceStore, geometryResult: { meshes: [] },
        visible: true, collapsed: false, schemaVersion: 'IFC4', fileSize: raceBytes.byteLength, loadedAt: 0, idOffset: 0, maxExpressId: 1000,
      } as unknown as FederatedModel]]),
      mutationViews: new Map([['m-race', raceView]]),
      modelPlacement: emptyPlacementState(),
    });
    const preEditKey = roomDrawingContextKey(raceStore, rtc)!;
    const symbolicCacheRef: { current: DrawingSymbolicCacheEntry | null } = { current: null };
    let releaseWorker!: () => void;
    const workerPaused = new Promise<void>((resolve) => { releaseWorker = resolve; });
    const realFactory = __setOverlayWorkerFactoryForTest(() => {
      const inner = realFactory!();
      const origPost = inner.postMessage.bind(inner);
      inner.postMessage = ((req: unknown) => {
        void workerPaused.then(() => origPost(req));
      }) as typeof inner.postMessage;
      return inner;
    });
    try {
      const pendingLoad = resolveCachedSymbolicLines({
        symbolicCacheRef,
        modelCacheKey: preEditKey,
        useSymbolic: true,
        symbolicStore: raceStore,
        drawingRtcContext: rtc,
        isRegenerate: false,
        setDrawingProgress: () => {},
      });
      raceView.setPositionalAttribute(59, 0, [0, 1, 0]);
      releaseWorker();
      await pendingLoad;
      assert.equal(symbolicCacheRef.current, null, 'turned geometry must not be cached under stale pre-edit key');
    } finally {
      __setOverlayWorkerFactoryForTest(realFactory);
    }
  });

  it('reuses one RoomChainContext across fallback openings in a geometry pass', async () => {
    const bytes = new TextEncoder().encode(makePlanFixture());
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    let placementScans = 0;
    const rawPlacements = new Map<number, { location: [number, number, number]; refDirection?: [number, number, number] }>([
      [50, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
    ]);
    const countedPlacements = new Proxy(rawPlacements, {
      get(target, prop, receiver) {
        if (prop === Symbol.iterator) {
          return () => { placementScans++; return target[Symbol.iterator](); };
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
    const scanRoomStore = { source: new Uint8Array(0) } as unknown as IfcDataStore;
    registerRoomSymbolicSource(scanRoomStore, {
      dataStore: store,
      source: store.source,
      seededIds: new Set([50, 70]),
      ownerIds: new Map([[50, 150], [70, 170]]),
      placements: countedPlacements,
      baselines: new Map([[50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
      structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
    });
    const passCaches = new Map();
    for (let i = 0; i < 5; i++) resolvePlacementLocalToWorld(scanRoomStore, 170, passCaches, null);
    assert.equal(placementScans, 1, `expected room placements scanned once per geometry pass, got ${placementScans}`);
  });

  it('keeps legacy far-away room symbols on the plan when rtcFrame and points are absent', async () => {
    const farBytes = new TextEncoder().encode(makePlanFixture({ siteOffset: [2_600_000, 1_200_000, 0] }));
    const farPortable = await new IfcParser().parseColumnar(farBytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const farRoomStore = { source: new Uint8Array(0) } as unknown as IfcDataStore;
    registerRoomSymbolicSource(farRoomStore, {
      dataStore: farPortable,
      source: farPortable.source,
      seededIds: new Set([40, 50, 70]),
      ownerIds: new Map([[40, 140], [50, 150], [70, 170]]),
      placements: new Map([[50, { location: [0, 0, 0], refDirection: [0, 1, 0] }]]),
      baselines: new Map([[50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
      structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
    });
    const farSym = await roomDrawingSymbolic(farRoomStore);
    const farWinSegs = segmentsOf(farSym.lines, 170);
    assert.ok(farWinSegs.length > 0, 'legacy far room still renders window lines');
    for (const [a, b] of farWinSegs) {
      assert.ok(Math.hypot(a[0], a[1]) < 100 && Math.hypot(b[0], b[1]) < 100,
        `legacy far room window must stay near plan, got (${a[0]}, ${a[1]})..(${b[0]}, ${b[1]})`);
    }

    // Native placement caller (no bounds) keeps the exact STEP wall pivot (2600003, 1200003) instead of orbiting world zero.
    const wallLtw = resolvePlacementLocalToWorld(farRoomStore, 150, new Map(), null);
    assert.ok(wallLtw, 'far-room wall localToWorld resolves');
    assert.ok(Math.abs(wallLtw[3]! - 2_600_003) < 1e-3 && Math.abs(wallLtw[11]! - (-1_200_003)) < 1e-3,
      `wall origin must stay fixed at (2600003, -1200003), got (${wallLtw[3]}, ${wallLtw[11]})`);
  });

  it('rotates multiple children of a linework-less carrier around one shared pivot in a legacy far-away room', async () => {
    // Omit wall #50 Plan rep (#58) and add a second window #710 at x=4 along the wall (2m east of #70 at x=2).
    const twoWinStep = makePlanFixture({ siteOffset: [2_600_000, 1_200_000, 0] })
      .replace('#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#56,#58));', '#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#56));')
      .replace('ENDSEC;\nEND-ISO-10303-21;', [
        '#610=IFCOPENINGELEMENT(\'0000000000000000000610\',$,\'Open2\',$,$,#611,$,$);',
        '#611=IFCLOCALPLACEMENT(#51,#612);',
        '#612=IFCAXIS2PLACEMENT3D(#613,#64,#65);',
        '#613=IFCCARTESIANPOINT((4.,0.,0.9));',
        '#710=IFCWINDOW(\'0000000000000000000710\',$,\'Win2\',$,$,#711,#715,$,1.2,1.,.WINDOW.,.SINGLE_PANEL.,$);',
        '#711=IFCLOCALPLACEMENT(#611,#72);',
        '#715=IFCPRODUCTDEFINITIONSHAPE($,$,(#718));',
        '#718=IFCSHAPEREPRESENTATION(#18,\'Plan\',\'Curve2D\',(#781));',
        'ENDSEC;',
        'END-ISO-10303-21;',
      ].join('\n'));
    const bytes = new TextEncoder().encode(twoWinStep);
    const portable = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const roomStore = { source: new Uint8Array(0) } as unknown as IfcDataStore;
    registerRoomSymbolicSource(roomStore, {
      dataStore: portable,
      source: portable.source,
      seededIds: new Set([40, 50, 70, 710]),
      ownerIds: new Map([[40, 140], [50, 150], [70, 170], [710, 1710]]),
      placements: new Map([[50, { location: [0, 0, 0], refDirection: [0, 1, 0] }]]),
      baselines: new Map([[50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
      structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
    });
    const sym = await roomDrawingSymbolic(roomStore);
    const centerOf = (segs: Segment[]): [number, number] => {
      const pts = segs.flat();
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    };
    const c1 = centerOf(segmentsOf(sym.lines, 170));
    const c2 = centerOf(segmentsOf(sym.lines, 1710));
    // After +90° CCW wall turn around one shared pivot, centers originally 2m apart along +X must be 2m apart along -Y.
    assert.ok(Math.abs(c2[0] - c1[0]) < 1e-2 && Math.abs((c2[1] - c1[1]) - (-2)) < 1e-2,
      `children of linework-less carrier must share one pivot; got delta (${c2[0] - c1[0]}, ${c2[1] - c1[1]})`);
  });

  it('syncs roomSymbolicSource.rtcFrame after applyRoomSpatialContext in georeferenced room reconstruction (#14913)', async (t) => {
    const siteOffset: [number, number, number] = [500_000, 200_000, 0];
    const rtcFrame: RtcFrame = { x: 500_000, y: 200_000, z: 0, needsShift: true };
    const bytes = new TextEncoder().encode(makePlanFixture({ millimetres: true, siteOffset }));
    const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
    const coordInfo = {
      originShift: { x: 500_000, y: 200_000, z: 0 },
      originalBounds: { min: { x: 499_990, y: 199_990, z: -10 }, max: { x: 500_020, y: 200_020, z: 20 } },
      shiftedBounds: { min: { x: -10, y: -10, z: -10 }, max: { x: 20, y: 20, z: 20 } },
      hasLargeCoordinates: true,
      wasmRtcFrame: rtcFrame,
    };
    const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    const slot = collab.modelSlotRef('m0');
    await ownerShare(doc, blobs, [{
      modelId: 'geo-plan', name: 'geo-plan.ifc', store, isIfcx: false, meshes: [], idOffset: 0,
      schemaVersion: 'IFC4', fileName: 'geo-plan.ifc', portableStepSource: bytes,
      spatialContext: createRoomSpatialContext(store, coordInfo),
    }], new Map([['geo-plan', slot]]));
    const path = (id: number) => roomSlotPath(slot, store.entities.getGlobalId(id));
    collab.setPlacementBaseline(doc, path(50), { location: [0, 0, 0], refDirection: [1, 0, 0] });
    collab.setEntityPlacement(doc, path(50), { location: [0, 0, 0], refDirection: [0, 1, 0] });

    const live = joiner(doc, blobs, 'geo-room-live');
    t.after(() => live.reconstructor.teardown());
    await live.reconstructor.reconstruct();
    const liveStore = live.store.state().models.values().next().value!.ifcDataStore!;
    const source = roomSymbolicSource(liveStore);
    assert.ok(source, 'reconstructed georeferenced room attaches RoomSymbolicSource');
    assert.deepEqual(source.rtcFrame, rtcFrame, 'applyRoomSpatialContext must populate roomSymbolicSource.rtcFrame');
    assert.deepEqual(source.originShift, coordInfo.originShift,
      'applyRoomSpatialContext must populate roomSymbolicSource.originShift');
    assert.ok(roomDrawingContextKey(liveStore)?.includes('explicit:500000,200000,0,true'),
      `expected explicit RTC key, got ${roomDrawingContextKey(liveStore)}`);
    const winId = source.ownerIds.get(70)!;
    const sym = await roomDrawingSymbolic(liveStore);
    assertSegmentsNear(segmentsOf(sym.lines, winId), [[[3, -4.5], [3, -5.5]], [[3, -5.5], [2.7, -5.5]]],
      'georeferenced reconstructed room aligns turned window in explicit RTC frame');
    const frame = resolvePlacementLocalToWorld(liveStore, winId, new Map());
    assert.ok(frame, 'georeferenced room fallback opening frame resolves');
    assertSegmentsNear([[[frame[3], frame[11]], [frame[0], frame[8]]]], [[[500_003, -200_005], [0, -1]]],
      'georeferenced room fallback opening frame rotates in native world frame');
  });

  it('infers legacy room RTC past near-origin sites and moved walls (#14913)', async () => {
    // Exercise genuinely unframed `placeRoomSymbolic(rebasedFlat, source)` (no explicit frame, no source.rtcFrame)
    // so buildRoomChainContext runs legacy RTC inference and unknown-RTC fallback rather than using a forwarded frame.
    const rebasedFlat: FlatSymbolic = {
      ...createEmptyFlatSymbolic(),
      polyOwner: Uint32Array.from([70]),
      polyStart: Uint32Array.from([0, 3]),
      polyPoints: Float32Array.from([4.5, -3, 5.5, -3, 5.5, -3.3]),
      polyWorldY: Float32Array.from([0.9]),
    };
    const placedSegments = (placed: FlatSymbolic): [[number, number], [number, number]][] => [
      [[placed.polyPoints[0]!, placed.polyPoints[1]!], [placed.polyPoints[2]!, placed.polyPoints[3]!]],
      [[placed.polyPoints[2]!, placed.polyPoints[3]!], [placed.polyPoints[4]!, placed.polyPoints[5]!]],
    ];
    // 1. Site #30 sits at (0,0,0) while Building #35 carries the 500 km offset; #30 appears first in source.points.
    const siteZeroBuildingFar = makePlanFixture({ siteOffset: [0, 0, 0] })
      .replace('#38=IFCCARTESIANPOINT((0.,0.,0.));', '#38=IFCCARTESIANPOINT((500000.,200000.,0.));');
    const farStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(siteZeroBuildingFar).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const symA = placeRoomSymbolic(rebasedFlat, {
      dataStore: farStore,
      source: farStore.source,
      seededIds: new Set([30, 40, 50, 70]),
      ownerIds: new Map([[30, 130], [40, 140], [50, 150], [70, 170]]),
      baselines: new Map([[50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
      placements: new Map([[50, { location: [0, 0, 0], refDirection: [0, 1, 0] }]]),
      points: new Map([[30, [0, 0, 0]], [40, [1, 0, -2]]]),
      structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
    });
    assertSegmentsNear(placedSegments(symA), [[[3, -4.5], [3, -5.5]], [[3, -5.5], [2.7, -5.5]]],
      'near-origin site entry must not abort legacy RTC inference');

    // 2. Far-away wall #50 is both moved +10m in X and turned +90deg, and appears before unmoved storey #40 in points.
    const movedFarStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(makePlanFixture({ siteOffset: [500_000, 200_000, 0] })).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const symB = placeRoomSymbolic(rebasedFlat, {
      dataStore: movedFarStore,
      source: movedFarStore.source,
      seededIds: new Set([40, 50, 70]),
      ownerIds: new Map([[40, 140], [50, 150], [70, 170]]),
      baselines: new Map([[50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
      placements: new Map([[50, { location: [10, 0, 0], refDirection: [0, 1, 0] }]]),
      // Stale/moved point on wall #50 (+10m X) must be skipped so unmoved storey #40 supplies exact RTC (500000, 200000).
      points: new Map([[50, [13, 0, -3]], [40, [1, 0, -2]]]),
      structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
    });
    assertSegmentsNear(placedSegments(symB), [[[13, -4.5], [13, -5.5]], [[13, -5.5], [12.7, -5.5]]],
      'moved far-away wall must not leak its translation into inferred legacy RTC');

    // 3. Legacy room with wasmRtcOffset (no wasmRtcFrame), both without and with originShift:
    //    originShift is cancelled while wasmRtcOffset is NOT re-added on top of the legacy RTC anchor.
    for (const [label, originShift, storeyPt] of [
      ['zero-shift', { x: 0, y: 0, z: 0 }, [1, 0, -2] as const],
      ['nonzero-shift', { x: 7, y: 11, z: -13 }, [-6, -11, 11] as const],
    ] as const) {
      const symC = placeRoomSymbolic(rebasedFlat, {
        dataStore: movedFarStore,
        source: movedFarStore.source,
        seededIds: new Set([40, 50, 70]),
        ownerIds: new Map([[40, 140], [50, 150], [70, 170]]),
        baselines: new Map([[50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
        placements: new Map([[50, { location: [10, 0, 0], refDirection: [0, 1, 0] }]]),
        points: new Map([[40, storeyPt]]),
        originShift,
        structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
      });
      assertSegmentsNear(placedSegments(symC), [[[13, -4.5], [13, -5.5]], [[13, -5.5], [12.7, -5.5]]],
        `legacy wasmRtcOffset-only (${label}) keeps window at (13,-4.5)`);
    }

    // 4. Unknown-RTC pivot fallback when no unmarked anchor exists (#40 has no mesh, #50 has [] marker and far nativePoints):
    //    must NOT use far nativePoints [500003,0,-200003] when knownRtc is false; falls back to originShift-corrected displayed pivot [3,0,-3].
    for (const [label, originShift, wallPt] of [
      ['zero-shift', { x: 0, y: 0, z: 0 }, [3, 0, -3] as const],
      ['nonzero-shift', { x: 7, y: 11, z: -13 }, [-4, -11, 10] as const],
    ] as const) {
      const symD = placeRoomSymbolic(rebasedFlat, {
        dataStore: movedFarStore,
        source: movedFarStore.source,
        seededIds: new Set([40, 50, 70]),
        ownerIds: new Map([[40, 140], [50, 150], [70, 170]]),
        baselines: new Map([[50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
        placements: new Map([[50, { location: [10, 0, 0], refDirection: [0, 1, 0] }]]),
        points: new Map([[50, wallPt]]),
        nativePoints: new Map([[50, [500_003, 0, -200_003]]]),
        pointCarrierYaws: new Map([[50, []]]),
        originShift,
        structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
      });
      assertSegmentsNear(placedSegments(symD), [[[13, -4.5], [13, -5.5]], [[13, -5.5], [12.7, -5.5]]],
        `unknown-RTC remeshed pivot fallback (${label}) uses displayed pivot not far nativePoint -> (13,-4.5)`);
    }

    // 5. Headed unrebased [797,797,0] (needsShift: false, |x|,|y| <= 1000 yet hypot = 1131.37 > 1000):
    //    must keep native [800,0,-800] (both when explicit drawing frame is forwarded and in unframed standalone),
    //    not fall back to heading-rotated displayed [-800,0,-800].
    const headedStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(makePlanFixture({ siteOffset: [797, 797, 0] })).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const headedRoomSource: RoomSymbolicSource = {
      dataStore: headedStore,
      source: headedStore.source,
      seededIds: new Set([40, 50, 70]),
      ownerIds: new Map([[40, 140], [50, 150], [70, 170]]),
      baselines: new Map([[50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
      placements: new Map([[50, { location: [10, 0, 0], refDirection: [0, 1, 0] }]]),
      points: new Map([[50, [-800, 0, -800]]]),
      nativePoints: new Map([[50, [800, 0, -800]]]),
      pointCarrierYaws: new Map([[50, []]]),
      structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
    };
    const headedRoom = { source: new Uint8Array(0) } as unknown as IfcDataStore;
    registerRoomSymbolicSource(headedRoom, headedRoomSource);
    const headedExplicit = {
      mode: 'explicit' as const,
      key: 'explicit:797,797,0,false',
      frame: { x: 797, y: 797, z: 0, needsShift: false },
    };
    for (const [modeLabel, rtcCtx] of [
      ['explicit-needsShift-false', headedExplicit],
      ['unframed-standalone', { mode: 'standalone' as const, key: 'standalone' as const, frame: undefined }],
    ] as const) {
      const symH = await roomDrawingSymbolic(headedRoom, rtcCtx);
      assertSegmentsNear(segmentsOf(symH.lines, 170), [[[810, -801.5], [810, -802.5]], [[810, -802.5], [809.7, -802.5]]],
        `headed [797,797,0] (${modeLabel}) keeps native pivot (800,-800) -> (810,-801.5)`);
    }

    // 6. Elevation-triggered RTC [597,797,2000] (|z|=2000 > 1000 while XY hypot(600,800) == 1000 <= 1000):
    //    must reject unshifted STEP/native (600,2000,-800) when unframed and use explicit drawing frame or legacyRtcOffset/displayed pivot.
    const elevStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(makePlanFixture({ siteOffset: [597, 797, 2000] })).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const elevRtc = {
      mode: 'explicit' as const,
      key: 'explicit:597,797,2000,true',
      frame: { x: 597, y: 797, z: 2000, needsShift: true },
    };
    for (const [label, originShift, wallPt, legacyRtcOffset] of [
      ['framed-zero-shift', { x: 0, y: 0, z: 0 }, [3, 0, -3] as const, undefined],
      ['unframed-zero-shift', { x: 0, y: 0, z: 0 }, [3, 0, -3] as const, undefined],
      ['unframed-nonzero-shift', { x: 7, y: 11, z: -13 }, [-4, -11, 10] as const, undefined],
      ['unframed-legacyRtcOffset', { x: 7, y: 11, z: -13 }, [-800, 0, -800] as const, { x: 597, y: 797, z: 2000 }],
    ] as const) {
      const elevSource: RoomSymbolicSource = {
        dataStore: elevStore,
        source: elevStore.source,
        seededIds: new Set([40, 50, 70]),
        ownerIds: new Map([[40, 140], [50, 150], [70, 170]]),
        baselines: new Map([[50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
        placements: new Map([[50, { location: [10, 0, 0], refDirection: [0, 1, 0] }]]),
        points: new Map([[50, wallPt]]),
        nativePoints: new Map([[50, [600, 2000, -800]]]),
        pointCarrierYaws: new Map([[50, []]]),
        originShift,
        ...(legacyRtcOffset ? { legacyRtcOffset } : {}),
        structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
      };
      if (label === 'framed-zero-shift') {
        const elevRoom = { source: new Uint8Array(0) } as unknown as IfcDataStore;
        registerRoomSymbolicSource(elevRoom, elevSource);
        const symE = await roomDrawingSymbolic(elevRoom, elevRtc);
        assertSegmentsNear(segmentsOf(symE.lines, 170), [[[13, -4.5], [13, -5.5]], [[13, -5.5], [12.7, -5.5]]],
          `elevation [597,797,2000] (${label}) -> (13,-4.5)`);
      } else {
        const placed = placeRoomSymbolic(rebasedFlat, elevSource);
        assertSegmentsNear(placedSegments(placed), [[[13, -4.5], [13, -5.5]], [[13, -5.5], [12.7, -5.5]]],
          `elevation [597,797,2000] (${label}) -> (13,-4.5)`);
      }
    }

    // 7. Authoritative legacyRtcOffset MUST win over unmarked displayed-point inference (#14913 R16):
    //    +90deg model heading turns unmarked storey #40 STEP (598,799,2000) into displayed (-2,0,-1), which would
    //    infer heading-skewed RTC (600,798) and send #70 to (9,-6.5) if scanned before legacyRtcOffset (597,797,2000).
    const headedLegacySource: RoomSymbolicSource = {
      dataStore: elevStore,
      source: elevStore.source,
      seededIds: new Set([40, 50, 70]),
      ownerIds: new Map([[40, 140], [50, 150], [70, 170]]),
      baselines: new Map([[50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
      placements: new Map([[50, { location: [10, 0, 0], refDirection: [0, 1, 0] }]]),
      points: new Map([[40, [-2, 0, -1]], [50, [-3, 0, -3]]]),
      nativePoints: new Map([[50, [600, 2000, -800]]]),
      pointCarrierYaws: new Map([[50, []]]),
      legacyRtcOffset: { x: 597, y: 797, z: 2000 },
      structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
    };
    const placedHeadedLegacy = placeRoomSymbolic(rebasedFlat, headedLegacySource);
    assertSegmentsNear(placedSegments(placedHeadedLegacy), [[[13, -4.5], [13, -5.5]], [[13, -5.5], [12.7, -5.5]]],
      'authoritative legacyRtcOffset overrides heading-skewed unmarked #40 anchor -> (13,-4.5)');
    const headedLegacyRoom = { source: new Uint8Array(0) } as unknown as IfcDataStore;
    registerRoomSymbolicSource(headedLegacyRoom, headedLegacySource);
    const headedLegacyFrame = resolvePlacementLocalToWorld(headedLegacyRoom, 170, new Map());
    assert.ok(headedLegacyFrame);
    assertSegmentsNear([[[headedLegacyFrame[3], headedLegacyFrame[11]], [headedLegacyFrame[0], headedLegacyFrame[8]]]], [[[610, -802], [0, -1]]],
      'resolveEffectiveWorldPlacement uses authoritative legacyRtcOffset ahead of heading-skewed unmarked #40 -> (610,-802)');
  });

  it('composes move-before-ancestor-turn, mixed moves, and inverted storey in shared rooms (#14913)', async () => {
    const rtc = { mode: 'standalone' as const, key: 'standalone' as const, frame: undefined };
    const portableStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(makePlanFixture()).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const roomStore = { source: new Uint8Array(0) } as unknown as IfcDataStore;
    const baseRoom = (
      placements: Map<number, collab.LocalPlacement>,
      points: Map<number, [number, number, number]>,
      store: IfcDataStore = portableStore,
      pointCarrierYaws?: Map<number, ReadonlyArray<readonly [number, number]>>,
    ): RoomSymbolicSource => ({
      dataStore: store,
      source: store.source,
      seededIds: new Set([40, 50, 60, 70, 750, 80, 850]),
      ownerIds: new Map([[40, 140], [50, 150], [60, 160], [70, 170], [750, 1750], [80, 180], [850, 1850]]),
      baselines: new Map([
        [40, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
        [50, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
        [70, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
      ]),
      placements,
      points,
      ...(pointCarrierYaws ? { pointCarrierYaws } : {}),
      movesAlongModel: true,
      structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
    });

    // Example 1: Window at (5,3) moved +1m X, then Wall turned +90deg about (3,3) -> Window at (3,6), Nested at (2.8,6.5).
    // Remesh after wall turn writes points[70] = actual(3,0.9,-6) - move(1,0,0) = [2,0.9,-6].
    registerRoomSymbolicSource(roomStore, baseRoom(
      new Map([
        [50, { location: [0, 0, 0], refDirection: [0, 1, 0] }],
        [70, { location: [1, 0, 0], refDirection: [1, 0, 0] }],
      ]),
      new Map([[40, [1, 0, -2]], [50, [3, 0, -3]], [70, [2, 0.9, -6]], [80, [2.8, 0.9, -6.5]]]),
    ));
    const ex1 = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(ex1.lines, 170), [[[3, -5.5], [3, -6.5]], [[3, -6.5], [2.7, -6.5]]],
      'window moved +1m X before wall +90deg lands at IFC (3,6)');
    assertSegmentsNear(segmentsOf(ex1.lines, 180), [[[2.8, -6.5], [2.8, -6.9]]],
      'nested child follows window moved before wall +90deg');
    const ex1Frame = resolvePlacementLocalToWorld(roomStore, 170, new Map());
    assert.ok(ex1Frame);
    assertSegmentsNear([[[ex1Frame[3], ex1Frame[11]], [ex1Frame[0], ex1Frame[8]]]], [[[3, -6], [0, -1]]],
      'fallback opening frame lands at IFC (3,6)');

    // Mixed order: after Example 1, guest moves Window another +2m in model +X -> total location [3,0,0], Window at (5,6).
    registerRoomSymbolicSource(roomStore, baseRoom(
      new Map([
        [50, { location: [0, 0, 0], refDirection: [0, 1, 0] }],
        [70, { location: [3, 0, 0], refDirection: [1, 0, 0] }],
      ]),
      new Map([[40, [1, 0, -2]], [50, [3, 0, -3]], [70, [2, 0.9, -6]]]),
    ));
    const mixed = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(mixed.lines, 170), [[[5, -5.5], [5, -6.5]], [[5, -6.5], [4.7, -6.5]]],
      'mixed move-before-turn + move-after-turn lands at IFC (5,6)');

    // Example 2: Wall moved +1m X, then Storey turned +90deg about (1,2) -> Wall at (0,5), Window at (0,7), WallNote at (-0.5,7).
    // Remesh after storey turn writes points[50] = actual(0,0,-5) - move(1,0,0) = [-1,0,-5].
    registerRoomSymbolicSource(roomStore, baseRoom(
      new Map([
        [40, { location: [0, 0, 0], refDirection: [0, 1, 0] }],
        [50, { location: [1, 0, 0], refDirection: [1, 0, 0] }],
      ]),
      new Map([[40, [1, 0, -2]], [50, [-1, 0, -5]], [70, [0, 0.9, -7]]]),
    ));
    const ex2 = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(ex2.lines, 150), [[[0, -5], [0, -9]]],
      'wall moved +1m X before storey +90deg lands at IFC (0,5)');
    assertSegmentsNear(segmentsOf(ex2.lines, 170), [[[0, -6.5], [0, -7.5]], [[0, -7.5], [-0.3, -7.5]]],
      'window follows wall moved before storey +90deg to IFC (0,7)');
    assertSegmentsNear(segmentsOf(ex2.lines, 180), [[[-0.2, -7.5], [-0.2, -7.9]]],
      'nested child follows wall moved before storey +90deg');
    assertSegmentsNear(segmentsOf(ex2.lines, 1850), [[[-0.5, -7], [-0.5, -8]]],
      'meshless annotation without points[850] follows wall moved before storey +90deg');
    const ex2Frame = resolvePlacementLocalToWorld(roomStore, 170, new Map());
    assert.ok(ex2Frame);
    assertSegmentsNear([[[ex2Frame[3], ex2Frame[11]], [ex2Frame[0], ex2Frame[8]]]], [[[0, -7], [0, -1]]],
      'fallback opening frame lands at IFC (0,7)');

    // Inverted storey (Axis=(0,0,-1)): yawAlongModel publishes local +90deg wall turn as -90deg in model axes.
    const invStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(makePlanFixture({ storeyAxisZ: -1 })).buffer as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const invRoom = { source: new Uint8Array(0) } as unknown as IfcDataStore;
    registerRoomSymbolicSource(invRoom, baseRoom(
      new Map([[50, { location: [0, 0, 0], refDirection: [0, -1, 0] }]]),
      new Map([[40, [1, 0, -2]], [50, [3, 0, -1]], [70, [3, -0.9, 1]]]),
      invStore,
    ));
    const invSym = await roomDrawingSymbolic(invRoom, rtc);
    assertSegmentsNear(segmentsOf(invSym.lines, 150), [[[3, -1], [3, 3]]],
      'room wall on inverted storey turns opposite in model axes');
    assertSegmentsNear(segmentsOf(invSym.lines, 170), [[[3, 0.5], [3, 1.5]], [[3, 1.5], [2.7, 1.5]]],
      'room window on inverted storey follows wall');

    // Baseline-coincidence counterexample (#14913): move #70 by -2m X onto wall #50's pivot (3,3),
    // then move wall #50 +1m Y and turn +90deg -> real window stands at IFC (3,4) = plan (3,-4).
    // Under #15394, stripping own+carrier move [-2,0,-1] from [3,0.9,-4] publishes [5,0.9,-3] === STEP baseline.
    const coincPlacements = new Map<number, collab.LocalPlacement>([
      [50, { location: [0, 1, 0], refDirection: [0, 1, 0] }],
      [70, { location: [-2, 0, 0], refDirection: [1, 0, 0] }],
    ]);
    const coincPoints = new Map<number, [number, number, number]>([
      [40, [1, 0, -2]], [50, [3, 0, -3]], [70, [5, 0.9, -3]],
    ]);
    registerRoomSymbolicSource(roomStore, baseRoom(coincPlacements, coincPoints, portableStore, new Map([[70, [[50, Math.PI / 2]]]])));
    const coincFresh = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(coincFresh.lines, 170), [[[3, -3.5], [3, -4.5]], [[3, -4.5], [2.7, -4.5]]],
      'refreshed baseline-coincident point resolves owner 170 to plan (3,-4)');
    const coincFrame = resolvePlacementLocalToWorld(roomStore, 170, new Map());
    assert.ok(coincFrame);
    assertSegmentsNear([[[coincFrame[3], coincFrame[11]], [coincFrame[0], coincFrame[8]]]], [[[3, -4], [0, -1]]],
      'refreshed baseline-coincident opening frame resolves to plan (3,-4)');

    // Stale-point guard retained: both an unremeshed seed (no carrierYaws) and a prior shape-only remesh (empty [])
    // reject [5,0.9,-3] rather than mistaking it for post-turn geometry.
    for (const staleYaws of [undefined, new Map<number, ReadonlyArray<readonly [number, number]>>([[70, []]])] as const) {
      registerRoomSymbolicSource(roomStore, baseRoom(coincPlacements, coincPoints, portableStore, staleYaws));
      const coincStale = await roomDrawingSymbolic(roomStore, rtc);
      assertSegmentsNear(segmentsOf(coincStale.lines, 170), [[[1, -5.5], [1, -6.5]], [[1, -6.5], [0.7, -6.5]]],
        `stale guard retained for carrierYaws=${staleYaws ? 'empty' : 'none'}`);
    }

    // Opposite-pivot zero-net-yaw regression (#14913): storey #40 +90deg about (1,-2) and wall #50 -90deg about (3,-3)
    // compose to a pure translation (-3,-1) with net yaw 0. A prior shape-only remesh (empty carrierYaws []) must NOT
    // match live [[40, +pi/2], [50, -pi/2]] — both stale [] and unmarked undefined must land at (0,-4), axis (1,0).
    const oppPlacements = new Map<number, collab.LocalPlacement>([
      [40, { location: [0, 0, 0], refDirection: [0, 1, 0] }],
      [50, { location: [0, 0, 0], refDirection: [0, -1, 0] }],
      [70, { location: [-2, 0, 0], refDirection: [1, 0, 0] }],
    ]);
    for (const staleYaws of [undefined, new Map<number, ReadonlyArray<readonly [number, number]>>([[70, []]])] as const) {
      registerRoomSymbolicSource(roomStore, baseRoom(oppPlacements, coincPoints, portableStore, staleYaws));
      const oppStale = await roomDrawingSymbolic(roomStore, rtc);
      assertSegmentsNear(segmentsOf(oppStale.lines, 170), [[[-0.5, -4], [0.5, -4]], [[0.5, -4], [0.5, -4.3]]],
        `opposite-pivot stale (${staleYaws ? 'empty' : 'unmarked'}) window lands at (0,-4)`);
      const oppStaleFrame = resolvePlacementLocalToWorld(roomStore, 170, new Map());
      assert.ok(oppStaleFrame);
      assertSegmentsNear([[[oppStaleFrame[3], oppStaleFrame[11]], [oppStaleFrame[0], oppStaleFrame[8]]]], [[[0, -4], [1, 0]]],
        `opposite-pivot stale (${staleYaws ? 'empty' : 'unmarked'}) opening frame lands at (0,-4)`);
    }

    // Refreshed opposite-pivot control: wall -90deg, window moved -2m X to (1,1), then storey +90deg -> window at (2,-2);
    // remesh strips [-2,0,0] -> points[70] = [4,0.9,-2] with exact per-carrier yaws [[40,+pi/2],[50,-pi/2]] (net yaw 0).
    const oppRefreshedPoints = new Map<number, [number, number, number]>([
      [40, [1, 0, -2]], [50, [3, 0, -3]], [70, [4, 0.9, -2]],
    ]);
    registerRoomSymbolicSource(roomStore, baseRoom(
      oppPlacements, oppRefreshedPoints, portableStore,
      new Map([[70, [[40, Math.PI / 2], [50, -Math.PI / 2]]]]),
    ));
    const oppFresh = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(oppFresh.lines, 170), [[[1.5, -2], [2.5, -2]], [[2.5, -2], [2.5, -2.3]]],
      'refreshed opposite-pivot zero-net-yaw window resolves to plan (2,-2)');
    const oppFreshFrame = resolvePlacementLocalToWorld(roomStore, 170, new Map());
    assert.ok(oppFreshFrame);
    assertSegmentsNear([[[oppFreshFrame[3], oppFreshFrame[11]], [oppFreshFrame[0], oppFreshFrame[8]]]], [[[2, -2], [1, 0]]],
      'refreshed opposite-pivot zero-net-yaw opening frame resolves to plan (2,-2)');

    // Owner-fallback path with opposite-pivot zero-net-yaw: wall #50 moved +1m X without points[50].
    // Stale empty [] on window #70 rejects [5,0.9,-3] -> (3,-4); refreshed [[40,+pi/2],[50,-pi/2]] trusts [1,0.9,-5] -> (2,-5).
    const fbPlacements = new Map<number, collab.LocalPlacement>([
      [40, { location: [0, 0, 0], refDirection: [0, 1, 0] }],
      [50, { location: [1, 0, 0], refDirection: [0, -1, 0] }],
    ]);
    const fbStalePoints = new Map<number, [number, number, number]>([[40, [1, 0, -2]], [70, [5, 0.9, -3]]]);
    registerRoomSymbolicSource(roomStore, baseRoom(fbPlacements, fbStalePoints, portableStore, new Map([[70, []]])));
    const fbStale = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(fbStale.lines, 170), [[[2.5, -4], [3.5, -4]], [[3.5, -4], [3.5, -4.3]]],
      'owner-fallback opposite-pivot stale [] rejects baseline point -> (3,-4)');
    const fbFreshPoints = new Map<number, [number, number, number]>([[40, [1, 0, -2]], [70, [1, 0.9, -5]]]);
    registerRoomSymbolicSource(roomStore, baseRoom(
      fbPlacements, fbFreshPoints, portableStore,
      new Map([[70, [[40, Math.PI / 2], [50, -Math.PI / 2]]]]),
    ));
    const fbFresh = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(fbFresh.lines, 170), [[[1.5, -5], [2.5, -5]], [[2.5, -5], [2.5, -5.3]]],
      'owner-fallback opposite-pivot refreshed [[40,+pi/2],[50,-pi/2]] trusts point -> (2,-5)');

    // Zero-translation residual retention (#14913 Repro 2): move #50 back by -1m X to [0,0,0] while keeping
    // #40 +90deg, #50 -90deg, no points[50], points[70]=[1,0.9,-5], and matching [[40,+pi/2],[50,-pi/2]].
    // Window at (2,-5) follows to (1,-5) even though every raw translation is now zero.
    const fbZeroPlacements = new Map<number, collab.LocalPlacement>([
      [40, { location: [0, 0, 0], refDirection: [0, 1, 0] }],
      [50, { location: [0, 0, 0], refDirection: [0, -1, 0] }],
    ]);
    registerRoomSymbolicSource(roomStore, baseRoom(
      fbZeroPlacements, fbFreshPoints, portableStore,
      new Map([[70, [[40, Math.PI / 2], [50, -Math.PI / 2]]]]),
    ));
    const fbZeroFresh = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(fbZeroFresh.lines, 170), [[[0.5, -5], [1.5, -5]], [[1.5, -5], [1.5, -5.3]]],
      'zero-translation matched opposite-pivot window retains residual -> (1,-5)');
    const fbZeroFrame = resolvePlacementLocalToWorld(roomStore, 170, new Map());
    assert.ok(fbZeroFrame);
    assertSegmentsNear([[[fbZeroFrame[3], fbZeroFrame[11]], [fbZeroFrame[0], fbZeroFrame[8]]]], [[[1, -5], [1, 0]]],
      'zero-translation matched opposite-pivot opening frame retains residual -> (1,-5)');

    // Stale, unmarked, partial, and duplicate-carrier-ID controls at zero translation all reject [1,0.9,-5] -> pure rotation (2,-4).
    for (const badYaws of [
      undefined,
      new Map<number, ReadonlyArray<readonly [number, number]>>([[70, []]]),
      new Map<number, ReadonlyArray<readonly [number, number]>>([[70, [[50, -Math.PI / 2]]]]),
      new Map<number, ReadonlyArray<readonly [number, number]>>([[70, [[40, Math.PI / 2], [40, Math.PI / 2], [50, -Math.PI / 2]]]]),
    ] as const) {
      registerRoomSymbolicSource(roomStore, baseRoom(fbZeroPlacements, fbFreshPoints, portableStore, badYaws));
      const fbZeroBad = await roomDrawingSymbolic(roomStore, rtc);
      assertSegmentsNear(segmentsOf(fbZeroBad.lines, 170), [[[1.5, -4], [2.5, -4]], [[2.5, -4], [2.5, -4.3]]],
        'zero-translation stale/unmarked/partial/duplicate-id marker rejected -> pure rotation (2,-4)');
    }

    // Nested carrier at zero translation (#14913): #50 +90deg +1m Y, #70 returned to [0,0,0] with matched
    // points[70]=[5,0.9,-3] (residual (+2,+2) -> (5,-4)); nested child #80 without its own points[80] inherits #70's residual -> (4.8,-4.5).
    const nestedZeroPlacements = new Map<number, collab.LocalPlacement>([
      [50, { location: [0, 1, 0], refDirection: [0, 1, 0] }],
      [70, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
    ]);
    registerRoomSymbolicSource(roomStore, baseRoom(
      nestedZeroPlacements, coincPoints, portableStore,
      new Map([[70, [[50, Math.PI / 2]]]]),
    ));
    const nestedZero = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(nestedZero.lines, 170), [[[5, -3.5], [5, -4.5]], [[5, -4.5], [4.7, -4.5]]],
      'zero-translation single-parent window lands at (5,-4)');
    assertSegmentsNear(segmentsOf(nestedZero.lines, 180), [[[4.8, -4.5], [4.8, -4.9]]],
      'nested child #80 without points[80] inherits zero-translation carrier #70 residual -> (4.8,-4.5)');

    // True undo controls: (a) window moved AFTER turn and undone back to [0,0,0] keeps rotated baseline (3,-6);
    // (b) wall turn undone back to 0deg ignores stale [[50,+pi/2]] marker and returns to STEP baseline (5,-3).
    const postTurnUndoPoints = new Map<number, [number, number, number]>([
      [40, [1, 0, -2]], [50, [3, 0, -3]], [70, [3, 0.9, -5]],
    ]);
    registerRoomSymbolicSource(roomStore, baseRoom(
      nestedZeroPlacements, postTurnUndoPoints, portableStore,
      new Map([[70, [[50, Math.PI / 2]]]]),
    ));
    const postTurnUndo = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(postTurnUndo.lines, 170), [[[3, -5.5], [3, -6.5]], [[3, -6.5], [2.7, -6.5]]],
      'true undo of post-turn window move stays at rotated baseline (3,-6)');

    const fullUndoPlacements = new Map<number, collab.LocalPlacement>([
      [50, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
      [70, { location: [0, 0, 0], refDirection: [1, 0, 0] }],
    ]);
    registerRoomSymbolicSource(roomStore, baseRoom(
      fullUndoPlacements, fbFreshPoints, portableStore,
      new Map([[70, [[50, Math.PI / 2]]]]),
    ));
    const fullUndo = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(fullUndo.lines, 170), [[[4.5, -3], [5.5, -3]], [[5.5, -3], [5.5, -3.3]]],
      'true undo of wall turn ignores stale carrierYaws marker and returns to STEP baseline (5,-3)');

    // Settled non-commuting reset (#14913 R11): T(-2 X) -> R(+90deg) -> T(+2 X) -> R(-90deg) restores both
    // raw deltas to [0,0,0] and [1,0,0] while leaving fresh baked point [3,0.9,-1] with explicit [] carrierYaws.
    // Explicit [] retains the real (3,-1) residual (and propagates to nested #80); unmarked undefined returns to (5,-3).
    const settledResetPoints = new Map<number, [number, number, number]>([
      [40, [1, 0, -2]], [50, [3, 0, -3]], [70, [3, 0.9, -1]],
    ]);
    registerRoomSymbolicSource(roomStore, baseRoom(
      fullUndoPlacements, settledResetPoints, portableStore,
      new Map([[70, []]]),
    ));
    const settledReset = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(settledReset.lines, 170), [[[2.5, -1], [3.5, -1]], [[3.5, -1], [3.5, -1.3]]],
      'settled non-commuting reset with explicit [] retains residual -> (3,-1)');
    const settledResetFrame = resolvePlacementLocalToWorld(roomStore, 170, new Map());
    assert.ok(settledResetFrame);
    assertSegmentsNear([[[settledResetFrame[3], settledResetFrame[11]], [settledResetFrame[0], settledResetFrame[8]]]], [[[3, -1], [1, 0]]],
      'settled non-commuting reset opening frame resolves to (3,-1), axis (1,0)');
    assertSegmentsNear(segmentsOf(settledReset.lines, 180), [[[3.5, -1.2], [3.9, -1.2]]],
      'nested child #80 without points[80] inherits settled reset residual -> (3.5,-1.2)');

    registerRoomSymbolicSource(roomStore, baseRoom(fullUndoPlacements, settledResetPoints, portableStore));
    const unmarkedReset = await roomDrawingSymbolic(roomStore, rtc);
    assertSegmentsNear(segmentsOf(unmarkedReset.lines, 170), [[[4.5, -3], [5.5, -3]], [[5.5, -3], [5.5, -3.3]]],
      'unmarked seed at zero deltas ignores [3,0.9,-1] and stays at STEP baseline (5,-3)');
  });

  it('reconcileFile remeshes hosted fillings after guest wall move or turn so stale points never drift (#14913)', async (t) => {
    const rtc: RtcFrame = { x: 0, y: 0, z: 0, needsShift: false };
    const unitMesh = (expressId: number, [cx, cy, cz]: readonly [number, number, number]) => ({
      expressId,
      ifcType: expressId === 50 ? 'IfcWall' : 'IfcWindow',
      positions: Float32Array.from([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([0, 1, 2]),
      color: [0.8, 0.8, 0.8, 1] as [number, number, number, number],
      origin: [cx, cy, cz] as [number, number, number],
    });
    const state = () => useViewerStore.getState();

    for (const mode of ['guestMoveWallY', 'guestTurnWallAgain'] as const) {
      const modelId = `r3-${mode}`;
      const { store, model } = await mountOwnModel(modelId, {}, rtc);
      const pts = placementPoints(state(), modelId);
      const geometryResult = buildGeometryResultFromMeshes([
        unitMesh(50, pts(50)!),
        unitMesh(70, pts(70)!),
      ]);
      geometryResult.coordinateInfo.wasmRtcFrame = rtc;
      useViewerStore.setState({
        models: new Map([[modelId, { ...model, geometryResult: geometryResult as unknown as GeometryResult }]]),
        geometryResult: geometryResult as unknown as GeometryResult,
      });

      let remeshCount = 0;
      setRemeshClientFactory(async () => ({
        alive: true,
        dispose: () => {},
        setConfig: () => {},
        styleWire: async () => ({
          styleIds: new Uint32Array(),
          styleColors: new Uint8Array(),
          materialElementIds: new Uint32Array(),
          materialColorCounts: new Uint32Array(),
          materialColors: new Uint8Array(),
        }),
        remesh: async (req) => {
          remeshCount += 1;
          const nowPts = placementPoints(state(), modelId);
          const meshes = Array.from(req.targets)
            .filter((id) => id === 50 || id === 70)
            .map((id) => unitMesh(id, nowPts(id)!));
          return { meshes, csgFailures: 0, ms: { prepass: 0, produce: 0 } };
        },
      }));

      try {
        const seed = await prepareShareSeed(state().models, state().mutationViews, modelId, 'all');
        await state().startCollab({ roomId: `${modelId}-${crypto.randomUUID()}`, role: 'admin', seed: { models: seed.models } });
        const attempt = liveCollabAttempt()!, doc = attempt.session!.doc, blobs = await attempt.blobStore();
        const guestDoc = collab.createCollabDoc();
        roomYjs.applyUpdate(guestDoc, roomYjs.encodeStateAsUpdate(doc));
        const forwardToGuest = (u: Uint8Array) => roomYjs.applyUpdate(guestDoc, u);
        doc.on('update', forwardToGuest);
        const live = joiner(guestDoc, blobs, `${modelId}-live`);
        await live.reconstructor.reconstruct();
        live.reconstructor.attachLive();
        const data = (p: typeof live) => p.store.state().models.values().next().value!.ifcDataStore!;
        const wallPath = pathForEntity(store, 50)!, winPath = pathForEntity(store, 70)!;

        try {
          // 1. Owner turns wall +90deg about (3,3) -> remesh sets window point to [3, 0.9, -5].
          assert.ok(state().rotateEntity(modelId, 50, Math.PI / 2).ok);
          for (const until = Date.now() + 5000; ;) {
            const p = collab.getPlacementPoint(doc, winPath);
            if (remeshCount >= 1 && p && Math.abs(p[0] - 3) < 1e-4 && Math.abs(p[2] + 5) < 1e-4) break;
            if (Date.now() > until) assert.fail('step 1 wall turn remesh did not settle');
            await new Promise((r) => setTimeout(r, 20));
          }

          // 2. Guest moves window +1m X -> owner reconcileFile writes (4,5) to STEP; window point remains [3, 0.9, -5].
          const sendFromGuest = (fn: (peer: ReturnType<typeof collab.createCollabDoc>) => void) => {
            const peer = collab.createCollabDoc();
            roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(doc));
            peer.transact(() => fn(peer));
            roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer));
          };
          sendFromGuest((peer) => {
            collab.setEntityPlacement(peer, winPath, { location: [1, 0, 0], refDirection: [1, 0, 0] });
          });
          assert.deepEqual(collab.getPlacementPoint(doc, winPath)?.map((v) => Math.round(v * 10) / 10), [3, 0.9, -5]);

          // 3. Guest either moves wall +1m Y (Case A: window -> (4,6); #15394 strips own+carrier move so point stays [3,0.9,-5])
          //    or turns wall another +90deg (Case B: window -> (1,4), point -> [0,0.9,-4]).
          const remeshesBefore = remeshCount;
          sendFromGuest((peer) => {
            collab.setEntityPlacement(peer, wallPath, mode === 'guestMoveWallY'
              ? { location: [0, 1, 0], refDirection: [0, 1, 0] }
              : { location: [0, 0, 0], refDirection: [-1, 0, 0] });
          });
          const expectedPt = mode === 'guestMoveWallY' ? [3, -5] as const : [0, -4] as const;
          for (const until = Date.now() + 5000; ;) {
            const src = roomSymbolicSource(data(live));
            const p = src?.points?.get(70);
            if (remeshCount > remeshesBefore && p
              && Math.abs(p[0] - expectedPt[0]) < 1e-4 && Math.abs(p[2] - expectedPt[1]) < 1e-4) break;
            if (Date.now() > until) {
              assert.fail(`${mode} did not republish window point: remeshCount=${remeshCount}, docPt=${JSON.stringify(collab.getPlacementPoint(doc, winPath))}`);
            }
            await new Promise((r) => setTimeout(r, 20));
          }
          // Let async `mirrorEntityGeometry` settle so both Case A and Case B assert post-mirror state.
          await new Promise((r) => setTimeout(r, 50));

          const lateDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(lateDoc, roomYjs.encodeStateAsUpdate(doc));
          const late = joiner(lateDoc, blobs, `${modelId}-late`);
          try {
            await late.reconstructor.reconstruct();
            for (const person of [null, live, late]) {
              const remote = person ? data(person) : store;
              const src = roomSymbolicSource(remote);
              const winId = person ? src!.ownerIds.get(70)! : 70;
              const handleId = person ? src!.ownerIds.get(80)! : 80;
              const sym = await roomDrawingSymbolic(remote, person ? undefined : { mode: 'standalone', key: 'standalone', frame: undefined });
              const frame = resolvePlacementLocalToWorld(remote, winId, new Map());
              assert.ok(frame, `${mode} fallback frame resolves`);
              const label = `${mode}:${!person ? 'owner' : person === live ? 'live' : 'late'}`;
              if (mode === 'guestMoveWallY') {
                // Case A: Window at IFC (4,6) facing +Y (drawing (4,-6), tick toward -X).
                assertSegmentsNear(segmentsOf(sym.lines, winId), [[[4, -5.5], [4, -6.5]], [[4, -6.5], [3.7, -6.5]]], `${label} window`);
                assertSegmentsNear(segmentsOf(sym.lines, handleId), [[[3.8, -6.5], [3.8, -6.9]]], `${label} handle`);
                assertSegmentsNear([[[frame[3], frame[11]], [frame[0], frame[8]]]], [[[4, -6], [0, -1]]], `${label} frame`);
              } else {
                // Case B: Wall at +180deg -> Window at IFC (1,4) facing -X (drawing (1,-4), tick toward +Y).
                assertSegmentsNear(segmentsOf(sym.lines, winId), [[[1.5, -4], [0.5, -4]], [[0.5, -4], [0.5, -3.7]]], `${label} window`);
                assertSegmentsNear(segmentsOf(sym.lines, handleId), [[[0.5, -3.8], [0.1, -3.8]]], `${label} handle`);
                assertSegmentsNear([[[frame[3], frame[11]], [frame[0], frame[8]]]], [[[1, -4], [-1, 0]]], `${label} frame`);
              }
            }
          } finally {
            late.reconstructor.teardown();
          }
        } finally {
          live.reconstructor.teardown();
          doc.off('update', forwardToGuest);
        }
      } finally {
        state().stopCollab();
        setRemeshClientFactory(null);
      }
    }
    assert.ok(t);
  });

  it('reconcileFile refuses whole when a guest moves or turns a colour-merged host wall with a dedicated hosted window (with or without aggregate parts) (#14913)', async () => {
    const rtc: RtcFrame = { x: 0, y: 0, z: 0, needsShift: false };
    const unitMesh = (expressId: number, [cx, cy, cz]: readonly [number, number, number]) => ({
      expressId,
      ifcType: expressId === 50 ? 'IfcWall' : 'IfcWindow',
      positions: Float32Array.from([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([0, 1, 2]),
      color: [0.8, 0.8, 0.8, 1] as [number, number, number, number],
      origin: [cx, cy, cz] as [number, number, number],
    });
    const state = () => useViewerStore.getState();

    for (const variant of ['hosted-only', 'with-aggregate-part'] as const) {
      const modelId = `r5-colour-merged-host-${variant}`;
      const extraData = variant === 'with-aggregate-part'
        ? [
            "#92=IFCBUILDINGELEMENTPART('0000000000000000000092',$,'Part',$,$,$,$,$,$);",
            "#97=IFCRELAGGREGATES('0000000000000000000097',$,$,$,#50,(#92));",
          ].join('\n')
        : '';
      const { store, model } = await mountOwnModel(modelId, { extraData }, rtc);
      const pts = placementPoints(state(), modelId);
      const wallMesh: ReturnType<typeof unitMesh> & { entityIds?: Uint32Array } = unitMesh(50, pts(50)!);
      const winMesh: ReturnType<typeof unitMesh> & { entityIds?: Uint32Array } = unitMesh(70, pts(70)!);
      // Mark host wall as colour-merged while hosted window stays dedicated.
      wallMesh.entityIds = new Uint32Array(wallMesh.positions.length / 3).fill(50);
      wallMesh.entityIds[0] = 999_999;
      const geometryResult = buildGeometryResultFromMeshes([wallMesh, winMesh]);
      geometryResult.coordinateInfo.wasmRtcFrame = rtc;
      useViewerStore.setState({
        models: new Map([[modelId, { ...model, geometryResult: geometryResult as unknown as GeometryResult }]]),
        geometryResult: geometryResult as unknown as GeometryResult,
      });

      const remeshCalls: number[][] = [];
      setRemeshClientFactory(async () => ({
        alive: true,
        dispose: () => {},
        setConfig: () => {},
        styleWire: async () => ({
          styleIds: new Uint32Array(),
          styleColors: new Uint8Array(),
          materialElementIds: new Uint32Array(),
          materialColorCounts: new Uint32Array(),
          materialColors: new Uint8Array(),
        }),
        remesh: async (req) => {
          const targets = Array.from(req.targets);
          remeshCalls.push(targets);
          const nowPts = placementPoints(state(), modelId);
          const meshes = targets
            .filter((id) => id === 50 || id === 70)
            .map((id) => unitMesh(id, nowPts(id)!));
          return { meshes, csgFailures: 0, ms: { prepass: 0, produce: 0 } };
        },
      }));

      try {
        const seed = await prepareShareSeed(state().models, state().mutationViews, modelId, 'all');
        await state().startCollab({ roomId: `${modelId}-${crypto.randomUUID()}`, role: 'admin', seed: { models: seed.models } });
        const attempt = liveCollabAttempt()!, doc = attempt.session!.doc;
        const wallPath = pathForEntity(store, 50)!, winPath = pathForEntity(store, 70)!;
        const initialWinPoint = collab.getPlacementPoint(doc, winPath);
        const sendFromGuest = (fn: (peer: ReturnType<typeof collab.createCollabDoc>) => void) => {
          const peer = collab.createCollabDoc();
          roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(doc));
          peer.transact(() => fn(peer));
          roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer));
        };

        // Guest moves the colour-merged host wall +1m Y -> must refuse whole, never detach window alone.
        sendFromGuest((peer) => {
          collab.setEntityPlacement(peer, wallPath, { location: [0, 1, 0], refDirection: [1, 0, 0] });
        });
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(remeshCalls.length, 0, `${variant}: guest move on colour-merged host must not remesh unmerged window alone`);
        assert.deepEqual(collab.getPlacementPoint(doc, winPath), initialWinPoint, `${variant}: window placementPoint stays untouched on whole refusal`);

        // Guest turns the colour-merged host wall +90deg -> also refuses whole.
        sendFromGuest((peer) => {
          collab.setEntityPlacement(peer, wallPath, { location: [0, 1, 0], refDirection: [0, 1, 0] });
        });
        await new Promise((r) => setTimeout(r, 80));
        assert.equal(remeshCalls.length, 0, `${variant}: guest turn on colour-merged host must also refuse whole`);

        // Reverse: dedicated host wall + colour-merged window -> guest move still meshes the wall and drops only the merged window.
        delete wallMesh.entityIds;
        winMesh.entityIds = new Uint32Array(winMesh.positions.length / 3).fill(70);
        winMesh.entityIds[0] = 999_999;
        sendFromGuest((peer) => {
          collab.setEntityPlacement(peer, wallPath, { location: [1, 1, 0], refDirection: [0, 1, 0] });
        });
        for (const until = Date.now() + 5000; remeshCalls.length === 0;) {
          if (Date.now() > until) assert.fail(`${variant}: dedicated host wall with colour-merged window did not remesh on guest move`);
          await new Promise((r) => setTimeout(r, 20));
        }
        assert.equal(remeshCalls.length, 1);
        assert.ok(remeshCalls[0].includes(50) && !remeshCalls[0].includes(70),
          `${variant}: expected wall 50 without merged window 70, got ${JSON.stringify(remeshCalls[0])}`);
      } finally {
        state().stopCollab();
        setRemeshClientFactory(null);
      }
    }
  });

  it('reconcileFile retry preserves primaryId when host wall becomes colour-merged mid-remesh (#14913)', async () => {
    const rtc: RtcFrame = { x: 0, y: 0, z: 0, needsShift: false };
    const unitMesh = (expressId: number, [cx, cy, cz]: readonly [number, number, number]) => ({
      expressId,
      ifcType: expressId === 50 ? 'IfcWall' : 'IfcWindow',
      positions: Float32Array.from([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([0, 1, 2]),
      color: [0.8, 0.8, 0.8, 1] as [number, number, number, number],
      origin: [cx, cy, cz] as [number, number, number],
    });
    const state = () => useViewerStore.getState();
    const extraData = [
      "#92=IFCBUILDINGELEMENTPART('0000000000000000000092',$,'Part',$,$,$,$,$,$);",
      "#97=IFCRELAGGREGATES('0000000000000000000097',$,$,$,#50,(#92));",
    ].join('\n');

    for (const retryKind of ['content-changed', 'worker-disposed'] as const) {
      const modelId = `r6-retry-primary-${retryKind}`;
      const { store, model } = await mountOwnModel(modelId, { extraData }, rtc);
      const pts = placementPoints(state(), modelId);
      const wallMesh: ReturnType<typeof unitMesh> & { entityIds?: Uint32Array } = unitMesh(50, pts(50)!);
      const winMesh: ReturnType<typeof unitMesh> & { entityIds?: Uint32Array } = unitMesh(70, pts(70)!);
      // Wall #50 starts dedicated so the initial remesh enters the worker.
      const geometryResult = buildGeometryResultFromMeshes([wallMesh, winMesh]);
      geometryResult.coordinateInfo.wasmRtcFrame = rtc;
      useViewerStore.setState({
        models: new Map([[modelId, { ...model, geometryResult: geometryResult as unknown as GeometryResult }]]),
        geometryResult: geometryResult as unknown as GeometryResult,
      });

      const remeshCalls: number[][] = [];
      let triggered = false;
      setRemeshClientFactory(async () => ({
        alive: true,
        dispose: () => {},
        setConfig: () => {},
        styleWire: async () => ({
          styleIds: new Uint32Array(),
          styleColors: new Uint8Array(),
          materialElementIds: new Uint32Array(),
          materialColorCounts: new Uint32Array(),
          materialColors: new Uint8Array(),
        }),
        remesh: async (req) => {
          const targets = Array.from(req.targets);
          remeshCalls.push(targets);
          if (!triggered) {
            triggered = true;
            // Transition host wall #50 to colour-merged before retry while #70 and #92 stay dedicated.
            wallMesh.entityIds = new Uint32Array(wallMesh.positions.length / 3).fill(50);
            wallMesh.entityIds[0] = 999_999;
            if (retryKind === 'content-changed') {
              // Mutate wall #50 so serialized subgraph bytes change before apply -> triggers retry at remesh-service.ts:340.
              state().setAttribute(modelId, 50, 'Name', 'Wall1-mid-remesh');
            } else {
              // Dispose active client and fail this call -> triggers retry at remesh-service.ts:375.
              disposeRemeshClient();
              throw new Error('worker disposed mid-remesh');
            }
          }
          const nowPts = placementPoints(state(), modelId);
          const meshes = targets
            .filter((id) => id === 50 || id === 70)
            .map((id) => unitMesh(id, nowPts(id)!));
          return { meshes, csgFailures: 0, ms: { prepass: 0, produce: 0 } };
        },
      }));

      try {
        const seed = await prepareShareSeed(state().models, state().mutationViews, modelId, 'all');
        await state().startCollab({ roomId: `${modelId}-${crypto.randomUUID()}`, role: 'admin', seed: { models: seed.models } });
        const attempt = liveCollabAttempt()!, doc = attempt.session!.doc;
        const wallPath = pathForEntity(store, 50)!, winPath = pathForEntity(store, 70)!;
        const initialWinPoint = collab.getPlacementPoint(doc, winPath);
        const peer = collab.createCollabDoc();
        roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(doc));
        peer.transact(() => {
          collab.setEntityPlacement(peer, wallPath, { location: [0, 1, 0], refDirection: [1, 0, 0] });
        });
        roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer));

        for (const until = Date.now() + 5000; remeshCalls.length === 0;) {
          if (Date.now() > until) assert.fail(`${retryKind}: initial remesh did not start`);
          await new Promise((r) => setTimeout(r, 20));
        }
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(remeshCalls.length, 1,
          `${retryKind}: retry after host #50 became colour-merged must refuse whole (zero retry worker calls), got ${JSON.stringify(remeshCalls)}`);
        assert.deepEqual(collab.getPlacementPoint(doc, winPath), initialWinPoint,
          `${retryKind}: window placementPoint stays untouched after retry refusal`);
      } finally {
        state().stopCollab();
        setRemeshClientFactory(null);
      }
    }
  });

  it('reconcileFile publishes remesh carrier-yaw provenance so baseline-coincident points align live and late joiners (#14913)', async () => {
    const rtc: RtcFrame = { x: 0, y: 0, z: 0, needsShift: false };
    const unitMesh = (expressId: number, [cx, cy, cz]: readonly [number, number, number]) => ({
      expressId,
      ifcType: expressId === 50 ? 'IfcWall' : 'IfcWindow',
      positions: Float32Array.from([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([0, 1, 2]),
      color: [0.8, 0.8, 0.8, 1] as [number, number, number, number],
      origin: [cx, cy, cz] as [number, number, number],
    });
    const state = () => useViewerStore.getState();
    const modelId = 'r8-baseline-coincidence';
    const { store, model } = await mountOwnModel(modelId, {}, rtc);
    const pts = placementPoints(state(), modelId);
    const geometryResult = buildGeometryResultFromMeshes([unitMesh(50, pts(50)!), unitMesh(70, pts(70)!)]);
    geometryResult.coordinateInfo.wasmRtcFrame = rtc;
    useViewerStore.setState({
      models: new Map([[modelId, { ...model, geometryResult: geometryResult as unknown as GeometryResult }]]),
      geometryResult: geometryResult as unknown as GeometryResult,
    });

    let remeshCount = 0;
    setRemeshClientFactory(async () => ({
      alive: true,
      dispose: () => {},
      setConfig: () => {},
      styleWire: async () => ({
        styleIds: new Uint32Array(),
        styleColors: new Uint8Array(),
        materialElementIds: new Uint32Array(),
        materialColorCounts: new Uint32Array(),
        materialColors: new Uint8Array(),
      }),
      remesh: async (req) => {
        remeshCount += 1;
        const nowPts = placementPoints(state(), modelId);
        const meshes = Array.from(req.targets)
          .filter((id) => id === 50 || id === 70)
          .map((id) => unitMesh(id, nowPts(id)!));
        return { meshes, csgFailures: 0, ms: { prepass: 0, produce: 0 } };
      },
    }));

    try {
      const seed = await prepareShareSeed(state().models, state().mutationViews, modelId, 'all');
      await state().startCollab({ roomId: `${modelId}-${crypto.randomUUID()}`, role: 'admin', seed: { models: seed.models } });
      const attempt = liveCollabAttempt()!, doc = attempt.session!.doc, blobs = await attempt.blobStore();
      const guestDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(guestDoc, roomYjs.encodeStateAsUpdate(doc));
      const forwardToGuest = (u: Uint8Array) => roomYjs.applyUpdate(guestDoc, u);
      doc.on('update', forwardToGuest);
      const live = joiner(guestDoc, blobs, `${modelId}-live`);
      await live.reconstructor.reconstruct();
      live.reconstructor.attachLive();
      const data = (p: typeof live) => p.store.state().models.values().next().value!.ifcDataStore!;
      const wallPath = pathForEntity(store, 50)!, winPath = pathForEntity(store, 70)!;
      const sendFromGuest = (fn: (peer: ReturnType<typeof collab.createCollabDoc>) => void) => {
        const peer = collab.createCollabDoc();
        roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(doc));
        peer.transact(() => fn(peer));
        roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer));
      };

      try {
        // 1. Guest moves window #70 by -2m X onto wall #50's pivot (3,3).
        sendFromGuest((peer) => {
          collab.setEntityPlacement(peer, winPath, { location: [-2, 0, 0], refDirection: [1, 0, 0] });
        });
        // 2. Guest moves wall #50 +1m Y and turns +90deg -> window sits at IFC (3,4) = plan (3,-4),
        //    and stripping [-2,0,-1] republishes placementPoint = [5,0.9,-3] === STEP baseline with carrierYaw = +pi/2.
        const remeshesBefore = remeshCount;
        sendFromGuest((peer) => {
          collab.setEntityPlacement(peer, wallPath, { location: [0, 1, 0], refDirection: [0, 1, 0] });
        });
        for (const until = Date.now() + 5000; ;) {
          const src = roomSymbolicSource(data(live));
          const cys = src?.pointCarrierYaws?.get(70);
          if (remeshCount > remeshesBefore && cys?.length === 1 && cys[0]![0] === 50 && Math.abs(cys[0]![1] - Math.PI / 2) < 1e-4) break;
          if (Date.now() > until) {
            assert.fail(`baseline-coincidence remesh did not publish carrierYaws: remeshCount=${remeshCount}, docPt=${JSON.stringify(collab.getPlacementPoint(doc, winPath))}`);
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        assert.deepEqual(collab.getPlacementPoint(doc, winPath)?.map((v) => Math.round(v * 10) / 10), [5, 0.9, -3]);

        const lateDoc = collab.createCollabDoc();
        roomYjs.applyUpdate(lateDoc, roomYjs.encodeStateAsUpdate(doc));
        const late = joiner(lateDoc, blobs, `${modelId}-late`);
        try {
          await late.reconstructor.reconstruct();
          for (const person of [null, live, late]) {
            const remote = person ? data(person) : store;
            const src = roomSymbolicSource(remote);
            const winId = person ? src!.ownerIds.get(70)! : 70;
            const sym = await roomDrawingSymbolic(remote, person ? undefined : { mode: 'standalone', key: 'standalone', frame: undefined });
            const frame = resolvePlacementLocalToWorld(remote, winId, new Map());
            assert.ok(frame);
            const label = !person ? 'owner' : person === live ? 'live' : 'late';
            assertSegmentsNear(segmentsOf(sym.lines, winId), [[[3, -3.5], [3, -4.5]], [[3, -4.5], [2.7, -4.5]]], `${label} window at (3,-4)`);
            assertSegmentsNear([[[frame[3], frame[11]], [frame[0], frame[8]]]], [[[3, -4], [0, -1]]], `${label} opening frame at (3,-4)`);
          }
        } finally {
          late.reconstructor.teardown();
        }

        // 3. Zero-translation return (#14913 Repro 1): guest moves #70 back +2m X to location [0,0,0] while #50 stays at
        //    +1m Y and +90deg -> real window lands at (5,-4) while stripped placementPoint stays [5,0.9,-3] with [[50,+pi/2]].
        sendFromGuest((peer) => {
          collab.setEntityPlacement(peer, winPath, { location: [0, 0, 0], refDirection: [1, 0, 0] });
        });
        for (const until = Date.now() + 5000; ;) {
          const p = placementPoints(state(), modelId)(70);
          const liveLoc = roomSymbolicSource(data(live))?.placements.get(70)?.location;
          const ownerReady = Boolean(p && Math.hypot(p[0] - 5, p[2] - (-4)) < 1e-3);
          const liveReady = Boolean(liveLoc && Math.hypot(liveLoc[0], liveLoc[1], liveLoc[2]) < 1e-6);
          if (ownerReady && liveReady) break;
          if (Date.now() > until) {
            assert.fail(`zero-translation return did not settle: owner=${JSON.stringify(p)}, liveLoc=${JSON.stringify(liveLoc)}`);
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        const lateZeroDoc = collab.createCollabDoc();
        roomYjs.applyUpdate(lateZeroDoc, roomYjs.encodeStateAsUpdate(doc));
        const lateZero = joiner(lateZeroDoc, blobs, `${modelId}-late-zero`);
        try {
          await lateZero.reconstructor.reconstruct();
          for (const person of [null, live, lateZero]) {
            const remote = person ? data(person) : store;
            const src = roomSymbolicSource(remote);
            const winId = person ? src!.ownerIds.get(70)! : 70;
            const sym = await roomDrawingSymbolic(remote, person ? undefined : { mode: 'standalone', key: 'standalone', frame: undefined });
            const frame = resolvePlacementLocalToWorld(remote, winId, new Map());
            assert.ok(frame);
            const label = !person ? 'owner' : person === live ? 'live' : 'late';
            assertSegmentsNear(segmentsOf(sym.lines, winId), [[[5, -3.5], [5, -4.5]], [[5, -4.5], [4.7, -4.5]]], `${label} zero-translation window at (5,-4)`);
            assertSegmentsNear([[[frame[3], frame[11]], [frame[0], frame[8]]]], [[[5, -4], [0, -1]]], `${label} zero-translation opening frame at (5,-4)`);
          }
        } finally {
          lateZero.reconstructor.teardown();
        }

        // 4. Settled non-commuting reset (#14913 R11): guest restores wall #50 to location [0,0,0], refDirection [1,0,0].
        //    Because #70 moved -2m X before +90deg and +2m X after, undoing #50 lands #70 at (3,-1) with fresh
        //    placementPoint [3,0.9,-1] and explicit [] carrierYaws while all raw room deltas are zero.
        const remeshesBeforeReset = remeshCount;
        sendFromGuest((peer) => {
          collab.setEntityPlacement(peer, wallPath, { location: [0, 0, 0], refDirection: [1, 0, 0] });
        });
        for (const until = Date.now() + 5000; ;) {
          const p = placementPoints(state(), modelId)(70);
          const liveSrc = roomSymbolicSource(data(live));
          const wallLoc = liveSrc?.placements.get(50)?.location;
          const wallRef = liveSrc?.placements.get(50)?.refDirection;
          const livePt = liveSrc?.points?.get(70);
          const liveCys = liveSrc?.pointCarrierYaws?.get(70);
          const ownerReady = remeshCount > remeshesBeforeReset && Boolean(p && Math.hypot(p[0] - 3, p[2] - (-1)) < 1e-3);
          const liveReady = Boolean(
            wallLoc && Math.hypot(wallLoc[0], wallLoc[1], wallLoc[2]) < 1e-6
            && wallRef && Math.hypot(wallRef[0] - 1, wallRef[1]) < 1e-6
            && livePt && Math.hypot(livePt[0] - 3, livePt[2] - (-1)) < 1e-3
            && liveCys !== undefined && liveCys.length === 0,
          );
          if (ownerReady && liveReady) break;
          if (Date.now() > until) {
            assert.fail(`settled reset did not publish [] carrierYaws at (3,-1): remesh=${remeshCount}, owner=${JSON.stringify(p)}, livePt=${JSON.stringify(livePt)}, liveCys=${JSON.stringify(liveCys)}`);
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        const lateResetDoc = collab.createCollabDoc();
        roomYjs.applyUpdate(lateResetDoc, roomYjs.encodeStateAsUpdate(doc));
        const lateReset = joiner(lateResetDoc, blobs, `${modelId}-late-reset`);
        try {
          await lateReset.reconstructor.reconstruct();
          for (const person of [null, live, lateReset]) {
            const remote = person ? data(person) : store;
            const src = roomSymbolicSource(remote);
            const winId = person ? src!.ownerIds.get(70)! : 70;
            const nestedId = person ? src!.ownerIds.get(80)! : 80;
            const sym = await roomDrawingSymbolic(remote, person ? undefined : { mode: 'standalone', key: 'standalone', frame: undefined });
            const frame = resolvePlacementLocalToWorld(remote, winId, new Map());
            assert.ok(frame);
            const label = !person ? 'owner' : person === live ? 'live' : 'late';
            assertSegmentsNear(segmentsOf(sym.lines, winId), [[[2.5, -1], [3.5, -1]], [[3.5, -1], [3.5, -1.3]]], `${label} settled-reset window at (3,-1)`);
            assertSegmentsNear([[[frame[3], frame[11]], [frame[0], frame[8]]]], [[[3, -1], [1, 0]]], `${label} settled-reset opening frame at (3,-1)`);
            assertSegmentsNear(segmentsOf(sym.lines, nestedId), [[[3.5, -1.2], [3.9, -1.2]]], `${label} settled-reset nested #80 at (3.5,-1.2)`);
          }
        } finally {
          lateReset.reconstructor.teardown();
        }
      } finally {
        live.reconstructor.teardown();
        doc.off('update', forwardToGuest);
      }
    } finally {
      state().stopCollab();
      setRemeshClientFactory(null);
    }
  });

  it('normalizes renderer placementPoints by originShift alongside wasmRtcOffset in georeferenced rooms (#14913)', async () => {
    const siteOffset: [number, number, number] = [4000, 5000, 6000];
    const rtcFrame: RtcFrame = { x: 4000, y: 5000, z: 6000, needsShift: true };
    const explicitRtc = { mode: 'explicit' as const, key: 'explicit:4000,5000,6000,true', frame: rtcFrame };
    const originShift = { x: 7, y: 11, z: -13 };
    const unitMesh = (expressId: number, [cx, cy, cz]: readonly [number, number, number]) => ({
      expressId,
      ifcType: expressId === 50 ? 'IfcWall' : 'IfcWindow',
      positions: Float32Array.from([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([0, 1, 2]),
      color: [0.8, 0.8, 0.8, 1] as [number, number, number, number],
      origin: [cx, cy, cz] as [number, number, number],
    });
    const state = () => useViewerStore.getState();
    const modelId = 'r12-origin-shift';
    const { store, model } = await mountOwnModel(modelId, { siteOffset }, rtcFrame);
    const shiftedCoordInfo = {
      originShift,
      wasmRtcOffset: { x: 4000, y: 5000, z: 6000 },
      wasmRtcFrame: rtcFrame,
      originalBounds: { min: { x: 7, y: 11, z: -13 }, max: { x: 20, y: 20, z: 0 } },
      shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 13, y: 9, z: 13 } },
      hasLargeCoordinates: true,
    };
    const stubGeo = buildGeometryResultFromMeshes([], structuredClone(shiftedCoordInfo));
    useViewerStore.setState({
      models: new Map([[modelId, { ...model, geometryResult: stubGeo as unknown as GeometryResult }]]),
      geometryResult: stubGeo as unknown as GeometryResult,
    });
    const pts = placementPoints(state(), modelId);
    const geometryResult = buildGeometryResultFromMeshes(
      [unitMesh(50, pts(50)!), unitMesh(70, pts(70)!)],
      structuredClone(shiftedCoordInfo),
    );
    useViewerStore.setState({
      models: new Map([[modelId, { ...model, geometryResult: geometryResult as unknown as GeometryResult }]]),
      geometryResult: geometryResult as unknown as GeometryResult,
    });

    setRemeshClientFactory(async () => ({
      alive: true,
      dispose: () => {},
      setConfig: () => {},
      styleWire: async () => ({
        styleIds: new Uint32Array(),
        styleColors: new Uint8Array(),
        materialElementIds: new Uint32Array(),
        materialColorCounts: new Uint32Array(),
        materialColors: new Uint8Array(),
      }),
      remesh: async (req) => {
        const nowPts = placementPoints(state(), modelId);
        const meshes = Array.from(req.targets)
          .filter((id) => id === 50 || id === 70)
          .map((id) => unitMesh(id, nowPts(id)!));
        return { meshes, csgFailures: 0, ms: { prepass: 0, produce: 0 } };
      },
    }));

    try {
      const seed = await prepareShareSeed(state().models, state().mutationViews, modelId, 'all');
      await state().startCollab({ roomId: `${modelId}-${crypto.randomUUID()}`, role: 'admin', seed: { models: seed.models } });
      const attempt = liveCollabAttempt()!, doc = attempt.session!.doc, blobs = await attempt.blobStore();
      const guestDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(guestDoc, roomYjs.encodeStateAsUpdate(doc));
      const forwardToGuest = (u: Uint8Array) => roomYjs.applyUpdate(guestDoc, u);
      doc.on('update', forwardToGuest);
      const live = joiner(guestDoc, blobs, `${modelId}-live`);
      await live.reconstructor.reconstruct();
      live.reconstructor.attachLive();
      const data = (p: typeof live) => p.store.state().models.values().next().value!.ifcDataStore!;
      const winPath = pathForEntity(store, 70)!;
      const sendFromGuest = (fn: (peer: ReturnType<typeof collab.createCollabDoc>) => void) => {
        const peer = collab.createCollabDoc();
        roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(doc));
        peer.transact(() => fn(peer));
        roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer));
      };

      try {
        // 1. Unturned +1m X move on #70 followed by remesh publishes renderer point [-2, -10.1, 10] with explicit [].
        sendFromGuest((peer) => {
          collab.setEntityPlacement(peer, winPath, { location: [1, 0, 0], refDirection: [1, 0, 0] });
        });
        for (const until = Date.now() + 5000; ;) {
          const p = placementPoints(state(), modelId)(70);
          if (p && Math.hypot(p[0] - (-1), p[2] - 10) < 1e-3) break;
          if (Date.now() > until) assert.fail(`shifted +1m X did not apply on owner: ${JSON.stringify(p)}`);
          await new Promise((r) => setTimeout(r, 20));
        }
        await requestRemesh(state, modelId, [70], 'shape');
        for (const until = Date.now() + 5000; ;) {
          const liveSrc = roomSymbolicSource(data(live));
          const loc = liveSrc?.placements.get(70)?.location;
          const lpt = liveSrc?.points?.get(70);
          const cys = liveSrc?.pointCarrierYaws?.get(70);
          if (loc && Math.abs(loc[0] - 1) < 1e-6 && lpt && Math.hypot(lpt[0] - (-2), lpt[2] - 10) < 1e-3 && cys?.length === 0) break;
          if (Date.now() > until) {
            assert.fail(`shifted remesh did not settle on live: loc=${JSON.stringify(loc)}, lpt=${JSON.stringify(lpt)}, cys=${JSON.stringify(cys)}`);
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        assert.deepEqual(collab.getPlacementPoint(doc, winPath)?.map((v) => Math.round(v * 10) / 10), [-2, -10.1, 10]);

        const assertPeers = async (phase: string, winX: number, worldX: number, nestedX: number) => {
          const lateDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(lateDoc, roomYjs.encodeStateAsUpdate(doc));
          const late = joiner(lateDoc, blobs, `${modelId}-late-${phase}`);
          try {
            await late.reconstructor.reconstruct();
            for (const person of [null, live, late]) {
              const remote = person ? data(person) : store;
              const src = roomSymbolicSource(remote);
              const winId = person ? src!.ownerIds.get(70)! : 70;
              const nestedId = person ? src!.ownerIds.get(80)! : 80;
              const sym = await roomDrawingSymbolic(remote, person ? undefined : explicitRtc);
              const frame = resolvePlacementLocalToWorld(remote, winId, new Map());
              assert.ok(frame);
              const label = !person ? 'owner' : person === live ? 'live' : 'late';
              assertSegmentsNear(segmentsOf(sym.lines, winId), [[[winX - 0.5, -3], [winX + 0.5, -3]], [[winX + 0.5, -3], [winX + 0.5, -3.3]]],
                `${phase} ${label} window plan at (${winX},-3)`);
              assertSegmentsNear([[[frame[3], frame[11]], [frame[0], frame[8]]]], [[[worldX, -5003], [1, 0]]],
                `${phase} ${label} opening world at (${worldX},-5003)`);
              assertSegmentsNear(segmentsOf(sym.lines, nestedId), [[[nestedX, -3.2], [nestedX + 0.4, -3.2]]],
                `${phase} ${label} nested #80 at (${nestedX},-3.2)`);
            }
          } finally {
            late.reconstructor.teardown();
          }
        };

        await assertPeers('before-undo', 6, 4006, 6.5);

        // 2. Undo #70 back to raw zero -> must NOT turn originShift into a (-7,+13) fake edit.
        sendFromGuest((peer) => {
          collab.setEntityPlacement(peer, winPath, { location: [0, 0, 0], refDirection: [1, 0, 0] });
        });
        for (const until = Date.now() + 5000; ;) {
          const p = placementPoints(state(), modelId)(70);
          const loc = roomSymbolicSource(data(live))?.placements.get(70)?.location;
          if (p && Math.hypot(p[0] - (-2), p[2] - 10) < 1e-3 && loc && Math.hypot(loc[0], loc[1], loc[2]) < 1e-6) break;
          if (Date.now() > until) assert.fail(`shifted undo did not settle: p=${JSON.stringify(p)}, loc=${JSON.stringify(loc)}`);
          await new Promise((r) => setTimeout(r, 20));
        }

        await assertPeers('after-undo', 5, 4005, 5.5);
      } finally {
        live.reconstructor.teardown();
        doc.off('update', forwardToGuest);
      }
    } finally {
      state().stopCollab();
      setRemeshClientFactory(null);
    }
  });

  it('uses native placement provenance under a baked +90deg model heading so undo leaves zero fake residual (#14913)', async () => {
    const rtc: RtcFrame = { x: 0, y: 0, z: 0, needsShift: false };
    const unitMesh = (expressId: number, [cx, cy, cz]: readonly [number, number, number]) => ({
      expressId,
      ifcType: expressId === 50 ? 'IfcWall' : 'IfcWindow',
      positions: Float32Array.from([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: Uint32Array.from([0, 1, 2]),
      color: [0.8, 0.8, 0.8, 1] as [number, number, number, number],
      origin: [cx, cy, cz] as [number, number, number],
    });
    const state = () => useViewerStore.getState();
    const modelId = 'r13-baked-heading';
    const { store, model } = await mountOwnModel(modelId, {}, rtc);
    const stubGeo = buildGeometryResultFromMeshes([]);
    stubGeo.coordinateInfo.wasmRtcFrame = rtc;
    modelRotationBaker.reconcile(new Map([[modelId, {
      geometry: stubGeo as unknown as GeometryResult,
      rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] } as never,
    }]]));
    const headingPlacement = importPlacements(emptyPlacementState(), new Map([
      [modelId, { translation: [0, 0, 0], rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] }, locked: false }],
    ]));
    useViewerStore.setState({
      models: new Map([[modelId, { ...model, geometryResult: stubGeo as unknown as GeometryResult }]]),
      geometryResult: stubGeo as unknown as GeometryResult,
      modelPlacement: headingPlacement,
    });
    const pts = placementPoints(state(), modelId);
    const geometryResult = buildGeometryResultFromMeshes([unitMesh(50, pts(50)!), unitMesh(70, pts(70)!)]);
    geometryResult.coordinateInfo.wasmRtcFrame = rtc;
    modelRotationBaker.reconcile(new Map([[modelId, {
      geometry: geometryResult as unknown as GeometryResult,
      rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] } as never,
    }]]));
    useViewerStore.setState({
      models: new Map([[modelId, { ...model, geometryResult: geometryResult as unknown as GeometryResult }]]),
      geometryResult: geometryResult as unknown as GeometryResult,
      modelPlacement: headingPlacement,
    });

    setRemeshClientFactory(async () => ({
      alive: true,
      dispose: () => {},
      setConfig: () => {},
      styleWire: async () => ({
        styleIds: new Uint32Array(),
        styleColors: new Uint8Array(),
        materialElementIds: new Uint32Array(),
        materialColorCounts: new Uint32Array(),
        materialColors: new Uint8Array(),
      }),
      remesh: async (req) => {
        const nowPts = placementPoints(state(), modelId);
        const meshes = Array.from(req.targets)
          .filter((id) => id === 50 || id === 70)
          .map((id) => unitMesh(id, nowPts(id)!));
        return { meshes, csgFailures: 0, ms: { prepass: 0, produce: 0 } };
      },
    }));

    try {
      const seed = await prepareShareSeed(state().models, state().mutationViews, modelId, 'all');
      await state().startCollab({ roomId: `${modelId}-${crypto.randomUUID()}`, role: 'admin', seed: { models: seed.models } });
      const attempt = liveCollabAttempt()!, doc = attempt.session!.doc, blobs = await attempt.blobStore();
      const guestDoc = collab.createCollabDoc();
      roomYjs.applyUpdate(guestDoc, roomYjs.encodeStateAsUpdate(doc));
      const forwardToGuest = (u: Uint8Array) => roomYjs.applyUpdate(guestDoc, u);
      doc.on('update', forwardToGuest);
      const live = joiner(guestDoc, blobs, `${modelId}-live`);
      await live.reconstructor.reconstruct();
      live.reconstructor.attachLive();
      const data = (p: typeof live) => p.store.state().models.values().next().value!.ifcDataStore!;
      const winPath = pathForEntity(store, 70)!;
      const sendFromGuest = (fn: (peer: ReturnType<typeof collab.createCollabDoc>) => void) => {
        const peer = collab.createCollabDoc();
        roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(doc));
        peer.transact(() => fn(peer));
        roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer));
      };

      try {
        // Under a +90deg heading about origin, #70 at IFC (5,3) displays at (-3,-5).
        // Unturned +1m X move + remesh publishes displayed placementPoint [-3,0.9,-5] and native [5,0.9,-3] with [].
        sendFromGuest((peer) => {
          collab.setEntityPlacement(peer, winPath, { location: [1, 0, 0], refDirection: [1, 0, 0] });
        });
        for (const until = Date.now() + 5000; ;) {
          const p = placementPoints(state(), modelId)(70);
          if (p && Math.hypot(p[0] - (-3), p[2] - (-6)) < 1e-3) break;
          if (Date.now() > until) assert.fail(`heading +1m X did not apply on owner: ${JSON.stringify(p)}`);
          await new Promise((r) => setTimeout(r, 20));
        }
        await requestRemesh(state, modelId, [70], 'shape');
        for (const until = Date.now() + 5000; ;) {
          const liveSrc = roomSymbolicSource(data(live));
          const loc = liveSrc?.placements.get(70)?.location;
          const npt = liveSrc?.nativePoints?.get(70);
          const cys = liveSrc?.pointCarrierYaws?.get(70);
          if (loc && Math.abs(loc[0] - 1) < 1e-6 && npt && Math.hypot(npt[0] - 5, npt[2] - (-3)) < 1e-3 && cys?.length === 0) break;
          if (Date.now() > until) {
            assert.fail(`heading remesh did not publish nativePoints: loc=${JSON.stringify(loc)}, npt=${JSON.stringify(npt)}, cys=${JSON.stringify(cys)}`);
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        assert.deepEqual(collab.getPlacementPoint(doc, winPath)?.map((v) => Math.round(v * 10) / 10), [-3, 0.9, -5]);

        const assertPeers = async (phase: string, winX: number, nestedX: number) => {
          const lateDoc = collab.createCollabDoc();
          roomYjs.applyUpdate(lateDoc, roomYjs.encodeStateAsUpdate(doc));
          const late = joiner(lateDoc, blobs, `${modelId}-late-${phase}`);
          try {
            await late.reconstructor.reconstruct();
            for (const person of [null, live, late]) {
              const remote = person ? data(person) : store;
              const src = roomSymbolicSource(remote);
              const winId = person ? src!.ownerIds.get(70)! : 70;
              const nestedId = person ? src!.ownerIds.get(80)! : 80;
              const sym = await roomDrawingSymbolic(remote, person ? undefined : { mode: 'standalone', key: 'standalone', frame: undefined });
              const frame = resolvePlacementLocalToWorld(remote, winId, new Map());
              assert.ok(frame);
              const label = !person ? 'owner' : person === live ? 'live' : 'late';
              assertSegmentsNear(segmentsOf(sym.lines, winId), [[[winX - 0.5, -3], [winX + 0.5, -3]], [[winX + 0.5, -3], [winX + 0.5, -3.3]]],
                `${phase} ${label} window plan at (${winX},-3)`);
              const expectedOpening: [[number, number], [number, number]] = !person
                ? [[-3, -winX], [0, -1]]
                : [[winX, -3], [1, 0]];
              assertSegmentsNear([[[frame[3], frame[11]], [frame[0], frame[8]]]], [expectedOpening],
                `${phase} ${label} opening frame`);
              assertSegmentsNear(segmentsOf(sym.lines, nestedId), [[[nestedX, -3.2], [nestedX + 0.4, -3.2]]],
                `${phase} ${label} nested #80 at (${nestedX},-3.2)`);
            }
          } finally {
            late.reconstructor.teardown();
          }
        };

        await assertPeers('heading-before-undo', 6, 6.5);

        // Undo #70 back to raw zero -> native point [5,0.9,-3] leaves zero fake residual despite displayed [-3,0.9,-5].
        sendFromGuest((peer) => {
          collab.setEntityPlacement(peer, winPath, { location: [0, 0, 0], refDirection: [1, 0, 0] });
        });
        for (const until = Date.now() + 5000; ;) {
          const p = placementPoints(state(), modelId)(70);
          const loc = roomSymbolicSource(data(live))?.placements.get(70)?.location;
          if (p && Math.hypot(p[0] - (-3), p[2] - (-5)) < 1e-3 && loc && Math.hypot(loc[0], loc[1], loc[2]) < 1e-6) break;
          if (Date.now() > until) assert.fail(`heading undo did not settle: p=${JSON.stringify(p)}, loc=${JSON.stringify(loc)}`);
          await new Promise((r) => setTimeout(r, 20));
        }

        await assertPeers('heading-after-undo', 5, 5.5);
      } finally {
        live.reconstructor.teardown();
        doc.off('update', forwardToGuest);
      }
    } finally {
      modelRotationBaker.clear();
      useViewerStore.setState({ modelPlacement: emptyPlacementState() });
      state().stopCollab();
      setRemeshClientFactory(null);
    }
  });
});

/** The same building in metres and in millimetres, joined in both orders: the later one must land where it does alone. */
describe('2D plan symbols of a later project (#14634)', () => {
  const metres = makePlanFixture(), millimetres = makePlanFixture({ millimetres: true });
  const parseText = (text: string) => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });
  /** The wall and the window in it, as the parse draws them: in metres, at their places. */
  const drawn = (from: number): FlatSymbolic => ({
    ...createEmptyFlatSymbolic(),
    typeNames: ['IfcWall'],
    polyPoints: new Float32Array([3, -3, 7, -3, 4.5, -3, 5.5, -3]),
    polyStart: new Uint32Array([0, 2, 4]),
    polyOwner: new Uint32Array([from + 50, from + 70]),
    polyWorldY: new Float32Array(2), polyFlags: new Uint8Array(2), polyType: new Uint16Array(2),
  });
  const assertPoints = (flat: FlatSymbolic, expected: number[], label: string) =>
    expected.forEach((v, i) => assert.ok(Math.abs(flat.polyPoints[i]! - v) < 1e-3, `${label}: ${flat.polyPoints.join(' ')}`));

  it('moves the symbols by the length unit of their own project', async () => {
    for (const [first, later, perMetre] of [[metres, millimetres, 1000], [millimetres, metres, 1]] as const) {
      const store = await parseText(joinProjects(first, later));
      const view = new MutablePropertyView(null, 'm');
      view.setPositionalAttribute(LATER + 53, 0, [4 * perMetre, 1 * perMetre, 0]);
      assertPoints(placeMutatedSymbolic(drawn(LATER), store, view), [5, -3, 9, -3, 6.5, -3, 7.5, -3], `${perMetre} per metre`);
    }
  });

  it('turns a wall of a shared room about its own place', async () => {
    const roomOf = async (text: string, from: number) => {
      const dataStore = await parseText(text);
      const source: RoomSymbolicSource = {
        dataStore, source: dataStore.source,
        seededIds: new Set([from + 50, from + 70]), ownerIds: new Map([[from + 50, from + 50], [from + 70, from + 70]]),
        placements: new Map([[from + 50, { location: [0, 0, 0], refDirection: [0, 1, 0] }]]),
        baselines: new Map([[from + 50, { location: [0, 0, 0], refDirection: [1, 0, 0] }]]),
        structuredPsets: new Map(), structuredQuantities: new Map(), structuredAttributes: new Map(),
      };
      const store = { source: new Uint8Array(0) } as unknown as IfcDataStore;
      registerRoomSymbolicSource(store, source);
      return { source, window: resolvePlacementLocalToWorld(store, from + 70, new Map(), null) };
    };
    for (const [first, later, name] of [[metres, millimetres, 'millimetres'], [millimetres, metres, 'metres']] as const) {
      const alone = await roomOf(later, 0), both = await roomOf(joinProjects(first, later), LATER);
      // The wall starts at (3, -3) and turns there.
      assertPoints(placeRoomChainSymbolic(drawn(0), alone.source), [3, -3, 3, -7, 3, -4.5, 3, -5.5], `${name}, alone`);
      assertPoints(placeRoomChainSymbolic(drawn(LATER), both.source), [3, -3, 3, -7, 3, -4.5, 3, -5.5], name);
      assert.ok(alone.window && both.window, name);
      alone.window.forEach((v, i) => assert.ok(Math.abs(v - both.window![i]!) < 1e-3, `${name}: window ${both.window!.join(' ')}`));
    }
  });
});
