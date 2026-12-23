/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Moves that are recorded in the store but have not reached the shapes yet (#14803). The viewport applies them to
 * everything in its scene, ordinary meshes and GPU instances alike, so a clash run adds them to both. Shapes read
 * back from storage are left out: they hold no storey lift, and the run records them without one.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { meshIsResident } from '@/lib/geometry-backing/geometry-readback';
import { translatedMesh } from '@/lib/model-placement/placed-geometry';
import type { ViewerState } from '@/store';
import type { ReleasedExportContext } from '@/utils/instancedExport';

type Pending = ViewerState['pendingMeshTranslations'];

function moved(mesh: MeshData, pending: NonNullable<Pending>): MeshData {
  const delta = pending.get(mesh.expressId);
  return delta && meshIsResident(mesh) ? translatedMesh(mesh, delta) : mesh;
}

/** A model's meshes in memory where they will stand. */
export function withPendingMoves(meshes: MeshData[], pending: Pending): MeshData[] {
  return pending?.size ? meshes.map((mesh) => moved(mesh, pending)) : meshes;
}

/** The same for the instances `withInstancedMeshes` appended after the first `flatCount` meshes. */
export function withPendingInstanceMoves(meshes: MeshData[], flatCount: number, pending: Pending, context?: ReleasedExportContext): MeshData[] {
  if (!pending?.size) return meshes;
  const readBack = new Set(context?.prepared?.instanced);
  return meshes.map((mesh, i) => (i < flatCount || readBack.has(mesh) ? mesh : moved(mesh, pending)));
}
