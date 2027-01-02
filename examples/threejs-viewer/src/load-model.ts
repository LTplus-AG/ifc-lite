/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as THREE from 'three';
import type { GeometryProcessor, MeshData } from '@ifc-lite/geometry';
import { batchWithVertexColors, disposeGroup, type TriangleMaps } from './ifc-to-threejs.js';
import { streamModelMeshes } from './model-meshes.js';

export interface LoadedModel {
  root: THREE.Group;
  meshes: MeshData[];
  triangleMaps: TriangleMaps;
  partsByElement: Map<number, MeshData[]>;
}

/**
 * One load at a time, and the last one wins: a new call stops the load before it
 * and waits until that one has ended. Without this, the parts of two models end
 * up in one scene.
 */
export function latestOnly<T>(
  load: (input: T, signal: AbortSignal) => Promise<void>,
): (input: T) => Promise<void> {
  let current = new AbortController();
  let running: Promise<void> = Promise.resolve();
  return (input) => {
    current.abort();
    const { signal } = (current = new AbortController());
    const run = async () => { if (!signal.aborted) await load(input, signal); };
    running = running.then(run, run);
    return running;
  };
}

/**
 * Show a model batch by batch, then replace the batches with one merged building.
 *
 * Each load draws into a group of its own. When `signal` stops it, the group
 * leaves the scene again and the result is `null`.
 */
export async function loadModel(
  scene: THREE.Scene,
  geometry: GeometryProcessor,
  bytes: Uint8Array,
  signal: AbortSignal,
  onBatch?: (meshes: MeshData[]) => void,
): Promise<LoadedModel | null> {
  const meshes: MeshData[] = [];
  const batches = new THREE.Group();
  scene.add(batches);
  try {
    for await (const batch of streamModelMeshes(geometry, bytes, { signal })) {
      if (signal.aborted) return null;
      for (const mesh of batch) meshes.push(mesh);
      batches.add(batchWithVertexColors(batch).group);
      onBatch?.(batch);
    }
    if (signal.aborted) return null;

    const { group: root, triangleMaps } = batchWithVertexColors(meshes);
    scene.add(root);
    return { root, meshes, triangleMaps, partsByElement: groupByElement(meshes) };
  } finally {
    scene.remove(batches);
    disposeGroup(batches);
  }
}

/** All parts of every element. One element can have several, for example one per material. */
function groupByElement(meshes: MeshData[]): Map<number, MeshData[]> {
  const parts = new Map<number, MeshData[]>();
  for (const mesh of meshes) {
    const known = parts.get(mesh.expressId);
    if (known) known.push(mesh);
    else parts.set(mesh.expressId, [mesh]);
  }
  return parts;
}
