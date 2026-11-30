/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The drain's queue listener outlives the render that subscribed it (until the next device recovery).
 * Made inside the hook it shared that render's scope and kept its `params` alive: the geometry of the
 * model shown at the last recovery stayed in memory across every reopen after it (lane L16 heap
 * snapshot: instanced shard listener -> hook scope -> params.geometry).
 */
import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { act, useRef, useState } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { render, cleanup } from '@/test/render.js';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { useInstancedShardDrain } from './useInstancedShardDrain.js';

const renderer = {
  getGPUDevice: () => ({}),
  getScene: () => ({ addInstancedShard: () => {}, getInstancedModelIndices: () => [] }),
  requestRender: () => {},
} as unknown as Renderer;

function Viewport({ epoch, geometry }: { epoch: number; geometry: MeshData[] | null }) {
  useInstancedShardDrain({
    rendererRef: useRef(renderer), isInitialized: true, gpuRecoveryEpoch: epoch, geometryKernel: 'exact', geometry,
    cameraFittedRef: useRef(false), cameraSnapshotRef: useRef(null),
    geometryBoundsRef: useRef({ min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } }),
    finalBoundsRefittedRef: useRef(false), lastFitPolicyKindRef: useRef(null), lastGeometryRef: useRef(null),
  });
  return null;
}

type Props = { epoch: number; geometry: MeshData[] | null };
let show: (props: Props) => void = () => { throw new Error('not mounted'); };
function Host() {
  const [props, setProps] = useState<Props>({ epoch: 0, geometry: null });
  show = setProps;
  return <Viewport {...props} />;
}

afterEach(() => { cleanup(); discardInstancedShards(); });

it('does not keep the geometry shown at a device recovery alive after the model is replaced', async () => {
  render(<Host />);
  const ref = ((): WeakRef<MeshData[]> => {
    const first: MeshData[] = [{ expressId: 1, positions: new Float32Array(3 * 1024), normals: new Float32Array(0), indices: new Uint32Array(0), color: [1, 1, 1, 1] }];
    act(() => show({ epoch: 0, geometry: first }));
    act(() => show({ epoch: 1, geometry: first })); // a device recovery re-subscribes the drain
    return new WeakRef(first);
  })();
  // A reopen: the next model, rendered twice so no fiber of the recovery render holds the old props.
  act(() => show({ epoch: 1, geometry: [] }));
  act(() => show({ epoch: 1, geometry: null }));
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  for (let i = 0; i < 10 && ref.deref(); i++) { await new Promise((resolve) => setTimeout(resolve, 0)); gc(); }
  assert.equal(ref.deref() === undefined, true, 'the drain listener holds no geometry of an earlier render');
});
