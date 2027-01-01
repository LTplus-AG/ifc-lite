/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  buildGeometryPrePass,
  decodeInstancedShard,
  GeometryProcessor,
  type CoordinateInfo,
  type MeshData,
} from '@ifc-lite/geometry';

/** A fallback box cannot recover missing parts or establish their length scale. */
export class ExportGeometryError extends Error {}

/** Force streaming even for small files. The sync path also returns flat meshes but never emits unitRefused. */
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

// unitRefused has no IDs or count. Only on partial refusal, recover the job
// classes from the same engine, without touching a caller's pre-pass cache.
export async function demeshUnitWarning(bytes: Uint8Array): Promise<string> {
  const diagnostic = new GeometryProcessor({ enableInstancing: false, preferNative: false });
  const reason = 'a project has an unusable length unit';
  const unknown = `DemeshSession could not count the elements omitted because ${reason}.`;
  try {
    await diagnostic.init();
    const api = diagnostic.getApi();
    if (!api) return unknown;
    const { jobs, projectUnits } = buildGeometryPrePass(api, bytes);
    if (!projectUnits) return unknown;

    // The wire columns contain only jobs outside class zero. The first
    // project can itself be the one refused, so account for its jobs too.
    const { jobIds, jobClasses, lengthScales } = projectUnits;
    const refused = (scale: number) => !Number.isFinite(scale) || scale <= 0;
    const omitted = new Set<number>();
    if (refused(lengthScales[0])) {
      for (let i = 0; i < jobs.length; i += 3) omitted.add(jobs[i]);
    }
    for (let i = 0; i < jobIds.length; i++) {
      if (refused(lengthScales[jobClasses[i]])) omitted.add(jobIds[i]);
      else omitted.delete(jobIds[i]);
    }
    return `DemeshSession omitted ${omitted.size} element${omitted.size === 1 ? '' : 's'} because ${reason}.`;
  } catch (error) {
    return `${unknown} (${String(error)})`;
  } finally {
    diagnostic.dispose();
  }
}
