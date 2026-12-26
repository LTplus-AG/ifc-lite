/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14895: Exploded and the gizmo move shapes in the scene after they were stored. Read back after a release, they
 * must be where the scene has them, and drawing them again must not lift them twice. The scene, the stored copy, the
 * release and the hook that applies the moves are the real ones.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import { rebaseOriginByRtcDelta } from '@ifc-lite/geometry/rtc-rebase';
import type { Renderer } from '@ifc-lite/renderer';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { liveDrawingGeometry } from '@/lib/drawing/drawing-geometry-context';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { withInstancedMeshes, withReleasedExportGeometry } from '@/utils/instancedExport';
import { gatherReleasedElements } from '@/lib/clash/clash-released-shapes';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { subscribeModelRotationSync, withModelRotationsUnbaked } from '@/components/viewer/useModelRotationSync';
import { noteSceneGeometry } from '@/lib/released-mesh-provenance';
import { useViewerStore } from '@/store';
import { FLAT, INSTANCED, at, cleanUp, device, exported, lift, load, move, queueExploded, storeOf, triangle, unmount } from '@/test/moved-shapes-fixture';
import { rebuildReleasedScene } from './released-device-recovery';
import { replayState } from './released-scene-replay';
import { placedReleasedBatches } from './released-scene-replay-run';

afterEach(cleanUp);

for (const when of ['before', 'after'] as const) {
  it(`#14895 shapes moved after they were stored are read back where they are now, moved ${when} the last seal`, async (t) => {
    const loaded = await load(t), before = await exported(loaded);
    if (when === 'after') await loaded.tap.seal();
    await move([[FLAT, [1, 7, -2]], [INSTANCED, [1, 7, -2]]]);
    const shown = await exported(loaded);
    assert.deepEqual(shown[FLAT], before[FLAT].map((v, i) => v + [1, 7, -2][i]), 'setup: the scene moved the ordinary mesh');
    assert.deepEqual(shown[INSTANCED], before[INSTANCED].map((v, i) => v + [1, 7, -2][i]), 'setup: and the repeated shape');
    await loaded.release();
    assert.equal(loaded.mesh.positions.length, 0, 'setup: released');
    assert.deepEqual(await exported(loaded), shown);
  });
}

for (const two of [false, true]) {
  it(`#14895 an element made in the session is read back where it is now${two ? ', with a second model' : ''}`, async (t) => {
    const loaded = await load(t), { model, scene, tap } = loaded, made = triangle(50); // above the file's ids, which end at 9
    const other = { ...model, id: 'other', idOffset: 100, geometryResult: { ...model.geometryResult!, meshes: [triangle(101), triangle(150)] } };
    await act(async () => useViewerStore.setState((s) => ({ models: new Map([
      [model.id, { ...s.models.get(model.id)!, geometryResult: { ...model.geometryResult!, meshes: [...model.geometryResult!.meshes, made] } }],
      ...(two ? [['other', other] as const] : [])]) })));
    for (const mesh of [made, ...(two ? other.geometryResult.meshes : [])]) scene.addMeshData(mesh);
    await tap.seal();
    const untouched = tap.backing('other');
    await move([[50, [1, 7, -2]]]);
    const read = async () => {
      const at50 = async (id: string) => (await exported({ ...loaded, model: useViewerStore.getState().models.get(id)! }));
      return { ...await at50(model.id), ...(two ? await at50('other') : {}) };
    };
    const shown = await read();
    assert.deepEqual(shown[50], [1, 7, -2], 'setup: moved');
    await loaded.release();
    assert.equal(made.positions.length, 0, 'setup: released');
    assert.deepEqual(await read(), shown);
    assert.equal(tap.backing('other'), untouched, 'the other model is not stored again');
  });
}

it('#14895 a storey switch while the graphics device is lost lifts a repeated shape that moved before once', async (t) => {
  const loaded = await load(t), [x, y, z] = (await exported(loaded))[INSTANCED];
  await move([[INSTANCED, [2, 0, 0]]]);
  await loaded.release();
  noteSceneGeometry([]);
  const scene = await loaded.loseDevice(() => queueExploded(7, loaded));
  const expected = [x + 2, y + 7, z];
  assert.equal(useViewerStore.getState().pendingMeshTranslations, null, 'setup: the move has arrived');
  assert.deepEqual(at(scene.getInstancedMeshDataPieces(INSTANCED)![0]), expected, 'drawn');
  assert.deepEqual((await exported(loaded))[INSTANCED], expected, 'and read back');
});

it('#14895 a repeated shape moved after the release is read back where it is now', async (t) => {
  const loaded = await load(t), before = await exported(loaded);
  await loaded.release();
  await move([[FLAT, [0, 7, 0]], [INSTANCED, [0, 7, 0]]]);
  const y = (id: number) => before[id][1];
  assert.deepEqual(Object.entries(await exported(loaded)).map(([id, [, now]]) => now - y(Number(id))), [0, 7], 'a released mesh stays where it is drawn');
  await move([[INSTANCED, [0, -7, 0]]]);
  assert.deepEqual(await exported(loaded), before);
});

it('#14895 a repeated shape that arrived in Exploded is read back at its lift, and goes back to its place', async (t) => {
  const loaded = await load(t, 7), shown = await exported(loaded);
  await loaded.release();
  assert.deepEqual(await exported(loaded), shown);
  await move([[INSTANCED, [0, -7, 0]]]);
  assert.equal((await exported(loaded))[INSTANCED][1], shown[INSTANCED][1] - 7);
});

it('#14895 an ordinary mesh that was turned is read back turned', async (t) => {
  const loaded = await load(t);
  await loaded.tap.seal();
  await act(async () => { useViewerStore.getState().setPendingMeshRotations(new Map([[FLAT, { angle: Math.PI / 2, pivot: [5, 0, 0] }]]), 'own'); });
  const shown = await exported(loaded);
  assert.deepEqual(shown[FLAT], [5, 0, 5], 'setup: turned');
  await loaded.release();
  assert.deepEqual(await exported(loaded), shown);
});

it('#14908 repeated shapes of a turned model are read back turned, in an export and in a drawing', async (t) => {
  const loaded = await load(t), { scene, model } = loaded;
  Object.assign(model.ifcDataStore!, { entities: { getTypeName: () => 'IfcColumn' } }); // the drawing asks for the class
  const index = modelIndices(useViewerStore.getState().models).get(model.id)!;
  const shape = (meshes: readonly MeshData[]) => meshes.filter((mesh) => mesh.expressId === INSTANCED).map((mesh) => ({
    vertices: Array.from(mesh.positions, (v, i) => Math.round((v + (mesh.origin?.[i % 3] ?? 0)) * 1000) / 1000 + 0),
    normals: Array.from(mesh.normals, (v) => Math.round(v * 1000) / 1000 + 0) }));
  const read = async () => {
    const drawn: MeshData[] = [];
    const drawing = await liveDrawingGeometry(model.geometryResult!.meshes, () => true, getGlobalRenderer());
    for await (const meshes of drawing.source(() => true, { instanced: true }).pass('geometry')) drawn.push(...meshes);
    const { meshes } = await withReleasedExportGeometry((context) =>
      withInstancedMeshes(model.geometryResult!, { modelId: model.id, idOffset: 0, maxExpressId: 9 }, context), [model.id]);
    return { drawing: shape(drawn), export: shape(meshes) };
  };
  const unturned = await read();
  scene.setModelRotation(index, Math.PI / 2, [5, 0, 0]);
  await move([[INSTANCED, [1, 2, 3]]]); // in the turned model
  const inMemory = await read();
  assert.notDeepEqual(inMemory, unturned, 'setup: the heading shows');
  assert.deepEqual(inMemory.drawing, inMemory.export);
  await loaded.release();
  assert.deepEqual(await read(), inMemory);

  scene.setModelRotation(index, 0, [0, 0, 0]); // the move stays with the model, not with the heading it was made under
  const back = (await read()).export[0].vertices;
  assert.deepEqual(back.map((v, i) => Math.round((v - unturned.export[0].vertices[i]) * 1000) / 1000), [-3, 2, 1, -3, 2, 1, -3, 2, 1]);
});

const milli = (value: number) => Math.round(value * 1000) / 1000 + 0;
const whole = (meshes: readonly MeshData[]) => Object.fromEntries(meshes.map((mesh) => [mesh.expressId, {
  vertices: Array.from(mesh.positions, (v, i) => milli(v + (mesh.origin?.[i % 3] ?? 0))), normals: Array.from(mesh.normals, milli) }]));

for (const releasedTurned of [false, true]) for (const turnsFirst of [false, true]) {
  it(`#14908 a model released ${releasedTurned ? 'turned' : 'unturned'} is stored and read whole at every heading${turnsFirst ? ', if the turn is told first' : ''}`, async (t) => {
    // Both listen to the store: a turn raises the content version again while the store tells its listeners.
    if (turnsFirst) t.after(subscribeModelRotationSync());
    const loaded = await load(t), { model, tap } = loaded, { getState } = useViewerStore;
    if (!turnsFirst) t.after(subscribeModelRotationSync());
    const turn = () => act(async () => getState().setModelRotation([model.id], { angle: Math.PI / 2, pivot: [5, 0, 0] }));
    const undo = () => act(async () => getState().undoModelTranslation());
    const read = async () => {
      await tap.seal();
      assert.equal(tap.status().find(({ modelId }) => modelId === model.id)!.complete, true, 'the stored copy is whole');
      const { meshes } = await withReleasedExportGeometry((context) =>
        withInstancedMeshes(model.geometryResult!, { modelId: model.id, idOffset: 0, maxExpressId: 9 }, context), [model.id]);
      return whole(meshes);
    };
    await move([[INSTANCED, [1, 2, 3]]]);
    const unturned = await read();
    await turn();
    const turned = await read();
    for (const id of [FLAT, INSTANCED]) assert.notDeepEqual(turned[id], unturned[id], 'setup: the heading shows');
    await undo();
    assert.deepEqual(await read(), unturned);
    if (releasedTurned) await turn();
    await loaded.release();
    assert.equal(loaded.mesh.positions.length, 0, 'setup: released');
    const seen = [await read()];
    if (releasedTurned) await undo(); else await turn();
    const drawn: MeshData[] = [];
    for await (const batch of placedReleasedBatches(model.geometryResult!.meshes, new Map())) drawn.push(...batch);
    seen.push(await read());
    if (releasedTurned) await turn(); else await undo();
    seen.push(await read());
    const [first, then] = releasedTurned ? [turned, unturned] : [unturned, turned];
    assert.deepEqual(seen, [first, then, first]);
    assert.deepEqual(whole(drawn)[FLAT], then[FLAT], 'and drawn there, from the copy stored at the other heading');
  });
}

it('#14908 a copy that is being written while models are aligned is stored at the heading it is kept under', async (t) => {
  const loaded = await load(t), { model, tap } = loaded, { getState } = useViewerStore;
  t.after(subscribeModelRotationSync());
  const turn = (degrees: number) => act(async () => getState().setModelRotation([model.id], { angle: degrees * Math.PI / 180, pivot: [5, 0, 0] }));
  const read = async () => { await tap.seal(); return (await exported(loaded))[FLAT]; };
  const straight = await read();
  await turn(90);
  const turned = await read();
  assert.notDeepEqual(turned, straight, 'setup: the heading shows');
  await turn(0);
  await loaded.release();
  assert.equal(loaded.mesh.positions.length, 0, 'setup: released');
  // The copy for the next heading waits before it reads the stored vertices.
  const source = tap.backing(model.id)!, reader = source.carryReader, lease = reader.leaseChunks.bind(reader);
  let open!: () => void, waiting = 0;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  reader.leaseChunks = async (...args) => { waiting++; await gate; return lease(...args); };
  await turn(90);
  while (waiting === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  await act(() => withModelRotationsUnbaked(async () => { open(); await tap.seal(); }));
  assert.deepEqual(await read(), turned);
  await turn(0);
  assert.deepEqual(await read(), straight);
});

it('#14908 a model released turned is read back in place after the federation moves to another anchor', async (t) => {
  const loaded = await load(t), { model, tap } = loaded, { getState } = useViewerStore, delta = { x: 10, y: 0, z: 0 };
  t.after(subscribeModelRotationSync());
  const turn = (degrees: number) => act(async () => getState().setModelRotation([model.id], { angle: degrees * Math.PI / 180, pivot: [5 - (moved ? 10 : 0), 0, 0] }));
  const read = async () => { await tap.seal(); return (await exported(loaded))[FLAT]; };
  let moved = false;
  const straight = await read();
  await turn(90);
  const turned = await read();
  assert.deepEqual([straight, turned], [[0, 0, 0], [5, 0, 5]], 'setup');
  await loaded.release();
  assert.equal(loaded.mesh.positions.length, 0, 'setup: released');
  await act(async () => { // what `convergeFederationRtcFrame` does; it leaves models with repeated shapes alone, so theirs are kept here
    moved = true;
    for (const mesh of getState().models.get(model.id)!.geometryResult!.meshes) mesh.origin = rebaseOriginByRtcDelta(mesh.origin, delta);
    modelRotationBaker.rebaseFrame(model.id, delta);
    getState().rebasePlacementFrame(new Map([[model.id, delta]]));
    getState().bumpGeometryContentVersion(true);
  });
  assert.deepEqual(await read(), [-5, 0, 5]);
  await turn(0);
  assert.deepEqual(await read(), [-10, 0, 0]);
  await turn(90);
  assert.deepEqual(await read(), [-5, 0, 5]);
});

it('#14908 a model that is turned after the app released it can still be exported, drawn and checked for clashes', { timeout: 30_000 }, async (t) => {
  // Nothing here seals a stored copy: after the release, the app does not either.
  const loaded = await load(t, 0, undefined, true), { model, tap } = loaded, { getState } = useViewerStore;
  Object.assign(model, { ifcDataStore: await storeOf(INSTANCED) });
  t.after(subscribeModelRotationSync());
  const turn = (degrees: number) => act(async () => getState().setModelRotation([model.id], { angle: degrees * Math.PI / 180, pivot: [5, 0, 0] }));
  const readers = {
    export: async () => whole((await withReleasedExportGeometry((context) =>
      withInstancedMeshes(model.geometryResult!, { modelId: model.id, idOffset: 0, maxExpressId: 9 }, context), [model.id])).meshes),
    drawing: async () => {
      const drawn: MeshData[] = [], drawing = await liveDrawingGeometry(model.geometryResult!.meshes, () => true, getGlobalRenderer());
      for await (const meshes of drawing.source(() => true, { instanced: true }).pass('geometry')) drawn.push(...meshes);
      return whole(drawn);
    },
    clash: async () => Array.from((await gatherReleasedElements()).elements.find(({ ref }) => ref === INSTANCED)!.positions, milli),
  };
  const read = async () => ({ export: await readers.export(), drawing: await readers.drawing(), clash: await readers.clash() });
  const straight = await read();
  await turn(90);
  const turned = await read();
  for (const reader of ['export', 'drawing', 'clash'] as const) assert.notDeepEqual(turned[reader], straight[reader], `setup: the heading shows in the ${reader}`);
  await turn(0);
  await loaded.release();
  assert.equal(loaded.mesh.positions.length, 0, 'setup: released');
  assert.deepEqual(await read(), straight);
  // Each reader is the first one after a turn once.
  for (const reader of ['export', 'drawing', 'clash'] as const) {
    await turn(90);
    assert.deepEqual(await readers[reader](), turned[reader], reader);
    await turn(0);
    assert.deepEqual(await readers[reader](), straight[reader], `${reader}, turned back`);
  }
  await turn(90); await turn(0); await turn(90); // faster than a copy is stored
  assert.deepEqual(await read(), turned);
  assert.equal(tap.status().find(({ modelId }) => modelId === model.id)!.complete, true);
});

it('#14908 the stored copy that the scene is drawn from is kept until it is drawn', { timeout: 30_000 }, async (t) => {
  const loaded = await load(t, 0, undefined, true), { model, tap } = loaded;
  const complete = () => tap.status().find(({ modelId }) => modelId === model.id)!.complete;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  t.after(subscribeModelRotationSync());
  await loaded.release();
  const source = tap.replaySource(model.id)!.backing!;
  let drawn!: () => void;
  replayState.chain = new Promise<void>((resolve) => { drawn = resolve; });
  try {
    await act(async () => useViewerStore.getState().setModelRotation([model.id], { angle: Math.PI / 2, pivot: [5, 0, 0] }));
    await tap.whenIdle();
    await wait(50);
    assert.equal(complete(), false, 'the new copy waits');
    assert.ok(source.isLive, 'the old one can still be read');
  } finally { drawn(); }
  for (let tries = 0; tries < 500 && (!complete() || source.isLive); tries++) await wait(10);
  assert.ok(complete(), 'the new copy is completed');
  assert.equal(source.isLive, false, 'and the old one deleted');
});

it('#14895 nothing is released while a move has not reached the shapes', async (t) => {
  const loaded = await load(t);
  await unmount();
  useViewerStore.getState().setPendingMeshTranslations(new Map([[FLAT, [0, 7, 0]]]), undefined, 'view');
  await assert.rejects(loaded.release(), /being moved; nothing was released/);
  assert.equal(loaded.mesh.positions.length, 9);
});

it('#14895 a mesh released in Exploded is drawn again at the current lift, not at two', async (t) => {
  const loaded = await load(t);
  await act(async () => queueExploded(7, loaded));
  await loaded.release();
  assert.equal((await exported(loaded))[FLAT][1], 7, 'setup: stored at its lift');
  for (const now of [7, 0, 3]) {
    const drawn: MeshData[] = [];
    for await (const batch of placedReleasedBatches(loaded.model.geometryResult!.meshes, new Map(now ? [[FLAT, now]] : []))) drawn.push(...batch);
    assert.deepEqual(drawn.map(at), [[0, now, 0]]);
  }
});

it('#14895 a mesh with several elements, moved by hand in Exploded, is drawn again where it was: it holds no lift', async (t) => {
  const loaded = await load(t), { mesh } = loaded;
  mesh.entityIds = new Uint32Array([FLAT, FLAT, 3]);
  lift(7, loaded);
  await act(async () => useViewerStore.getState().setPendingMeshTranslations(new Map([[FLAT, [1, 0, 0]]]), undefined, 'own'));
  const stored = at(mesh);
  await loaded.release();
  const drawn: MeshData[] = [];
  for await (const batch of placedReleasedBatches([mesh], new Map([[FLAT, 7]]))) drawn.push(...batch);
  assert.deepEqual(drawn.map(at), [stored]);
});

it('#14895 a model stays released when only others move, and is stored once while nothing moves', async (t) => {
  const loaded = await load(t), { tap, model } = loaded;
  await tap.seal();
  const stored = tap.backing(model.id);
  await move([[50, [0, 7, 0]]]);
  await tap.seal();
  assert.equal(tap.backing(model.id), stored, 'no new copy');
  await loaded.release();
  assert.ok(stored!.isCurrent);
});

for (const moved of [true, false]) {
  it(`#14895 after the graphics device is lost, a repeated shape ${moved ? 'that was moved stands where it was' : 'at a lift the stored copy was not told of gets it once'}`, async (t) => {
    const loaded = await load(t), { model } = loaded, [x, y, z] = (await exported(loaded))[INSTANCED];
    lift(7, loaded);
    if (moved) await move([[INSTANCED, [0, 7, 0]], [FLAT, [0, 7, 0]]]);
    if (moved) await move([[INSTANCED, [2, 0, 0]]]); // by hand, on top of the lift
    await loaded.release();
    noteSceneGeometry([]); // the ordinary mesh is hidden
    const index = modelIndices(useViewerStore.getState().models).get(model.id)!;
    for (let losses = 0; losses < 2; losses++) {
      const scene = new Scene();
      setGlobalRendererRef({ current: { getScene: () => scene, getGPUDevice: () => device } as unknown as Renderer });
      assert.equal(await rebuildReleasedScene({ device, pipeline: {}, scene, instancedModelIndices: new Set([index]), isCurrent: () => true, requestRender() {} } as never), true);
      const expected = [x + (moved ? 2 : 0), y + 7, z];
      assert.deepEqual(at(scene.getInstancedMeshDataPieces(INSTANCED)![0]), expected, 'drawn');
      assert.deepEqual((await exported(loaded))[INSTANCED], expected, 'and read back');
    }
  });
}

it('#14895 a clash run reads a released repeated shape where a pending move will put it', async (t) => {
  const loaded = await load(t), { model } = loaded;
  Object.assign(model, { ifcDataStore: (await storeOf(INSTANCED)) });
  await loaded.release();
  const height = async () => {
    const { elements } = await gatherReleasedElements();
    return Math.min(...elements.find(({ ref }) => ref === INSTANCED)!.positions.filter((_, i) => i % 3 === 1));
  };
  const before = await height(), moves = new Map<number, [number, number, number]>([[INSTANCED, [0, 7, 0]]]);
  await unmount(); // nothing applies the move
  useViewerStore.getState().setPendingMeshTranslations(moves, undefined, 'own');
  assert.equal(await height(), before + 7);
});
