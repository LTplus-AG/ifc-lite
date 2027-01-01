/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { TransformNode, type Scene } from '@babylonjs/core';
import type { GeometryProcessor, MeshData } from '@ifc-lite/geometry';
import { batchWithVertexColors, disposeNode, type TriangleMaps } from './ifc-to-babylon.js';
import { streamModelMeshes } from './model-meshes.js';

export interface LoadedModel {
  root: TransformNode;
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
 * Each load draws under a node of its own. When `signal` stops it, the node
 * leaves the scene again and the result is `null`.
 */
export async function loadModel(
  scene: Scene,
  geometry: GeometryProcessor,
  bytes: Uint8Array,
  signal: AbortSignal,
  onBatch?: (meshes: MeshData[]) => void | Promise<void>,
): Promise<LoadedModel | null> {
  const meshes: MeshData[] = [];
  const batches = new TransformNode('batches', scene);
  try {
    for await (const batch of streamModelMeshes(geometry, bytes, { signal })) {
      if (signal.aborted) return null;
      for (const mesh of batch) meshes.push(mesh);
      batchWithVertexColors(batch, scene).root.parent = batches;
      await onBatch?.(batch);
    }
    if (signal.aborted) return null;

    const { root, triangleMaps } = batchWithVertexColors(meshes, scene);
    return { root, meshes, triangleMaps, partsByElement: groupByElement(meshes) };
  } finally {
    disposeNode(batches);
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
