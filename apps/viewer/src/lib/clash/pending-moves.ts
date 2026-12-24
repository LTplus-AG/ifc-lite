/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Moves that are recorded in the store but have not reached the shapes yet (#14803). The viewport applies them to
 * everything in its scene, ordinary meshes and GPU instances alike, so a clash run adds them to both. Instances read
 * back from storage are where the scene has them now and move with it (#14895). Released ordinary meshes are read at the
 * height the scene holds: of a waiting move they get the storey lift alone, as the scene cannot move them any more.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { meshIsResident } from '@/lib/geometry-backing/geometry-readback';
import { atLevel } from '@/lib/geometry-backing/stored-placement';
import { currentLevelYForModels } from '@/lib/level-arrival';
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

/** `context` with the released ordinary meshes at the applied storey lift, where the others will stand after a waiting switch. */
export function withAppliedLift<C extends ReleasedExportContext | undefined>(context: C, state: Pick<ViewerState, 'models' | 'appliedEntityLevelOffsets'>): C {
  if (!context?.prepared) return context;
  const { flat } = context.prepared, placed = atLevel([...flat.values()], currentLevelYForModels(state.models, state.appliedEntityLevelOffsets));
  return { ...context, prepared: { ...context.prepared, flat: new Map([...flat.keys()].map((mesh, i) => [mesh, placed[i]])) } };
}

/** The same for the instances `withInstancedMeshes` appended after the first `flatCount` meshes. */
export function withPendingInstanceMoves(meshes: MeshData[], flatCount: number, pending: Pending): MeshData[] {
  if (!pending?.size) return meshes;
  return meshes.map((mesh, i) => (i < flatCount ? mesh : moved(mesh, pending)));
}
