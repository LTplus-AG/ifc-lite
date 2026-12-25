/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The IFC file someone who joined a room saves has moved elements at their real place (#14949).
 * Sharing, joining and exporting are the app's own; only the relay is left out.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { useViewerStore } from '@/store';
import { exportModelStep } from '@/lib/export/model-step-export';
import { placementPoints } from '@/lib/collab/placement-point';
import { prepareShareSeed } from '@/lib/collab/share-scope';
import { joiner, ownerShare, type RoomDoc } from '@/test/collab-room-harness';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';

type Vec3 = [number, number, number];
type Rewrite = (step: string) => string;
const SLOT = collab.modelSlotRef('m0'), WALL_PATH = `${SLOT.pathPrefix}/3cUkl32yn9qRSPvBJVyWYp`;
/** Only a model with an annotation takes its source file into the room. */
const NOTE = "#90=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#91,$);\n#91=IFCLOCALPLACEMENT(#41,#21);\nENDSEC;\nEND-ISO";
const turnedWall: Rewrite = (step) => step.replace('#55=IFCDIRECTION((1.,0.,0.));', '#55=IFCDIRECTION((0.,1.,0.));');
/** The storey's x axis points along the building's y axis. */
const turnedStorey: Rewrite = (step) => step.replace('#41=IFCLOCALPLACEMENT($,#21);', '#41=IFCLOCALPLACEMENT($,#42);\n#42=IFCAXIS2PLACEMENT3D(#22,#54,#43);\n#43=IFCDIRECTION((0.,1.,0.));');

interface Case { /** Changes the room when the joined model stands, as others do between two rebuilds. */ late?: (doc: RoomDoc) => void; scale?: 1 | 1000; rewrite?: Rewrite; /** Shared by a version that did not say along which axes moves are. */ old?: boolean; before?: () => void }

/** Share the wall, let `act` change the room, and save the file of someone who joins. */
async function joinedFile(act: (doc: RoomDoc) => void, { scale = 1, rewrite = (step) => step, old, before, late }: Case = {}) {
  await seedRectangleWall(WALL_UNITS.find((each) => each.scale === scale)!.unit, scale, (step) => rewrite(step).replace('ENDSEC;\nEND-ISO', NOTE));
  before?.();
  const { models, mutationViews } = useViewerStore.getState();
  const seed = await prepareShareSeed(models, mutationViews, WALL_MODEL, 'all');
  const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
  await ownerShare(doc, blobs, seed.models, new Map([[WALL_MODEL, SLOT]]), old ? undefined : (id) => placementPoints(useViewerStore.getState(), id));
  if (old) {
    const slots = doc.getMap('models'), { movesAlong: _, ...rest } = slots.get('m0') as Record<string, unknown>;
    slots.set('m0', rest);
  }
  act(doc);
  const guest = joiner(doc, blobs, 'joined-file');
  try {
    await guest.reconstructor.reconstruct();
    const model = guest.store.state().models.values().next().value!;
    late?.(doc);
    const { content, stats } = await exportModelStep({ modelId: model.id, dataStore: model.ifcDataStore!, scheduleState: null,
      options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never });
    const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
    const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(text)![1];
    const [point, axis, direction] = row(/#(\d+)$/.exec(row(/IFCWALL\('3cU[^\n]*?,#(\d+),#\d+,/.exec(text)![1]))![1]).split(',')
      .map((ref) => ref === '$' ? null : row(ref.slice(1)).replace(/[()]/g, '').split(',').map(Number));
    return { point: point!, axis, direction, text, left: stats.warnings.filter((line) => line.includes('old place')) };
  } finally { guest.reconstructor.teardown(); }
}
const move = (by: Vec3, yaw = 0) => (doc: RoomDoc): void => {
  const { location, refDirection = [1, 0, 0] } = collab.getEntityPlacement(doc, WALL_PATH) ?? { location: [0, 0, 0] };
  const angle = Math.atan2(refDirection[1], refDirection[0]) + yaw;
  collab.setEntityPlacement(doc, WALL_PATH, { location: location.map((v, i) => v + by[i]) as Vec3, refDirection: [Math.cos(angle), Math.sin(angle), 0] });
};
const near = (actual: readonly number[] | null, expected: readonly number[], tolerance = 1e-6) =>
  assert.ok(actual?.length === expected.length && actual.every((v, i) => Math.abs(v - expected[i]) <= tolerance), `${actual} is not ${expected}`);

for (const scale of [1, 1000] as const) {
  it(`a turned wall that was moved keeps its place, its turn and the unit, ${scale === 1 ? 'metres' : 'millimetres'} (#14949)`, async () => {
    const file = await joinedFile(move([1, 0, 0]), { scale, rewrite: turnedWall });
    near(file.point, [3 * scale, scale, 0]); near(file.direction, [0, 1, 0]); near(file.axis, [0, 0, 1]);
    assert.deepEqual(file.left, []);
  });

  it(`on a turned storey the wall stands where the room shows it, ${scale === 1 ? 'metres' : 'millimetres'} (#14949)`, async () => {
    const file = await joinedFile(move([1, 0, 0]), { scale, rewrite: turnedStorey });
    near(file.point, [2 * scale, 0, 0], 1e-6 * scale);
    assert.deepEqual(file.left, []);
  });
}

it('a turn adds to the one the wall has (#14949)', async () => {
  const file = await joinedFile(move([0, 0, 0], Math.PI / 4), { rewrite: turnedWall });
  near(file.point, [2, 1, 0]); near(file.direction, [-Math.SQRT1_2, Math.SQRT1_2, 0]);
});

it('a wall with a tilted axis keeps it (#14949)', async () => {
  const file = await joinedFile(move([1, 0, 0]), { rewrite: (step) => step.replace('#54=IFCDIRECTION((0.,0.,1.));', '#54=IFCDIRECTION((0.,-1.,0.));') });
  near(file.point, [3, 1, 0]); near(file.axis, [0, -1, 0]); near(file.direction, [1, 0, 0]);
});

it('a wall that was moved before the share starts from there (#14949)', async () => {
  const file = await joinedFile(move([1, 0, 0]), { before: () => { assert.ok(useViewerStore.getState().translateEntity(WALL_MODEL, WALL, [10, 0, 0]).ok); } });
  near(file.point, [13, 1, 0]);
});

it('a wall nobody moved, or that was moved back, is written as it was (#14949)', async () => {
  const placement = (text: string) => text.split('\n').filter((row) => /^#5\d=/.test(row));
  const untouched = await joinedFile(() => {}, { rewrite: turnedWall });
  near(untouched.point, [2, 1, 0]); near(untouched.direction, [0, 1, 0]);
  for (const old of [false, true]) {
    const back = await joinedFile((doc) => { move([1, 0, 0])(doc); move([-1, 0, 0])(doc); }, { rewrite: (step) => turnedStorey(turnedWall(step)), old });
    assert.deepEqual(placement(back.text), placement(untouched.text));
    assert.deepEqual(back.left, []);
  }
});

it('a room shared by an older version is read where its moves are clear, and says so where not (#14949)', async () => {
  near((await joinedFile(move([1, 0, 0]), { old: true, rewrite: turnedWall })).point, [3, 1, 0]);
  const unclear = await joinedFile(move([1, 0, 0]), { old: true, rewrite: turnedStorey });
  near(unclear.point, [2, 1, 0]);
  assert.equal(unclear.left.length, 1);
  assert.match(unclear.left[0], /W \(#50\)/);
});

it('a wall that shares its placement stays where it was, with the other one, and is named (#14949)', async () => {
  const file = await joinedFile(move([1, 0, 0]), { rewrite: (step) => step.replace('ENDSEC;\nEND-ISO', "#92=IFCWALL('1cUkl32yn9qRSPvBJVyWYp',$,'W2',$,$,#51,#80,$,.STANDARD.);\nENDSEC;\nEND-ISO") });
  near(file.point, [2, 1, 0]);
  assert.match(file.left.join(), /W \(#50\)/);
});

it('the export names an element by the name it has in the room (#14949)', async () => {
  const file = await joinedFile((doc) => { move([1, 0, 0])(doc); collab.setAttribute(doc, WALL_PATH, 'bsi::ifc::prop::Name', 'Core wall'); },
    { rewrite: (step) => step.replace('ENDSEC;\nEND-ISO', "#92=IFCWALL('1cUkl32yn9qRSPvBJVyWYp',$,'W2',$,$,#51,#80,$,.STANDARD.);\nENDSEC;\nEND-ISO") });
  assert.match(file.left.join(), /Core wall \(#50\)/);
});

it('the export has what the room holds at that moment, not what it held when the model was last rebuilt (#14949)', async () => {
  const file = await joinedFile(move([1, 0, 0]), { late: (doc) => {
    move([0, 2, 0], Math.PI / 2)(doc);
    collab.setAttribute(doc, WALL_PATH, 'bsi::ifc::prop::Name', 'Core wall');
    collab.setPropertyValue(doc, WALL_PATH, 'Pset_WallCommon', 'FireRating', { type: 'IfcLabel', value: 'REI 90' });
    collab.setQuantityValue(doc, WALL_PATH, 'Qto_WallBaseQuantities', 'Length', 4, { type: 'IfcQuantityLength' });
  } });
  near(file.point, [3, 3, 0]); near(file.direction, [0, 1, 0]);
  assert.match(file.text, /IFCWALL\('3cUkl32yn9qRSPvBJVyWYp',[^,]*,'Core wall'/);
  assert.match(file.text, /'FireRating',\$,IFCLABEL\('REI 90'\)/);
  assert.match(file.text, /IFCQUANTITYLENGTH\('Length',[^\n]*4\./);
});

for (const [what, late] of [
  ['added', (doc: RoomDoc) => collab.createEntity(doc, `${SLOT.pathPrefix}/1cUkl32yn9qRSPvBJVyWYp`, { ifcClass: 'IfcWall' })],
  ['deleted', (doc: RoomDoc) => collab.deleteEntity(doc, WALL_PATH)],
] as const) it(`the export refuses while an element that was ${what} is not in the model yet (#14949)`, async () => {
  await assert.rejects(joinedFile(() => {}, { late: (doc) => { late(doc); } }), (error: Error & { reason?: string }) => error.reason === 'roomMoved');
});

it('a turn in a room that does not say what it goes about is left out and named (#14949)', async () => {
  const file = await joinedFile(move([0, 0, 0], Math.PI / 2), { old: true });
  near(file.point, [2, 1, 0]); near(file.direction, [1, 0, 0]);
  assert.match(file.left.join(), /W \(#50\)/);
});

it('a child moved in a room whose parent was turned is flagged instead of silently disagreeing (#14949)', async () => {
  const storeyPath = `${SLOT.pathPrefix}/2hQBAVPOr5VxhS3Jl0O47h`;
  const file = await joinedFile((doc) => {
    move([1, 0, 0])(doc);
    collab.setEntityPlacement(doc, storeyPath, { location: [0, 0, 0], refDirection: [0, 1, 0] });
  });
  near(file.point, [2, 1, 0]);
  assert.match(file.left.join(), /W \(#50\)/);
  const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(file.text)![1];
  const [, , storeyDirRef] = row(/#(\d+)$/.exec(row(/IFCBUILDINGSTOREY\('2hQB[^\n]*?,#(\d+),/.exec(file.text)![1]))![1]).split(',');
  near(row(storeyDirRef.slice(1)).replace(/[()]/g, '').split(',').map(Number), [0, 1, 0]);
});
