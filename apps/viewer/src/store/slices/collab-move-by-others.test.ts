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
import { liveCollabAttempt } from '@/lib/collab/session-attempt';
import { unsentEdits } from '@/lib/collab/sent-edits';
import { exportModelStep } from '@/lib/export/model-step-export';
import { joiner, roomYjs, type RoomDoc } from '@/test/collab-room-harness';
import { rendererDeltaForPlacement, yawOf } from '@/lib/collab/placement-sweep';
import { getEntityCenter } from '@/utils/viewportUtils';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { WALL, WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';

type Vec3 = [number, number, number];
const GUID = '3cUkl32yn9qRSPvBJVyWYp', OTHER = '1cUkl32yn9qRSPvBJVyWYp';
const state = () => useViewerStore.getState();
const model = () => state().models.get(WALL_MODEL)!;
const room = () => liveCollabAttempt()!.session!.doc as RoomDoc;
const pathOf = (id = WALL) => pathForEntity(model().ifcDataStore!, id)!;

afterEach(() => { state().stopCollab(); state().clearPendingMeshTranslations(); });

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
  const row = (id: string) => new RegExp(`^#${id}=\\w+\\((.*)\\);`, 'm').exec(text)![1];
  const placement = new RegExp(`IFCWALL\\('${guid}',[^\\n]*?,#(\\d+),#\\d+,`).exec(text)![1];
  const [point, , direction] = row(/#(\d+)$/.exec(row(placement))![1]).split(',');
  const numbers = (ref: string) => ref === '$' ? null : row(ref.slice(1)).replace(/[()]/g, '').split(',').map(Number);
  return { point: numbers(point)!, direction: numbers(direction), text };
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

it('a move by someone else leaves another element at the same point alone (#14949)', async () => {
  await share(1, twoWalls);
  const peer = other();
  peer.move([1, 0, 0]); peer.send();
  near((await saved()).point, [3, 1, 0]);
  near((await saved(OTHER)).point, [2, 1, 0]);
  near(shown(90), [0, 0, 0]);
});

for (const [what, rewrite] of [
  ['shares its placement', (step: string) => twoWalls(step).replace('$,#91,#80', '$,#51,#80')],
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

/** The wall as someone sees it who joins now: the room's shape, moved as the room says and then turned about its middle. */
async function seenByNewcomer(): Promise<number[]> {
  const guest = joiner(room(), await liveCollabAttempt()!.blobStore(), `newcomer-${crypto.randomUUID()}`);
  try {
    await guest.reconstructor.reconstruct();
    const [mesh] = [...guest.store.state().models.values()][0].geometryResult!.meshes, scene = new Scene();
    const at = collab.getEntityPlacement(room(), pathOf())!, from = collab.getPlacementBaseline(room(), pathOf());
    scene.addMeshData(mesh);
    scene.translateMeshesForEntities(new Map([[mesh.expressId, rendererDeltaForPlacement(from, at)]]));
    const { x, y, z } = getEntityCenter([mesh], mesh.expressId)!;
    scene.rotateMeshesForEntities(new Map([[mesh.expressId, { angle: yawOf(at) - yawOf(from), pivot: [x, y, z] }]]));
    return [...mesh.positions].map((value, i) => value + (mesh.origin?.[i % 3] ?? 0));
  } finally { guest.reconstructor.teardown(); }
}

it('a move and a turn that come together turn the element about its middle after the move (#14949)', async () => {
  await share();
  const { x, y, z } = getEntityCenter(model().geometryResult!.meshes, model().geometryResult!.meshes[0].expressId)!, peer = other();
  peer.move([3, 2, 1], 0.7); peer.send();
  near([...state().pendingMeshRotations!.values()][0].pivot, [x + 3, y + 1, z - 2]);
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
  for (let i = 0; i < 200 && room().getMap('geometry').size === uploads; i++) await new Promise((done) => setTimeout(done, 5));
  near(await seenByNewcomer(), shape, 1e-5);

  peer.take(); peer.move([0, 0, 1]); peer.send();
  near((await saved()).point, [3, 3, 1]);
  near(shown(), [0, 0, 1]);
  assert.equal(state().pendingMeshRotations, null);
});
