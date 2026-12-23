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
import { uploadTerrainReplacement } from './terrain-replacement-upload';
import {
  baselineTerrainForCut,
  reconcileTerrainReplacement,
  releaseTerrainReplacementForCut,
} from './terrain-replacement';
import { clearSavedSiteContextDrapes } from './apply-lookdev-style';

interface UncutSurface {
  indices: Uint32Array;
  vertices: number;
  /** The models with a pad in this mesh, and the margin around each. */
  pads: ReadonlyMap<string, number>;
}
/** The surface each cut mesh had before its cuts, found by the cut mesh's own index buffer.
 * That buffer stays the same when the mesh is recoloured, draped, moved or aligned again,
 * and the entry goes with it. The old vertices need no copy: they lead the cut mesh's. */
const surfaceBeforeCut = new WeakMap<Uint32Array, UncutSurface>();

/** A terrain mesh as it was before its pads were cut, in today's place and look; the mesh itself if it has none. */
function withoutPads(mesh: MeshData): MeshData {
  const before = surfaceBeforeCut.get(mesh.indices);
  if (!before) return mesh;
  return {
    ...mesh,
    indices: before.indices,
    positions: mesh.positions.subarray(0, before.vertices * 3),
    normals: mesh.normals.subarray(0, before.vertices * 3),
    ...(mesh.uvs ? { uvs: mesh.uvs.subarray(0, before.vertices * 2) } : {}),
  };
}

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

/**
 * Subtract the anchor model's footprint from every loaded site-context terrain model.
 * Each cut starts from the uncut surface and opens one pad under every model that has had
 * one cut, where that model is now. So the hole follows a model that was moved, and
 * cutting again never piles up vertices (#14742).
 */
export async function cutAnchorFootprintFromTerrain(anchorModelId: string, marginMetres = 0.25): Promise<boolean> {
  const mask = anchorFootprintMask(anchorModelId, marginMetres);
  if (!mask) return false;
  const state = useViewerStore.getState();
  const renderer = getGlobalRenderer();
  const indices = modelIndices(state.models);
  let cutAny = false;
  let needsReconcile = false;

  for (const [modelId, info] of state.siteContextModels) {
    if (info.kind !== 'terrain') continue;
    const model = state.models.get(modelId);
    const displayedGeometry = model?.geometryResult;
    if (!model || !displayedGeometry) continue;
    // Cut from the true baseline when a regional terrain replacement is active so
    // hiding or removing the regional overlay still restores its hole while keeping the pad cut.
    const base = baselineTerrainForCut(modelId, model);
    const geometry = base.geometry;
    if (!geometry || geometry.meshes.length === 0) continue;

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
      const shown = geometry.meshes[i]!;
      const mesh = withoutPads(shown);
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
      const pads = new Map([[anchorModelId, marginMetres]]);
      let clipped = await subtractTerrain([plain], mask, translation);
      for (const [padModelId, margin] of surfaceBeforeCut.get(shown.indices)?.pads ?? []) {
        const padMask = padModelId === anchorModelId ? null : anchorFootprintMask(padModelId, margin);
        if (!padMask) continue; // Cut above, or the model is gone.
        pads.set(padModelId, margin);
        clipped = await subtractTerrain(clipped, padMask, translation);
      }
      for (const out of clipped) {
        // A mesh the pad covers whole stays, without triangles, so the next cut can bring it back.
        surfaceBeforeCut.set(out.indices, { indices: mesh.indices, vertices: mesh.positions.length / 3, pads });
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
        continue;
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
    cutAny = true;
  }
  if (needsReconcile) await reconcileTerrainReplacement();
  return cutAny;
}
