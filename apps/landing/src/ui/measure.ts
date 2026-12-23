/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcAPI } from '@ifc-lite/wasm';

export interface Measured {
  name: string;
  bytes: number;
  /** Milliseconds to find the entities, and to make the triangles. */
  read: number;
  mesh: number;
  entities: number;
  triangles: number;
  elements: number;
}

/** What this uses of the engine. */
export interface Engine {
  scanEntitiesFastBytes(bytes: Uint8Array): unknown[];
  buildPrePassOnce(bytes: Uint8Array): ReturnType<IfcAPI['buildPrePassOnce']>;
  processGeometryBatch(...args: Parameters<IfcAPI['processGeometryBatch']>): {
    readonly length: number;
    takeMesh(index: number): { readonly expressId: number; readonly indices: Uint32Array; free(): void } | undefined;
    free(): void;
  };
  clearPrePassCache(): void;
}

/** Reads a file and makes its triangles. Whatever happens, the engine gets its memory back. */
export function measure(api: Engine, bytes: Uint8Array, name: string): Measured {
  const start = performance.now();
  const entities = api.scanEntitiesFastBytes(bytes).length;
  const scanned = performance.now();
  let triangles = 0;
  const elements = new Set<number>();
  try {
    const pre = api.buildPrePassOnce(bytes);
    const [x, y, z] = pre.rtcOffset ?? [0, 0, 0];
    const meshes = api.processGeometryBatch(
      bytes, pre.jobs, pre.unitScale, x, y, z, pre.needsShift,
      pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
    );
    try {
      for (let i = 0; i < meshes.length; i += 1) {
        const mesh = meshes.takeMesh(i);
        if (!mesh) continue;
        try {
          triangles += mesh.indices.length / 3;
          elements.add(mesh.expressId);
        } finally {
          mesh.free();
        }
      }
    } finally {
      meshes.free();
    }
  } finally {
    api.clearPrePassCache();
  }
  return { name, bytes: bytes.length, read: scanned - start, mesh: performance.now() - scanned, entities, triangles, elements: elements.size };
}
