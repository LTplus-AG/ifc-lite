/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #11390: an exact plan load keeps its shard partial-fit camera on its first flat batch only while that fit is still
 * the one in force (a reset or another fit replaces the fit bounds), and only when the flat batch has bounds to widen
 * the scene to; otherwise the first flat batch resets and fits as before.
 */
import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { MutableRefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { fitInstanceOnlyBounds, keepShardPartialFit } from './streamingInstancedBounds.js';
import type { Bounds } from './streamingBounds.js';

const ref = <T>(current: T): MutableRefObject<T> => ({ current });
const flatMesh: MeshData = { expressId: 91, positions: Float32Array.of(20,0,0,21,0,0,20,1,0), normals: new Float32Array(9), indices: Uint32Array.of(0,1,2), color: [0.6,0.6,0.6,1] };
const empty: Bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } };

function viewport() {
  let sceneBounds: Bounds | null = null, anchor: Bounds | null = null;
  const camera = {
    fitBoundsAdaptive: () => ({ kind: 'compact' as const }),
    getProjectionMode: () => 'perspective' as const,
    getPosition: () => ({ x: 0, y: 0, z: 10 }), getTarget: () => ({ x: 0, y: 0, z: 0 }),
    setSceneBounds: (b: Bounds | null) => { sceneBounds = b; }, getSceneBounds: () => sceneBounds,
    setOrbitAnchorBounds: (b: Bounds | null) => { anchor = b; }, getOrbitAnchorBounds: () => anchor,
  };
  const renderer = {
    getCamera: () => camera, getCanvas: () => null,
    getScene: () => ({
      hasKeyedTemplates: () => true, getInstancedEntityIds: () => [31],
      getInstancedEntityBounds: () => ({ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }),
    }),
  } as unknown as Renderer;
  const refs = { cameraFittedRef: ref(false), finalBoundsRefittedRef: ref(false), geometryBoundsRef: ref<Bounds>(empty),
    cameraSnapshotRef: ref(null), lastFitPolicyKindRef: ref<'compact' | 'linear' | null>(null) };
  fitInstanceOnlyBounds({ renderer, ...refs, complete: false }); // the streaming partial fit
  const keep = (geometry: MeshData[], shiftedBounds: Bounds | undefined) => keepShardPartialFit({ renderer, ...refs,
    geometryKernel: 'exact', isStreaming: true, geometry, shiftedBounds });
  return { refs, keep, sceneBounds: () => sceneBounds };
}

it('#11390 keeps the partial fit and widens the scene bounds to the first flat batch, once', () => {
  const v = viewport();
  assert.equal(v.refs.cameraFittedRef.current, true);
  assert.equal(v.keep([flatMesh], empty), true, 'empty shiftedBounds fall back to the batch bounds');
  assert.equal(v.sceneBounds()?.max.x, 21);
  assert.equal(v.keep([flatMesh], empty), false, 'the mark is consumed');
});

it('#11390 a fit the load no longer holds is not kept (reset or refit replaced its bounds)', () => {
  const v = viewport();
  v.refs.geometryBoundsRef.current = { ...empty }; // e.g. a reset path that left cameraFittedRef set
  assert.equal(v.keep([flatMesh], empty), false);
});

it('#11390 a first flat batch without bounds resets as before instead of keeping stale bounds', () => {
  assert.equal(viewport().keep([], empty), false);
});
