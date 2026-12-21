/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Honest building-pad terrain cutout: subtracts the anchor IFC model's 2D
 * plan footprint (+ clearance margin) from loaded site-context terrain meshes
 * using the exact Rust `clipContextTerrain` kernel without modifying any
 * vertical datum or model height.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { subtractTerrain, type TerrainTriangle } from './terrain-replacement-geometry';
import { clearSavedSiteContextDrapes } from './apply-lookdev-style';

function isSkirt(mesh: MeshData, anyHasUvs: boolean): boolean {
  return mesh.material?.roughness === 0.97 || (anyHasUvs && !mesh.uvs && !mesh.textureRef);
}

/** Build a 2-triangle viewer `(x, z)` footprint mask around `anchorModelId`. */
export function anchorFootprintMask(anchorModelId: string, marginMetres = 0.25): TerrainTriangle[] | null {
  const state = useViewerStore.getState();
  const anchor = state.models.get(anchorModelId);
  const bounds = anchor?.geometryResult?.coordinateInfo?.shiftedBounds;
  if (!bounds || !Number.isFinite(bounds.min.x) || !Number.isFinite(bounds.max.x)
    || !Number.isFinite(bounds.min.z) || !Number.isFinite(bounds.max.z)) {
    return null;
  }
  const renderer = getGlobalRenderer();
  const indices = modelIndices(state.models);
  const modelIndex = indices.get(anchorModelId) ?? 0;
  const tr = renderer?.isReady() ? (renderer.getScene().getModelTranslation?.(modelIndex) ?? [0, 0, 0]) : [0, 0, 0];
  const minX = bounds.min.x + tr[0] - marginMetres;
  const maxX = bounds.max.x + tr[0] + marginMetres;
  const minZ = bounds.min.z + tr[2] - marginMetres;
  const maxZ = bounds.max.z + tr[2] + marginMetres;
  if (!(maxX > minX) || !(maxZ > minZ)) return null;
  return [
    [[minX, minZ], [maxX, minZ], [maxX, maxZ]],
    [[minX, minZ], [maxX, maxZ], [minX, maxZ]],
  ];
}

/** Subtract the anchor model's footprint from every loaded site-context terrain model. */
export async function cutAnchorFootprintFromTerrain(anchorModelId: string, marginMetres = 0.25): Promise<boolean> {
  const mask = anchorFootprintMask(anchorModelId, marginMetres);
  if (!mask) return false;
  const state = useViewerStore.getState();
  const renderer = getGlobalRenderer();
  const indices = modelIndices(state.models);
  let cutAny = false;

  for (const [modelId, info] of state.siteContextModels) {
    if (info.kind !== 'terrain') continue;
    const model = state.models.get(modelId);
    const geometry = model?.geometryResult;
    if (!model || !geometry || geometry.meshes.length === 0) continue;

    const modelIndex = indices.get(modelId) ?? 0;
    const translation = renderer?.isReady()
      ? (renderer.getScene().getModelTranslation?.(modelIndex) ?? [0, 0, 0])
      : [0, 0, 0];
    const anyHasUvs = geometry.meshes.some((m) => m.uvs !== undefined);
    const prevPre = model.preAlignment;
    const nextMeshes: MeshData[] = [];
    const nextPrePositions: Float32Array[] = [];
    const nextPreNormals: Float32Array[] = [];
    const nextPreOrigins: Array<[number, number, number] | undefined> = [];
    const nextPreAabbs: Array<NonNullable<typeof prevPre>['geometryAabbs'][number]> = [];

    for (let i = 0; i < geometry.meshes.length; i += 1) {
      const mesh = geometry.meshes[i]!;
      const prePos = prevPre?.positions[i];
      const preNorm = prevPre?.normals[i];
      const preOrig = prevPre?.origins[i];
      const preAabb = prevPre?.geometryAabbs[i];
      if (isSkirt(mesh, anyHasUvs)) {
        nextMeshes.push(mesh);
        if (prevPre && prePos && preNorm) {
          nextPrePositions.push(prePos);
          nextPreNormals.push(preNorm);
          nextPreOrigins.push(preOrig);
          if (preAabb) nextPreAabbs.push(preAabb);
        }
        continue;
      }
      // Compute rigid federation delta so `preAlignment` stays index- and vertex-aligned for subsequent drapes.
      let dx = 0, dy = 0, dz = 0;
      if (prevPre && prePos && prePos.length >= 3 && mesh.positions.length >= 3) {
        dx = ((mesh.origin?.[0] ?? 0) + mesh.positions[0]!) - ((preOrig?.[0] ?? 0) + prePos[0]!);
        dy = ((mesh.origin?.[1] ?? 0) + mesh.positions[1]!) - ((preOrig?.[1] ?? 0) + prePos[1]!);
        dz = ((mesh.origin?.[2] ?? 0) + mesh.positions[2]!) - ((preOrig?.[2] ?? 0) + prePos[2]!);
      }
      // Detach texture channels for `subtractTerrain`, which preserves interpolated UVs.
      const { textureRef, textureBitmap, texture, ...plain } = mesh;
      const clipped = await subtractTerrain([plain], mask, translation);
      for (const out of clipped) {
        if (out.indices.length === 0) continue;
        nextMeshes.push({
          ...out,
          ...(textureRef !== undefined ? { textureRef } : {}),
          ...(textureBitmap !== undefined ? { textureBitmap } : {}),
          ...(texture !== undefined ? { texture } : {}),
        });
        if (prevPre) {
          nextPrePositions.push(out.positions);
          nextPreNormals.push(out.normals);
          nextPreOrigins.push([
            (out.origin?.[0] ?? 0) - dx,
            (out.origin?.[1] ?? 0) - dy,
            (out.origin?.[2] ?? 0) - dz,
          ]);
          if (preAabb) nextPreAabbs.push(preAabb);
        }
      }
    }

    const totalVertices = nextMeshes.reduce((n, m) => n + m.positions.length / 3, 0);
    const totalTriangles = nextMeshes.reduce((n, m) => n + m.indices.length / 3, 0);
    const nextGeometry = { ...geometry, meshes: nextMeshes, totalVertices, totalTriangles };
    const nextPreAlignment = prevPre && nextPrePositions.length === nextMeshes.length
      ? {
        ...prevPre,
        positions: nextPrePositions,
        normals: nextPreNormals,
        origins: nextPreOrigins,
        geometryAabbs: nextPreAabbs,
      }
      : undefined;

    if (renderer?.isReady()) {
      const entityIds = [...new Set(geometry.meshes.map((m) => m.expressId))];
      renderer.getScene().removeMeshesForEntities(entityIds);
      renderer.addMeshes(nextMeshes.map((m) => ({ ...m, modelIndex })), false);
      renderer.requestRender();
    }
    const latest = useViewerStore.getState();
    if (latest.geometryResult === geometry) latest.setGeometryResult(nextGeometry);
    latest.updateModel(modelId, {
      geometryResult: nextGeometry,
      ...(prevPre ? { preAlignment: nextPreAlignment } : {}),
    });
    clearSavedSiteContextDrapes(modelId);
    cutAny = true;
  }
  return cutAny;
}
