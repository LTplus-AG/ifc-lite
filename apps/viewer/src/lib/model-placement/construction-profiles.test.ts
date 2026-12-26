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
