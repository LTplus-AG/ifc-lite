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
import { useViewerStore, type FederatedModel } from '@/store';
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
import { isSkirtMesh, joinElevationBands, snapshotForMeshes, terrainInStyle } from './terrain-style';
import { keepUncutTerrain, uncutTerrain, type GroundPiece, type Pad } from './uncut-terrain';

/** What is left of `pieces` around `pads`. One pad after the other: sent together, the ground between them would go along. */
async function cutPieces(pieces: readonly GroundPiece[], pads: Iterable<Pad>, translation: readonly number[]): Promise<GroundPiece[]> {
  const masks = [...pads].map(({ mask }) => mask);
  const anyHasUvs = pieces.some(({ mesh }) => mesh.uvs !== undefined);
  const out: GroundPiece[] = [];
  for (const piece of pieces) {
    if (isSkirtMesh(piece.mesh, anyHasUvs)) { out.push(piece); continue; }
    // Detach texture channels for `subtractTerrain`, which preserves interpolated UVs.
    const { textureRef, textureBitmap, texture, ...plain } = piece.mesh;
    const reached = masks.filter((mask) => reaches(piece.mesh, mask, translation));
    if (!reached.length) {
      // It keeps its buffers, but what `subtractTerrain` refuses is refused here too.
      await subtractTerrain([plain], masks[0] ?? [], translation);
      out.push(piece);
      continue;
    }
    let left: MeshData[] = [plain];
    for (const mask of reached) left = (await subtractTerrain(left, mask, translation)).filter((mesh) => mesh.indices.length > 0);
    for (const mesh of left) {
      out.push({ ...piece, whole: false, mesh: {
        ...mesh,
        ...(textureRef !== undefined ? { textureRef } : {}),
        ...(textureBitmap !== undefined ? { textureBitmap } : {}),
        ...(texture !== undefined ? { texture } : {}),
      } });
    }
  }
  return out;
}

/** Whether the plan boxes of `mesh` and `mask` overlap. */
function reaches(mesh: MeshData, mask: readonly TerrainTriangle[], translation: readonly number[]): boolean {
  return [0, 2].every((axis) => {
    const offset = (mesh.origin?.[axis] ?? 0) + translation[axis]!;
    let min = Infinity, max = -Infinity;
    for (let i = axis; i < mesh.positions.length; i += 3) { min = Math.min(min, mesh.positions[i]! + offset); max = Math.max(max, mesh.positions[i]! + offset); }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return true; // Not known, so the cut has to look at it, and refuses it.
    const side = mask.flat().map((point) => point[axis / 2]!);
    return Math.max(...side) > min && Math.min(...side) < max;
  });
}

type Vec3 = [number, number, number];
type PreAlignment = FederatedModel['preAlignment'];

/** From a mesh before the alignment to the same mesh today. Terrain is only moved by it, not turned. */
function shiftSince(mesh: MeshData, snapshot: NonNullable<PreAlignment>, slot: number): Vec3 | undefined {
  const before = snapshot.positions[slot];
  if (!before || before.length < 3 || mesh.positions.length < 3) return undefined;
  return [0, 1, 2].map((axis) => ((mesh.origin?.[axis] ?? 0) + mesh.positions[axis]!) - ((snapshot.origins[slot]?.[axis] ?? 0) + before[axis]!)) as Vec3;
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
 * Each cut starts from the uncut ground and makes the pads of all buildings again where they are
 * now, so the old hole of one that moved closes (#14745).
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

  const cutTerrain = async (modelId: string, changed: (also?: () => boolean) => boolean): Promise<void> => {
    const state = useViewerStore.getState();
    const indices = modelIndices(state.models);
    const model = state.models.get(modelId);
    const displayedGeometry = model?.geometryResult;
    if (!model || !displayedGeometry) return;
    // Cut from the true baseline when a regional terrain replacement is active so
    // hiding or removing the regional overlay still restores its hole while keeping the pad cut.
    const base = baselineTerrainForCut(modelId, model);
    const geometry = base.geometry;
    if (!geometry) return;
    const style = state.siteContextVisualStyle;
    // Topo shows one surface as a mesh per elevation band. The cut is made in the whole surface (#14745).
    const joined = joinElevationBands(geometry.meshes);
    const surfaces = joined.map(({ mesh }) => mesh);
    const kept = uncutTerrain(modelId, surfaces, geometry.coordinateInfo, style);
    if (!kept && !surfaces.length) return;

    const modelIndex = indices.get(modelId) ?? 0;
    const translation = renderer?.isReady()
      ? (renderer.getScene().getModelTranslation?.(modelIndex) ?? [0, 0, 0])
      : [0, 0, 0];
    const today = kept?.today ?? surfaces.map((mesh, shown): GroundPiece => ({ mesh, shown, piece: shown, whole: true }));
    // Every pad follows its building; a building without a footprint at the moment keeps the pad it has.
    const pads = new Map<string, Pad>();
    for (const [id, pad] of kept?.pads ?? []) {
      if (id !== anchorModelId && state.models.has(id)) pads.set(id, { ...pad, mask: anchorFootprintMask(id, pad.marginMetres) ?? pad.mask });
    }
    const buildingMoved = () => [...pads].some(([id, { marginMetres: margin, mask: used }]) => !useViewerStore.getState().models.has(id)
      || String(anchorFootprintMask(id, margin) ?? used) !== String(used));
    const ownPad: Pad = { marginMetres, mask };
    const allPads = new Map([...pads, [anchorModelId, ownPad]]);
    const prevPre = base.preAlignment;
    const slotOf = (shown: number) => (prevPre?.positions.length === geometry.meshes.length ? joined[shown]!.at : shown);
    const shifts = surfaces.map((mesh, shown) => (prevPre ? shiftSince(mesh, prevPre, slotOf(shown)) : undefined));
    const shift = shifts.find((known) => known !== undefined) ?? kept?.shift ?? [0, 0, 0];
    /** `preAlignment` in step with the cut surfaces, for later alignments and drapes. */
    const preAlignmentOf = (cut: readonly GroundPiece[]): PreAlignment => {
      if (!prevPre) return undefined;
      const next: NonNullable<PreAlignment> = { ...prevPre, positions: [], normals: [], origins: [], geometryAabbs: [] };
      for (const { mesh, shown } of cut) {
        const slot = shown === undefined ? undefined : slotOf(shown);
        const asShown = slot !== undefined && mesh === surfaces[shown!] && prevPre.positions[slot] !== undefined;
        const [dx, dy, dz] = (shown === undefined ? undefined : shifts[shown]) ?? shift;
        next.positions.push(asShown ? prevPre.positions[slot]! : mesh.positions);
        next.normals.push(asShown ? prevPre.normals[slot] : mesh.normals);
        next.origins.push(asShown ? prevPre.origins[slot]
          : [(mesh.origin?.[0] ?? 0) - dx, (mesh.origin?.[1] ?? 0) - dy, (mesh.origin?.[2] ?? 0) - dz]);
        next.geometryAabbs.push(slot === undefined ? undefined : prevPre.geometryAabbs[slot]);
      }
      return next;
    };

    /** Put the cut ground into the scene and the store. `again`: refused, and there is another way to try. */
    const show = (cut: readonly GroundPiece[], isLast: boolean): 'shown' | 'refused' | 'again' => {
      const cutMeshes = cut.map(({ mesh }) => mesh);
      const draped = cutMeshes.some((mesh) => mesh.textureRef || mesh.textureBitmap || mesh.texture);
      const nextMeshes = style === 'topographic-elevation' && !draped ? terrainInStyle(cutMeshes, style) : cutMeshes;
      const totalVertices = cutMeshes.reduce((n, m) => n + m.positions.length / 3, 0);
      const totalTriangles = cutMeshes.reduce((n, m) => n + m.indices.length / 3, 0);
      const nextGeometry = { ...geometry, meshes: nextMeshes, totalVertices, totalTriangles };
      if (renderer?.isReady()) {
        const uploaded = uploadTerrainReplacement(renderer, modelIndex, nextGeometry, displayedGeometry, geometry);
        if (!uploaded.ok) {
          if (!uploaded.queued && !isLast) return 'again';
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
            if (live.geometryResult === displayedGeometry) live.setGeometryResult(modelId, geometry);
            live.updateModel(modelId, {
              geometryResult: geometry,
              ...(base.preAlignment !== undefined || model.preAlignment !== undefined ? { preAlignment: base.preAlignment } : {}),
            });
          }
          result.refused.push({ modelId, reason: uploaded.message });
          return 'refused';
        }
        renderer.requestRender();
      }
      if (base.hadReplacement) {
        releaseTerrainReplacementForCut(modelId, false);
        needsReconcile = true;
      }
      const latest = useViewerStore.getState();
      if (latest.geometryResult === displayedGeometry || latest.geometryResult === geometry) latest.setGeometryResult(modelId, nextGeometry);
      latest.updateModel(modelId, {
        geometryResult: nextGeometry,
        ...(prevPre || model.preAlignment ? { preAlignment: snapshotForMeshes(preAlignmentOf(cut), cutMeshes, nextMeshes) } : {}),
      });
      clearSavedSiteContextDrapes(modelId);
      result.cut.push(modelId);
      return 'shown';
    };

    // All pads into the uncut ground. If that is too much, this pad into the ground as it is, holes and all.
    // Where a pad covered everything there is no such ground, and cutting nothing must not count as a cut.
    const hasUvs = kept?.uncut.some(({ mesh }) => mesh.uvs !== undefined) ?? false;
    const groundIsLeft = !kept || today.some(({ mesh }) => !isSkirtMesh(mesh, hasUvs));
    const ways = [
      ...(kept ? [{ ground: kept.uncut, cuts: [...allPads.values()] }] : []),
      ...(groundIsLeft ? [{ ground: today, cuts: [ownPad] }] : []),
    ];
    for (const [attempt, { ground, cuts }] of ways.entries()) {
      const isLast = attempt === ways.length - 1;
      let cut: GroundPiece[];
      try {
        cut = await cutPieces(ground, cuts, translation);
      } catch (error) {
        if (isLast) throw error;
        console.warn('[site-context] building pads not cut from the uncut ground:', error);
        continue;
      }
      // From here to the end nothing is awaited, so what is checked now still holds when it is stored.
      if (changed(buildingMoved)) return;
      const outcome = show(cut, isLast);
      if (outcome === 'shown') keepUncutTerrain(modelId, kept?.uncut ?? today, cut, allPads, geometry.coordinateInfo, shift);
      if (outcome !== 'again') return;
    }
  };

  const { models, siteContextModels } = useViewerStore.getState();
  const terrains = [...siteContextModels]
    .filter(([modelId, info]) => info.kind === 'terrain' && models.get(modelId)?.geometryResult)
    .map(([modelId]) => ({ modelId, isSame: watchTerrain(modelId) }));
  for (const { modelId, isSame } of terrains) {
    const changed = (also = () => false) => {
      const now = getGlobalRenderer() !== renderer || !anchorIsSame() || !isSame() || also();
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
