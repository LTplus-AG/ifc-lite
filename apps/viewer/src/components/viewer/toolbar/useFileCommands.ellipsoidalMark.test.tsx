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
import { useFileCommands, type FileCommands } from './useFileCommands.js';

let commands: FileCommands | null = null;
function Host() {
  commands = useFileCommands();
  return <>{commands.fileInputs}</>;
}

function model(id: string, loadedAt: number): FederatedModel {
  const name = `${id}.glb`;
  const getFile = async () => new File([buildTriangleGlb(loadedAt)], name, { type: 'model/gltf-binary' });
  return { id, name, loadedAt, visible: true, collapsed: false, idOffset: loadedAt * 1000, maxExpressId: 100,
    sourceHandle: { kind: 'file', name, getFile } } as unknown as FederatedModel;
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
    });
    render(<Host />);
    await act(async () => { await commands!.handleRefresh(); });
    const { models, cesiumEllipsoidalModelIds } = useViewerStore.getState();
    assert.equal(models.size, ids.length, 'every model came back');
    const first = [...models.values()].find((entry) => entry.name === 'a.glb');
    assert.ok(first);
    assert.deepEqual([...cesiumEllipsoidalModelIds], [first.id]);
    useViewerStore.getState().setCesiumSourceModelId(null);
    useViewerStore.getState().setCesiumSourceModelId(first.id);
    assert.equal(useViewerStore.getState().cesiumHeightsAreEllipsoidal, true);
  });
}
