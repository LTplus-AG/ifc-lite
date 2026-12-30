/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A move by someone else in a shared room takes along what the file places
 * relative to the moved element, in the picture as in the file (#14992).
 * The other person is a second copy of the room's document.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { IfcParser } from '@ifc-lite/parser';
import { pathForEntity } from '@/lib/collab/entity-paths';
import { CollabAttempt, collabAttemptApis, liveCollabAttempt } from '@/lib/collab/session-attempt';
import { asRef, entityOf } from '@/lib/compare/worldPlacementAxis';
import { composeWorldPlacement } from '@/lib/compare/worldPlacement';
import { exportModelStep } from '@/lib/export/model-step-export';
import { useViewerStore, type ViewerState } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { joiner, localIdOf, recipientState, roomYjs, type RoomDoc } from '@/test/collab-room-harness';
import { WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { CHAIR, NAMES, ON_WALL, SHELF, WALL, WINDOW, HANDLE, withHostedElements } from '@/test/hosted-on-wall-fixture';
import { reconcilePlacement } from './collabSlice.placement';

type Vec3 = [number, number, number];
const state = () => useViewerStore.getState();
const model = () => state().models.get(WALL_MODEL)!;
const room = () => liveCollabAttempt()!.session!.doc as RoomDoc;
const pathOf = (id: number) => pathForEntity(model().ifcDataStore!, id)!;

async function shareWall(rewrite = withHostedElements(1)) {
  await seedRectangleWall(WALL_UNITS[0].unit, 1, rewrite);
  const { ifcDataStore: store, geometryResult, idOffset } = model();
  await state().startCollab({ roomId: `dependents-${crypto.randomUUID()}`, role: 'admin', seed: { models: [{
    modelId: WALL_MODEL, name: 'wall.ifc', store: store!, isIfcx: false, meshes: geometryResult!.meshes, idOffset, schemaVersion: 'IFC4',
    portableStepSource: store!.source.materialize(), portableStepSourceFormat: 'step',
  }] } });
  state().clearPendingMeshTranslations();
}
beforeEach(() => shareWall());
afterEach(() => { state().stopCollab(); state().clearPendingMeshTranslations(); });

/** Someone who joined moves an element in the room, metres along the axes of the model. */
function otherMoves(id: number, by: Vec3): void {
  const doc = collab.createCollabDoc();
  roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(room()));
  const { location } = collab.getEntityPlacement(doc, pathOf(id)) ?? { location: [0, 0, 0] };
  collab.setEntityPlacement(doc, pathOf(id), { location: location.map((value, i) => value + by[i]) as Vec3 });
  roomYjs.applyUpdate(room(), roomYjs.encodeStateAsUpdate(doc));
}

const round = (values: number[]) => values.map((value) => Math.round(value * 1e6) / 1e6 + 0);
async function bothShow(moves: ReadonlyMap<number, Vec3>): Promise<void> {
  const original = model().ifcDataStore!;
  const { content } = await exportModelStep({ modelId: WALL_MODEL, dataStore: original, mutationView: state().mutationViews.get(WALL_MODEL),
    options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never, scheduleState: null });
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
  const saved = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const file: Record<string, number[]> = {}, picture: Record<string, number[]> = {}, expected: Record<string, number[]> = {};
  for (const [id, name] of NAMES) {
    const now = composeWorldPlacement(saved, id)!, was = composeWorldPlacement(original, id)!;
    file[name] = round([3, 7, 11].map((i) => now[i] - was[i]));
    const [x, y, z] = state().pendingMeshTranslations?.get(model().idOffset + id) ?? [0, 0, 0]; // check-ok: the test's own expectation
    picture[name] = round([x, -z, y]);
    expected[name] = moves.get(id) ?? [0, 0, 0];
  }
  assert.deepEqual(file, expected, 'the saved file');
  assert.deepEqual(picture, file, 'the picture against the saved file');
}

it('a wall moved by someone else takes along what stands on it (#14992)', async () => {
  otherMoves(WALL, [1, 2, 0]);
  await bothShow(new Map([WALL, ...ON_WALL].map((id) => [id, [1, 2, 0] as Vec3])));
});

it('a window that someone else moves after its wall is moved once by each (#14992)', async () => {
  otherMoves(WALL, [1, 0, 0]);
  otherMoves(WINDOW, [0, 0, 0.5]);
  await bothShow(new Map([WALL, ...ON_WALL].map((id) => [id, [1, 0, id === WINDOW || id === HANDLE ? 0.5 : 0] as Vec3])));
});

it('own moves and moves by others add up for what stands on the wall (#14992)', async () => {
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [0, 3, 0]).ok);
  otherMoves(WALL, [1, 0, 0]);
  await bothShow(new Map([WALL, ...ON_WALL].map((id) => [id, [1, 3, 0] as Vec3])));
});

it('the room holds the move of the moved element only, so no file counts it twice (#14992)', () => {
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
  assert.deepEqual(collab.getEntityPlacement(room(), pathOf(WALL))?.location, [1, 0, 0]);
  for (const id of ON_WALL) assert.deepEqual(collab.getEntityPlacement(room(), pathOf(id))?.location ?? [0, 0, 0], [0, 0, 0], NAMES.get(id));
});

it('a recipient carries nested products through join, undo, and redo (#14992)', async () => {
  assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
  const doc = room(), roomId = `dependents-join-${crypto.randomUUID()}`;
  const recipient = recipientState(roomId), attempt = new CollabAttempt(roomId);
  attempt.apis = collabAttemptApis(collab);
  const guest = joiner(doc, await liveCollabAttempt()!.blobStore(), roomId, {
    store: recipient,
    applied: () => ({ loc: attempt.placementAppliedLoc, yaw: attempt.placementAppliedYaw }),
    reconcile: (modelId, store, entityId, placement) =>
      reconcilePlacement(attempt, () => recipient.get() as unknown as ViewerState, () => undefined, modelId, store, doc, entityId, placement),
  });
  try {
    const shown = (id: number) => {
      const { models, pendingMeshTranslations } = recipient.get(), joined = [...models.values()][0];
      return pendingMeshTranslations?.get(toGlobalIdFromModels(models, joined.id, localIdOf(joined, pathOf(id)))) ?? [0, 0, 0];
    };
    await guest.reconstructor.reconstruct();
    for (const id of [WALL, WINDOW, HANDLE]) assert.deepEqual(round(shown(id)), [1, 0, 0], NAMES.get(id));
    assert.deepEqual(shown(CHAIR), [0, 0, 0]);
    state().undo(WALL_MODEL);
    await guest.reconstructor.reconstruct();
    for (const id of [WALL, WINDOW, HANDLE]) assert.deepEqual(round(shown(id)), [0, 0, 0], NAMES.get(id));
    state().redo(WALL_MODEL);
    await guest.reconstructor.reconstruct();
    for (const id of [WALL, WINDOW, HANDLE]) assert.deepEqual(round(shown(id)), [1, 0, 0], NAMES.get(id));
  } finally {
    guest.reconstructor.teardown();
  }
});

// #14992: composeWorldPlacement abstains at a grid. Decode the saved STEP
// independently of the live view and check the full placement inputs instead.
async function checkGridFiles(joined: ReturnType<typeof model>, pending: boolean) {
  const source = model().ifcDataStore!;
  for (const [peer, modelId, dataStore, mutationView] of [
    ['owner', WALL_MODEL, source, state().mutationViews.get(WALL_MODEL)],
    ['guest', joined.id, joined.ifcDataStore!, undefined],
  ] as const) {
    const { content, stats } = await exportModelStep({
      modelId, dataStore, mutationView, scheduleState: null,
      options: { schema: 'IFC4', applyMutations: true, includeGeometry: true },
    });
    const label = `${peer} ${pending ? 'refused' : 'reversed'}`;
    if (peer === 'guest') {
      const omissions = stats.warnings.filter((w) => w.includes('old place'));
      assert.equal(omissions.length, pending ? 1 : 0, label);
      if (pending) assert.match(omissions[0]!, /\(#50\)/, label);
    }
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
    const saved = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
    assert.equal(entityOf(saved, 51)?.type.toUpperCase(), 'IFCGRIDPLACEMENT', label);
    // Root, grid, both axis curves, intersection offsets, then all local chains.
    const resources = [21, 22, 41, 51, 200, 201, 202, 204, 210, 211, 212, 213, 214];
    for (const id of [...NAMES.keys(), 150]) {
      const product = entityOf(saved, id);
      assert.equal(product?.attributes[0], entityOf(source, id)?.attributes[0], label);
      assert.equal(asRef(product?.attributes[5]), id + 1, `${label} product #${id}`);
      if (id !== WALL) resources.push(id + 1, id + 2, id + 3);
    }
    for (const id of resources) {
      const expected = entityOf(source, id), actual = entityOf(saved, id);
      assert.ok(expected && actual, `${label} missing #${id}`);
      assert.equal(actual.type, expected.type, label);
      assert.deepEqual(actual.attributes, expected.attributes, `${label} placement #${id}`);
    }
  }
}

for (const grid of [false, true]) it(`a refused ${grid ? 'grid-bound' : 'ambiguous shared'} move affects only the target on both peers (#14992)`, async () => {
  state().stopCollab();
  await shareWall((step) => grid ? withHostedElements(1)(step).replace('#51=IFCLOCALPLACEMENT(#41,#52);',
    `#51=IFCGRIDPLACEMENT(#204,$);
#200=IFCGRID('0000000000000000000200',$,'Grid',$,$,#41,$,$,(#201),(#202),$,.RECTANGULAR.);
#201=IFCGRIDAXIS('A',#211,.T.);
#202=IFCGRIDAXIS('1',#214,.T.);
#204=IFCVIRTUALGRIDINTERSECTION((#201,#202),(2.,1.));
#210=IFCCARTESIANPOINT((0.,0.,0.));
#211=IFCPOLYLINE((#210,#212));
#212=IFCCARTESIANPOINT((1.,0.,0.));
#213=IFCCARTESIANPOINT((0.,1.,0.));
#214=IFCPOLYLINE((#210,#213));`)
    : withHostedElements(1)(step).replace("'Shelf',$,$,#131,", "'Shelf',$,$,#51,"));
  const doc = room(), roomId = `shared-placement-${crypto.randomUUID()}`;
  const recipient = recipientState(roomId), attempt = new CollabAttempt(roomId);
  attempt.apis = collabAttemptApis(collab);
  const guest = joiner(doc, await liveCollabAttempt()!.blobStore(), roomId, {
    store: recipient,
    applied: () => ({ loc: attempt.placementAppliedLoc, yaw: attempt.placementAppliedYaw }),
    reconcile: (modelId, store, entityId, placement) =>
      reconcilePlacement(attempt, () => recipient.get() as unknown as ViewerState, () => undefined, modelId, store, doc, entityId, placement),
  });
  try {
    otherMoves(WALL, [1, 0, 0]);
    assert.ok(state().collabGeometryNotice, 'the file owner reports the refusal');
    assert.deepEqual(round(state().pendingMeshTranslations?.get(toGlobalIdFromModels(state().models, WALL_MODEL, WALL)) ?? []), [1, 0, 0]);
    assert.equal(state().pendingMeshTranslations?.get(toGlobalIdFromModels(state().models, WALL_MODEL, WINDOW)), undefined);
    await guest.reconstructor.reconstruct();
    const move = (id: number) => {
      const { models, pendingMeshTranslations } = recipient.get(), joined = [...models.values()][0];
      return pendingMeshTranslations?.get(toGlobalIdFromModels(models, joined.id, localIdOf(joined, pathOf(id))));
    };
    assert.deepEqual(round(move(WALL) ?? []), [1, 0, 0], 'the edited wall still moves in the picture');
    assert.equal(move(SHELF), undefined, 'the other product on the same placement stays still');
    assert.equal(move(WINDOW), undefined, 'the subtree of the refused placement stays still too');
    if (grid) await checkGridFiles([...recipient.get().models.values()][0]!, true);
    otherMoves(WALL, [-1, 0, 0]);
    await guest.reconstructor.reconstruct();
    for (const id of [WALL, SHELF, WINDOW]) {
      assert.deepEqual(round(move(id) ?? [0, 0, 0]), [0, 0, 0], `guest restores ${NAMES.get(id)}`);
      const globalId = toGlobalIdFromModels(state().models, WALL_MODEL, id);
      assert.deepEqual(round(state().pendingMeshTranslations?.get(globalId) ?? [0, 0, 0]), [0, 0, 0], `owner restores ${NAMES.get(id)}`);
    }
    if (grid) await checkGridFiles([...recipient.get().models.values()][0]!, false);
    else await bothShow(new Map());
  } finally {
    guest.reconstructor.teardown();
  }
});

for (const local of [false, true]) it(`a ${local ? 'local' : 'peer'} move splits a shared placement and carries only owned children (#14992)`, async () => {
  state().stopCollab();
  await shareWall((step) => withHostedElements(1)(step)
    .replace("'Shelf',$,$,#131,", "'Shelf',$,$,#51,")
    .replace('ENDSEC;\nEND-ISO', "#174=IFCRELAGGREGATES('5cUkl32yn9qRSPvBJVyWY3',$,$,$,#110,(#120));\nENDSEC;\nEND-ISO"));
  const doc = room(), roomId = `shared-owner-${crypto.randomUUID()}`;
  const recipient = recipientState(roomId), attempt = new CollabAttempt(roomId);
  attempt.apis = collabAttemptApis(collab);
  const guest = joiner(doc, await liveCollabAttempt()!.blobStore(), roomId, {
    store: recipient,
    applied: () => ({ loc: attempt.placementAppliedLoc, yaw: attempt.placementAppliedYaw }),
    reconcile: (modelId, store, entityId, placement) =>
      reconcilePlacement(attempt, () => recipient.get() as unknown as ViewerState, () => undefined, modelId, store, doc, entityId, placement),
  });
  try {
    if (local) assert.ok(state().translateEntity(WALL_MODEL, WALL, [1, 0, 0]).ok);
    else otherMoves(WALL, [1, 0, 0]);
    const moved = new Set([WALL, ...ON_WALL.filter((id) => id !== SHELF)]);
    await bothShow(new Map([...moved].map((id) => [id, [1, 0, 0] as Vec3])));
    await guest.reconstructor.reconstruct();
    const { models, pendingMeshTranslations } = recipient.get(), joined = [...models.values()][0];
    const guestMove = (id: number) => pendingMeshTranslations?.get(toGlobalIdFromModels(models, joined.id, localIdOf(joined, pathOf(id)))) ?? [0, 0, 0];
    for (const id of [WALL, SHELF, WINDOW, HANDLE]) {
      assert.deepEqual(round(guestMove(id)), [moved.has(id) ? 1 : 0, 0, 0], `guest ${NAMES.get(id)}`);
    }
  } finally {
    guest.reconstructor.teardown();
  }
});

for (const textSlot of ['LongName', 'ObjectPlacement'] as const) {
  it(`a STEP string in ${textSlot} does not make a wall placement shared (#14992)`, async () => {
    state().stopCollab();
    await shareWall((step) => {
      const authored = withHostedElements(1)(step);
      return textSlot === 'LongName'
        ? authored.replace("'P',$,$,$,$,(#20)", "'P',$,$,'#51',$,(#20)")
        : authored.replace("'Shelf',$,$,#131,", "'Shelf',$,$,'#51',");
    });
    otherMoves(WALL, [1, 0, 0]);
    const pending = state().pendingMeshTranslations;
    const { models } = state();
    assert.ok(!state().collabGeometryNotice, 'the owner could write the move into the file');
    assert.deepEqual(round(pending?.get(toGlobalIdFromModels(models, WALL_MODEL, WINDOW)) ?? []), [1, 0, 0], 'the valid window inherits it');
  });
}
