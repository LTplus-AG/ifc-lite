/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { projectProfiles, type ProfileEntry } from '@ifc-lite/drawing-2d';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { emptyPlacementState, importPlacements } from './state';
import { placedConstructionProfiles } from './construction-profiles';

const WALL_STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('wall.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCDIRECTION((0.,0.,1.));
#12=IFCDIRECTION((1.,0.,0.));
#13=IFCAXIS2PLACEMENT3D(#10,#11,#12);
#14=IFCLOCALPLACEMENT($,#13);
#15=IFCCARTESIANPOINT((0.,0.,0.));
#16=IFCDIRECTION((0.,0.,1.));
#17=IFCDIRECTION((1.,0.,0.));
#18=IFCAXIS2PLACEMENT3D(#15,#16,#17);
#19=IFCLOCALPLACEMENT(#14,#18);
#20=IFCWALL('1',$,'Wall',$,$,#19,$,$,$);
#21=IFCCARTESIANPOINT((0.,0.,0.));
#22=IFCDIRECTION((0.,0.,1.));
#23=IFCDIRECTION((0.,1.,0.));
#24=IFCAXIS2PLACEMENT3D(#21,#22,#23);
#25=IFCLOCALPLACEMENT(#14,#24);
ENDSEC;
END-ISO-10303-21;
`;

it('projects the owning model’s footprint in its placed position and depth band (#4226)', () => {
  const first = fixtureModel('fixed'), second = fixtureModel('moving');
  useViewerStore.setState({ ...fixtureModels(first, second), modelPlacement: importPlacements(emptyPlacementState(),
    new Map([['moving', { translation: [100, 50, 20], locked: false }]])) });
  const profile: ProfileEntry = { expressId: 1, ifcType: 'IfcWall', modelIndex: 0,
    outerPoints: new Float32Array([0, 0, 2, 0, 2, 1, 0, 1]), holeCounts: new Uint32Array(), holePoints: new Float32Array(),
    transform: new Float32Array([1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1]),
    extrusionDir: new Float32Array([0, 1, 0]), extrusionDepth: 3 };
  const plane = { axis: 'y' as const, position: 24, flipped: false }, bands = { below: 5, above: 5 };
  assert.equal(projectProfiles([profile], plane, bands).length, 0, 'source footprint is outside the moved cut band');
  const placed = placedConstructionProfiles([profile], second.ifcDataStore);
  const lines = projectProfiles(placed, plane, bands);
  assert.equal(lines.length, 4);
  const xs = lines.flatMap((line) => [line.line.start.x, line.line.end.x]);
  assert.equal(Math.min(...xs), 100); assert.equal(Math.max(...xs), 102);
  assert.equal(profile.transform[12], 0); assert.equal(profile.transform[13], 0, 'cached source matrix remains unchanged');
  assert.strictEqual(placedConstructionProfiles([profile], first.ifcDataStore)[0], profile, 'another model does not inherit the move');
});

it('rotates construction projection profiles with own and parent placement mutations (#14913)', async () => {
  const bytes = new TextEncoder().encode(WALL_STEP);
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer);
  const model = { ...fixtureModel('wall-model'), ifcDataStore: dataStore };
  const view = new MutablePropertyView(null, 'wall-model');
  useViewerStore.setState({
    ...fixtureModels(model),
    editEnabled: true,
    modelPlacement: emptyPlacementState(),
    mutationViews: new Map([['wall-model', view]]),
  });
  // Turn the parent placement (#13 -> #12) by +90° CCW around +Z.
  useViewerStore.getState().setPositionalAttribute('wall-model', 12, 0, [0, 1, 0]);
  // Profile along +X: [0..10] x [0..0.1] in IFC Z-up => x in [0..10], z in [-0.1..0] in Y-up.
  const profile: ProfileEntry = {
    expressId: 20, ifcType: 'IfcWall', modelIndex: 0,
    outerPoints: new Float32Array([0, 0, 10, 0, 10, 0.1, 0, 0.1]),
    holeCounts: new Uint32Array(), holePoints: new Float32Array(),
    transform: new Float32Array([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]),
    extrusionDir: new Float32Array([0, 1, 0]), extrusionDepth: 3,
  };
  const plane = { axis: 'y' as const, position: 1.5, flipped: false };
  const bands = { below: 5, above: 5 };
  const placed = placedConstructionProfiles([profile], dataStore);
  const lines = projectProfiles(placed, plane, bands);
  assert.equal(lines.length, 4);
  const xs = lines.flatMap((line) => [line.line.start.x, line.line.end.x]);
  const ys = lines.flatMap((line) => [line.line.start.y, line.line.end.y]);
  // After +90° CCW in IFC (+X -> +Y_ifc -> -Z_y -> -Y_2d): X in [-0.1, 0], Y_2d in [-10, 0].
  assert.ok(Math.abs(Math.min(...xs) - (-0.1)) < 1e-4, `expected minX ≈ -0.1, got ${Math.min(...xs)}`);
  assert.ok(Math.abs(Math.max(...xs) - 0) < 1e-4, `expected maxX ≈ 0, got ${Math.max(...xs)}`);
  assert.ok(Math.abs(Math.min(...ys) - (-10)) < 1e-4, `expected minY ≈ -10, got ${Math.min(...ys)}`);
  assert.ok(Math.abs(Math.max(...ys) - 0) < 1e-4, `expected maxY ≈ 0, got ${Math.max(...ys)}`);
  assert.equal(profile.transform[0], 1, 'cached source profile transform must not be mutated');

  // Undoing the placement mutation restores the baseline profile without copying.
  useViewerStore.getState().undo('wall-model');
  const afterUndo = placedConstructionProfiles([profile], dataStore);
  assert.strictEqual(afterUndo[0], profile, 'undone mutation returns the cached baseline profile');
});

function wallProfile(): ProfileEntry {
  return {
    expressId: 20, ifcType: 'IfcWall', modelIndex: 0,
    outerPoints: new Float32Array([0, 0, 10, 0, 10, 0.1, 0, 0.1]),
    holeCounts: new Uint32Array(), holePoints: new Float32Array(),
    transform: new Float32Array([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]),
    extrusionDir: new Float32Array([0, 1, 0]), extrusionDepth: 3,
  };
}

const PLAN_PLANE = { axis: 'y' as const, position: 1.5, flipped: false };
const PLAN_BANDS = { below: 5, above: 5 };

it('composes host +90° turn with model +90° rotation and federation alignment (#14913)', async () => {
  const bytes = new TextEncoder().encode(WALL_STEP);
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer);
  const profile = wallProfile();

  // 1. Turn host +90° (so +X -> -Z), then turn model +90° (so -Z -> -X, matching placed symbols).
  const model = { ...fixtureModel('rot-model'), ifcDataStore: dataStore };
  const view = new MutablePropertyView(null, 'rot-model');
  view.setPositionalAttribute(12, 0, [0, 1, 0]);
  useViewerStore.setState({
    ...fixtureModels(model),
    editEnabled: true,
    modelPlacement: importPlacements(emptyPlacementState(), new Map([
      ['rot-model', { translation: [0, 0, 0], rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] }, locked: false }],
    ])),
    mutationViews: new Map([['rot-model', view]]),
  });
  const bothTurned = projectProfiles(placedConstructionProfiles([profile], dataStore), PLAN_PLANE, PLAN_BANDS);
  const xs1 = bothTurned.flatMap((line) => [line.line.start.x, line.line.end.x]);
  const ys1 = bothTurned.flatMap((line) => [line.line.start.y, line.line.end.y]);
  assert.ok(Math.abs(Math.min(...xs1) - (-10)) < 1e-4 && Math.abs(Math.max(...xs1) - 0) < 1e-4, `expected X in [-10,0], got [${Math.min(...xs1)}, ${Math.max(...xs1)}]`);
  assert.ok(Math.abs(Math.min(...ys1) - 0) < 1e-4 && Math.abs(Math.max(...ys1) - 0.1) < 1e-4, `expected Y in [0,0.1], got [${Math.min(...ys1)}, ${Math.max(...ys1)}]`);

  // 2. Federation instanceAlignment maps the host-turned profile cleanly.
  const alignedModel = {
    ...fixtureModel('aligned-model'),
    ifcDataStore: dataStore,
    instanceAlignment: {
      frame: {
        // +90° CW around Y in render space + translate (+5, 0, +2): (x,y,z) -> (z+5, y, -x+2)
        map: (x: number, y: number, z: number): [number, number, number] => [z + 5, y, -x + 2],
      },
      oversized: new Set<number>(),
    },
  };
  useViewerStore.setState({
    ...fixtureModels(alignedModel),
    modelPlacement: emptyPlacementState(),
    mutationViews: new Map([['aligned-model', view]]),
  });
  const alignedLines = projectProfiles(placedConstructionProfiles([profile], dataStore), PLAN_PLANE, PLAN_BANDS);
  const xsAlign = alignedLines.flatMap((line) => [line.line.start.x, line.line.end.x]);
  assert.ok(Math.abs(Math.min(...xsAlign) - (-5)) < 1e-4 && Math.abs(Math.max(...xsAlign) - 5) < 1e-4, `expected aligned X in [-5,5], got [${Math.min(...xsAlign)}, ${Math.max(...xsAlign)}]`);
});

it('rotates construction projection profile for a legacy single-model (__legacy__) store (#14913)', async () => {
  const bytes = new TextEncoder().encode(WALL_STEP);
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer);
  const legacyView = new MutablePropertyView(null, '__legacy__');
  legacyView.setPositionalAttribute(12, 0, [0, 1, 0]);
  useViewerStore.setState({
    models: new Map(),
    ifcDataStore: dataStore,
    modelPlacement: emptyPlacementState(),
    mutationViews: new Map([['__legacy__', legacyView]]),
  });
  const legacyLines = projectProfiles(placedConstructionProfiles([wallProfile()], dataStore), PLAN_PLANE, PLAN_BANDS);
  const ysLegacy = legacyLines.flatMap((line) => [line.line.start.y, line.line.end.y]);
  assert.ok(Math.abs(Math.min(...ysLegacy) - (-10)) < 1e-4, `legacy __legacy__ profile must rotate, got minY=${Math.min(...ysLegacy)}`);
});

it('rotates construction projection profile when ObjectPlacement is relinked via positional @5 (#14913)', async () => {
  const bytes = new TextEncoder().encode(WALL_STEP);
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer);
  const relinkView = new MutablePropertyView(null, 'relink-model');
  relinkView.setPositionalAttribute(20, 5, '#25');
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('relink-model'), ifcDataStore: dataStore }),
    modelPlacement: emptyPlacementState(),
    mutationViews: new Map([['relink-model', relinkView]]),
  });
  const relinkLines = projectProfiles(placedConstructionProfiles([wallProfile()], dataStore), PLAN_PLANE, PLAN_BANDS);
  const ysRelink = relinkLines.flatMap((line) => [line.line.start.y, line.line.end.y]);
  assert.ok(Math.abs(Math.min(...ysRelink) - (-10)) < 1e-4, `@5 ObjectPlacement relink must rotate profile, got minY=${Math.min(...ysRelink)}`);
});

it('uses retained extraction shift after live RTC rebase with unchanged native frame (#14913)', async () => {
  const bytes = new TextEncoder().encode(WALL_STEP);
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer);
  const zeroInfo = {
    originShift: { x: 0, y: 0, z: 0 },
    originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 3, z: 0.1 } },
    shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 3, z: 0.1 } },
    hasLargeCoordinates: false,
  };
  const rebasedInfo = {
    ...zeroInfo,
    originShift: { x: 100, y: 0, z: 0 },
  };
  const rebasedModel = {
    ...fixtureModel('rebased-model'),
    ifcDataStore: dataStore,
    nativeCoordinateInfo: zeroInfo,
    geometryResult: { meshes: [], totalTriangles: 0, totalVertices: 0, coordinateInfo: rebasedInfo },
  };
  useViewerStore.setState({
    ...fixtureModels(rebasedModel),
    modelPlacement: emptyPlacementState(),
    mutationViews: new Map(),
  });
  // Cached profile was extracted before live rebase (extractionShift = 0,0,0).
  const placed = placedConstructionProfiles([wallProfile()], dataStore, undefined, { x: 0, y: 0, z: 0 });
  const lines = projectProfiles(placed, PLAN_PLANE, PLAN_BANDS);
  const xs = lines.flatMap((line) => [line.line.start.x, line.line.end.x]);
  assert.ok(Math.abs(Math.min(...xs) - (-100)) < 1e-4 && Math.abs(Math.max(...xs) - (-90)) < 1e-4,
    `rebased cached profile must shift -100m onto rebased mesh, got [${Math.min(...xs)}, ${Math.max(...xs)}]`);

  // Reverse transition: extracted while aligned with shift X=100 (so profile.transform[12] = -100),
  // then model becomes anchor at native X=0 with identity modelTransform (both without and with element edit).
  const anchorModel = {
    ...fixtureModel('anchor-model'),
    ifcDataStore: dataStore,
    nativeCoordinateInfo: zeroInfo,
    geometryResult: { meshes: [], totalTriangles: 0, totalVertices: 0, coordinateInfo: zeroInfo },
  };
  useViewerStore.setState({
    ...fixtureModels(anchorModel),
    modelPlacement: emptyPlacementState(),
    mutationViews: new Map(),
  });
  const shiftedProfile = wallProfile();
  shiftedProfile.transform[12] = -100;
  const unshifted = placedConstructionProfiles([shiftedProfile], dataStore, undefined, { x: 100, y: 0, z: 0 });
  const xsAnchor = projectProfiles(unshifted, PLAN_PLANE, PLAN_BANDS).flatMap((line) => [line.line.start.x, line.line.end.x]);
  assert.ok(Math.abs(Math.min(...xsAnchor) - 0) < 1e-4 && Math.abs(Math.max(...xsAnchor) - 10) < 1e-4,
    `reverse-rebased cached profile must restore to [0, 10], got [${Math.min(...xsAnchor)}, ${Math.max(...xsAnchor)}]`);

  // Same reverse transition with an active element turn (+90° around world 0, i.e. -100 in extraction frame):
  const turnView = new MutablePropertyView(null, 'anchor-model');
  turnView.setPositionalAttribute(12, 0, [0, 1, 0]);
  useViewerStore.setState({ mutationViews: new Map([['anchor-model', turnView]]) });
  const turnedAnchor = projectProfiles(
    placedConstructionProfiles([shiftedProfile], dataStore, undefined, { x: 100, y: 0, z: 0 }),
    PLAN_PLANE,
    PLAN_BANDS,
  );
  const xsTurn = turnedAnchor.flatMap((line) => [line.line.start.x, line.line.end.x]);
  const ysTurn = turnedAnchor.flatMap((line) => [line.line.start.y, line.line.end.y]);
  assert.ok(Math.abs(Math.min(...xsTurn) - (-0.1)) < 1e-4 && Math.abs(Math.max(...xsTurn) - 0) < 1e-4,
    `reverse-rebased turned profile X must be [-0.1, 0], got [${Math.min(...xsTurn)}, ${Math.max(...xsTurn)}]`);
  assert.ok(Math.abs(Math.min(...ysTurn) - (-10)) < 1e-4 && Math.abs(Math.max(...ysTurn) - 0) < 1e-4,
    `reverse-rebased turned profile Y must be [-10, 0], got [${Math.min(...ysTurn)}, ${Math.max(...ysTurn)}]`);
});
