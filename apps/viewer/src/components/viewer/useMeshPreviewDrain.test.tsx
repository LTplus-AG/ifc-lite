/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { readSceneTriangleCounts } from '@/hooks/useSceneTriangleCounts';
import { setMeshPreview, useMeshPreviews } from '@/lib/mesh-preview';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { cleanup, renderCommits } from '@/test/render';
import { useMeshPreviewDrain } from './useMeshPreviewDrain';

afterEach(() => { cleanup(); useMeshPreviews.setState({ previews: new Map() }); setGlobalRendererRef(null); });

type Named = MeshData & { name: string };
const mesh = (expressId: number, name: string): Named => ({
  expressId, name, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(3), color: [1, 1, 1, 1],
});

/** Holds what is drawn, as the renderer's scene does. `fail` stands for an upload the GPU refuses. */
function fakeRenderer() {
  const scene = {
    drawn: [] as Named[], instanced: new Set<number>(), uploads: 0, fail: false, pending: false,
    getMeshDataPieces(id: number) {
      const own = this.drawn.filter(({ expressId }) => expressId === id);
      return own.length ? own : undefined;
    },
    removeMeshesForEntities(ids: Iterable<number>) {
      const gone = new Set(ids);
      const before = this.drawn.length;
      this.drawn = this.drawn.filter(({ expressId }) => !gone.has(expressId));
      for (const id of gone) this.instanced.delete(id);
      this.pending ||= this.drawn.length !== before;
      return before - this.drawn.length;
    },
    appendToBatches(meshes: Named[]) {
      if (this.fail) throw new Error('no memory');
      this.uploads++;
      this.drawn.push(...meshes);
      this.pending = false;
    },
    hasPendingBatches() { return this.pending; },
    rebuildPendingBatches() { this.pending = false; },
  };
  const renderer = { getGPUDevice: () => ({}), getPipeline: () => ({}), getScene: () => scene, clearCaches() {}, requestRender() {} };
  return { scene, ref: { current: renderer as unknown as Renderer } };
}

interface DrainProps {
  rendererRef: { current: Renderer | null };
  geometry: MeshData[] | null;
  version?: number;
  streaming?: boolean;
  lift?: ReadonlyMap<number, number>;
  moves?: ReadonlyMap<number, unknown>;
}
function Drain({ rendererRef, geometry, version = 0, streaming = false, lift, moves }: DrainProps) {
  useMeshPreviewDrain({
    rendererRef, geometry, geometryContentVersion: version, geometryReplacementVersion: 0, isInitialized: true, gpuRecoveryEpoch: 0,
    isStreaming: streaming, currentLevelY: lift, pendingChanges: [moves ?? null],
  });
  return null;
}

it('ifcx-param#95 draws a preview in place of an entity, and its own meshes again when it ends', () => {
  const { scene, ref } = fakeRenderer();
  const geometry = [mesh(1, 'wall'), mesh(2, 'basin'), mesh(2, 'basin tail')];
  scene.appendToBatches(geometry);
  const names = () => scene.drawn.map(({ name }) => name).sort();
  const ui = renderCommits(<Drain rendererRef={ref} geometry={geometry} />, () => 0);
  assert.equal(scene.uploads, 1, 'without a preview it leaves the scene alone');

  act(() => setMeshPreview(2, { meshes: [mesh(2, 'wide basin')], added: false }));
  assert.deepEqual(names(), ['wall', 'wide basin']);
  act(() => setMeshPreview(2, { meshes: [mesh(2, 'wider basin')], added: false }));
  assert.deepEqual(names(), ['wall', 'wider basin']);

  // The main effect has rebuilt the scene from the geometry of the store.
  scene.drawn = [];
  scene.appendToBatches(geometry);
  ui.rerender(<Drain rendererRef={ref} geometry={geometry} version={1} />);
  assert.deepEqual(names(), ['wall', 'wider basin']);

  act(() => setMeshPreview(2, null));
  assert.deepEqual(names(), ['basin', 'basin tail', 'wall']);
  const { uploads } = scene;
  ui.rerender(<Drain rendererRef={ref} geometry={geometry} version={2} />);
  assert.equal(scene.uploads, uploads);
});

it('ifcx-param#95 a hidden entity stays hidden, and one the file draws nothing for is shown', () => {
  const { scene, ref } = fakeRenderer();
  const geometry = [mesh(1, 'wall')];
  scene.appendToBatches(geometry);
  renderCommits(<Drain rendererRef={ref} geometry={geometry} />, () => 0);
  act(() => setMeshPreview(2, { meshes: [mesh(2, 'basin')], added: false }));
  assert.deepEqual(scene.drawn.map(({ name }) => name), ['wall']);
  act(() => setMeshPreview(3, { meshes: [mesh(3, 'new')], added: true }));
  assert.deepEqual(scene.drawn.map(({ name }) => name), ['wall', 'new']);
  act(() => { setMeshPreview(2, null); setMeshPreview(3, null); });
  assert.deepEqual([scene.drawn.map(({ name }) => name), scene.pending], [['wall'], false]);
});

it('ifcx-param#95 waits for the end of a stream, and restores after an upload that failed', (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  const { scene, ref } = fakeRenderer();
  const geometry = [mesh(2, 'basin')];
  scene.appendToBatches(geometry);
  const ui = renderCommits(<Drain rendererRef={ref} geometry={geometry} streaming />, () => 0);
  act(() => setMeshPreview(2, { meshes: [mesh(2, 'wide')], added: false }));
  assert.deepEqual(scene.drawn.map(({ name }) => name), ['basin']);
  ui.rerender(<Drain rendererRef={ref} geometry={geometry} />);
  assert.deepEqual(scene.drawn.map(({ name }) => name), ['wide']);
  scene.fail = true;
  act(() => setMeshPreview(2, { meshes: [mesh(2, 'wider')], added: false }));
  scene.fail = false;
  act(() => setMeshPreview(2, null));
  assert.deepEqual(scene.drawn.map(({ name }) => name), ['basin']);
});

for (const reason of ['empty preview', 'failed upload']) {
  it(`ifcx-param#95 after a model unloads with another still present, clearing the ${reason} cannot restore it`, (t) => {
    t.mock.method(console, 'error', () => {});
    t.mock.method(console, 'warn', () => {});
    const { scene, ref } = fakeRenderer();
    const wall = mesh(1, 'wall');
    const geometry = [wall, mesh(2, 'basin')];
    scene.appendToBatches(geometry);
    const ui = renderCommits(<Drain rendererRef={ref} geometry={geometry} />, () => 0);
    scene.fail = reason === 'failed upload';
    act(() => setMeshPreview(2, { meshes: scene.fail ? [mesh(2, 'wide')] : [], added: false }));
    assert.deepEqual(scene.drawn, [wall]);
    scene.fail = false;
    ui.rerender(<Drain rendererRef={ref} geometry={[wall]} />);
    act(() => setMeshPreview(2, null));
    assert.deepEqual(scene.drawn, [wall]);
  });
}

it('ifcx-param#95 an empty preview owes the original vertices only while the same entity owns them', () => {
  const { scene, ref } = fakeRenderer();
  const wall = mesh(1, 'wall'), basin = mesh(2, 'basin');
  scene.appendToBatches([wall, basin]);
  const ui = renderCommits(<Drain rendererRef={ref} geometry={[wall, basin]} />, () => 0);
  act(() => setMeshPreview(2, { meshes: [], added: false }));
  ui.rerender(<Drain rendererRef={ref} geometry={[basin, wall]} />);
  act(() => setMeshPreview(2, null));
  assert.deepEqual(scene.drawn, [wall, basin]);
  act(() => setMeshPreview(2, { meshes: [], added: false }));
  // The next model reuses the id before it has uploaded its meshes.
  ui.rerender(<Drain rendererRef={ref} geometry={[wall, mesh(2, 'replacement')]} />);
  act(() => setMeshPreview(2, null));
  assert.deepEqual(scene.drawn, [wall]);
});

/** Height a mesh is drawn at. */
const height = (drawn: MeshData) => drawn.positions[1] + (drawn.origin?.[1] ?? 0);

it('ifcx-param#95 a preview stands on the lifted storey, and the meshes of the file come back as they were', () => {
  const { scene, ref } = fakeRenderer();
  const geometry = [mesh(2, 'basin')];
  // The storey was lifted by 3 after the upload: that writes into the vertices.
  geometry[0].positions.fill(3);
  scene.appendToBatches(geometry as Named[]);
  const [own] = scene.drawn;
  const lift = new Map([[2, 3]]);
  const ui = renderCommits(<Drain rendererRef={ref} geometry={geometry} lift={lift} />, () => 0);
  act(() => setMeshPreview(2, { meshes: [mesh(2, 'wide')], added: false }));
  assert.deepEqual(scene.drawn.map(height), [3]);
  act(() => setMeshPreview(2, null));
  assert.equal(scene.drawn[0], own);
  assert.equal(height(own), 3);

  // The storeys are stacked again while a preview is drawn. The effect that moves meshes finds those of the file.
  act(() => setMeshPreview(2, { meshes: [mesh(2, 'wide')], added: false }));
  const flat = new Map<number, number>();
  ui.rerender(<Drain rendererRef={ref} geometry={geometry} lift={flat} moves={new Map([[2, [0, -3, 0]]])} />);
  assert.deepEqual(scene.drawn, [own]);
  own.positions.fill(0);
  ui.rerender(<Drain rendererRef={ref} geometry={geometry} lift={flat} />);
  assert.deepEqual(scene.drawn.map((drawn) => [drawn.name, height(drawn)]), [['wide', 0]]);
  act(() => setMeshPreview(2, null));
  assert.deepEqual([scene.drawn, height(own)], [[own], 0]);
});

it('ifcx-param#95 the lift of a storey reaches the preview of an entity the file draws nothing for', () => {
  const { scene, ref } = fakeRenderer();
  const geometry = [mesh(1, 'wall')];
  scene.appendToBatches(geometry);
  const ui = renderCommits(<Drain rendererRef={ref} geometry={geometry} />, () => 0);
  act(() => setMeshPreview(3, { meshes: [mesh(3, 'new')], added: true }));
  const lift = new Map([[3, 3]]);
  ui.rerender(<Drain rendererRef={ref} geometry={geometry} lift={lift} moves={new Map([[3, [0, 3, 0]]])} />);
  ui.rerender(<Drain rendererRef={ref} geometry={geometry} lift={lift} />);
  assert.deepEqual(scene.drawn.map((drawn) => [drawn.name, height(drawn)]), [['wall', 0], ['new', 3]]);
});

it('ifcx-param#95 a preview does not outlive its file: an equal id of the next one is left alone', () => {
  const { scene, ref } = fakeRenderer();
  scene.appendToBatches([mesh(2, 'basin')]);
  const ui = renderCommits(<Drain rendererRef={ref} geometry={scene.drawn} />, () => 0);
  act(() => setMeshPreview(2, { meshes: [mesh(2, 'wide')], added: false }));
  assert.deepEqual(scene.drawn.map(({ name }) => name), ['wide']);
  // The file is closed, and the next one draws its entity 2 as an instance.
  scene.drawn = [];
  ui.rerender(<Drain rendererRef={ref} geometry={null} />);
  scene.instanced.add(2);
  scene.appendToBatches([mesh(1, 'wall')]);
  const next = [...scene.drawn];
  ui.rerender(<Drain rendererRef={ref} geometry={next} streaming />);
  act(() => setMeshPreview(2, null));
  ui.rerender(<Drain rendererRef={ref} geometry={next} />);
  assert.deepEqual([[...scene.instanced], scene.drawn.map(({ name }) => name)], [[2], ['wall']]);
});

it('ifcx-param#95 an edit or a deletion of a previewed entity is not undone when the preview ends', () => {
  const { scene, ref } = fakeRenderer();
  const geometry = [mesh(2, 'basin'), mesh(3, 'tap')];
  scene.appendToBatches(geometry);
  const ui = renderCommits(<Drain rendererRef={ref} geometry={geometry} />, () => 0);
  act(() => { for (const id of [2, 3]) setMeshPreview(id, { meshes: [mesh(id, 'wide')], added: false }); });
  // The drain of edits, before this one, has put new meshes for one and taken the other away.
  scene.removeMeshesForEntities([2, 3]);
  const edited = [mesh(2, 'edited')];
  scene.appendToBatches(edited);
  act(() => useMeshPreviews.setState({ previews: new Map() }));
  ui.rerender(<Drain rendererRef={ref} geometry={edited} version={1} />);
  assert.deepEqual(scene.drawn.map(({ name }) => name), ['edited']);
});

it('ifcx-param#95 the triangle counts are those of the preview, and those of the file again after it', () => {
  const { scene, device, pipeline } = appearanceInstanceScene([]);
  const renderer = { getGPUDevice: () => device, getPipeline: () => pipeline, getScene: () => scene, clearCaches() {}, requestRender() {} };
  const ref = { current: renderer as unknown as Renderer };
  setGlobalRendererRef(ref);
  const geometry = [mesh(1, 'wall'), mesh(2, 'basin'), mesh(2, 'basin tail')];
  scene.appendToBatches(geometry, device, pipeline, false);
  const counts = () => { const read = readSceneTriangleCounts(); return read && Object.fromEntries(read); };
  const preview = () => act(() => setMeshPreview(2, { meshes: [{ ...mesh(2, 'wide basin'), indices: new Uint32Array(9) }], added: false }));
  renderCommits(<Drain rendererRef={ref} geometry={geometry} />, () => 0);

  preview();
  assert.equal(counts(), null, 'the preview does not end a replay that still runs');
  act(() => setMeshPreview(2, null));
  scene.setTriangleCountReplayComplete(true);
  assert.deepEqual(counts(), { 1: 1, 2: 2 });
  preview();
  assert.deepEqual(counts(), { 1: 1, 2: 3 });
  act(() => setMeshPreview(2, null));
  assert.deepEqual(counts(), { 1: 1, 2: 2 });
});
