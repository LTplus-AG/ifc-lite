/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { attachRemoteApply } from '@/lib/collab/mutation-bridge';
import { pathForEntity } from '@/lib/collab/entity-paths';
import { clearAppliedPlacements, sweepPlacements } from '@/lib/collab/placement-sweep';
import { registerRoomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import { CollabAttempt, collabAttemptApis } from '@/lib/collab/session-attempt';
import { useViewerStore } from '@/store';
import { roomYjs } from '@/test/collab-room-harness';
import { WALL, WINDOW, HANDLE, withHostedElements } from '@/test/hosted-on-wall-fixture';
import { WALL_MODEL, WALL_UNITS, seedRectangleWall } from '@/test/rectangle-wall-fixture';
import { reconcilePlacement } from './collabSlice.placement';

// #14992 / #15394. Replay the same room placement through the writer and
// both guest paths. The fallback retains a graph but has no portable binding.
const state = useViewerStore.getState;
const peers = ['owner', 'portable', 'fallback'] as const;
type Peer = typeof peers[number];
type Rewrite = (step: string) => string;
const unchanged: Rewrite = step => step;
const tilted: Rewrite = step => step.replace('#41=IFCLOCALPLACEMENT($,#21);',
  '#41=IFCLOCALPLACEMENT($,#201);\n#201=IFCAXIS2PLACEMENT3D(#22,#202,$);\n#202=IFCDIRECTION((0.,1.,0.));');

async function peer(kind: Peer, rewrite: Rewrite, millimetres = false, initialYaw = 0, snapshot?: Uint8Array) {
  const { unit, scale } = WALL_UNITS[millimetres ? 1 : 0];
  await seedRectangleWall(unit, scale, step => rewrite(withHostedElements(scale)(step)));
  state().clearPendingMeshTranslations();
  state().clearPendingMeshRotations();
  const model = state().models.get(WALL_MODEL)!, store = model.ifcDataStore!;
  const meshes = model.geometryResult!.meshes;
  meshes.push({ ...meshes[0], expressId: WINDOW, positions: meshes[0].positions.slice() });
  if (kind !== 'owner') Object.assign(store, { sourceKind: 'tabular' });
  if (kind === 'portable') {
    const ids = new Set([WALL, WINDOW, HANDLE]);
    registerRoomSymbolicSource(store, {
      dataStore: store, source: store.source, seededIds: ids, ownerIds: new Map([...ids].map(id => [id, id] as const)),
      placements: new Map(), baselines: new Map(), structuredAttributes: new Map(),
      structuredPsets: new Map(), structuredQuantities: new Map(),
    });
  }
  const attempt = new CollabAttempt(crypto.randomUUID()), doc = collab.createCollabDoc();
  attempt.apis = collabAttemptApis(collab);
  if (snapshot) roomYjs.applyUpdate(doc, snapshot);
  for (const id of [WALL, WINDOW]) {
    const path = pathForEntity(store, id)!;
    collab.createEntity(doc, path, { ifcClass: id === WALL ? 'IfcWall' : 'IfcWindow' });
    collab.setPlacementBaseline(doc, path, {
      location: [0, 0, 0], refDirection: [Math.cos(initialYaw), Math.sin(initialYaw), 0],
    });
    collab.setPlacementPoint(doc, path, [3, 1, -2]);
  }
  return {
    apply(x: number, turn: boolean | number = false, id = WALL) {
      const angle = typeof turn === 'number' ? turn : turn ? Math.PI / 2 : 0;
      const placement: collab.LocalPlacement = { location: [x, 0, 0], refDirection: [Math.cos(angle), Math.sin(angle), 0] };
      if (Number.isFinite(x)) collab.setEntityPlacement(doc, pathForEntity(store, id)!, placement);
      reconcilePlacement(attempt, state, useViewerStore.setState, WALL_MODEL, store, doc, id, placement);
    },
    receive(update: Uint8Array) {
      const detach = attachRemoteApply(attempt.apis!.doc, { doc }, () => ({ modelId: WALL_MODEL, store }), {
        isLocallyDeleted: () => false,
        onRejectedWrite: reason => assert.fail(reason),
        onAttribute: () => assert.fail('unexpected attribute'),
        onProperty: () => assert.fail('unexpected property'),
        onPropertyDelete: () => assert.fail('unexpected deletion'),
        onPlacement: (modelId, id, placement) => reconcilePlacement(attempt, state, useViewerStore.setState, modelId, store, doc, id, placement),
      });
      try { roomYjs.applyUpdate(doc, update); } finally { detach(); }
    },
    snapshot: () => roomYjs.encodeStateAsUpdate(doc),
    sendTurnBeforeOwnerWrite(x: number) {
      collab.setEntityPlacement(doc, pathForEntity(store, WALL)!, { location: [x, 0, 0], refDirection: [0, 1, 0] });
      const update = roomYjs.encodeStateAsUpdate(doc);
      reconcilePlacement(attempt, state, useViewerStore.setState, WALL_MODEL, store, doc, WALL,
        collab.getEntityPlacement(doc, pathForEntity(store, WALL)!)!);
      return update;
    },
    sweep(rehydrate = false) {
      if (rehydrate) {
        state().clearPendingMeshTranslations();
        state().clearPendingMeshRotations();
        clearAppliedPlacements(attempt.placementAppliedLoc, attempt.placementAppliedYaw);
      }
      return sweepPlacements(collab, doc, new Map([[pathForEntity(store, WALL)!, WALL]]),
        attempt.placementAppliedLoc, attempt.placementAppliedYaw,
        (id, placement) => reconcilePlacement(attempt, state, useViewerStore.setState, WALL_MODEL, store, doc, id, placement));
    },
    removeWallMesh: () => meshes.splice(0, 1),
    written: () => attempt.placementsFor(store).file.get(WALL),
    close: () => doc.destroy(),
  };
}

const dx = (id: number) => state().pendingMeshTranslations?.get(id)?.[0] ?? 0;
const cases: [string, Rewrite][] = [
  ['grid ancestor', step => step.replace('#51=IFCLOCALPLACEMENT(#41,#52);',
    '#51=IFCLOCALPLACEMENT(#201,#52);\n#201=IFCGRIDPLACEMENT(#202,$);\n#202=IFCVIRTUALGRIDINTERSECTION((#203,#204),(0.,0.));')],
  ['missing parent', step => step.replace('#51=IFCLOCALPLACEMENT(#41,#52);', '#51=IFCLOCALPLACEMENT(#999,#52);')],
  ['2D axis', step => step.replace('#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);', '#52=IFCAXIS2PLACEMENT2D(#53,$);')
    .replace('#53=IFCCARTESIANPOINT((2.,1.,0.));', '#53=IFCCARTESIANPOINT((2.,1.));')],
  ['tilted turn', tilted],
  ['native overflow', unchanged],
];

for (const kind of peers) {
  it(`${kind} leaves no residual after repeated yaw-only, translation and reversal cycles (#14992)`, async t => {
    const p = await peer(kind, unchanged);
    t.after(p.close);
    for (let cycle = 0; cycle < 2; cycle++) {
      p.apply(0.00000075, true);
      assert.equal(dx(WINDOW), 0);
      p.apply(1, true);
      assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [1, 1, 1]);
      if (kind === 'owner') assert.equal(p.written()?.move[0], 1);
      p.apply(0);
      assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [0, 0, 0]);
      if (kind === 'owner') assert.equal(p.written()?.move[0], 0);
    }
  });


  it(`${kind} remembers a yaw-only target without translating children (#14992)`, async t => {
    const p = await peer(kind, unchanged);
    t.after(p.close);
    p.apply(0.00000075, true);
    assert.deepEqual([dx(WALL), dx(WINDOW)], [0, 0]);
    p.apply(0.0000015, true);
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [0.0000015, 0, 0]);
    if (kind !== 'owner') {
      p.apply(0, true, WINDOW);
      assert.deepEqual(state().pendingMeshRotations?.get(WINDOW)?.pivot, [3, 1, -2]);
    }
  });

  it(`${kind} accumulates small display moves while the tilted write remains refused (#14992)`, async t => {
    const p = await peer(kind, tilted);
    t.after(p.close);
    p.apply(1, true);
    p.apply(1.00000075, true);
    assert.equal(dx(WALL), 1);
    p.apply(1.0000015, true);
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [1.0000015, 0, 0]);
  });

  it(`${kind} checks tilted moves against the last accepted yaw (#14992)`, async t => {
    const p = await peer(kind, tilted);
    t.after(p.close);
    p.apply(1, 0.00005);
    assert.deepEqual([dx(WINDOW), dx(HANDLE)], [1, 1], 'subthreshold yaw allows translation');
    p.apply(2, 0.00012);
    assert.equal(dx(WINDOW), 2, 'the change from the accepted yaw is still below threshold');
    p.apply(3, 0.0003);
    p.apply(4, 0.0003);
    assert.deepEqual([dx(WALL), dx(WINDOW)], [4, 2], 'the refused yaw remains outstanding on the next move');
  });


  it(`${kind} wraps yaw across the half-turn boundary before testing a tilted move (#14992)`, async t => {
    const p = await peer(kind, tilted, false, Math.PI - 0.00002);
    t.after(p.close);
    p.apply(1, -Math.PI + 0.00002);
    assert.deepEqual([dx(WINDOW), dx(HANDLE)], [1, 1]);
  });

  it(`${kind} catches up when a refused turn clears below the display threshold (#14992)`, async t => {
    const p = await peer(kind, tilted);
    t.after(p.close);
    p.apply(1, 0.00012);
    assert.equal(dx(WINDOW), 0);
    p.apply(1, 0.00006);
    assert.equal(dx(WINDOW), 1);
    p.apply(0);
    assert.equal(dx(WINDOW), 0);
  });

  it(`${kind} catches up a meshless carrier once after clearing its refused turn (#14992)`, async t => {
    const p = await peer(kind, tilted);
    t.after(p.close);
    p.removeWallMesh();
    p.apply(1, true);
    p.apply(2, true);
    assert.equal(dx(WINDOW), 0);
    p.apply(2);
    p.apply(2);
    assert.deepEqual([dx(WINDOW), dx(HANDLE)], [2, 2]);
    p.apply(0);
    assert.equal(dx(WINDOW), 0);
  });

  it(`${kind} refuses a native delta that overflows between finite endpoints (#14992)`, async t => {
    const p = await peer(kind, unchanged, true);
    t.after(p.close);
    p.apply(1e305);
    assert.equal(dx(WINDOW), 1e305);
    state().clearPendingMeshTranslations();
    p.apply(-1e305);
    assert.deepEqual([dx(WALL), dx(WINDOW)], [-2e305, 0]);
    p.apply(1e305);
    assert.equal(dx(WINDOW), 0);
  });

  it(`${kind} skips a nonfinite renderer delta without recording it (#14992)`, async t => {
    const p = await peer(kind, unchanged);
    t.after(p.close);
    p.apply(1e308);
    assert.equal(dx(WINDOW), 1e308);
    state().clearPendingMeshTranslations();
    p.apply(-1e308);
    assert.equal(state().pendingMeshTranslations?.size ?? 0, 0);
    p.apply(0);
    assert.deepEqual([dx(WALL), dx(WINDOW)], [-1e308, -1e308]);
  });

  it(`${kind} carries only the outstanding move when a tilted turn is withdrawn (#14992)`, async t => {
    const p = await peer(kind, tilted);
    t.after(p.close);
    p.apply(2, true);
    assert.deepEqual([dx(WALL), dx(WINDOW)], [2, 0]);
    p.apply(2);
    assert.deepEqual([dx(WALL), dx(WINDOW)], [2, 2]);
    p.apply(0);
    assert.deepEqual([dx(WALL), dx(WINDOW)], [0, 0]);
  });

  for (const [reason, rewrite] of cases) it(`${kind} keeps descendants still on refusal and reversal: ${reason} (#14992)`, async t => {
    const overflow = reason === 'native overflow';
    const p = await peer(kind, rewrite, overflow);
    t.after(p.close);
    const x = overflow ? 1e306 : 1;
    p.apply(x, reason === 'tilted turn');
    assert.equal(dx(WALL), x, 'the root still gets its display-only move');
    if (kind === 'owner') assert.equal(p.written(), undefined);
    assert.deepEqual([dx(WINDOW), dx(HANDLE)], [0, 0]);
    state().clearPendingMeshTranslations();
    p.apply(0);
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [-x, 0, 0]);
  });

  it(`${kind} rejects nonfinite targets without poisoning the next valid move (#14992)`, async t => {
    const p = await peer(kind, unchanged);
    t.after(p.close);
    p.apply(Infinity);
    assert.equal(state().pendingMeshTranslations?.size ?? 0, 0);
    p.apply(1);
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [1, 1, 1]);
  });

  it(`${kind} carries the translation of an upright turn but no extra move on yaw alone (#14992)`, async t => {
    const p = await peer(kind, unchanged);
    t.after(p.close);
    p.apply(1, true);
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [1, 1, 1]);
    state().clearPendingMeshTranslations();
    state().clearPendingMeshRotations();
    p.apply(1);
    assert.ok(state().pendingMeshRotations?.has(WALL));
    assert.equal(state().pendingMeshTranslations?.size ?? 0, 0);
  });
}

for (const kind of ['portable', 'fallback'] as const) {
  for (const end of [4, 0]) {
    it(`${kind} carries children to x=${end} on a batched return to zero yaw (#15394)`, async t => {
      const owner = await peer('owner', tilted);
      t.after(owner.close);
      owner.apply(1, 0.00005);
      owner.apply(2, 0.00012);
      const first = owner.snapshot();
      owner.apply(end === 4 ? 3 : 1, 0.00005);
      owner.apply(end);
      assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [end, end, end]);

      const guest = await peer(kind, tilted, false, 0, first);
      t.after(guest.close);
      assert.equal(guest.sweep(), 1);
      assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [2, 2, 2]);
      guest.receive(owner.snapshot());
      assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [end, end, end]);
      assert.equal(guest.sweep(), 0);
      guest.apply(0, true, WINDOW);
      assert.deepEqual(state().pendingMeshRotations?.get(WINDOW)?.pivot, [3 + end, 1, -2]);
    });
  }

  it(`${kind} applies only the missing carry across a batched move and refusal (#15394)`, async t => {
    const owner = await peer('owner', tilted);
    t.after(owner.close);
    owner.apply(1);
    const first = owner.snapshot();
    owner.apply(2);
    owner.apply(3, true);
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [3, 2, 2]);
    const guest = await peer(kind, tilted, false, 0, first);
    t.after(guest.close);
    assert.equal(guest.sweep(), 1);
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [1, 1, 1]);
    guest.receive(owner.snapshot());
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [3, 2, 2]);
    assert.equal(guest.sweep(), 0);
    guest.apply(0, true, WINDOW);
    assert.deepEqual(state().pendingMeshRotations?.get(WINDOW)?.pivot, [5, 1, -2]);
  });

  it(`${kind} reconciles a separate owner carry update without another transform (#15394)`, async t => {
    const owner = await peer('owner', tilted);
    t.after(owner.close);
    owner.apply(1);
    const first = owner.snapshot();
    owner.apply(2);
    const beforeWrite = owner.sendTurnBeforeOwnerWrite(3);
    const guest = await peer(kind, tilted, false, 0, first);
    t.after(guest.close);
    guest.sweep();
    guest.receive(beforeWrite);
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [3, 1, 1]);
    guest.receive(owner.snapshot());
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [3, 2, 2]);
  });

  for (const identity of [false, true]) {
    it(`${kind} restores cumulative small turns at ${identity ? 'identity' : 'the accepted target'} (#15394)`, async t => {
      const owner = await peer('owner', tilted);
      t.after(owner.close);
      owner.apply(1, 0.00005);
      owner.apply(2, 0.00012);
      if (identity) owner.apply(0);
      const expected = [identity ? 0 : 2, 2, 2];
      assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], expected);
      const guest = await peer(kind, tilted, false, 0, owner.snapshot());
      t.after(guest.close);
      for (const rehydrate of [false, true]) {
        assert.equal(guest.sweep(rehydrate), 1);
        assert.equal(guest.sweep(), 0);
        assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], expected);
      }
    });
  }

  it(`${kind} restores the accepted offset on late join and rehydration after a refusal (#14992)`, async t => {
    const owner = await peer('owner', tilted);
    t.after(owner.close);
    owner.apply(1);
    owner.apply(3, true);
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [3, 1, 1]);
    const guest = await peer(kind, tilted, false, 0, owner.snapshot());
    t.after(guest.close);
    for (const rehydrate of [false, true]) {
      assert.equal(guest.sweep(rehydrate), 1);
      assert.equal(guest.sweep(), 0, 'the same placement is not applied twice');
      assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [3, 1, 1]);
    }
    guest.apply(0, true, WINDOW);
    assert.deepEqual(state().pendingMeshRotations?.get(WINDOW)?.pivot, [4, 1, -2]);
    guest.apply(0);
    assert.deepEqual([dx(WALL), dx(WINDOW), dx(HANDLE)], [0, 0, 0]);
  });


  it(`${kind} uses only the accepted carrier offset for a child's pivot (#14992)`, async t => {
    const p = await peer(kind, tilted);
    t.after(p.close);
    p.apply(1);
    assert.equal(dx(WINDOW), 1);
    p.apply(3, true);
    assert.equal(dx(WINDOW), 1);
    p.apply(0, true, WINDOW);
    assert.deepEqual(state().pendingMeshRotations?.get(WINDOW)?.pivot, [4, 1, -2]);
    p.apply(1);
    assert.equal(dx(WINDOW), 1, 'undoing only the refused portion leaves the earlier move intact');
  });
}
