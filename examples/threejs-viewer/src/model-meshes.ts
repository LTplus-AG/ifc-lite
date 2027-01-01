/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { GeometryProcessor, type CoordinateInfo, type MeshData } from '@ifc-lite/geometry';
import {
  geometryClassOf,
  isPlacedGeometryClass,
  selectModelMeshes,
} from '@ifc-lite/geometry/geometry-class';

/**
 * Create a processor that delivers every part as an ordinary mesh.
 *
 * By default the worker pool packs parts that repeat often into
 * `event.instancedShards`, and they are missing from `event.meshes`.
 * `enableInstancing: false` keeps them there, at the cost of more memory and
 * draw calls on models with many repeats.
 */
export function createGeometryProcessor(): GeometryProcessor {
  return new GeometryProcessor({ enableInstancing: false });
}

/** Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors. */
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

export interface StreamOptions {
  signal?: AbortSignal;
  /** Gets the frame of the model at the end: how far it was moved towards zero. */
  onCoordinateInfo?: (info: CoordinateInfo) => void;
}

/**
 * Stream the meshes of the model, ready to draw, in batches.
 *
 * Leaves out two kinds of shape that would cover the building:
 * - Type geometry: shapes of IFC type objects such as door or window types that
 *   have no place in the building. A file that holds only type geometry (a type
 *   library) still delivers its shapes, at the end.
 * - Rooms, zones, openings and virtual elements. To draw one of them, take it
 *   off the list `notBuilt`.
 *
 * `signal` stops the load and its workers.
 *
 * `positions` are relative to `mesh.origin`: render position = origin + position.
 */
export async function* streamModelMeshes(
  geometry: GeometryProcessor,
  bytes: Uint8Array,
  { signal, onCoordinateInfo }: StreamOptions = {},
): AsyncGenerator<MeshData[], void, undefined> {
  const typeGeometry: MeshData[] = [];
  let hasPlacedGeometry = false;

  for await (const event of geometry.processAdaptive(bytes, { signal })) {
    if (event.type === 'complete') onCoordinateInfo?.(event.coordinateInfo);
    if (event.type !== 'batch') continue;
    const visible: MeshData[] = [];
    for (const mesh of event.meshes) {
      if (!isPlacedGeometryClass(geometryClassOf(mesh))) {
        typeGeometry.push(mesh);
        continue;
      }
      hasPlacedGeometry = true;
      if (!notBuilt.includes(mesh.ifcType ?? '')) visible.push(mesh);
    }
    if (visible.length > 0) yield visible;
  }

  if (hasPlacedGeometry || signal?.aborted) return;
  const library = selectModelMeshes(typeGeometry);
  if (library.length > 0) yield library;
}
