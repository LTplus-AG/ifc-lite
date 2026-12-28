/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The file of the person who shared a model has what others moved and turned (#14949).
 * The other person is a second copy of the room's document; the store, the session and the exporter are real.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { useViewerStore } from '@/store';
import { pathForEntity } from '@/lib/collab/entity-paths';
import { liveCollabAttempt, CollabAttempt, collabAttemptApis } from '@/lib/collab/session-attempt';
import { reconcilePlacement } from '@/store/slices/collabSlice.placement';
import { unsentEdits } from '@/lib/collab/sent-edits';
import { exportModelStep } from '@/lib/export/model-step-export';
import { exportModelIfcx } from '@/lib/export/model-ifcx-export';
import { joiner, roomYjs, type RoomDoc } from '@/test/collab-room-harness';
import { rendererDeltaForPlacement, yawOf } from '@/lib/collab/placement-sweep';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { requestRemesh, setRemeshClientFactory, type RemeshClientLike } from '@/lib/remesh/remesh-service';
import { getEntityCenter } from '@/utils/viewportUtils';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { waitUntil } from '@/test/settle';
import type { RemeshRequest, RemeshResult } from '@ifc-lite/geometry/remesh';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';

type Vec3 = [number, number, number];
const GUID = '3cUkl32yn9qRSPvBJVyWYp', OTHER = '1cUkl32yn9qRSPvBJVyWYp';
const state = () => useViewerStore.getState();
const model = () => state().models.get(WALL_MODEL)!;
const room = () => liveCollabAttempt()!.session!.doc as RoomDoc;
const pathOf = (id = WALL) => pathForEntity(model().ifcDataStore!, id)!;

afterEach(() => { state().stopCollab(); state().clearPendingMeshTranslations(); state().clearPendingMeshRotations(); modelRotationBaker.clear(); setRemeshClientFactory(null); });

async function share(scale = 1, rewrite?: (step: string) => string): Promise<void> {
  const { unit } = WALL_UNITS.find((each) => each.scale === scale)!;
  await seedRectangleWall(unit, scale, rewrite);
  await start();
}
async function start(): Promise<void> {
  const { ifcDataStore: store, geometryResult, idOffset } = model();
  await state().startCollab({ roomId: `by-others-${crypto.randomUUID()}`, role: 'admin', seed: { models: [{
    modelId: WALL_MODEL, name: 'wall.ifc', store: store!, isIfcx: false, meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4' }] } });
  assert.ok(state().collabSession);
}

/** Someone who joined: a copy of the document that adds to what it holds, along the axes of the model. */
function other(): { move(by: Vec3, yaw?: number, path?: string): void; send(): void; take(): void; at(): Vec3 } {
  const doc = collab.createCollabDoc();
  const take = () => roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(room()));
  take();
  return {
    take,
    send: () => roomYjs.applyUpdate(room(), roomYjs.encodeStateAsUpdate(doc)),
    at: () => collab.getEntityPlacement(doc, pathOf())!.location as Vec3,
    move(by, yaw = 0, path = pathOf()) {
      const { location, refDirection = [1, 0, 0] } = collab.getEntityPlacement(doc, path) ?? { location: [0, 0, 0] };
      const angle = Math.atan2(refDirection[1], refDirection[0]) + yaw;
      collab.setEntityPlacement(doc, path, { location: location.map((v, i) => v + by[i]) as Vec3, refDirection: [Math.cos(angle), Math.sin(angle), 0] });
    },
  };
}

/** Where the saved file places a wall: its own point and direction, followed through the text. */
async function saved(guid = GUID): Promise<{ point: number[]; direction: number[] | null; text: string }> {
  const { content } = await exportModelStep({ modelId: WALL_MODEL, dataStore: model().ifcDataStore!, mutationView: state().mutationViews.get(WALL_MODEL),
    options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never, scheduleState: null });
  const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
  return { ...placedIn(text, guid), text };
}
/** The point and direction a wall is placed with in this text. */
function placedIn(text: string, guid = GUID): { point: number[]; direction: number[] | null } {
  const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(text)![1];
  const placement = new RegExp(`IFCWALL\\('${guid}',[^\\n]*?,#(\\d+),#\\d+,`).exec(text)![1];
  const [point, , direction] = row(/#(\d+)$/.exec(row(placement))![1]).split(',');
  const numbers = (ref: string) => ref === '$' ? null : row(ref.slice(1)).replace(/[()]/g, '').split(',').map(Number);
  return { point: numbers(point)!, direction: numbers(direction) };
}
const near = (actual: readonly number[], expected: readonly number[], tolerance = 1e-6) =>
  assert.ok(actual.length === expected.length && actual.every((v, i) => Math.abs(v - expected[i]) <= tolerance), `${actual} is not ${expected}`);
/** What the picture was moved by since the last time it was drawn, in IFC axes. */
function shown(id = WALL): number[] {
  const [x, y, z] = state().pendingMeshTranslations?.get(model().idOffset + id) ?? [0, 0, 0]; // check-ok: the test's own expectation
  return [x, -z, y];
}

for (const scale of [1, 1000]) {
  it(`a move by someone else is in the file, ${scale === 1 ? 'metres' : 'millimetres'} (#14949)`, async () => {
    await share(scale);
    const before = await saved(), peer = other();
    near(before.point, [2 * scale, scale, 0]);
    peer.move([1, 2, 0.5]); peer.send();
    near((await saved()).point, [3 * scale, 3 * scale, 0.5 * scale]);
    near(shown(), [1, 2, 0.5]);
    peer.send(); // the same again
    near((await saved()).point, [3 * scale, 3 * scale, 0.5 * scale]);
  });

  it(`on a turned storey the file, the picture and the room agree, ${scale === 1 ? 'metres' : 'millimetres'} (#14949)`, async () => {
    // The storey's x axis points along the building's y axis.
    await share(scale, (step) => step.replace('#41=IFCLOCALPLACEMENT($,#21);', '#41=IFCLOCALPLACEMENT($,#42);\n#42=IFCAXIS2PLACEMENT3D(#22,#54,#43);\n#43=IFCDIRECTION((0.,1.,0.));'));
    const peer = other();
    peer.move([1, 0, 0]); peer.send();
    near((await saved()).point, [2 * scale, 0, 0], 1e-6 * scale);
    near(shown(), [1, 0, 0]);
    assert.ok(state().translateEntity(WALL_MODEL, WALL, [3, 0, 0]).ok); // along the storey
    near((await saved()).point, [5 * scale, 0, 0], 1e-6 * scale);
    peer.take();
    near(peer.at(), [1, 3, 0]);
  });
}

it('a turn by someone else is in the file and turns nothing else that uses the direction (#14949)', async () => {
  await share(1, twoWalls);
  const peer = other();
  peer.move([0, 0, 0], Math.PI / 2); peer.send();
  const file = await saved();
  near(file.point, [2, 1, 0]); near(file.direction!, [0, 1, 0]);
  near((await saved(OTHER)).direction!, [1, 0, 0]);
});

/** A second wall with a placement of its own that uses the point, the axes and the direction of the first. */
const twoWalls = (step: string) => step.replace('ENDSEC;\nEND-ISO', `#90=IFCWALL('${OTHER}',$,'W2',$,$,#91,#80,$,.STANDARD.);\n#91=IFCLOCALPLACEMENT(#41,#52);\nENDSEC;\nEND-ISO`);
// Either wall would have to take an unrelated proxy with its own opening.
// A plain pair of sharers can now be split safely (#15403).
const ambiguousPlacement = (step: string) => twoWalls(step).replace('$,#91,#80', '$,#51,#80').replace('ENDSEC;\nEND-ISO', `
#93=IFCOPENINGELEMENT('2cUkl32yn9qRSPvBJVyWYq',$,'Op',$,$,#94,$,$,.OPENING.);
#94=IFCLOCALPLACEMENT(#51,#21);
#95=IFCRELVOIDSELEMENT('3cUkl32yn9qRSPvBJVyWYr',$,$,$,#50,#93);
#96=IFCBUILDINGELEMENTPROXY('4cUkl32yn9qRSPvBJVyWYs',$,'Pipe',$,$,#97,$,$,$);
#97=IFCLOCALPLACEMENT(#94,#21);
#98=IFCRELVOIDSELEMENT('5cUkl32yn9qRSPvBJVyWYs',$,$,$,#90,#93);
ENDSEC;
END-ISO`);


it('a move by someone else leaves another element at the same point alone (#14949)', async () => {
  await share(1, twoWalls);
  const peer = other();
  peer.move([1, 0, 0]); peer.send();
  near((await saved()).point, [3, 1, 0]);
  near((await saved(OTHER)).point, [2, 1, 0]);
  near(shown(90), [0, 0, 0]);
});

for (const [what, rewrite] of [
  ['shares a placement with contested children', ambiguousPlacement],
  ['has no readable position', (step: string) => step.replace('#51=IFCLOCALPLACEMENT(#41,#52);', '#51=IFCLOCALPLACEMENT(#41,$);')],
] as const) {
  it(`an element that ${what} stays in the file and is named (#14949)`, async () => {
    await share(1, rewrite);
    const edits = state().mutationViews.get(WALL_MODEL)!.getMutationCount(), peer = other();
    peer.move([1, 0, 0]); peer.send();
    assert.match(state().collabGeometryNotice ?? '', /“W”/);
    near(shown(), [1, 0, 0]);
    peer.move([1, 0, 0]); peer.send();
    assert.equal(state().mutationViews.get(WALL_MODEL)!.getMutationCount(), edits);
  });
}

it('undo takes back the own move only (#14949)', async () => {
  await share();
  const peer = other();
  peer.move([1, 0, 0]); peer.send();
  assert.equal(state().undoStacks.get(WALL_MODEL)?.length ?? 0, 0, 'a move by someone else is not on the own undo list');
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [0, 5, 0]).ok);
  near((await saved()).point, [3, 6, 0]);
  state().undo(WALL_MODEL);
  near((await saved()).point, [3, 1, 0]);
  peer.take(); near(peer.at(), [1, 0, 0]);
  state().redo(WALL_MODEL);
  near((await saved()).point, [3, 6, 0]);
});

it('a move by someone else is in the file once after the element was deleted and brought back (#14949)', async () => {
  await share();
  const peer = other();
  peer.move([1, 0, 0]); peer.send();
  assert.ok(state().removeEntity(WALL_MODEL, WALL));
  state().undo(WALL_MODEL);
  near((await saved()).point, [3, 1, 0]);
  peer.take(); peer.move([0, 2, 0]); peer.send();
  near((await saved()).point, [3, 3, 0]);
  near(peer.at(), [1, 2, 0]);
});

it('typed coordinates and an undo before a move by someone else (#14949)', async () => {
  await share();
  const peer = other();
  assert.ok(state().setEntityPosition(WALL_MODEL, WALL, [7, 7, 0]).ok);
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
  state().undo(WALL_MODEL);
  peer.take(); peer.move([0, 0, 2]); peer.send();
  near((await saved()).point, [7, 7, 2]);
  near(peer.at(), [5, 6, 2]);
});

it('an edit from before the share cannot take a later move by someone else back (#14949)', async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1);
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [10, 0, 0]).ok);
  await start();
  const peer = other();
  peer.move([1, 0, 0]); peer.send();
  near((await saved()).point, [13, 1, 0]);
  state().clearPendingMeshTranslations();
  state().undo(WALL_MODEL);
  near((await saved()).point, [13, 1, 0]); near(shown(), [0, 0, 0]);
});

it('two moves at the same time end at one place, in the picture, the file and the room (#14949)', async () => {
  for (let i = 0; i < 6; i++) { // which one wins depends on the ids of the copies
    await share();
    const peer = other();
    state().clearPendingMeshTranslations();
    peer.move([1, 0, 0]);
    assert.ok(state().translateEntity(WALL_MODEL, WALL, [0, 4, 0]).ok);
    peer.send(); peer.take();
    const sum = collab.getEntityPlacement(room(), pathOf())!.location;
    near(peer.at(), sum); near(shown(), sum);
    near((await saved()).point, [2 + sum[0], 1 + sum[1], sum[2]]);
    state().stopCollab();
  }
});

it('takes the first move of an element that was shared without a mesh (#14949)', async () => {
  await share(1, twoWalls);
  const peer = other();
  peer.move([1, 0, 0], 0, pathOf(90)); peer.send();
  near((await saved(OTHER)).point, [3, 1, 0]); near((await saved()).point, [2, 1, 0]);
});

it('takes a move that came in while the room was being filled (#14949)', async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1);
  let moved = false;
  const stop = useViewerStore.subscribe(({ collabSeedPhase }) => {
    if (moved || collabSeedPhase !== 'geometry') return;
    moved = true;
    const early = other();
    early.move([1, 0, 0]); early.send();
  });
  await start();
  stop();
  assert.ok(moved, 'the move came in before the session was there');
  near((await saved()).point, [3, 1, 0]); near(shown(), [1, 0, 0]);
});

it('an element nobody moved is written as it was, and no change is reported as unsent (#14949)', async () => {
  await share(1, twoWalls);
  const before = (await saved(OTHER)).text.split('\n').filter((row) => /^#(5\d|9\d)=/.test(row));
  const view = state().mutationViews.get(WALL_MODEL)!, from = view.getMutationCount(), peer = other();
  peer.move([1, 0, 0], 0.5); peer.send();
  assert.ok(view.getMutationCount() > from);
  assert.deepEqual(unsentEdits(view, new Set(), from), []);
  const after = new Set((await saved(OTHER)).text.split('\n'));
  assert.deepEqual(before.filter((row) => !after.has(row) && !row.startsWith('#51=')), []);
});

it('undo of an own turn does not take a later turn by someone else back (#14949)', async () => {
  await share();
  const peer = other();
  peer.move([0, 0, 0], 0.3); peer.send();
  assert.ok(state().rotateEntity(WALL_MODEL, WALL, 0.4).ok);
  peer.take(); peer.move([0, 0, 0], 0.5); peer.send();
  state().undo(WALL_MODEL);
  near((await saved()).direction!, [Math.cos(1.2), Math.sin(1.2), 0]);
});

for (const [what, axis, turned] of [['upside down', '(0.,0.,-1.)', true], ['on a slope', '(0.,0.6,0.8)', false]] as const) {
  it(`a turn of an element on a storey that is ${what} ${turned ? 'goes the way the room shows it' : 'is not written, and the element is named'} (#14949)`, async () => {
    await share(1, (step) => step.replace('#41=IFCLOCALPLACEMENT($,#21);', `#41=IFCLOCALPLACEMENT($,#42);\n#42=IFCAXIS2PLACEMENT3D(#22,#43,#55);\n#43=IFCDIRECTION(${axis});`));
    const peer = other();
    peer.move([0, 0, 0], 0.5); peer.send();
    near((await saved()).direction!, turned ? [Math.cos(0.5), -Math.sin(0.5), 0] : [1, 0, 0]);
    assert.equal(/“W”/.test(state().collabGeometryNotice ?? ''), !turned);
  });
}

it('an element that leans is not turned in the file, and is named (#14949)', async () => {
  await share(1, (step) => step.replace('#54=IFCDIRECTION((0.,0.,1.));', '#54=IFCDIRECTION((0.,-0.6,0.8));'));
  const peer = other();
  peer.move([0, 0, 0], 0.5); peer.send();
  near((await saved()).direction!, [1, 0, 0]);
  assert.match(state().collabGeometryNotice ?? '', /“W”/);
});

it('sharing leaves the undo list of an element alone that has a placement in the room but did not move (#14949)', async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1);
  state().setAttribute(WALL_MODEL, WALL, 'Description', 'edited');
  const steps = state().undoStacks.get(WALL_MODEL)!.length;
  let placed = false;
  const stop = useViewerStore.subscribe(({ collabSeedPhase }) => {
    if (placed || collabSeedPhase !== 'geometry') return;
    placed = true;
    const early = other();
    early.move([0, 0, 0]); early.send();
  });
  await start();
  stop();
  assert.ok(placed && steps > 0);
  assert.equal(state().undoStacks.get(WALL_MODEL)?.length, steps);
});

it('a new shape made without a file of its own keeps the move by someone else (#14949)', async () => {
  await share();
  Object.assign(model().ifcDataStore!, { sourceKind: 'tabular' });
  const peer = other(), [mesh] = model().geometryResult!.meshes, shape = [...mesh.positions].map((value, i) => i % 3 === 1 ? value * 2 : value);
  peer.move([1, 0, 0]); peer.send();
  const uploads = room().getMap('geometry').size;
  state().mirrorEntityGeometry(WALL_MODEL, WALL, [{ ...mesh, positions: Float32Array.from(shape) }]);
  await waitUntil(() => room().getMap('geometry').size !== uploads, 'the new shape is in the room');
  near(await seenByNewcomer(), shape.map((value, i) => i % 3 === 0 ? value + 1 : value), 1e-5);
});

/** The wall as someone sees it who joins now: the room's shape, moved as the room says and then turned about its placement point. */
async function seenByNewcomer(): Promise<number[]> {
  const guest = joiner(room(), await liveCollabAttempt()!.blobStore(), `newcomer-${crypto.randomUUID()}`);
  try {
    await guest.reconstructor.reconstruct();
    const [mesh] = [...guest.store.state().models.values()][0].geometryResult!.meshes, scene = new Scene();
    const at = collab.getEntityPlacement(room(), pathOf())!, from = collab.getPlacementBaseline(room(), pathOf());
    scene.addMeshData(mesh);
    scene.translateMeshesForEntities(new Map([[mesh.expressId, rendererDeltaForPlacement(from, at)]]));
    const { x, y, z } = getEntityCenter([mesh], mesh.expressId)!, point = collab.getPlacementPoint(room(), pathOf()), by = rendererDeltaForPlacement(from, at);
    scene.rotateMeshesForEntities(new Map([[mesh.expressId, { angle: yawOf(at) - yawOf(from), pivot: point ? point.map((v, i) => v + by[i]) as Vec3 : [x, y, z] }]]));
    return [...mesh.positions].map((value, i) => value + (mesh.origin?.[i % 3] ?? 0));
  } finally { guest.reconstructor.teardown(); }
}

it('a move and a turn that come together turn the element about its placement point after the move (#14949)', async () => {
  await share();
  const peer = other();
  peer.move([3, 2, 1], 0.7); peer.send();
  near([...state().pendingMeshRotations!.values()][0].pivot, [2 + 3, 0 + 1, -1 - 2]);
  peer.move([0, 1, 0]); peer.send(); // before that was drawn
  near([...state().pendingMeshRotations!.values()][0].pivot, [2 + 3, 0 + 1, -1 - 3]);
});

/** The drawn wall with what still waits to be drawn. */
function drawn(): number[] {
  const scene = new Scene(), [mesh] = model().geometryResult!.meshes, copy = { ...mesh, positions: mesh.positions.slice(), normals: mesh.normals.slice() };
  scene.addMeshData(copy);
  scene.translateMeshesForEntities(state().pendingMeshTranslations ?? new Map());
  scene.rotateMeshesForEntities(state().pendingMeshRotations ?? new Map());
  return [...copy.positions].map((value, i) => value + (copy.origin?.[i % 3] ?? 0));
}

for (const [where, rewrite] of [
  ['in place', undefined],
  ['on a turned storey away from the origin', (step: string) => step.replace('#41=IFCLOCALPLACEMENT($,#21);', '#41=IFCLOCALPLACEMENT($,#42);\n#42=IFCAXIS2PLACEMENT3D(#44,#54,#43);\n#43=IFCDIRECTION((0.,1.,0.));\n#44=IFCCARTESIANPOINT((10.,20.,0.));')],
] as const) it(`a turn by someone who joined is at one place in the picture, the file and for a newcomer, ${where} (#14949)`, async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1, rewrite);
  // The wall runs from its placement point 4 m along its own x axis: from (2, 1) to (6, 1), or on the storey from (9, 22) to (9, 26).
  const [x, y, dx, dy] = rewrite ? [9, 22, 0, 1] : [2, 1, 1, 0], [mesh] = model().geometryResult!.meshes;
  mesh.positions.set([x, 0, -y, x + 4 * dx, 0, -(y + 4 * dy), x + 4 * dx, 3, -(y + 4 * dy), x, 3, -y]);
  await start();
  const peer = other();
  peer.move([1, 0, 0], Math.PI / 2); peer.send();
  // The same edit by someone without the file.
  const pivot = [...state().pendingMeshRotations!.values()][0].pivot, turned = drawn();
  near(turned, [x + 1, 0, -y, x + 1 - 4 * dy, 0, -(y + 4 * dx), x + 1 - 4 * dy, 3, -(y + 4 * dx), x + 1, 3, -y], 1e-5);
  near(await seenByNewcomer(), turned, 1e-5);
  const file = await saved(); // in the axes of the storey
  near(file.point, rewrite ? [2, 0, 0] : [3, 1, 0]); near(file.direction!, [0, 1, 0]);

  Object.assign(model().ifcDataStore!, { sourceKind: 'tabular' });
  state().clearPendingMeshTranslations(); state().clearPendingMeshRotations();
  assert.ok(state().collabRotateEntity(WALL_MODEL, WALL, 0.5));
  near([...state().pendingMeshRotations!.values()][0].pivot, pivot);
});

it('a room shared by an older version is given the point with the next move (#14949)', async () => {
  await share();
  const meta = (room().getMap('entities').get(pathOf()) as ReturnType<RoomDoc['getMap']>).get('meta') as ReturnType<RoomDoc['getMap']>;
  meta.delete('placementPoint');
  const peer = other();
  peer.move([1, 0, 0]); peer.send();
  near(collab.getPlacementPoint(room(), pathOf())!, [2, 0, -1]);
});

for (const yaw of [0, 0.7]) it(`a new shape of a ${yaw ? 'turned' : 'moved'} element is where it was shown, for everyone, and the next move adds only itself (#14949)`, async () => {
  await share();
  const peer = other();
  peer.move([1, 0, 0], yaw); peer.send();
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [0, 2, 0]).ok);
  state().clearPendingMeshTranslations(); state().clearPendingMeshRotations(); // drawn
  // Not the same on both sides, so its box has another middle when it is turned.
  const shape = [5, 0, -3, 9, 0, -4, 6, 3, -8, 5, 3, -3], [mesh] = model().geometryResult!.meshes, uploads = room().getMap('geometry').size;
  state().mirrorEntityGeometry(WALL_MODEL, WALL, [{ ...mesh, positions: Float32Array.from(shape) }]);
  await waitUntil(() => room().getMap('geometry').size !== uploads, 'the new shape is in the room');
  near(await seenByNewcomer(), shape, 1e-5);

  peer.take(); peer.move([0, 0, 1]); peer.send();
  near((await saved()).point, [3, 3, 1]);
  near(shown(), [0, 0, 1]);
  assert.equal(state().pendingMeshRotations, null);
});

it('the first move of an element without a mesh is a move for everyone who joins (#14949)', async () => {
  await share(1, twoWalls);
  assert.ok(state().translateEntity(WALL_MODEL, 90, [5, 0, 0]).ok);
  near(collab.getPlacementBaseline(room(), pathOf(90))!.location, [0, 0, 0]);
  state().stopCollab(); state().clearPendingMeshTranslations();

  await share(1, twoWalls);
  Object.assign(model().ifcDataStore!, { sourceKind: 'tabular' }); // as for someone who joined
  assert.ok(state().collabTranslateEntity(WALL_MODEL, 90, [1, 0, 0]));
  near(collab.getPlacementBaseline(room(), pathOf(90))!.location, [0, 0, 0]);
  near(shown(90), [1, 0, 0]);
});

it('an element whose turn is not in the file keeps its move once, also with a new shape (#14949)', async () => {
  await share(1, (step) => step.replace('#54=IFCDIRECTION((0.,0.,1.));', '#54=IFCDIRECTION((0.,-0.6,0.8));'));
  const peer = other(), [mesh] = model().geometryResult!.meshes, uploads = room().getMap('geometry').size;
  peer.move([1, 0, 0]); peer.send();
  peer.move([0, 0, 0], 0.5); peer.send();
  near((await saved()).point, [3, 1, 0]);
  const box = [5, 0, -3, 9, 0, -3, 9, 3, -4, 5, 3, -4]; // the middle of a box turns with it
  state().mirrorEntityGeometry(WALL_MODEL, WALL, [{ ...mesh, positions: Float32Array.from(box) }]);
  await waitUntil(() => room().getMap('geometry').size !== uploads, 'the new shape is in the room');
  const seen = await seenByNewcomer(), middle = (axis: number) => {
    const values = seen.filter((_, i) => i % 3 === axis);
    return (Math.min(...values) + Math.max(...values)) / 2;
  };
  // The box as it was sent, turned about the placement point at (3, 1).
  const cos = Math.cos(0.5), sin = Math.sin(0.5);
  near([middle(0), middle(1), middle(2)], [3 + 4 * cos - 2.5 * sin, 1.5, -1 - 4 * sin - 2.5 * cos], 1e-5);
  peer.move([0, 0, 0], -0.5); peer.move([0, 0, 1]); peer.send(); // turned back: the file can have it all again
  near((await saved()).point, [3, 1, 1]);
});

it('a turn of an element that has no mesh yet is shown later, and is in the file once (#14949)', async () => {
  await share();
  const peer = other(), { geometryResult } = model(), meshes = geometryResult!.meshes.splice(0);
  peer.move([0, 0, 0], 0.5); peer.send();
  assert.equal(state().pendingMeshRotations, null);
  geometryResult!.meshes.push(...meshes);
  peer.move([1, 0, 0]); peer.send();
  assert.ok(Math.abs([...state().pendingMeshRotations!.values()][0].angle - 0.5) < 1e-6);
  near((await saved()).direction!, [Math.cos(0.5), Math.sin(0.5), 0]);
});

it('one message names every element that is not in the file, and none that was deleted (#14949)', async () => {
  await share(1, ambiguousPlacement);
  const peer = other();
  peer.move([1, 0, 0]); peer.move([1, 0, 0], 0, pathOf(90)); peer.send();
  assert.match(state().collabGeometryNotice ?? '', /“(W, W2|W2, W)”/);
  state().stopCollab();

  await seedRectangleWall(WALL_UNITS[0].unit, 1);
  useViewerStore.setState({ collabGeometryNotice: null });
  let done = false;
  const stop = useViewerStore.subscribe(({ collabSeedPhase }) => {
    if (done || collabSeedPhase !== 'geometry') return;
    done = true;
    const early = other();
    early.move([1, 0, 0]); early.send();
    assert.ok(state().removeEntity(WALL_MODEL, WALL));
  });
  await start();
  stop(); assert.ok(done);
  assert.equal(state().collabGeometryNotice, null);
});

it('a new shape does not take a move off the screen that is not in the file (#14949)', async () => {
  await share(1, ambiguousPlacement);
  const peer = other(), [mesh] = model().geometryResult!.meshes;
  peer.move([1, 0, 0]); peer.send();
  state().clearPendingMeshTranslations(); // drawn
  state().mirrorEntityGeometry(WALL_MODEL, WALL, [mesh]);
  near(shown(), [1, 0, 0]);
  near((await saved()).point, [2, 1, 0]);
});

it('an owner turn on an upside-down storey agrees between owner export, joiner export and room (#14949)', async () => {
  const inverted = (step: string) => step
    .replace('#41=IFCLOCALPLACEMENT($,#21);', '#41=IFCLOCALPLACEMENT($,#42);\n#42=IFCAXIS2PLACEMENT3D(#22,#43,#55);\n#43=IFCDIRECTION((0.,0.,-1.));')
    .replace('ENDSEC;\nEND-ISO', "#90=IFCANNOTATION('1bbbbbbbbbbbbbbbbbbbbb',$,'Note',$,$,#91,$);\n#91=IFCLOCALPLACEMENT(#41,#21);\nENDSEC;\nEND-ISO");
  await seedRectangleWall(WALL_UNITS[0].unit, 1, inverted);
  const { ifcDataStore: store, geometryResult, idOffset } = model();
  await state().startCollab({ roomId: `inv-${crypto.randomUUID()}`, role: 'admin', seed: { models: [{
    modelId: WALL_MODEL, name: 'wall.ifc', store: store!, isIfcx: false, meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
    portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
  }] } });
  assert.ok(state().rotateEntity(WALL_MODEL, WALL, 0.5).ok);
  const ownerFile = await saved();
  near(ownerFile.direction!, [Math.cos(0.5), Math.sin(0.5), 0]);
  assert.ok(Math.abs(yawOf(collab.getEntityPlacement(room(), pathOf())) - (-0.5)) < 1e-6, 'room holds the turn in model axes');
  assert.equal(state().pendingMeshRotations, null, 'owner turn is drawn by remesh, not pendingMeshRotations (#14913)');

  const guest = joiner(room(), await liveCollabAttempt()!.blobStore(), `inv-joiner-${crypto.randomUUID()}`);
  try {
    await guest.reconstructor.reconstruct();
    const joined = guest.store.state().models.values().next().value!;
    const { content, stats } = await exportModelStep({ modelId: joined.id, dataStore: joined.ifcDataStore!, scheduleState: null,
      options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never });
    const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
    const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(text)![1];
    const [,, dirRef] = row(/#(\d+)$/.exec(row(new RegExp(`IFCWALL\\('${GUID}',[^\\n]*?,#(\\d+),#\\d+,`).exec(text)![1]))![1]).split(',');
    const joinerDir = row(dirRef.slice(1)).replace(/[()]/g, '').split(',').map(Number);
    near(joinerDir, [Math.cos(0.5), Math.sin(0.5), 0]);
    assert.deepEqual(stats.warnings.filter((line) => line.includes('old place')), []);
  } finally { guest.reconstructor.teardown(); }
});

for (const [where, rewrite] of [
  ['in place', undefined],
  ['on a turned storey away from the origin', (step: string) => step.replace('#41=IFCLOCALPLACEMENT($,#21);', '#41=IFCLOCALPLACEMENT($,#42);\n#42=IFCAXIS2PLACEMENT3D(#44,#54,#43);\n#43=IFCDIRECTION((0.,1.,0.));\n#44=IFCCARTESIANPOINT((10.,20.,0.));')],
] as const) it(`an owner turn pivots about the placement point, matching peers and the file, ${where} (#14949)`, async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1, rewrite);
  const [x, y, dx, dy] = rewrite ? [9, 22, 0, 1] : [2, 1, 1, 0], [mesh] = model().geometryResult!.meshes;
  mesh.positions.set([x, 0, -y, x + 4 * dx, 0, -(y + 4 * dy), x + 4 * dx, 3, -(y + 4 * dy), x, 3, -y]);
  await start();
  assert.ok(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok);
  const expected = [x, 0, -y, x - 4 * dy, 0, -(y + 4 * dx), x - 4 * dy, 3, -(y + 4 * dx), x, 3, -y];
  assert.equal(state().pendingMeshRotations, null, 'owner turn is drawn by remesh, not pendingMeshRotations (#14913)');
  near(await seenByNewcomer(), expected, 1e-5);
  const file = await saved();
  near(file.point, [2, 1, 0]); near(file.direction!, [0, 1, 0]);
});

it('restarting the same room on the same model does not apply earlier room moves twice (#14949)', async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1);
  const roomId = `restart-${crypto.randomUUID()}`;
  const joinAgain = async () => {
    const { ifcDataStore: store, geometryResult, idOffset } = model();
    await state().startCollab({ roomId, role: 'admin', seed: { models: [{
      modelId: WALL_MODEL, name: 'wall.ifc', store: store!, isIfcx: false, meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4' }] } });
  };
  await joinAgain();
  const peer = other();
  peer.move([1, 0, 0], 0.5); peer.send();
  const before = await saved();
  near(before.point, [3, 1, 0]);
  near(before.direction!, [Math.cos(0.5), Math.sin(0.5), 0]);
  state().clearPendingMeshTranslations();
  state().clearPendingMeshRotations();

  // Wait a tick for y-indexeddb to flush, then leave and rejoin the same room on the same live model.
  await new Promise((resolve) => setTimeout(resolve, 25));
  state().stopCollab();
  await joinAgain();
  near(collab.getEntityPlacement(room(), pathOf())!.location, [1, 0, 0]);
  const after = await saved();
  near(after.point, [3, 1, 0]);
  near(after.direction!, [Math.cos(0.5), Math.sin(0.5), 0]);
  assert.equal(state().pendingMeshTranslations, null);
  assert.equal(state().pendingMeshRotations, null);
});

for (const mode of ['heading', 'alignment'] as const) it(`a rebuilt shape on a model with ${mode} strips the move in the mesh frame (#14949)`, async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1);
  const [mesh] = model().geometryResult!.meshes;
  // Wall starts at IFC (2, 1, 0) -> load-frame (2, 0, -1), running 4 m along +X.
  mesh.positions.set([2, 0, -1, 6, 0, -1, 6, 3, -1, 2, 3, -1]);
  if (mode === 'heading') {
    state().setModelRotation([WALL_MODEL], { angle: Math.PI / 2, pivot: [0, 0, 0] });
    modelRotationBaker.reconcile(new Map([[WALL_MODEL, { geometry: model().geometryResult!, rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] } }]]));
  } else {
    // Same 90° turn (x, y, z) -> (z, y, -x) via federation alignment.
    const next = new Float32Array(mesh.positions.length);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      next[i] = mesh.positions[i + 2]; next[i + 1] = mesh.positions[i + 1]; next[i + 2] = -mesh.positions[i];
    }
    mesh.positions.set(next);
    useViewerStore.setState({ models: new Map([[WALL_MODEL, {
      ...model(),
      instanceAlignment: { frame: { map: (x: number, y: number, z: number) => [z, y, -x] } } as never,
    }]]) });
  }
  await start();
  const peer = other();
  peer.move([1, 0, 0]); peer.send();
  state().clearPendingMeshTranslations();
  // In the displayed frame, +1 m along model X is -1 m along scene Z: (-1, 0, -2) -> (-1, 0, -3).
  const rebuilt = [-1, 0, -3, -1, 0, -7, -1, 3, -7, -1, 3, -3];
  const uploads = room().getMap('geometry').size;
  state().mirrorEntityGeometry(WALL_MODEL, WALL, [{ ...mesh, positions: Float32Array.from(rebuilt) }]);
  await waitUntil(() => room().getMap('geometry').size !== uploads, 'the rebuilt shape is in the room');
  // The uploaded unplaced shape must return to share-time (-1, 0, -2) and placementPoint to [-1, 0, -2].
  near(collab.getPlacementPoint(room(), pathOf())!, [-1, 0, -2], 1e-5);
  const guest = joiner(room(), await liveCollabAttempt()!.blobStore(), `frame-${mode}-${crypto.randomUUID()}`);
  try {
    await guest.reconstructor.reconstruct();
    const [uploaded] = [...guest.store.state().models.values()][0].geometryResult!.meshes;
    const raw = [...uploaded.positions].map((value, i) => value + (uploaded.origin?.[i % 3] ?? 0));
    near(raw, [-1, 0, -2, -1, 0, -6, -1, 3, -6, -1, 3, -2], 1e-5);
  } finally { guest.reconstructor.teardown(); }
});

for (const drainedWhileInFlight of [true, false]) it(`a peer move arriving during an in-flight remesh is kept (drained=${drainedWhileInFlight}) (#14949)`, async () => {
  await seedRectangleWall(WALL_UNITS[0].unit, 1);
  const cur = model();
  useViewerStore.setState({ models: new Map([[WALL_MODEL, {
    ...cur,
    geometryResult: {
      ...cur.geometryResult!,
      coordinateInfo: { ...cur.geometryResult!.coordinateInfo, wasmRtcFrame: { x: 0, y: 0, z: 0, needsShift: false } },
    },
  }]]) });
  const [baseMesh] = model().geometryResult!.meshes;
  const base = [2, 0, -1, 6, 0, -1, 6, 3, -1, 2, 3, -1];
  baseMesh.positions.set(base);
  await start();

  const peer = other();
  peer.move([1, 0, 0]); peer.send();
  state().clearPendingMeshTranslations();

  let resolveFirst!: () => void;
  let workerStarted!: () => void;
  let calls = 0;
  const started = new Promise<void>((resolve) => { workerStarted = resolve; });
  setRemeshClientFactory(async (): Promise<RemeshClientLike> => ({
    alive: true,
    remesh: async (request) => {
      const { point: [px] } = placedIn(new TextDecoder().decode(new Uint8Array(request.buffer)));
      if (calls++ === 0) {
        workerStarted();
        await new Promise<void>((resolve) => { resolveFirst = resolve; });
      }
      const dx = px - 2;
      const moved = base.map((value, i) => i % 3 === 0 ? value + dx : value);
      return { meshes: [{ ...baseMesh, expressId: WALL, positions: Float32Array.from(moved) }], csgFailures: 0, ms: { prepass: 1, produce: 1 } };
    },
    styleWire: async () => ({
      styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array(),
    }),
    setConfig() {},
    dispose() {},
  }));

  const uploads = room().getMap('geometry').size;
  const remeshPromise = requestRemesh(state, WALL_MODEL, [WALL], 'shape');
  await started;

  // Peer moves by +2 m X while the worker is still meshing the snapshot that only had +1 m X.
  peer.move([2, 0, 0]); peer.send();
  if (drainedWhileInFlight) state().clearPendingMeshTranslations();

  // First worker run finishes at +1 m X; #14913 detects the file changed meanwhile and re-meshes at +3 m X.
  resolveFirst();
  const outcome = await remeshPromise;
  assert.equal(outcome.status, 'applied');
  assert.equal(calls, 2, 're-meshed again with the mid-flight peer move in the file (#14913)');
  await waitUntil(() => room().getMap('geometry').size !== uploads, 'the remeshed shape is in the room');

  // Peers and the owner's picture must both stand at +3 m X (base + 3), with placementPoint still at share-time [2, 0, -1].
  const expectedAtPlusThree = base.map((value, i) => i % 3 === 0 ? value + 3 : value);
  near(await seenByNewcomer(), expectedAtPlusThree, 1e-5);
  near(collab.getPlacementPoint(room(), pathOf())!, [2, 0, -1], 1e-5);
  near(own(), expectedAtPlusThree, 1e-5);
});

for (const scale of [1, 1000] as const) it(`joiner IFCX export applies queued move and turn once before and after renderer drain with unchanged control, ${scale === 1 ? 'metres' : 'millimetres'} (#14949)`, async () => {
  const turnedTwoWalls = (step: string) => twoWalls(step)
    .replace('#41=IFCLOCALPLACEMENT($,#21);', `#41=IFCLOCALPLACEMENT($,#42);\n#42=IFCAXIS2PLACEMENT3D(#44,#54,#43);\n#43=IFCDIRECTION((0.,1.,0.));\n#44=IFCCARTESIANPOINT((${10 * scale}.,${20 * scale}.,0.));`);
  const { unit } = WALL_UNITS.find((each) => each.scale === scale)!;
  await seedRectangleWall(unit, scale, turnedTwoWalls);
  // Wall #50 stands on the +90°-turned storey at world (9, 22, 0) running 4 m along +Y; wall #90 is an unchanged control at (9, 25, 0).
  const [wallMesh] = model().geometryResult!.meshes;
  const wallBase = [9, 0, -22, 9, 0, -26, 9, 3, -26, 9, 3, -22];
  const controlBase = [9, 0, -25, 9, 0, -27, 9, 3, -27, 9, 3, -25];
  wallMesh.positions.set(wallBase);
  model().geometryResult!.meshes.push({ ...wallMesh, expressId: 90, positions: Float32Array.from(controlBase), normals: wallMesh.normals.slice() });
  await start();

  // Move wall #50 by (+1, +2, +0.5) m and turn +30° in the room; wall #90 stays untouched.
  const yaw = Math.PI / 6;
  const peer = other();
  peer.move([1, 2, 0.5], yaw); peer.send();
  state().clearPendingMeshTranslations(); state().clearPendingMeshRotations();

  // Fresh joiner hydrates the baked room model directly into useViewerStore with real reconcilePlacement (no WebGPU drain has run yet).
  const savedModels = state().models;
  const doc = collab.createCollabDoc();
  roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(room()));
  const blobStore = await liveCollabAttempt()!.blobStore();
  state().stopCollab();
  const joinRoomId = `ifcx-drain-${scale}-${crypto.randomUUID()}`;
  useViewerStore.setState({ models: new Map(), activeModelId: null, collabRoomId: joinRoomId });
  const joinAttempt = new CollabAttempt(joinRoomId);
  joinAttempt.apis = collabAttemptApis(collab);
  const guest = joiner(doc, blobStore, joinRoomId, {
    store: { get: () => useViewerStore.getState() as never },
    applied: () => ({ loc: joinAttempt.placementAppliedLoc, yaw: joinAttempt.placementAppliedYaw }),
    reconcile: (modelId, store, entityId, placement) =>
      reconcilePlacement(joinAttempt, useViewerStore.getState, useViewerStore.setState, modelId, store, doc, entityId, placement),
  });
  try {
    await guest.reconstructor.reconstruct();
    const joined = [...useViewerStore.getState().models.values()][0]!;
    assert.ok(useViewerStore.getState().pendingElementMoves?.size, 'joiner move is queued before drain');
    assert.ok(useViewerStore.getState().pendingMeshRotations?.size, 'joiner turn is queued before drain');

    const readIfcxPoints = async () => {
      const m = useViewerStore.getState().models.get(joined.id)!;
      const { content } = await exportModelIfcx({
        modelId: joined.id, dataStore: m.ifcDataStore!, geometryResult: m.geometryResult,
        idOffset: m.idOffset, maxExpressId: m.maxExpressId, models: useViewerStore.getState().models,
        options: { includeGeometry: true, includeProperties: false, onlyTreeEntities: false, stripPathPrefix: '/m0/' },
      });
      const parsed = JSON.parse(content) as { data: Array<{ path: string; attributes?: Record<string, unknown> }> };
      const pts = (guid: string) => (parsed.data.find((n) => n.path === guid)?.attributes?.['usd::usdgeom::mesh'] as { points: number[][] } | undefined)?.points ?? [];
      return { wall: pts(GUID), control: pts(OTHER) };
    };

    // Expected IFC Z-up points of wall #50 after (+1, +2, +0.5) m move + +30° turn about (10, 24, 0.5):
    // Start (9, 22, 0..3) -> (10, 24, 0.5..3.5); far end (9, 26, 0..3) -> (10, 28, 0.5..3.5) turned +30° -> (10 - 4*sin30, 24 + 4*cos30, 0.5..3.5).
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const expectedWall = [
      [10, 24, 0.5], [10 - 4 * s, 24 + 4 * c, 0.5], [10 - 4 * s, 24 + 4 * c, 3.5], [10, 24, 3.5],
    ].flat();
    const expectedControl = [9, 25, 0, 9, 27, 0, 9, 27, 3, 9, 25, 3];

    // 1. Export BEFORE renderer drain (headless / no WebGPU): must already carry move + turn once; control untouched.
    const before1 = await readIfcxPoints();
    near(before1.wall.flat(), expectedWall, 1e-5);
    near(before1.control.flat(), expectedControl, 1e-5);
    // Store pending queues remain intact for a later renderer drain.
    assert.ok(useViewerStore.getState().pendingElementMoves?.size, 'export before drain does not consume pendingElementMoves');
    assert.ok(useViewerStore.getState().pendingMeshRotations?.size, 'export before drain does not consume pendingMeshRotations');

    // 2. Repeated export BEFORE drain (even with a temporary Exploded-view lift queued on the control): identical (no double-apply, lift excluded).
    const controlId = joined.idOffset + [...joined.ifcDataStore!.entities.expressId].find((id) => joined.ifcDataStore!.entities.getGlobalId(id)?.endsWith(`/${OTHER}`))!;
    useViewerStore.getState().setPendingMeshTranslations(new Map([[controlId, [0, 5, 0]]]));
    const before2 = await readIfcxPoints();
    near(before2.wall.flat(), expectedWall, 1e-5);
    near(before2.control.flat(), expectedControl, 1e-5);

    // 3. Re-hydration BEFORE drain (e.g., another element added in the room) must not double queued moves/turns.
    const extraPath = '/m0/9extra0000000000000001';
    const existingGeomId = collab.getGeometryRef(doc, `/m0/${OTHER}`)!.geomIds[0]!;
    const existingBlobHash = collab.getGeometry(doc, existingGeomId)!.get('blobHash') as string;
    const prevGeometryResult = useViewerStore.getState().models.get(joined.id)!.geometryResult;
    collab.createEntity(doc, extraPath, { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::prop::Name': 'Extra' } });
    collab.createGeometry(doc, 'extra-geom', { type: 'mesh', source: 'mesh-blob', blobHash: existingBlobHash });
    collab.addGeometryRef(doc, extraPath, 'extra-geom');
    await guest.reconstructor.reconstruct();
    assert.notEqual(
      useViewerStore.getState().models.get(joined.id)!.geometryResult,
      prevGeometryResult,
      're-hydration replaced geometryResult before drain',
    );
    const afterRehydrate = await readIfcxPoints();
    near(afterRehydrate.wall.flat(), expectedWall, 1e-5);
    near(afterRehydrate.control.flat(), expectedControl, 1e-5);

    // 4. Simulate renderer drain (usePlacementMutationDrain: translate then rotate in place, then clear queues).
    const liveModel = useViewerStore.getState().models.get(joined.id)!;
    const scene = new Scene();
    for (const m of liveModel.geometryResult!.meshes) scene.addMeshData(m);
    // Drain only real element moves (excluding the synthetic Exploded lift on control).
    const realMoves = new Map([...useViewerStore.getState().pendingElementMoves ?? []].map(([id, { delta }]) => [id, delta]));
    scene.translateMeshesForEntities(realMoves);
    scene.rotateMeshesForEntities(useViewerStore.getState().pendingMeshRotations ?? new Map());
    useViewerStore.getState().clearPendingMeshTranslations();
    useViewerStore.getState().clearPendingMeshRotations();

    // 5. Export AFTER renderer drain: exact same coordinates (no double-apply).
    const after = await readIfcxPoints();
    near(after.wall.flat(), expectedWall, 1e-5);
    near(after.control.flat(), expectedControl, 1e-5);
  } finally {
    guest.reconstructor.teardown();
    useViewerStore.setState({ models: savedModels });
  }
});

/** Mesh the wall as the file has it: 4 m long, from its placement point, which is its end. `pause` holds the answer back. */
function mesher(pause?: Promise<void>): { asked: () => number } {
  let asked = 0;
  setRemeshClientFactory(async () => ({ alive: true, setConfig() {}, dispose() {},
    styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
    remesh: async (request: RemeshRequest) => {
      const { point: [x, y, z], direction } = placedIn(new TextDecoder().decode(new Uint8Array(request.buffer))), [c, s] = direction ?? [1, 0];
      if (asked++ === 0) await pause;
      const positions = Float32Array.from([[0, -0.1, 0], [4, -0.1, 0], [4, 0.1, 3], [0, 0.1, 3]].flatMap(([a, b, up]) => [x + c * a - s * b, z + up, -(y + s * a + c * b)]));
      return { meshes: [{ ...model().geometryResult!.meshes[0], expressId: WALL, origin: undefined, positions }], csgFailures: 0, ms: { prepass: 0, produce: 0 } } as unknown as RemeshResult;
    } }) as never);
  return { asked: () => asked };
}
afterEach(() => setRemeshClientFactory(null));
/** The wall's corners here, with what is still to be drawn. */
const own = (turned = true) => {
  const [mesh] = model().geometryResult!.meshes, by = state().pendingMeshTranslations?.get(mesh.expressId) ?? [0, 0, 0];
  if (turned) assert.equal(state().pendingMeshRotations, null, 'the new mesh has the turn');
  return [...mesh.positions].map((value, i) => value + (mesh.origin?.[i % 3] ?? 0) + by[i % 3]);
};
const wallAt = ([x, y, z]: Vec3, yaw: number) => {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [[0, -0.1, 0], [4, -0.1, 0], [4, 0.1, 3], [0, 0.1, 3]].flatMap(([a, b, up]) => [x + c * a - s * b, z + up, -(y + s * a + c * b)]);
};
/** Wait until the mesh of an edit is here, and until everyone who joins sees the wall as it is shown here. */
async function meshLands(edit: () => void): Promise<void> {
  const [before] = model().geometryResult!.meshes;
  edit();
  await waitUntil(() => model().geometryResult!.meshes[0] !== before, 'the new mesh is here');
  for (let tries = 0; tries < 200; tries++) {
    const seen = await seenByNewcomer(), here = own();
    if (seen.length === here.length && seen.every((value, i) => Math.abs(value - here[i]) < 1e-5)) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  near(await seenByNewcomer(), own(), 1e-5);
}

it('an own turn about the end of a wall is the same for everyone who joins, also after undo and redo (#14913)', async () => {
  mesher();
  await share();
  await meshLands(() => assert.ok(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok));
  near(own(), wallAt([2, 1, 0], Math.PI / 2), 1e-5);
  await meshLands(() => state().undo(WALL_MODEL));
  near(own(), wallAt([2, 1, 0], 0), 1e-5);
  await meshLands(() => state().redo(WALL_MODEL));
  near(own(), wallAt([2, 1, 0], Math.PI / 2), 1e-5);
});

it('a move by someone else that arrives while a turned wall is meshed counts once, for everyone (#14913)', async () => {
  let go!: () => void;
  const worker = mesher(new Promise<void>((done) => { go = done; }));
  await share();
  const peer = other();
  await meshLands(() => {
    assert.ok(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok);
    void waitUntil(() => worker.asked() === 1, 'the wall is being meshed').then(() => { peer.take(); peer.move([1, 0, 0.5]); peer.send(); go(); });
  });
  near((await saved()).point, [3, 1, 0.5]);
  near(own(), wallAt([3, 1, 0.5], Math.PI / 2), 1e-5);
});

/** Hold back, or fail, what the next upload to the room's store writes. The answer lets it go on. */
async function slowUpload(fails = false): Promise<{ asked: () => boolean; finish(): Promise<void> }> {
  const store = await liveCollabAttempt()!.blobStore(), put = store.put;
  let asked = false, done = false, go!: () => void;
  const gate = new Promise<void>((resolve) => { go = resolve; });
  store.put = async (...args) => {
    asked = true;
    store.put = put; // the later ones are not held
    await gate;
    try {
      if (fails) { store.put = async () => { throw new Error('refused'); }; throw new Error('refused'); }
      return await put.apply(store, args);
    } finally { done = true; }
  };
  return { asked: () => asked, finish: async () => {
    go();
    await waitUntil(() => done, 'the held upload is over');
    await new Promise((resolve) => setTimeout(resolve, fails ? 1_000 : 20)); // it is tried again before it is given up
    store.put = put;
  } };
}

for (const fails of [false, true]) it(`an upload of a shape that ends after a newer one ${fails ? 'and fails says nothing' : 'does not bring the old shape back'} (#14913)`, async () => {
  mesher();
  await share();
  useViewerStore.setState({ collabGeometryNotice: null });
  const shapeOf = () => collab.getGeometryRef(room(), pathOf())!.geomIds, [mesh] = model().geometryResult!.meshes;
  const longer = { ...mesh, positions: mesh.positions.map((value, i) => i % 3 === 0 ? value * 2 : value) };
  const slow = await slowUpload(fails);
  state().mirrorEntityGeometry(WALL_MODEL, WALL, [longer]);
  await waitUntil(slow.asked, 'the first shape is on its way');
  const point = collab.getPlacementPoint(room(), pathOf()), before = shapeOf();
  await meshLands(() => assert.ok(state().rotateEntity(WALL_MODEL, WALL, Math.PI / 2).ok));
  const newest = shapeOf(), records = room().getMap('geometry').size;
  assert.notDeepEqual(newest, before, 'setup: the newer shape is in the room');
  await slow.finish();
  assert.deepEqual(shapeOf(), newest);
  assert.equal(room().getMap('geometry').size, records, 'nothing of the old one is published');
  assert.deepEqual(collab.getPlacementPoint(room(), pathOf()), point);
  assert.equal(state().collabGeometryNotice, null);
  near(await seenByNewcomer(), wallAt([2, 1, 0], Math.PI / 2), 1e-5);
});

it('the first shape of a new element that ends after a newer one is not added to it (#14913)', async () => {
  await share();
  const { ifcDataStore } = model(), [mesh] = model().geometryResult!.meshes, slow = await slowUpload();
  state().mirrorEntityCreate(WALL_MODEL, 500, 'IfcWall', OTHER, mesh);
  await waitUntil(slow.asked, 'the first shape is on its way');
  const path = pathForEntity(ifcDataStore!, 500)!, shape = () => collab.getGeometryRef(room(), path)?.geomIds ?? [];
  state().mirrorEntityGeometry(WALL_MODEL, 500, [{ ...mesh, positions: mesh.positions.map((value) => value * 2) }]);
  await waitUntil(() => shape().length === 1, 'the newer shape is in the room');
  const newest = shape();
  await slow.finish();
  assert.deepEqual(shape(), newest);
});

it('a turn by someone else that waits to be drawn when an own turn is meshed counts once (#14913)', async () => {
  mesher();
  await share();
  const peer = other();
  peer.move([1, 0, 0], 0.3); peer.send();
  assert.equal(state().pendingMeshRotations!.size, 1, 'setup: it waits');
  await meshLands(() => assert.ok(state().rotateEntity(WALL_MODEL, WALL, 0.5).ok));
  near(own(), wallAt([3, 1, 0], 0.8), 1e-5);
});

it('a turn by someone else that arrives while an own turn is meshed counts once (#14913)', async () => {
  let go!: () => void;
  const worker = mesher(new Promise<void>((done) => { go = done; }));
  await share();
  const peer = other();
  await meshLands(() => {
    assert.ok(state().rotateEntity(WALL_MODEL, WALL, 0.5).ok);
    void waitUntil(() => worker.asked() === 1, 'the wall is being meshed').then(() => { peer.take(); peer.move([0, 0, 0], 0.3); peer.send(); go(); });
  });
  near((await saved()).direction!, [Math.cos(0.8), Math.sin(0.8), 0]);
  near(own(), wallAt([2, 1, 0], 0.8), 1e-5);
});

for (const when of ['before', 'while']) it(`a move and a turn that the file cannot take, made ${when} the element is meshed, stay in the picture once (#14913)`, async () => {
  let go!: () => void;
  const worker = mesher(new Promise<void>((done) => { go = done; }));
  await share(1, ambiguousPlacement);
  const peer = other(), send = () => { peer.move([1, 0, 0], 0.3); peer.send(); };
  if (when === 'before') send();
  const meshed = requestRemesh(useViewerStore.getState, WALL_MODEL, [WALL], 'shape');
  await waitUntil(() => worker.asked() === 1, 'the wall is being meshed');
  if (when === 'while') send();
  go();
  assert.equal((await meshed).status, 'applied');
  near(own(false), wallAt([3, 1, 0], 0), 1e-5);
  const [turn] = [...state().pendingMeshRotations!.values()];
  near([turn.angle], [0.3]); near(turn.pivot, [3, 0, -1]);
});
