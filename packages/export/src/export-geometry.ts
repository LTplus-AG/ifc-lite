/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { decodeInstancedShard, type CoordinateInfo, type GeometryProcessor, type MeshData } from '@ifc-lite/geometry';

/** A fallback box cannot recover missing parts or establish their length scale. */
export class ExportGeometryError extends Error {}

/** Both writers require flat meshes, even when the source is small enough for sync processing. */
export async function collectExportMeshes(
  gp: GeometryProcessor,
  bytes: Uint8Array,
  checkGeneration?: () => void,
) {
  const meshes: MeshData[] = [];
  let coordinateInfo: CoordinateInfo | undefined;
  let unitRefused = false;
  for await (const event of gp.processAdaptive(bytes, { sizeThreshold: 0 })) {
    checkGeneration?.();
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
  if (unitRefused && !meshes.some(m => m.indices.length >= 3)) {
    throw new ExportGeometryError('Cannot export geometry because the IFC length unit is unusable.');
  }
  return { meshes, coordinateInfo, unitRefused };
}
