/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * An exact load under the global instance plan whose first arrivals are shards only (an all-instanced scene)
 * frames the camera while it streams, as the retained kernel and a first flat batch do. The fit is partial:
 * completion still refits the whole scene. Before, the exact kernel fitted at completion only, so such a scene
 * showed nothing framed until its stream ended.
 */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { useRef, type MutableRefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { render, cleanup } from '@/test/render.js';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { buildShardBytes } from '@/test/instanced-shard-fixture.js';
import { discardInstancedShards, enqueueInstancedShards, instancedShardGeneration } from '@/store/instancedShardQueue';
import { useInstancedShardDrain } from './useInstancedShardDrain.js';

const fits: unknown[] = [];
const camera = {
  fitBoundsAdaptive: (bounds: unknown) => { fits.push(bounds); return { kind: 'compact' as const }; },
  setSceneBounds: () => {}, setOrbitAnchorBounds: () => {},
  getPosition: () => ({ x: 0, y: 0, z: 10 }), getTarget: () => ({ x: 0, y: 0, z: 0 }),
};
const renderer = {
  getGPUDevice: () => ({}),
  getCamera: () => camera,
  getCanvas: () => null,
  getScene: () => ({
    addInstancedShard: () => {},
    getInstancedModelIndices: () => [0],
    hasKeyedTemplates: () => true,
    getInstancedEntityIds: () => [31],
    getInstancedEntityBounds: () => ({ min: { x: 10, y: 0, z: 0 }, max: { x: 11, y: 1, z: 1 } }),
  }),
  requestRender: () => {},
} as unknown as Renderer;

let refs: { fitted: MutableRefObject<boolean>; refitted: MutableRefObject<boolean> } | null = null;
function Viewport({ isStreaming }: { isStreaming: boolean }) {
  const models = useViewerStore((s) => s.models);
  const cameraFittedRef = useRef(false), finalBoundsRefittedRef = useRef(false);
  refs = { fitted: cameraFittedRef, refitted: finalBoundsRefittedRef };
  useInstancedShardDrain({
    rendererRef: useRef(renderer), isInitialized: true, gpuRecoveryEpoch: 0, geometryKernel: 'exact', geometry: [], isStreaming,
    modelIdToIndex: modelIndices(models),
    modelIdToOffset: new Map([...models].map(([id, model]) => [id, model.idOffset ?? 0])),
    cameraFittedRef, cameraSnapshotRef: useRef(null),
    geometryBoundsRef: useRef({ min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } }),
    finalBoundsRefittedRef, lastFitPolicyKindRef: useRef(null), lastGeometryRef: useRef(null),
  });
  return null;
}

const drainTask = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });

beforeEach(() => {
  fits.length = 0;
  useViewerStore.getState().clearAllModels();
  const offset = useViewerStore.getState().registerModelOffset('primary', 100);
  useViewerStore.setState(fixtureModels(fixtureModel('primary', { idOffset: offset })));
});
afterEach(() => { cleanup(); discardInstancedShards(); useViewerStore.getState().clearAllModels(); });

for (const isStreaming of [true, false]) {
  it(`exact plan, shard-only arrival ${isStreaming ? 'while streaming: partial fit, completion refit still pending' : 'after the stream: the completion fit'}`, async () => {
    render(<Viewport isStreaming={isStreaming} />);
    enqueueInstancedShards('primary', [buildShardBytes(31)], instancedShardGeneration());
    await drainTask();
    assert.equal(fits.length, 1, 'the camera framed the instanced bounds');
    assert.equal(refs?.fitted.current, true);
    assert.equal(refs?.refitted.current, !isStreaming, 'a streaming fit leaves the completion refit to finalize');
  });
}
