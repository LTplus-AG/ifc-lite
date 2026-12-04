/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import type { SectionPlaneConfig } from './types.js';
import { type ProjectionBandDepths, classifyDepthRange, getViewDirectionForPlane, signedAxisDepth } from './projection-bands.js';
import { clipMeshToHalfSpace } from './half-space-clip.js';
import { worldBoundsOfMeshes } from './view-plane.js';

/** A mesh clipped to one side of the plan cut, with the band that side draws in. */
export interface BandedMesh { mesh: MeshData; band: 'visible' | 'overhead' }

/** Keep the part of `mesh` with view depth at most (`'max'`) or at least (`'min'`) `depth`. */
function clipAtDepth(mesh: MeshData, plane: SectionPlaneConfig, bound: 'max' | 'min', depth: number): MeshData | null {
  const view = getViewDirectionForPlane(plane);
  const offset = (plane.customPlane?.distance ?? plane.position) * (plane.flipped ? 1 : -1);
  return bound === 'max'
    ? clipMeshToHalfSpace(mesh, view, offset + depth).mesh
    : clipMeshToHalfSpace(mesh, { x: -view.x, y: -view.y, z: -view.z }, -offset - depth).mesh;
}

/** Clip in 3D BEFORE discarding depth in a projected footprint (#6615).
 * Origins and source buffers are preserved by the existing clipper. */
export function clipMeshToProjectionWindow(
  mesh: MeshData, plane: SectionPlaneConfig, minDepth: number, maxDepth: number,
): MeshData | null {
  if (!Number.isFinite(minDepth) || !Number.isFinite(maxDepth) || maxDepth <= minDepth) return null;
  const far = clipAtDepth(mesh, plane, 'max', maxDepth);
  return far && clipAtDepth(far, plane, 'min', minDepth);
}

// A half's extent reaches the cut only up to float32 rounding, so its band comes from the side
// it was clipped to, not from that extent (#12652).
const banded = (below: MeshData | null, above: MeshData | null): BandedMesh[] => [
  ...(below ? [{ mesh: below, band: 'visible' as const }] : []),
  ...(above ? [{ mesh: above, band: 'overhead' as const }] : []),
];

export function projectionBandMeshes(mesh: MeshData, plane: SectionPlaneConfig, below: number, above: number): BandedMesh[] {
  return banded(clipMeshToProjectionWindow(mesh, plane, 0, below), clipMeshToProjectionWindow(mesh, plane, -above, 0));
}

/** Split a mesh at the cut alone, without truncating it by depth. */
export function splitMeshAtCut(mesh: MeshData, plane: SectionPlaneConfig): BandedMesh[] {
  return banded(clipAtDepth(mesh, plane, 'min', 0), clipAtDepth(mesh, plane, 'max', 0));
}

/** Whether a mesh's vertical extent straddles a plan cut, so one band would misclassify part of it (#12652). */
export function meshSpansPlanCut(mesh: MeshData, plane: SectionPlaneConfig, depths: ProjectionBandDepths): boolean {
  const bounds = worldBoundsOfMeshes([mesh]);
  if (!bounds) return false;
  const depth = (y: number) => signedAxisDepth(y, plane.position, plane.flipped);
  return classifyDepthRange(depth(bounds.min.y), depth(bounds.max.y), depths) === 'spanning';
}
