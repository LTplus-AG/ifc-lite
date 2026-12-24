/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Colours of site-context terrain, and the elevation bands the Topo style splits a surface into. */

import type { MeshData } from '@ifc-lite/geometry';
import type { FederatedModel } from '@/store';
import { surfaceColour } from './context-materials';
import {
  hypsometricBandViewerMesh,
  hypsometricTerrainColor,
  resolveContextPalette,
  SITE_CONTEXT_MATERIALS,
  type ContextVisualStyle,
} from './context-lookdev';

export function isSkirtMesh(mesh: MeshData, anyHasUvs: boolean): boolean {
  return mesh.material?.roughness === SITE_CONTEXT_MATERIALS.skirt.roughness || (anyHasUvs && !mesh.uvs && !mesh.textureRef);
}

function meshMeanY(mesh: MeshData): number {
  const oy = mesh.origin ? mesh.origin[1] : 0;
  const p = mesh.positions;
  if (p.length < 3) return oy;
  let sum = 0;
  const count = Math.floor(p.length / 3);
  for (let i = 1; i < p.length; i += 3) sum += p[i]!;
  return oy + sum / count;
}

function terrainYRange(meshes: readonly MeshData[], anyHasUvs: boolean): { minY: number; maxY: number } {
  let minY = Infinity, maxY = -Infinity;
  for (const mesh of meshes) {
    if (isSkirtMesh(mesh, anyHasUvs)) continue;
    const oy = mesh.origin ? mesh.origin[1] : 0;
    const p = mesh.positions;
    for (let i = 1; i < p.length; i += 3) {
      const y = oy + p[i]!;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return Number.isFinite(minY) ? { minY, maxY } : { minY: 0, maxY: 0 };
}

/** How a mesh looked before an image was put on it. */
interface Undraped {
  color: MeshData['color'];
  /** From the texture coordinates of the image back to those of the terrain. */
  uvs: (image: Float32Array) => Float32Array;
}

/** By the reference to the image, which goes along through cuts, alignments and copies of the mesh. */
const undrapedBy = new WeakMap<NonNullable<MeshData['textureRef']>, Undraped>();

export function rememberUndraped(textureRef: NonNullable<MeshData['textureRef']>, undraped: Undraped): void {
  undrapedBy.set(textureRef, undraped);
}

/** `mesh` as it was before its image. A mesh without one is returned as it is; null when that is not known. */
export function undrapedMesh(mesh: MeshData): MeshData | null {
  if (!mesh.textureRef) return mesh;
  const undraped = undrapedBy.get(mesh.textureRef);
  return undraped ? stripTexture(mesh, undraped.color) : null;
}

/** `mesh` without its image. An image has texture coordinates of its own, and the next one starts from the terrain's (#14919). */
export function stripTexture(mesh: MeshData, color: [number, number, number, number]): MeshData {
  const { textureRef, textureBitmap: _bmp, texture: _tex, ...rest } = mesh;
  const undraped = textureRef && undrapedBy.get(textureRef);
  return { ...rest, ...(undraped && mesh.uvs ? { uvs: undraped.uvs(mesh.uvs) } : {}), color };
}

/** The index buffer of the surface each elevation band was split from, by the band's own. The entry goes with the band. */
const surfaceOfBand = new WeakMap<Uint32Array, { indices: Uint32Array }>();

/** What makes a mesh the same surface through styles, drapes and alignments: they all keep the index buffer. */
const surfaceOf = (mesh: MeshData): Uint32Array => surfaceOfBand.get(mesh.indices)?.indices ?? mesh.indices;

/** `meshes` with the bands of one surface joined again, and where each result stood in `meshes`.
 * Bands keep all the vertices of their surface, so the joined mesh has today's place. */
export function joinElevationBands(meshes: readonly MeshData[]): Array<{ mesh: MeshData; at: number }> {
  const joined = new Set<Uint32Array>();
  return meshes.flatMap((mesh, at) => {
    const indices = surfaceOf(mesh);
    if (indices === mesh.indices) return [{ mesh, at }];
    if (joined.has(indices)) return [];
    joined.add(indices);
    return [{ mesh: { ...mesh, indices }, at }];
  });
}

/** Terrain meshes in the colours of `style`, without a draped image. Topo splits a mesh into one per elevation band. */
export function terrainInStyle(meshes: readonly MeshData[], style: ContextVisualStyle): MeshData[] {
  const palette = resolveContextPalette(style);
  const anyHasUvs = meshes.some((m) => m.uvs !== undefined);
  const yRange = style === 'topographic-elevation' ? terrainYRange(meshes, anyHasUvs) : null;
  const canBand = yRange !== null && yRange.maxY - yRange.minY > 0.5;
  return meshes.flatMap((mesh) => {
    const surface = surfaceColour(mesh.material, palette);
    if (surface) return [stripTexture(mesh, surface)];
    const skirt = isSkirtMesh(mesh, anyHasUvs);
    if (skirt) {
      return [stripTexture(mesh, [palette.skirt[0], palette.skirt[1], palette.skirt[2], palette.skirt[3]])];
    }
    if (canBand && mesh.indices.length >= 12) {
      const banded = hypsometricBandViewerMesh(stripTexture(mesh, [palette.terrain[0], palette.terrain[1], palette.terrain[2], palette.terrain[3]]), yRange.minY, yRange.maxY);
      const whole = { indices: surfaceOf(mesh) };
      for (const band of banded) surfaceOfBand.set(band.indices, whole);
      if (banded.length > 0) return banded;
    }
    const color: [number, number, number, number] = yRange
      ? hypsometricTerrainColor(meshMeanY(mesh), yRange.minY, yRange.maxY)
      : [palette.terrain[0], palette.terrain[1], palette.terrain[2], palette.terrain[3]];
    return [stripTexture(mesh, color)];
  });
}

/** `snapshot` with its slots in the order of `after`. Aligning restores a model mesh by mesh, by
 * position in the list, and a style can join or split the meshes. */
export function snapshotForMeshes(
  snapshot: FederatedModel['preAlignment'], before: readonly MeshData[], after: readonly MeshData[],
): FederatedModel['preAlignment'] {
  if (!snapshot || snapshot.positions.length !== before.length) return snapshot;
  const slotOf = new Map(before.map((mesh, slot) => [surfaceOf(mesh), slot] as const).reverse());
  const slots = after.map((mesh) => slotOf.get(surfaceOf(mesh)));
  const known = slots.filter((slot) => slot !== undefined);
  if (known.length !== after.length || (known.length === before.length && known.every((slot, i) => slot === i))) return snapshot;
  return {
    ...snapshot,
    positions: known.map((slot) => snapshot.positions[slot]!),
    normals: known.map((slot) => snapshot.normals[slot]),
    origins: known.map((slot) => snapshot.origins[slot]),
    geometryAabbs: known.map((slot) => snapshot.geometryAabbs[slot]),
  };
}
