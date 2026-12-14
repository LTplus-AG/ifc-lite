/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer's elevations and sections draw the dashed opening lines of doors and windows (#13064),
 * as its plan draws door swings: the cut's own geometry pass feeds compact summaries, the type's
 * `IfcWindowPanelProperties` (#12518) give the panel operations, and the lines ride `planSymbols`
 * into the canvas, SVG and DXF.
 */

import { beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSectionConfig, exportToDXF, exportToSVG, type Drawing2D, type DrawingMeshSource, type Point2D } from '@ifc-lite/drawing-2d';
import type { MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { planOpeningSymbols } from './plan-opening-symbols';

const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCDIRECTION((-1.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#2,#3,#4);
#6=IFCLOCALPLACEMENT($,#5);
#10=IFCDOOR('0Door00000000000000010',$,'Right',$,$,$,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_RIGHT.,$);
#11=IFCWINDOW('0Window000000000000011',$,'Typed',$,$,$,$,$,2.1,0.9,.WINDOW.,$,$);
#12=IFCWINDOW('0Window000000000000012',$,'TypedReversed',$,$,$,$,$,2.1,0.9,.WINDOW.,$,$);
#13=IFCWINDOW('0Window000000000000013',$,'Unstated',$,$,$,$,$,2.1,0.9,.WINDOW.,$,$);
#14=IFCDOOR('0Door00000000000000014',$,'XDoor',$,$,$,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_RIGHT.,$);
#15=IFCDOOR('0Door00000000000000015',$,'InstancedRotated',$,$,#6,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_RIGHT.,$);
#16=IFCWINDOW('0Window000000000000016',$,'SinglePanel',$,$,$,$,$,2.1,0.9,.WINDOW.,$,$);
#17=IFCWINDOW('0Window000000000000017',$,'MismatchedPanels',$,$,$,$,$,2.1,0.9,.WINDOW.,$,$);
#20=IFCWINDOWPANELPROPERTIES('0Panel000000000000020',$,'Left',$,.SIDEHUNGLEFTHAND.,.LEFT.,$,$,$);
#21=IFCWINDOWPANELPROPERTIES('0Panel000000000000021',$,'Right',$,.SIDEHUNGRIGHTHAND.,.RIGHT.,$,$,$);
#22=IFCWINDOWPANELPROPERTIES('0Panel000000000000022',$,'Single',$,.SIDEHUNGLEFTHAND.,.NOTDEFINED.,$,$,$);
#23=IFCWINDOWPANELPROPERTIES('0Panel000000000000023',$,'DupLeft',$,.SIDEHUNGRIGHTHAND.,.LEFT.,$,$,$);
#24=IFCWINDOWPANELPROPERTIES('0Panel000000000000024',$,'TopHung',$,.TOPHUNG.,.NOTDEFINED.,$,$,$);
#30=IFCWINDOWTYPE('0WinType000000000000030',$,'Casement',$,$,(#20,#21),$,$,$,.WINDOW.,.DOUBLE_PANEL_VERTICAL.,$,$);
#31=IFCWINDOWTYPE('0WinType000000000000031',$,'CasementReversed',$,$,(#21,#20),$,$,$,.WINDOW.,.DOUBLE_PANEL_VERTICAL.,$,$);
#32=IFCWINDOWTYPE('0WinType000000000000032',$,'SingleCasement',$,$,(#22),$,$,$,.WINDOW.,.SINGLE_PANEL.,$,$);
#33=IFCWINDOWTYPE('0WinType000000000000033',$,'Mismatched',$,$,(#20,#23),$,$,$,.WINDOW.,.DOUBLE_PANEL_VERTICAL.,$,$);
#34=IFCWINDOWTYPE('0WinType000000000000034',$,'Awning',$,$,(#24),$,$,$,.WINDOW.,.SINGLE_PANEL.,$,$);
#40=IFCRELDEFINESBYTYPE('0RelType00000000000040',$,$,$,(#11),#30);
#41=IFCRELDEFINESBYTYPE('0RelType00000000000041',$,$,$,(#12),#31);
#42=IFCRELDEFINESBYTYPE('0RelType00000000000042',$,$,$,(#16),#32);
#43=IFCRELDEFINESBYTYPE('0RelType00000000000043',$,$,$,(#17),#33);
ENDSEC;
END-ISO-10303-21;`;

/** A 0.9 x 2.1 x 0.1 element at x 1 to 1.9 facing -Z, in the wasm shape (Y-up, local X along the wall). */
function opening(expressId: number, ifcType: string): MeshData {
  const [x0, y0, z0, x1, y1, z1] = [1, 0, 0.1, 1.9, 2.1, 0.2];
  const positions = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]);
  return { expressId, ifcType, modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [0.5, 0.5, 0.5, 1],
    localToWorld: [1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0.2, 0, 0, 0, 1] } as MeshData;
}

/** A finished elevation drawing with visible linework for the element. */
const elevationDrawing = (config: ReturnType<typeof createSectionConfig>, id: number, ifcType: string): Drawing2D => ({
  config,
  lines: [{ line: { start: { x: 1, y: 0 }, end: { x: 1.9, y: 0 } }, category: 'projection', visibility: 'visible', entityId: id, ifcType, modelIndex: 0 }],
  cutPolygons: [], projectionPolygons: [],
  bounds: { min: { x: 1, y: 0 }, max: { x: 1.9, y: 2.1 } },
  stats: { cutLineCount: 0, projectionLineCount: 1, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 12, processingTimeMs: 0 },
} as unknown as Drawing2D);

beforeEach(async () => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  useViewerStore.setState({ ifcDataStore: await new IfcParser().parseColumnar(new TextEncoder().encode(STEP).buffer, { disableWorkerScan: true }) });
});

const none = { store: null, entities: new Set<number>() };
const view = () => createSectionConfig('z', 1, { projectionDepth: 5, scale: 100 });

async function elevation(id: number, ifcType: string, config = view()) {
  let reads = 0;
  const source: DrawingMeshSource = { async *pass() { reads++; yield [opening(id, ifcType)]; } };
  const plan = planOpeningSymbols(config);
  for await (const _batch of plan.tee(source).pass('geometry')) { /* the cutter consumes it */ }
  const drawing = plan.attach(elevationDrawing(config, id, ifcType), none);
  const points: Point2D[] = (drawing.planSymbols ?? []).filter((s) => s.kind === 'opening-lines' && s.entityId === id)
    .flatMap((s) => s.lines.flatMap((l) => [l.start, l.end]));
  return { plan, drawing, points, reads };
}
const has = (pts: Point2D[], x: number, y: number) => pts.some((p) => Math.abs(p.x - x) < 1e-3 && Math.abs(p.y - y) < 1e-3);

it('draws a door\'s swing lines on a cardinal elevation, from one read of the source', async () => {
  const { drawing, points, reads } = await elevation(10, 'IfcDoor');
  assert.equal(reads, 1);
  assert.ok(has(points, 1.9, 1.05), 'apex on the hinge side, the right');
  assert.ok(has(points, 1, 0) && has(points, 1, 2.1), 'the far corners');
  assert.equal(drawing.lines.length, 1, 'the body stays');
  assert.ok(drawing.bounds.max.y >= 2.1);
});

it('draws window panel lines from the type\'s IfcWindowPanelProperties, in the partitioning\'s order', async () => {
  for (const id of [11, 12]) { // #12's type lists the right panel first
    const { points } = await elevation(id, 'IfcWindow');
    assert.ok(has(points, 1, 1.05), `#${id}: left panel hinged on its left`);
    assert.ok(has(points, 1.9, 1.05), `#${id}: right panel hinged on its right`);
    assert.ok(!has(points, 1.45, 1.05), `#${id}: no apex between the panels`);
  }
});

it('draws no lines for a window whose type states no panel set', async () => {
  const { drawing, points } = await elevation(13, 'IfcWindow');
  assert.deepEqual(points, []);
  assert.deepEqual(drawing.planSymbols ?? [], []);
});

it('reaches the SVG and DXF as the plan symbols do', async () => {
  const { drawing } = await elevation(10, 'IfcDoor');
  assert.match(exportToSVG(drawing), /data-symbol="opening-lines"/);
  assert.match(exportToDXF(drawing), /IFC-SYMBOLS/);
});

it('puts the panel operations in the metadata key, so an edit redraws', async () => {
  const { plan } = await elevation(11, 'IfcWindow');
  assert.match(plan.metadataKey(none), /SIDEHUNGLEFTHAND,SIDEHUNGRIGHTHAND/);
  assert.ok(plan.hasOpenings());
});

it('keeps custom planes as they were', () => {
  const config = createSectionConfig('z', 1);
  config.plane.customPlane = { normal: { x: 1, y: 0, z: 0 }, distance: 0 } as never;
  assert.equal(planOpeningSymbols(config).hasOpenings(), false);
});

it('draws opening lines on a cardinal X elevation cut (#13312)', async () => {
  const config = createSectionConfig('x', 1, { projectionDepth: 5, scale: 100 });
  const [x0, y0, z0, x1, y1, z1] = [0.1, 0, 1, 0.2, 2.1, 1.9];
  const positions = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]);
  const xDoor: MeshData = {
    expressId: 14,
    ifcType: 'IfcDoor',
    modelIndex: 0,
    positions,
    normals: new Float32Array(positions.length),
    indices,
    color: [0.5, 0.5, 0.5, 1],
    // Local +X along -Z, upright +Y, face normal along -X.
    localToWorld: [0, 0, 1, 0.2, 0, 1, 0, 0, -1, 0, 0, 1.9, 0, 0, 0, 1],
  } as MeshData;
  const source: DrawingMeshSource = { async *pass() { yield [xDoor]; } };
  const plan = planOpeningSymbols(config);
  for await (const _batch of plan.tee(source).pass('geometry')) { /* the cutter consumes it */ }
  const drawing = plan.attach(elevationDrawing(config, 14, 'IfcDoor'), none);
  const points: Point2D[] = (drawing.planSymbols ?? []).filter((s) => s.kind === 'opening-lines' && s.entityId === 14)
    .flatMap((s) => s.lines.flatMap((l) => [l.start, l.end]));
  assert.ok(has(points, 1, 1.05), 'apex on the right side in -Z');
  assert.ok(has(points, 1.9, 0) && has(points, 1.9, 2.1), 'far corners at left edge');
});

it('resolves authored IfcLocalPlacement and releases mesh buffers during tee (#13312)', async () => {
  const config = view();
  const base = opening(15, 'IfcDoor');
  const instanced = { ...base, localToWorld: undefined } as MeshData;
  const source: DrawingMeshSource = { async *pass() { yield [instanced]; } };
  const plan = planOpeningSymbols(config);
  for await (const batch of plan.tee(source).pass('geometry')) {
    for (const m of batch) {
      m.positions.fill(0);
      m.indices.fill(0);
    }
  }
  const drawing = plan.attach(elevationDrawing(config, 15, 'IfcDoor'), none);
  const points: Point2D[] = (drawing.planSymbols ?? []).filter((s) => s.kind === 'opening-lines' && s.entityId === 15)
    .flatMap((s) => s.lines.flatMap((l) => [l.start, l.end]));
  assert.ok(has(points, 1, 1.05), '180-deg placement flips right hinge to x=1');
  assert.ok(has(points, 1.9, 0) && has(points, 1.9, 2.1), 'far corners reflect rotated local frame');
});

it('draws single-panel windows and skips mismatched PanelPosition sets (#13312)', async () => {
  const single = await elevation(16, 'IfcWindow');
  assert.ok(has(single.points, 1, 1.05), 'single-panel left-hung apex');
  assert.ok(has(single.points, 1.9, 0) && has(single.points, 1.9, 2.1), 'single-panel far corners');

  const mismatched = await elevation(17, 'IfcWindow');
  assert.deepEqual(mismatched.points, [], 'duplicate/missing PanelPosition draws no guess');
  assert.deepEqual(mismatched.drawing.planSymbols ?? [], []);
});

it('updates metadataKey and elevation lines through the mutation overlay (#13312)', async () => {
  const config = view();
  const plan = planOpeningSymbols(config);
  const source: DrawingMeshSource = { async *pass() { yield [opening(10, 'IfcDoor'), opening(11, 'IfcWindow')]; } };
  for await (const _batch of plan.tee(source).pass('geometry')) { /* the cutter consumes it */ }

  const keyBefore = plan.metadataKey(none);
  assert.match(keyBefore, /SINGLE_SWING_RIGHT/);
  assert.match(keyBefore, /SIDEHUNGLEFTHAND,SIDEHUNGRIGHTHAND/);

  const store = useViewerStore.getState().ifcDataStore!;
  const mview = new MutablePropertyView(store.properties, '__legacy__');
  mview.setAttribute(10, 'OperationType', 'SINGLE_SWING_LEFT');
  mview.deleteEntity(40);
  mview.createEntity('IfcRelDefinesByType', ['0RelType00000000000099', null, null, null, ['#11'], '#34']);
  useViewerStore.setState({ mutationViews: new Map([['__legacy__', mview]]) });

  const keyAfter = plan.metadataKey(none);
  assert.notEqual(keyAfter, keyBefore);
  assert.match(keyAfter, /SINGLE_SWING_LEFT/);
  assert.match(keyAfter, /TOPHUNG/);

  const base: Drawing2D = {
    config,
    lines: [
      { line: { start: { x: 1, y: 0 }, end: { x: 1.9, y: 0 } }, category: 'projection', visibility: 'visible', entityId: 10, ifcType: 'IfcDoor', modelIndex: 0 },
      { line: { start: { x: 1, y: 0 }, end: { x: 1.9, y: 0 } }, category: 'projection', visibility: 'visible', entityId: 11, ifcType: 'IfcWindow', modelIndex: 0 },
    ],
    cutPolygons: [], projectionPolygons: [],
    bounds: { min: { x: 1, y: 0 }, max: { x: 1.9, y: 2.1 } },
    stats: { cutLineCount: 0, projectionLineCount: 2, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 24, processingTimeMs: 0 },
  } as unknown as Drawing2D;
  const updated = plan.attach(base, none);
  const doorPts = (updated.planSymbols ?? []).filter((s) => s.entityId === 10).flatMap((s) => s.lines.flatMap((l) => [l.start, l.end]));
  const winPts = (updated.planSymbols ?? []).filter((s) => s.entityId === 11).flatMap((s) => s.lines.flatMap((l) => [l.start, l.end]));
  assert.ok(has(doorPts, 1, 1.05), 'mutated door hinge moved to left');
  assert.ok(has(winPts, 1.45, 2.1), 'reassigned window type draws top-hung apex');
});

it('reads panel layout from IfcWindowStyle.OperationType for IFC2X3 double-panel windows (#13312)', async () => {
  const step2x3 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);
#10=IFCWINDOW('0Win2x3000000000000010',$,'Casement2x3',$,$,$,$,$,2.1,0.9);
#20=IFCWINDOWPANELPROPERTIES('0Panel000000000000020',$,'Left',$,.SIDEHUNGLEFTHAND.,.LEFT.,$,$,$);
#21=IFCWINDOWPANELPROPERTIES('0Panel000000000000021',$,'Right',$,.SIDEHUNGRIGHTHAND.,.RIGHT.,$,$,$);
#30=IFCWINDOWSTYLE('0WinStyle0000000000030',$,'Casement2x3Style',$,$,(#20,#21),$,$,.NOTDEFINED.,.DOUBLE_PANEL_VERTICAL.,.F.,.F.);
#40=IFCRELDEFINESBYTYPE('0RelType00000000000040',$,$,$,(#10),#30);
ENDSEC;
END-ISO-10303-21;`;
  useViewerStore.setState({ ifcDataStore: await new IfcParser().parseColumnar(new TextEncoder().encode(step2x3).buffer, { disableWorkerScan: true }) });
  const { points } = await elevation(10, 'IfcWindow');
  assert.ok(has(points, 1, 1.05), 'IFC2X3 left panel hinged on its left');
  assert.ok(has(points, 1.9, 1.05), 'IFC2X3 right panel hinged on its right');
  assert.ok(!has(points, 1.45, 1.05), 'IFC2X3 double-panel has no apex between panels');
});
