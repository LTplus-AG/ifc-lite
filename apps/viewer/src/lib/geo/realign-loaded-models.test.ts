/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import type { NativeModelAdder } from '@/services/coordination-loader';
import { realignLoadedModels } from './realign-loaded-models';

const model = (id: string, idOffset: number) => ({
  id, name: id, visible: true, idOffset, maxExpressId: 100, loadedAt: idOffset, loadState: 'complete',
  sourceFile: new File(['ISO-10303-21;'], `${id}.ifc`),
}) as unknown as FederatedModel;

afterEach(() => useViewerStore.getState().clearAllModels());

it('a reload for alignment keeps the ellipsoidal mark of each model that comes back (#14679)', async () => {
  useViewerStore.setState({
    models: new Map([['a', model('a', 0)], ['b', model('b', 1000)], ['c', model('c', 2000)]]), activeModelId: 'a',
    cesiumSourceModelId: 'a', cesiumHeightsAreEllipsoidal: true, cesiumEllipsoidalModelIds: new Set(['a', 'c']),
  });
  const addModel = (async (_file: File, options: { modelId: string }) => {
    if (options.modelId === 'c') return null;
    useViewerStore.getState().addModel(model(options.modelId, options.modelId === 'a' ? 0 : 1000));
    return options.modelId;
  }) as unknown as NativeModelAdder;
  assert.deepEqual((await realignLoadedModels(addModel)).failed, ['c']);
  const { cesiumEllipsoidalModelIds, cesiumHeightsAreEllipsoidal } = useViewerStore.getState();
  assert.deepEqual([[...cesiumEllipsoidalModelIds], cesiumHeightsAreEllipsoidal], [['a'], true]);
});
