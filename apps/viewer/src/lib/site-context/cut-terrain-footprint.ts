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
import { describeMissingFile } from '@/lib/missing-file';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { subtractTerrain, type TerrainTriangle } from './terrain-replacement-geometry';
import { uploadTerrainReplacement } from './terrain-replacement-upload';
import {
  baselineTerrainForCut,
  reconcileTerrainReplacement,
  releaseTerrainReplacementForCut,
} from './terrain-replacement';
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

/** How a pad cut went, terrain by terrain. All lists are empty when there was nothing to cut. */
export interface PadCutResult {
  /** Models of the terrains that were cut. */
  cut: string[];
  /** Terrains that could not be cut, and why. `missingFile`: a file of the app did not load, so another radius does not help. */
  refused: Array<{ modelId: string; reason: string; missingFile?: true }>;
  /** Terrains left alone because they, the building or the renderer changed while the cut ran. */
  skipped: string[];
}

/** A check that `modelId` still is the terrain it is now: the same geometry, in the same place. */
function watchTerrain(modelId: string): () => boolean {
  const look = () => {
    const state = useViewerStore.getState();
    const geometry = state.siteContextModels.get(modelId)?.kind === 'terrain' ? state.models.get(modelId)?.geometryResult : undefined;
    const renderer = getGlobalRenderer();
    const index = modelIndices(state.models).get(modelId) ?? 0;
    // Aligning models again writes new buffers and origins into the same meshes.
    return { geometry, meshes: geometry?.meshes.flatMap((mesh) => [mesh, mesh.positions, mesh.indices, ...(mesh.origin ?? [])]) ?? [],
      place: String(renderer?.isReady() ? renderer.getScene().getModelTranslation?.(index) ?? [0, 0, 0] : '') };
  };
  const before = look();
  return () => {
    const now = look();
    return now.geometry !== undefined && now.geometry === before.geometry && now.place === before.place
      && now.meshes.length === before.meshes.length && now.meshes.every((part, i) => part === before.meshes[i]);
  };
}

/**
 * Subtract the anchor model's footprint from every loaded site-context terrain model.
 * A terrain that cannot be cut does not keep the others from being cut (#14746).
 *
 * The clipper answers later, and the user can go on working until then. What changed meanwhile is
 * left alone; when it is the building, the whole cut ends without a word.
 */
export async function cutAnchorFootprintFromTerrain(anchorModelId: string, marginMetres = 0.25): Promise<PadCutResult> {
  const result: PadCutResult = { cut: [], refused: [], skipped: [] };
  const mask = anchorFootprintMask(anchorModelId, marginMetres);
  if (!mask) return result;
  const renderer = getGlobalRenderer();
  const anchorGeometry = useViewerStore.getState().models.get(anchorModelId)?.geometryResult;
  const anchorIsSame = () => useViewerStore.getState().models.get(anchorModelId)?.geometryResult === anchorGeometry
    && String(anchorFootprintMask(anchorModelId, marginMetres)) === String(mask);
  let needsReconcile = false;

  const cutTerrain = async (modelId: string, changed: () => boolean): Promise<void> => {
    const state = useViewerStore.getState();
    const indices = modelIndices(state.models);
    const model = state.models.get(modelId);
    const displayedGeometry = model?.geometryResult;
    if (!model || !displayedGeometry) return;
    // Cut from the true baseline when a regional terrain replacement is active so
    // hiding or removing the regional overlay still restores its hole while keeping the pad cut.
    const base = baselineTerrainForCut(modelId, model);
    const geometry = base.geometry;
    if (!geometry || geometry.meshes.length === 0) return;

    const modelIndex = indices.get(modelId) ?? 0;
    const translation = renderer?.isReady()
      ? (renderer.getScene().getModelTranslation?.(modelIndex) ?? [0, 0, 0])
      : [0, 0, 0];
    const anyHasUvs = geometry.meshes.some((m) => m.uvs !== undefined);
    const prevPre = base.preAlignment;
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

    // From here to the end nothing is awaited, so what is checked now still holds when it is stored.
    if (changed()) return;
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
      const uploaded = uploadTerrainReplacement(renderer, modelIndex, nextGeometry, displayedGeometry, geometry);
      if (!uploaded.ok) {
        const live = useViewerStore.getState();
        const liveInfo = live.siteContextModels.get(modelId);
        if (liveInfo && !liveInfo.issues.some((issue) => issue.code === 'terrain-cut-upload-refused' && issue.message === uploaded.message)) {
          live.updateSiteContextModel(modelId, {
            issues: [...liveInfo.issues, {
              code: 'terrain-cut-upload-refused', severity: 'warning', message: uploaded.message,
            }],
          });
        }
        if (uploaded.queued && base.hadReplacement) {
          releaseTerrainReplacementForCut(modelId, true);
          if (live.geometryResult === displayedGeometry) live.setGeometryResult(geometry);
          live.updateModel(modelId, {
            geometryResult: geometry,
            ...(base.preAlignment !== undefined || model.preAlignment !== undefined ? { preAlignment: base.preAlignment } : {}),
          });
        }
        result.refused.push({ modelId, reason: uploaded.message });
        return;
      }
      renderer.requestRender();
    }
    if (base.hadReplacement) {
      releaseTerrainReplacementForCut(modelId, false);
      needsReconcile = true;
    }
    const latest = useViewerStore.getState();
    if (latest.geometryResult === displayedGeometry || latest.geometryResult === geometry) latest.setGeometryResult(nextGeometry);
    latest.updateModel(modelId, {
      geometryResult: nextGeometry,
      ...(prevPre || model.preAlignment ? { preAlignment: nextPreAlignment } : {}),
    });
    clearSavedSiteContextDrapes(modelId);
    result.cut.push(modelId);
  };

  const { models, siteContextModels } = useViewerStore.getState();
  const terrains = [...siteContextModels]
    .filter(([modelId, info]) => info.kind === 'terrain' && models.get(modelId)?.geometryResult)
    .map(([modelId]) => ({ modelId, isSame: watchTerrain(modelId) }));
  for (const { modelId, isSame } of terrains) {
    const changed = () => {
      const now = getGlobalRenderer() !== renderer || !anchorIsSame() || !isSame();
      if (now && !result.skipped.includes(modelId)) result.skipped.push(modelId);
      return now;
    };
    if (changed()) continue;
    try {
      await cutTerrain(modelId, changed);
    } catch (error) {
      if (changed()) continue;
      console.warn('[site-context] building pad not cut:', error);
      const missing = describeMissingFile(error);
      result.refused.push(missing !== null ? { modelId, reason: missing, missingFile: true }
        : { modelId, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  if (needsReconcile) await reconcileTerrainReplacement();
  // Nobody needs to hear about a pad for a building that is somewhere else now, or gone.
  if (!anchorIsSame()) result.skipped.push(...result.refused.splice(0).map(({ modelId }) => modelId));
  return result;
}
