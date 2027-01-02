/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer, RenderOptions } from '@ifc-lite/renderer';
import type { FederatedModel } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import { getViewerState } from '@/store/viewerStoreHandle';
import { hasOpfsFlatEntity } from '@/services/opfs-cache/opfs-analysis-backing';
import { readStoredFlatMeshes } from '../geometry-backing/stored-flat-meshes';
import type { ViewerCameraSnapshot } from '../photoreal/photoreal-camera';
import { isPhotorealExcludedType } from '../photoreal/photoreal-merged-mesh';
import { PHOTOREAL_PRESETS, type PhotorealPresetId } from '../photoreal/photoreal-material-presets';
import { photorealMaterialParams } from '../photoreal/photoreal-materials';
import { photorealVisibility } from '../photoreal/photoreal-viewer-lookups';
import { manualSunDirection, type PhotorealSettings } from '../photoreal/photoreal-settings';
import { PHOTOREAL_DEFAULT_SUN } from '../photoreal/photoreal-sun';

/** Toward the light in world space, already rotated by the viewer. A post's shadow falls opposite. */
export function describeLight(
  camera: ViewerCameraSnapshot, options: RenderOptions, settings?: PhotorealSettings,
): string {
  const neutral = 'Preserve the source environment lighting.';
  if (settings?.environment === 'hdri' || (!settings && (options.environment?.diffuseIrradiance || options.environment?.sunIntensity === 0))) {
    return neutral;
  }
  const sun = settings?.sunSource === 'manual'
    ? manualSunDirection(settings.sunElevationDeg, settings.sunAzimuthDeg)
    : options.environment?.sunDirection ?? (settings ? PHOTOREAL_DEFAULT_SUN : undefined);
  if (!sun || sun[1] <= 0) return neutral;
  const { p, t, u } = camera;
  const fx = t.x - p.x, fy = t.y - p.y, fz = t.z - p.z;
  const rx = fy * u.z - fz * u.y, ry = fz * u.x - fx * u.z, rz = fx * u.y - fy * u.x;
  const lateral = (rx * sun[0] + ry * sun[1] + rz * sun[2]) / (Math.hypot(rx, ry, rz) * Math.hypot(...sun));
  if (!(Math.abs(lateral) > 0.25)) return neutral;
  return lateral > 0 ? 'Sunlight comes from camera right.' : 'Sunlight comes from camera left.';
}

/** Apply the same visibility rules to subject bounds and picked owners. */
export function isVisibleInView(id: number, options: RenderOptions): boolean {
  return !options.hiddenIds?.has(id) && (!options.isolatedIds || options.isolatedIds.has(id))
    && options.transparencyOverrides?.get(id) !== 0;
}

/** One rectangle pick per shot limits suggestions to on-screen owners. The picker may
 * use approximate bounds on large scenes. This is a reviewable legend, never a mask. */
export async function visibleOwners(renderer: Renderer, options: RenderOptions): Promise<Set<number> | null> {
  const canvas = renderer.getCanvas();
  let owners: Set<number>;
  try {
    owners = await renderer.pickRect(0, 0, canvas.clientWidth, canvas.clientHeight, options);
  } catch {
    // A readback failure cannot establish that the selection is outside the view.
    return null;
  }
  for (const id of owners) {
    if (!isVisibleInView(id, options)) owners.delete(id);
  }
  return owners;
}

export interface MaterialSuggestions {
  materials: string[];
  /** The stored shapes of a reopened model could not be read, so cues may be missing. */
  incomplete: boolean;
}

/**
 * Never extract or send names. A merged batch has no reliable per-face material.
 *
 * A model reopened from the browser's stored copy has its ordinary shapes there and not in the
 * scene (#14770). They are read once for the visible owners that need them, and not kept.
 */
export async function materialSuggestions(
  renderer: Renderer, owners: Set<number>, options: RenderOptions, signal: AbortSignal,
): Promise<MaterialSuggestions> {
  const scene = renderer.getScene();
  const visibility = photorealVisibility(options);
  const labels = new Set<PhotorealPresetId>();
  const suggest = (id: number, piece: MeshData, materialId = piece.materialId) => {
    if (piece.entityIds?.length || piece.geometryClass === 2
      || isPhotorealExcludedType(piece.ifcType || visibility.ownerType?.(id))) return;
    const preset = visibility.materialPreset?.({ expressId: id, materialId });
    if (!preset) return;
    const params = photorealMaterialParams({ color: piece.color, ...piece.material, preset });
    if (Boolean(PHOTOREAL_PRESETS[preset].transmissive) !== Boolean(params.transmissionWeight)) return;
    if (preset === 'metal' ? params.baseMetalness === 0 : params.baseMetalness > 0) return;
    labels.add(preset);
  };
  const { models } = getViewerState();
  /** Visible owners whose shapes are only in a stored copy, by their id in the model. */
  const stored = new Map<FederatedModel, Set<number>>();
  let remaining = 4096;
  for (const id of owners) {
    if (--remaining < 0) break;
    if (scene.getColorOverrides()?.has(id) || options.transparencyOverrides?.has(id)) continue;
    const pieces = scene.getMeshDataPieceList?.(id);
    if (pieces?.length) {
      for (const piece of pieces) if (piece.expressId === id) suggest(id, piece);
      continue;
    }
    const { modelId, expressId } = resolveEntityRef(id);
    const model = models.get(modelId);
    if (!model?.ifcDataStore || !hasOpfsFlatEntity(model.ifcDataStore, expressId)) continue;
    const ids = stored.get(model);
    if (ids) ids.add(expressId);
    else stored.set(model, new Set([expressId]));
  }
  let incomplete = false;
  for (const [model, ids] of stored) { // one after the other: only one copy is decoded at a time
    try {
      for (const piece of await readStoredFlatMeshes(model, { signal }) ?? []) {
        if (!ids.has(piece.expressId)) continue;
        // Stored ids are the model's own, that of the layer material too.
        suggest(toGlobalIdFromModels(models, model.id, piece.expressId), piece,
          piece.materialId === undefined ? undefined : toGlobalIdFromModels(models, model.id, piece.materialId));
      }
    } catch {
      signal.throwIfAborted();
      // swallow-ok: cues are optional and the panel says that they could not be checked. The error names the model, so it is not logged.
      incomplete = true;
    }
  }
  return { materials: [...labels].sort(), incomplete };
}
