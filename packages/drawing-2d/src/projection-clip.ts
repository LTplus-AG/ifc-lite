/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import type { MeshOutline2D, SectionPlaneConfig } from './types.js';
import { type ProjectionBandDepths, classifyDepthRange, getViewDirectionForPlane, signedAxisDepth } from './projection-bands.js';
import { clipMeshToHalfSpace } from './half-space-clip.js';
import { worldBoundsOfMeshes } from './view-plane.js';

/** Clip in 3D BEFORE discarding depth in a projected footprint (#6615).
 * Origins and source buffers are preserved by the existing clipper. */
export function clipMeshToProjectionWindow(
  mesh: MeshData, plane: SectionPlaneConfig, minDepth: number, maxDepth: number,
): MeshData | null {
  if (!Number.isFinite(minDepth) || !Number.isFinite(maxDepth) || maxDepth <= minDepth) return null;
  const view = getViewDirectionForPlane(plane);
  const offset = (plane.customPlane?.distance ?? plane.position) * (plane.flipped ? 1 : -1);
  const far = clipMeshToHalfSpace(mesh, view, offset + maxDepth).mesh;
  if (!far) return null;
  return clipMeshToHalfSpace(far, { x: -view.x, y: -view.y, z: -view.z }, -offset - minDepth).mesh;
}

export function projectionBandMeshes(mesh: MeshData, plane: SectionPlaneConfig, below: number, above: number): MeshData[] {
  return [clipMeshToProjectionWindow(mesh, plane, 0, below),
    clipMeshToProjectionWindow(mesh, plane, -above, 0)].filter((m): m is MeshData => m !== null);
}

/**
 * How far a mesh reaches below and above a plan cut, when it straddles it and one band would
 * misclassify part of it (#12652); `null` otherwise.
 */
export function planCutReach(mesh: MeshData, plane: SectionPlaneConfig, depths: ProjectionBandDepths): ProjectionBandDepths | null {
  const bounds = worldBoundsOfMeshes([mesh]);
  if (!bounds) return null;
  const lo = signedAxisDepth(bounds.min.y, plane.position, plane.flipped);
  const hi = signedAxisDepth(bounds.max.y, plane.position, plane.flipped);
  if (classifyDepthRange(lo, hi, depths) !== 'spanning') return null;
  return { below: -Math.min(lo, hi), above: Math.max(lo, hi) };
}

/** Float32 slack on a vertex the clipper put on the cut, in metres. */
const CUT_SLACK = 1e-3;

/**
 * A mesh clipped at the cut reaches it only up to float32 rounding, which can put its extent
 * a hair across and band it `spanning`, drawn solid (#12652). Put the extent nearest the cut
 * exactly on it. Never moves the outline into another band.
 */
export function pinOutlineToCut(outline: MeshOutline2D, cut: number): MeshOutline2D {
  const nearMin = Math.abs(outline.axisMin - cut) <= Math.abs(outline.axisMax - cut);
  const near = nearMin ? outline.axisMin : outline.axisMax;
  if (Math.abs(near - cut) > CUT_SLACK) return outline;
  return nearMin ? { ...outline, axisMin: cut } : { ...outline, axisMax: cut };
}
