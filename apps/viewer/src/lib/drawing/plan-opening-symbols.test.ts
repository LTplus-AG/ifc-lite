/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12672: the plan-symbol step rides the cut's own geometry pass (no second
 * read of the source), keeps the body for tags, snapping and caps, and a door
 * with an authored plan symbol keeps it, matched in the store it came from.
 */

import { beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSectionConfig, exportToDXF, exportToSVG, parseDxf, withoutSymbolizedBodies, type Drawing2D, type DrawingMeshSource, type PlanSymbol } from '@ifc-lite/drawing-2d';
import type { MeshData } from '@ifc-lite/geometry';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { planOpeningSymbols, planPlacementAxes } from './plan-opening-symbols';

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
#4=IFCDIRECTION((0.,1.,0.));
#5=IFCAXIS2PLACEMENT3D(#2,#3,#4);
#6=IFCLOCALPLACEMENT($,#5);
#7=IFCDIRECTION((0.,-1.,0.));
#8=IFCAXIS2PLACEMENT3D(#2,#3,#7);
#9=IFCLOCALPLACEMENT($,#8);
#10=IFCDOOR('0Door00000000000000010',$,'Right',$,$,$,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_RIGHT.,$);
#11=IFCWINDOW('0Window000000000000011',$,'Unstated',$,$,$,$,$,2.1,0.9,.WINDOW.,$,$);
#12=IFCDOOR('0Door00000000000000012',$,'InstancedRotPlus90',$,$,#6,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_RIGHT.,$);
#13=IFCDOOR('0Door00000000000000013',$,'InstancedRotMinus90',$,$,#9,$,$,2.1,0.9,.DOOR.,.SINGLE_SWING_RIGHT.,$);
#14=IFCDOOR('0Door00000000000000014',$,'TypedDoor',$,$,$,$,$,2.1,0.9,.DOOR.,$,$);
#20=IFCDOORTYPE('0DoorType0000000000020',$,'RightType',$,$,$,$,$,$,.DOOR.,.SINGLE_SWING_RIGHT.,$,$);
#21=IFCDOORTYPE('0DoorType0000000000021',$,'LeftType',$,$,$,$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#30=IFCRELDEFINESBYTYPE('0RelType00000000000030',$,$,$,(#14),#20);
ENDSEC;
END-ISO-10303-21;`;

/** A 0.9 x 2.1 x 0.1 door at x = 1, local X along the wall (the wasm shape). */
function door(expressId = 10, ifcType = 'IfcDoor'): MeshData {
  const [x0, y0, z0, x1, y1, z1] = [1, 0, 0.1, 1.9, 2.1, 0.2];
  const positions = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]);
  return { expressId, ifcType, modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [0.5, 0.5, 0.5, 1],
    localToWorld: [1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0.2, 0, 0, 0, 1] } as MeshData;
}

/** A finished plan holding the door's cut body. */
const cutPlan = (config: ReturnType<typeof createSectionConfig>): Drawing2D => ({
  config,
  lines: [{ line: { start: { x: 1, y: 0 }, end: { x: 1.9, y: 0 } }, category: 'cut', visibility: 'visible', entityId: 10, ifcType: 'IfcDoor', modelIndex: 0 }],
  cutPolygons: [], projectionPolygons: [],
  bounds: { min: { x: 1, y: 0 }, max: { x: 1.9, y: 0.1 } },
  stats: { cutLineCount: 1, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0, polygonCount: 0, totalTriangles: 12, processingTimeMs: 0 },
} as unknown as Drawing2D);

beforeEach(async () => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  useViewerStore.setState({ ifcDataStore: await new IfcParser().parseColumnar(new TextEncoder().encode(STEP).buffer, { disableWorkerScan: true }) });
});

async function cut(config: ReturnType<typeof createSectionConfig>, mesh = door()): Promise<{ plan: ReturnType<typeof planOpeningSymbols>; reads: number }> {
  let reads = 0;
  const source: DrawingMeshSource = { async *pass() { reads++; yield [mesh]; } };
  const plan = planOpeningSymbols(config);
  for await (const _batch of plan.tee(source).pass('geometry')) { /* the cutter consumes it */ }
  return { plan, reads };
}

const none = { store: null, entities: new Set<number>() };

it('collects the openings from the cut pass itself and draws the door as its swing (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const { plan, reads } = await cut(config);
  assert.equal(reads, 1, 'the source is read once, by the cut');
  const drawing = plan.attach(cutPlan(config), none);
  assert.deepEqual(drawing.planSymbols?.map((s) => s.entityId), [10]);
  assert.equal(drawing.lines.length, 1, 'the body stays for tags, snapping and the 3D cap');
  assert.equal(withoutSymbolizedBodies(drawing).lines.length, 0, 'renderers draw the swing instead of the body');
  assert.ok(drawing.bounds.max.y - drawing.bounds.min.y > 0.5, 'the bounds hold the swing');
});

it('keeps an authored door symbol instead of generating one, matched in its own store (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const { plan } = await cut(config);
  const original = cutPlan(config);
  const store = useViewerStore.getState().ifcDataStore;
  assert.equal(plan.attach(original, { store, entities: new Set([10]) }), original);
  // The same local id authored in another model's store says nothing about this door.
  const elsewhere = plan.attach(original, { store: { ...store! }, entities: new Set([10]) });
  assert.deepEqual(elsewhere.planSymbols?.map((s) => s.entityId), [10]);
});

it('frames a window that states no partitioning, as the headless plan does (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const { plan } = await cut(config, door(11, 'IfcWindow'));
  const drawing = plan.attach(cutPlan(config), none);
  assert.deepEqual(drawing.planSymbols?.map((s) => [s.entityId, s.kind]), [[11, 'window']]);
});

it('resolves authored IfcLocalPlacement in Y-up for instanced doors lacking mesh.localToWorld (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  // Two vertical door meshes running along world Z (0.1 m thick in X, 0.9 m wide in Z) with NO mesh.localToWorld:
  // #12 has IFC +X along +Y (Y-up -Z), #13 has IFC +X along -Y (Y-up +Z), so their swings must open on opposite sides in X.
  const rotatedInstanced = (expressId: number): MeshData => {
    const [x0, y0, z0, x1, y1, z1] = [-0.05, 0, -0.45, 0.05, 2.1, 0.45];
    const positions = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
    const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]);
    return { expressId, ifcType: 'IfcDoor', modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [0.5, 0.5, 0.5, 1],
      origin: [2_600_000.1, 0, -1_200_000.3] } as MeshData;
  };
  const swingSideX = async (expressId: number): Promise<number> => {
    const { plan } = await cut(config, rotatedInstanced(expressId));
    const drawing = plan.attach(cutPlan(config), none);
    const sym = drawing.planSymbols?.find((s) => s.entityId === expressId);
    assert.ok(sym, `instanced door #${expressId} must produce a door symbol`);
    const xs = sym.lines.flatMap((l) => [l.start.x, l.end.x]);
    const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
    return Math.sign(mid - 2_600_000.1);
  };
  const sidePlus90 = await swingSideX(12);
  const sideMinus90 = await swingSideX(13);
  assert.notEqual(sidePlus90, 0, 'swing protrudes along X from the Z-aligned wall');
  assert.equal(sidePlus90, -sideMinus90, 'opposite IfcLocalPlacement orientations swing to opposite sides');
});

it('resolves IfcRelDefinesByType through the mutation overlay on reassignment and detach (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const hingeSide = async (): Promise<number | null> => {
    const { plan } = await cut(config, door(14, 'IfcDoor'));
    const drawing = plan.attach(cutPlan(config), none);
    const sym = drawing.planSymbols?.find((s) => s.entityId === 14);
    if (!sym) return null;
    const xs = sym.lines.flatMap((l) => [l.start.x, l.end.x]);
    const params = sym.symbol.parameters as { hingePoint: { x: number } };
    return Math.sign(params.hingePoint.x - (Math.min(...xs) + Math.max(...xs)) / 2);
  };
  const before = await hingeSide();
  assert.ok(before === 1 || before === -1, 'initial right-swing type produces a swing');

  const store = useViewerStore.getState().ifcDataStore!;
  const view = new MutablePropertyView(store.properties, '__legacy__');
  // Reassign #14 from right-swing type #20 to left-swing type #21 via overlay (as setElementType does).
  view.deleteEntity(30);
  const reassigned = view.createEntity('IfcRelDefinesByType', ['0RelType00000000000099', null, null, null, ['#14'], '#21']);
  useViewerStore.setState({ mutationViews: new Map([['__legacy__', view]]) });
  assert.equal(await hingeSide(), -before, 'reassigned type flips the hinge side');

  // Detach type completely: door has no stated operation and keeps its body.
  view.deleteEntity(reassigned.expressId);
  assert.equal(await hingeSide(), null, 'detached type removes the generated swing');
});

it('releases opening mesh buffers during tee instead of retaining them until attach (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const doorMesh = door(10, 'IfcDoor');
  const winMesh = door(11, 'IfcWindow');
  const plan = planOpeningSymbols(config);
  const source: DrawingMeshSource = { async *pass() { yield [doorMesh, winMesh]; } };
  for await (const batch of plan.tee(source).pass('geometry')) {
    // Clobber input buffers immediately after the batch yields: a retained MeshData reference would fail attach().
    for (const m of batch) {
      m.positions.fill(0);
      m.indices.fill(0);
    }
  }
  const drawing = plan.attach(cutPlan(config), none);
  assert.deepEqual(drawing.planSymbols?.map((s) => [s.entityId, s.kind]), [[10, 'door'], [11, 'window']]);
});

it('preserves existing stair-arrow symbols when attaching generated opening symbols (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const { plan } = await cut(config, door(10, 'IfcDoor'));
  const stairArrow: PlanSymbol = {
    kind: 'stair-arrow', entityId: 50, ifcType: 'IfcStairFlight', modelIndex: 0,
    lines: [{ start: { x: 3, y: 0 }, end: { x: 3, y: 2 } }],
    symbol: { type: 'stair-arrow', position: { x: 3, y: 1 }, rotation: 0, scale: 1, parameters: {} },
  };
  const input: Drawing2D = { ...cutPlan(config), planSymbols: [stairArrow] };
  const drawing = plan.attach(input, none);
  assert.deepEqual(drawing.planSymbols?.map((s) => [s.entityId, s.kind]), [[50, 'stair-arrow'], [10, 'door']]);
  const svg = exportToSVG(drawing);
  assert.match(svg, /data-symbol="stair-arrow"/, 'existing stair arrow survives in SVG');
  assert.match(svg, /data-symbol="door"/, 'generated door swing is also in SVG');
  const dxf = parseDxf(exportToDXF(drawing));
  assert.ok(dxf.entities.some((e) => e.kind === 'line' && e.layer === 'IFC-SYMBOLS' && Math.abs(e.x1 - 3) < 1e-6 && Math.abs(e.x2 - 3) < 1e-6), 'existing stair arrow survives in DXF');
});

it('skips a degenerate vertical triangle or near-plane sliver ahead of a valid crossing window triangle (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const base = door(11, 'IfcWindow');
  const prependTriangles = (extra: Float32Array): MeshData => {
    const extraVerts = extra.length / 3;
    const positions = new Float32Array(extra.length + base.positions.length);
    positions.set(extra, 0);
    positions.set(base.positions, extra.length);
    const indices = new Uint32Array(extraVerts + base.indices.length);
    for (let i = 0; i < extraVerts; i++) indices[i] = i;
    for (let i = 0; i < base.indices.length; i++) indices[extraVerts + i] = base.indices[i] + extraVerts;
    return { ...base, positions, normals: new Float32Array(positions.length), indices };
  };
  // Collinear vertical needle spanning y=0..2.1 AND near-plane sliver with one vertex within planeEps below cutY=1.2.
  const degenerate = new Float32Array([
    1, 0, 0.1, 1, 2.1, 0.1, 1, 1.2, 0.1,
    1, 1.2 - 2e-7, 0.1, 1.5, 1.8, 0.1, 1, 1.8, 0.2,
  ]);
  const { plan } = await cut(config, prependTriangles(degenerate));
  const drawing = plan.attach(cutPlan(config), none);
  assert.deepEqual(drawing.planSymbols?.map((s) => [s.entityId, s.kind]), [[11, 'window']]);
});

it('ignores non-finite window vertices and still finds a valid crossing triangle (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const base = door(11, 'IfcWindow');
  const malformed = [Infinity, 0, 0.1, 1.5, NaN, 0.1, 1, 2.1, Infinity];
  const positions = new Float32Array([...malformed, ...base.positions]);
  const indices = new Uint32Array([0, 1, 2, ...base.indices.map((index) => index + 3)]);
  const clean = await cut(config, base);
  const contaminated = await cut(config, { ...base, positions, indices, normals: new Float32Array(positions.length) });
  const expected = clean.plan.attach(cutPlan(config), none).planSymbols;
  assert.equal(expected?.[0]?.kind, 'window');
  assert.deepEqual(contaminated.plan.attach(cutPlan(config), none).planSymbols, expected);
});

it('rejects non-finite placement axes as null and skips symbol generation (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const nanX = [Number.NaN, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0.2, 0, 0, 0, 1];
  const nanZ = [1, 0, Number.NaN, 1, 0, 1, 0, 0, 0, 0, 1, 0.2, 0, 0, 0, 1];
  const infX = [Number.POSITIVE_INFINITY, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0.2, 0, 0, 0, 1];
  const nanY = [1, 0, 0, 1, Number.NaN, 1, 0, 0, 0, 0, 1, 0.2, 0, 0, 0, 1];
  assert.equal(planPlacementAxes(nanX, config.plane), null, 'NaN alen must return null');
  assert.equal(planPlacementAxes(nanZ, config.plane), null, 'NaN blen must return null');
  assert.equal(planPlacementAxes(infX, config.plane), null, 'Infinity axis must return null');
  assert.equal(planPlacementAxes(nanY, config.plane), null, 'NaN off-plane axis component must return null');

  const malformedDoor: MeshData = { ...door(10, 'IfcDoor'), localToWorld: nanX };
  const { plan } = await cut(config, malformedDoor);
  const drawing = plan.attach(cutPlan(config), none);
  assert.equal(drawing.planSymbols, undefined, 'malformed placement door keeps cut body without NaN symbol');
});

it('validates crossing window triangles in the compact rebased frame matching planeEps (#12672)', async () => {
  const config = createSectionConfig('y', 1.2);
  const base = door(11, 'IfcWindow');
  // First vertex (-3, 0, 0) sets compact origin; candidate (0, 1.19999945, 0)-(0.5, 1.8, 0)-(0, 1.8, 0.2)
  // passes un-rebased planeEps but collapses after rebasing to localMaxCoord=3.5; valid box follows.
  const extra = new Float32Array([
    -3, 0, 0,  -3, 0.1, 0,  -3, 0, 0.1,
    0, 1.19999945, 0,  0.5, 1.8, 0,  0, 1.8, 0.2,
  ]);
  const extraVerts = extra.length / 3;
  const positions = new Float32Array(extra.length + base.positions.length);
  positions.set(extra, 0);
  positions.set(base.positions, extra.length);
  const indices = new Uint32Array(extraVerts + base.indices.length);
  for (let i = 0; i < extraVerts; i++) indices[i] = i;
  for (let i = 0; i < base.indices.length; i++) indices[extraVerts + i] = base.indices[i] + extraVerts;
  const mesh: MeshData = { ...base, positions, normals: new Float32Array(positions.length), indices };
  const { plan } = await cut(config, mesh);
  const drawing = plan.attach(cutPlan(config), none);
  assert.deepEqual(drawing.planSymbols?.map((s) => [s.entityId, s.kind]), [[11, 'window']]);
});
