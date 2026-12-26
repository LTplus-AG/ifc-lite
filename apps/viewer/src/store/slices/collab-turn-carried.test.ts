/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { IfcParser } from '@ifc-lite/parser';
import { rotateMesh, translateMesh } from '@/components/viewer/undrawn-moves';
import { pathForEntity } from '@/lib/collab/entity-paths';
import { CollabAttempt, collabAttemptApis, liveCollabAttempt } from '@/lib/collab/session-attempt';
import { composeWorldPlacement } from '@/lib/compare/worldPlacement';
import { exportModelStep } from '@/lib/export/model-step-export';
import { useViewerStore, type ViewerState } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { joiner, localIdOf, recipientState, roomYjs, type RoomDoc } from '@/test/collab-room-harness';
import { WALL, WINDOW, withHostedElements } from '@/test/hosted-on-wall-fixture';
import { WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { reconcilePlacement } from './collabSlice.placement';

const state = useViewerStore.getState;
const model = () => state().models.get(WALL_MODEL)!;
const pathOf = (id: number) => pathForEntity(model().ifcDataStore!, id)!;
const numberAt = (values: readonly number[]) => values.map(value => Math.round(value * 1e5) / 1e5 + 0);

afterEach(() => {
  state().stopCollab();
  state().clearPendingMeshTranslations();
  state().clearPendingMeshRotations();
});

async function startRoom() {
  await seedRectangleWall(WALL_UNITS[0].unit, 1, withHostedElements(1));
  const { ifcDataStore, geometryResult, idOffset } = model();
  assert.ok(ifcDataStore && geometryResult);
  const origin = composeWorldPlacement(ifcDataStore, WINDOW);
  assert.ok(origin);
  const [x, y, z] = [origin[3], origin[11], -origin[7]];
  geometryResult.meshes.push({
    ...geometryResult.meshes[0], expressId: WINDOW, ifcType: 'IfcWindow',
    positions: Float32Array.of(x + 1, y, z, x + 1, y + 1, z, x, y, z),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2),
  });
  await state().startCollab({ roomId: `turn-carried-${crypto.randomUUID()}`, role: 'admin', seed: { models: [{
    modelId: WALL_MODEL, name: 'wall.ifc', store: ifcDataStore, isIfcx: false, meshes: geometryResult.meshes,
    idOffset, schemaVersion: 'IFC4', portableStepSource: ifcDataStore.source.materialize(), portableStepSourceFormat: 'step',
  }] } });
  const active = liveCollabAttempt()!;
  return { doc: active.session!.doc as RoomDoc, blobs: await active.blobStore() };
}

async function savedWindowTip(): Promise<number[]> {
  const store = model().ifcDataStore!;
  const result = await exportModelStep({ modelId: WALL_MODEL, dataStore: store, mutationView: state().mutationViews.get(WALL_MODEL),
    options: { schema: 'IFC4', applyMutations: true, includeGeometry: true } as never, scheduleState: null });
  const bytes = typeof result.content === 'string' ? new TextEncoder().encode(result.content) : new Uint8Array(result.content);
  const saved = await new IfcParser().parseColumnar(bytes.buffer, { disableWorkerScan: true });
  const frame = composeWorldPlacement(saved, WINDOW);
  assert.ok(frame);
  // The window mesh's first vertex is one metre along its local X axis.
  return numberAt([frame[0] + frame[3], frame[8] + frame[11], -(frame[4] + frame[7])]);
}

for (const late of [false, true]) for (const wallFirst of [true, false]) {
  it(`turns a carried window in its translated place (${late ? 'late join' : 'live'}, ${wallFirst ? 'wall first' : 'window first'}, #14992)`, async () => {
    const { doc, blobs } = await startRoom();
    const peer = collab.createCollabDoc();
    roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(doc));
    const ownPaths = [WALL, WINDOW].map(pathOf);
    const send = (id: number) => {
      const path = pathOf(id);
      const placement = collab.getEntityPlacement(peer, path) ?? { location: [0, 0, 0] as [number, number, number] };
      const [x, y, z] = placement.location;
      collab.setEntityPlacement(peer, path, id === WALL
        ? { ...placement, location: [x + 1, y, z] }
        : { ...placement, refDirection: [0, 1, 0] });
      roomYjs.applyUpdate(doc, roomYjs.encodeStateAsUpdate(peer));
    };

    const roomId = `turn-carried-guest-${crypto.randomUUID()}`;
    const recipient = recipientState(roomId), attempt = new CollabAttempt(roomId);
    attempt.apis = collabAttemptApis(collab);
    const queued = new Map<number, () => void>();
    const reconcile = (id: number) => {
      const joined = recipient.get().models.values().next().value!;
      const store = joined.ifcDataStore!;
      const path = pathOf(id);
      reconcilePlacement(attempt, () => recipient.get() as unknown as ViewerState, () => undefined, joined.id,
        store, doc, localIdOf(joined, path), collab.getEntityPlacement(doc, path)!);
    };
    const guest = joiner(doc, blobs, roomId, {
      store: recipient,
      applied: () => ({ loc: attempt.placementAppliedLoc, yaw: attempt.placementAppliedYaw }),
      reconcile: (modelId, store, entityId, placement) => {
        const path = pathForEntity(store, entityId);
        const original = [WALL, WINDOW][ownPaths.indexOf(path ?? '')];
        if (original) queued.set(original, () => reconcilePlacement(attempt,
          () => recipient.get() as unknown as ViewerState, () => undefined, modelId, store, doc, entityId, placement));
      },
    });

    const windowMesh = () => {
      const models = recipient.get().models, joined = models.values().next().value!;
      const id = toGlobalIdFromModels(models, joined.id, localIdOf(joined, pathOf(WINDOW)));
      const mesh = joined.geometryResult?.meshes.find(item => item.expressId === id);
      assert.ok(mesh, 'the recipient has the window mesh');
      return mesh;
    };
    const drain = () => {
      const mesh = windowMesh(), current = recipient.get();
      const move = current.pendingMeshTranslations?.get(mesh.expressId);
      const turn = current.pendingMeshRotations?.get(mesh.expressId);
      if (move) translateMesh(mesh, move);
      if (turn) rotateMesh(mesh, turn.angle, turn.pivot);
      current.clearPendingMeshTranslations();
      current.clearPendingMeshRotations();
    };

    try {
      const order = wallFirst ? [WALL, WINDOW] : [WINDOW, WALL];
      if (late) {
        for (const id of order) send(id);
        await guest.reconstructor.reconstruct();
        for (const id of order) {
          assert.ok(queued.has(id), 'the late join sweep discovers both placements');
          queued.get(id)!();
        }
        drain();
      } else {
        await guest.reconstructor.reconstruct();
        for (const id of order) { send(id); reconcile(id); drain(); }
      }
      assert.deepEqual(numberAt([...windowMesh().positions.slice(0, 3)]), await savedWindowTip(),
        'the carried window turns at its placement in the saved file');
    } finally {
      guest.reconstructor.teardown();
    }
  });
}
