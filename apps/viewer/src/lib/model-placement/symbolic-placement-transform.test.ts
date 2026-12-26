/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { after, describe, it } from 'node:test';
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
import {
  placeRoomSymbolic,
  registerRoomSymbolicSource,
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
import { createEmptyFlatSymbolic } from '@/lib/overlay-parse/symbolic-flat.js';
import { useViewerStore } from '@/store/index.js';
import type { FederatedModel } from '@/store/types.js';

interface FixtureOptions {
  storeyYaw?: number;
  storeyAxisZ?: 1 | -1;
  millimetres?: boolean;
  siteOffset?: [number, number, number];
}

function makePlanFixture({
  storeyYaw = 0,
  storeyAxisZ = 1,
  millimetres = false,
  siteOffset = [0, 0, 0],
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
ENDSEC;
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
  const shim = installInProcessOverlayWorker();
  after(() => {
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
    assert.ok(Math.abs(hybridWin[0][0][0] - hybridWin[0][1][0]) < 1e-3, `hybrid window frame must be vertical after +90deg wall turn, got ${JSON.stringify(hybridWin)}`);
    assert.ok(Math.abs(Math.abs(hybridWin[0][0][1] - hybridWin[0][1][1]) - 1) < 1e-3, 'hybrid window frame spans 1m along Y');

    // Synthetic opening frame reader (resolvePlacementLocalToWorld) reflects the mutated wall turn.
    const l2w = resolvePlacementLocalToWorld(store, 70, new Map(), view);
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

  it('shared room (live peer & late joiner): composes wall turn, follow-up window turn despite remeshed pivot, storey turn, model-axis move, and undo', async () => {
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
});
