/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Refresh reads the files again and rebuilds the scene; the mark that a model's heights are ellipsoidal must survive it (#14679). */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, render } from '@/test/render.js';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { useViewerStore, type FederatedModel } from '@/store';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { useFileCommands, type FileCommands } from './useFileCommands.js';

let commands: FileCommands | null = null;
let openFile!: ReturnType<typeof useIfcLoader>['loadFile'];
function Host() {
  openFile = useIfcLoader().loadFile;
  commands = useFileCommands();
  return <>{commands.fileInputs}</>;
}

function model(id: string, loadedAt: number): FederatedModel {
  const name = `${id}.glb`;
  const getFile = async () => new File([buildTriangleGlb(loadedAt)], name, { type: 'model/gltf-binary' });
  return { id, name, loadedAt, visible: true, collapsed: false, idOffset: loadedAt * 1000, maxExpressId: 100,
    sourceHandle: { kind: 'file', name, getFile } } as unknown as FederatedModel;
}

/** One marked and tagged model with a suggested ground height, whose file on disk is now `fresh`. */
function markedModel(fresh: File) {
  useViewerStore.setState({
    models: new Map([['a', { ...model('a', 1), sourceHandle: { kind: 'file', name: 'a.glb', getFile: async () => fresh } as unknown as FileSystemFileHandle }]]),
    activeModelId: 'a', cesiumSourceModelId: 'a', cesiumHeightsAreEllipsoidal: true, cesiumEllipsoidalModelIds: new Set(['a']),
    cesiumTerrainHeight: 408.5, cesiumTerrainSaveHeight: 456.25,
    modelTags: new Map([['t', { id: 't', name: 'Survey', color: '#fff' }]]) as never, modelTagAssignments: new Map([['a', new Set(['t'])]]),
  });
}

afterEach(() => {
  cleanup();
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
});

for (const ids of [['a'], ['a', 'b']]) {
  it(`Refresh of ${ids.length} model(s) keeps the mark on the model that had it`, async () => {
    useViewerStore.setState({
      models: new Map(ids.map((id, i) => [id, model(id, i + 1)])), activeModelId: 'a',
      cesiumSourceModelId: 'a', cesiumHeightsAreEllipsoidal: true, cesiumEllipsoidalModelIds: new Set(['a']),
      modelTags: new Map([['t', { id: 't', name: 'Survey', color: '#fff' }]]) as never, modelTagAssignments: new Map([['a', new Set(['t'])]]),
    });
    render(<Host />);
    await act(async () => { await commands!.handleRefresh(); });
    const { models, cesiumEllipsoidalModelIds } = useViewerStore.getState();
    assert.equal(models.size, ids.length, 'every model came back');
    const first = [...models.values()].find((entry) => entry.name === 'a.glb');
    assert.ok(first);
    assert.deepEqual([...cesiumEllipsoidalModelIds], [first.id]);
    assert.deepEqual([...useViewerStore.getState().modelTagAssignments], [[first.id, new Set(['t'])]], 'and the tags');
    useViewerStore.getState().setCesiumSourceModelId(null);
    useViewerStore.getState().setCesiumSourceModelId(first.id);
    assert.equal(useViewerStore.getState().cesiumHeightsAreEllipsoidal, true);
  });
}

it('a refresh overtaken by another file leaves neither mark nor tags on that file', async () => {
  let reading!: () => void, goOn!: () => void;
  const started = new Promise<void>((done) => { reading = done; }), gate = new Promise<void>((done) => { goOn = done; });
  const fresh = new File([buildTriangleGlb(1)], 'a.glb', { type: 'model/gltf-binary' });
  const slice = fresh.slice.bind(fresh);
  fresh.slice = (...range) => {
    const part = slice(...range), read = part.arrayBuffer.bind(part);
    part.arrayBuffer = async () => { reading(); await gate; return read(); };
    return part;
  };
  markedModel(fresh);
  render(<Host />);
  await act(async () => {
    const refresh = commands!.handleRefresh();
    await started;
    await openFile(new File([buildTriangleGlb(2)], 'b.glb', { type: 'model/gltf-binary' })); // it takes the scene over
    goOn();
    await refresh;
  });
  const { models, cesiumEllipsoidalModelIds, modelTagAssignments } = useViewerStore.getState();
  assert.deepEqual([...models.values()].map((entry) => entry.name), ['b.glb']);
  assert.deepEqual([[...cesiumEllipsoidalModelIds], [...modelTagAssignments.keys()]], [[], []]);
});

it('a refused refresh keeps the open model with its mark and its suggested height', async () => {
  markedModel(new File(['<!DOCTYPE html><html><body>Not found</body></html>'], 'a.glb'));
  render(<Host />);
  await act(async () => { await commands!.handleRefresh(); });
  const { models, cesiumEllipsoidalModelIds, cesiumTerrainSaveHeight, cesiumHeightsAreEllipsoidal } = useViewerStore.getState();
  assert.deepEqual([...models.keys()], ['a'], 'the model stays open');
  assert.deepEqual([[...cesiumEllipsoidalModelIds], cesiumHeightsAreEllipsoidal, cesiumTerrainSaveHeight], [['a'], true, 456.25]);
});
