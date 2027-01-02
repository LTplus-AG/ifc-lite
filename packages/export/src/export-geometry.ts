/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  decodeInstancedShard,
  type CoordinateInfo,
  type GeometryProcessor,
  type MeshData,
} from '@ifc-lite/geometry';

/** A fallback box cannot recover missing parts or establish their length scale. */
export class ExportGeometryError extends Error {}

/** Force streaming even for small files. The sync path also returns flat meshes but never emits unitRefused. */
export async function collectExportMeshes(
  gp: GeometryProcessor,
  bytes: Uint8Array,
  session?: { shared: boolean; checkGeneration: () => void },
) {
  const meshes: MeshData[] = [];
  let coordinateInfo: CoordinateInfo | undefined;
  let unitRefused = false;
  try {
    // Only the worker pool packs repeated parts. Use the same processor's
    // main-thread stream for this export without changing other loads.
    const stream = session?.shared && gp.meshingSettings().enableInstancing
      ? gp.processStreaming(bytes)
      : gp.processAdaptive(bytes, { sizeThreshold: 0 });
    for await (const event of stream) {
      session?.checkGeneration();
      if (event.type === 'batch') {
        // Workers can send an empty IFNS shard even for a flat-only batch.
        if (event.instancedShards?.some(shard => decodeInstancedShard(shard).instances.length > 0)
          || event.gpuParametricBlobs?.length) {
          throw new ExportGeometryError(
            'Export requires flat meshes. Use new GeometryProcessor({ enableInstancing: false, gpuParametric: false }) or omit geometryProcessor.',
          );
        }
        for (const mesh of event.meshes) meshes.push(mesh);
        coordinateInfo = event.coordinateInfo ?? coordinateInfo;
      } else if (event.type === 'complete') {
        coordinateInfo = event.coordinateInfo;
      } else if (event.type === 'unitRefused') {
        // A different project in the same file may still supply usable geometry.
        unitRefused = true;
      }
    }
  } catch (cause) {
    // LOD1 must not substitute boxes for a project whose scale is unknown,
    // even if the stream fails before we can return the refusal flag.
    if (!unitRefused || cause instanceof ExportGeometryError) throw cause;
    // Destruction invalidates this operation even if a unit was also refused.
    session?.checkGeneration();
    throw new ExportGeometryError('Meshing failed after an IFC length unit was refused.', { cause });
  }
  if (unitRefused && !meshes.some(m => m.indices.length >= 3)) {
    throw new ExportGeometryError('Cannot export geometry because the IFC length unit is unusable.');
  }
  return { meshes, coordinateInfo, unitRefused };
}
