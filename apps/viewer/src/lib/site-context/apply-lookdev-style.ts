/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Live look-dev preset switcher for loaded site-context models.
 * Re-tints and re-uploads every loaded terrain, building, and parcel context
 * model directly from the user's event handler (no React useEffect needed),
 * and applies holistic preset lighting/draping behaviors.
 */

import { worldwideImageryAllowed } from './context-services';
import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { registerSiteContextCleanup } from './session-cleanup';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import type { LightingPresetId } from '@/lib/lighting-presets';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { isFeatureEnabled } from '@/lib/features';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { buildingColour, surfaceColour } from './context-materials';
import {
  hypsometricBandViewerMesh,
  hypsometricTerrainColor,
  resolveContextPalette,
  SITE_CONTEXT_MATERIALS,
  type ContextVisualStyle,
} from './context-lookdev';

/** Preserve un-banded base meshes, draped textured meshes, and imagery attribution per terrain model. */
const savedOriginalMeshes = new Map<string, MeshData[]>();
const savedDrapedMeshes = new Map<string, MeshData[]>();
const savedImageryMeta = new Map<string, NonNullable<SiteContextModelInfo['imagery']>>();
const managedStyledMeshArrays = new WeakSet<MeshData[]>();

interface PreShadowEnvironmentSnapshot {
  envPreset: LightingPresetId;
  envShadowsEnabled: boolean;
  envSunTimeEnabled: boolean;
  envSunTime: number;
  envSunAngle: number;
  envHardness: number;
  envSoftness: number;
  visualEnhancementsEnabled: boolean;
  contactShadingQuality: ReturnType<typeof useViewerStore.getState>['contactShadingQuality'];
}

let savedPreShadowEnv: PreShadowEnvironmentSnapshot | null = null;

function restoreShadowEnvironment(): void {
  if (!savedPreShadowEnv) return;
  const state = useViewerStore.getState();
  const restore = savedPreShadowEnv;
  savedPreShadowEnv = null;
  state.setEnvPreset(restore.envPreset);
  state.setEnvSunAngle(restore.envSunAngle);
  state.setEnvShadowsEnabled(restore.envShadowsEnabled);
  state.setEnvSunTimeEnabled(restore.envSunTimeEnabled);
  state.setEnvSunTime(restore.envSunTime);
  state.setEnvHardness(restore.envHardness);
  state.setEnvSoftness(restore.envSoftness);
  state.setVisualEnhancementsEnabled(restore.visualEnhancementsEnabled);
  state.setContactShadingQuality(restore.contactShadingQuality);
}

/** Release cached draped meshes and saved style state when a model leaves or the session resets. */
export function clearSavedSiteContextDrapes(modelId?: string): void {
  if (modelId) {
    savedOriginalMeshes.delete(modelId);
    savedDrapedMeshes.delete(modelId);
    savedImageryMeta.delete(modelId);
  } else {
    savedOriginalMeshes.clear();
    savedDrapedMeshes.clear();
    savedImageryMeta.clear();
    restoreShadowEnvironment();
  }
}

registerSiteContextCleanup('drapes', clearSavedSiteContextDrapes);

function isSkirtMesh(mesh: MeshData, anyHasUvs: boolean): boolean {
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

function stripTexture(mesh: MeshData, color: [number, number, number, number]): MeshData {
  const { textureRef: _ref, textureBitmap: _bmp, texture: _tex, ...rest } = mesh;
  return { ...rest, color };
}

/** Apply `style` immediately to all loaded site-context models and scene look-dev settings. */
export function applySiteContextVisualStyle(style: ContextVisualStyle): void {
  const state = useViewerStore.getState();
  const previousStyle = state.siteContextVisualStyle;
  state.setSiteContextVisualStyle(style);

  if (style === 'shadow-study' && previousStyle !== 'shadow-study') {
    if (!savedPreShadowEnv) {
      savedPreShadowEnv = {
        envPreset: state.envPreset,
        envShadowsEnabled: state.envShadowsEnabled,
        envSunTimeEnabled: state.envSunTimeEnabled,
        envSunTime: state.envSunTime,
        envSunAngle: state.envSunAngle,
        envHardness: state.envHardness,
        envSoftness: state.envSoftness,
        visualEnhancementsEnabled: state.visualEnhancementsEnabled,
        contactShadingQuality: state.contactShadingQuality,
      };
    }
    if (state.envPreset === 'default') state.setEnvPreset('daylight');
    state.setEnvShadowsEnabled(true);
    state.setEnvSunTimeEnabled(true);
    if (!state.envSunTimeEnabled) state.setEnvSunTime(15.5);
    state.setEnvHardness(1.35);
    state.setEnvSoftness(0.5);
    state.setVisualEnhancementsEnabled(true);
    if (state.contactShadingQuality === 'off') state.setContactShadingQuality('low');
  } else if (style !== 'shadow-study' && previousStyle === 'shadow-study' && savedPreShadowEnv) {
    restoreShadowEnvironment();
  }

  const palette = resolveContextPalette(style);
  const renderer = getGlobalRenderer();
  const indices = modelIndices(state.models);
  const terrainsToDrape: Array<{ modelId: string; isSwiss: boolean }> = [];

  for (const [modelId, info] of state.siteContextModels) {
    const model = state.models.get(modelId);
    const geometry = model?.geometryResult;
    if (!model || !geometry || geometry.meshes.length === 0) continue;

    const currentMeshes = geometry.meshes;
    const hasDraped = currentMeshes.some((m) => Boolean(m.textureRef || m.textureBitmap));
    if (!managedStyledMeshArrays.has(currentMeshes)) {
      savedOriginalMeshes.set(modelId, currentMeshes);
      if (hasDraped) savedDrapedMeshes.set(modelId, currentMeshes);
      else savedDrapedMeshes.delete(modelId);
    } else if (hasDraped) {
      savedDrapedMeshes.set(modelId, currentMeshes);
    }
    if (info.imagery) savedImageryMeta.set(modelId, info.imagery);

    const baseMeshes = info.kind === 'terrain' ? (savedOriginalMeshes.get(modelId) ?? currentMeshes) : currentMeshes;
    let imageryPatch: { hasPatch: boolean; value: SiteContextModelInfo['imagery'] } = { hasPatch: false, value: undefined };
    let nextMeshes: MeshData[];

    if (info.kind === 'terrain' && style === 'satellite-natural') {
      const cached = savedDrapedMeshes.get(modelId);
      if (cached && cached.length === baseMeshes.length) {
        nextMeshes = cached;
        if (!info.imagery && savedImageryMeta.has(modelId)) {
          imageryPatch = { hasPatch: true, value: savedImageryMeta.get(modelId) };
        }
      } else {
        const anyHasUvs = baseMeshes.some((m) => m.uvs !== undefined);
        nextMeshes = baseMeshes.map((mesh) => {
          const surface = surfaceColour(mesh.material, palette);
          if (surface) return stripTexture(mesh, surface);
          const base = isSkirtMesh(mesh, anyHasUvs) ? palette.skirt : palette.terrain;
          return { ...mesh, color: [base[0], base[1], base[2], base[3]] };
        });
        if (!hasDraped && !info.imagery && !model.terrainImagery && isFeatureEnabled('privacy.third-party')) {
          if (info.planBox) terrainsToDrape.push({ modelId, isSwiss: true });
          else if (model.spatialReference?.horizontal?.id && worldwideImageryAllowed()) terrainsToDrape.push({ modelId, isSwiss: false });
        }
      }
    } else if (info.kind === 'terrain') {
      if (info.imagery) imageryPatch = { hasPatch: true, value: undefined };
      const anyHasUvs = baseMeshes.some((m) => m.uvs !== undefined);
      const yRange = style === 'topographic-elevation' ? terrainYRange(baseMeshes, anyHasUvs) : null;
      const canBand = yRange !== null && yRange.maxY - yRange.minY > 0.5;
      nextMeshes = baseMeshes.flatMap((mesh) => {
        const surface = surfaceColour(mesh.material, palette);
        if (surface) return [stripTexture(mesh, surface)];
        const skirt = isSkirtMesh(mesh, anyHasUvs);
        if (skirt) {
          return [stripTexture(mesh, [palette.skirt[0], palette.skirt[1], palette.skirt[2], palette.skirt[3]])];
        }
        if (canBand && mesh.indices.length >= 12) {
          const banded = hypsometricBandViewerMesh(stripTexture(mesh, [palette.terrain[0], palette.terrain[1], palette.terrain[2], palette.terrain[3]]), yRange.minY, yRange.maxY);
          if (banded.length > 0) return banded;
        }
        const color: [number, number, number, number] = yRange
          ? hypsometricTerrainColor(meshMeanY(mesh), yRange.minY, yRange.maxY)
          : [palette.terrain[0], palette.terrain[1], palette.terrain[2], palette.terrain[3]];
        return [stripTexture(mesh, color)];
      });
    } else if (info.kind === 'buildings') {
      nextMeshes = currentMeshes.map((mesh) => ({ ...mesh, color: buildingColour(mesh, palette) }));
    } else if (info.kind === 'vegetation') {
      nextMeshes = currentMeshes.map((mesh) => ({
        ...mesh, color: surfaceColour(mesh.material, palette) ?? [...palette.vegetation],
      }));
    } else {
      // Parcel: first mesh per expressId is ribbon, subsequent mesh is dark casing.
      const seenParcel = new Set<number>();
      nextMeshes = currentMeshes.map((mesh) => {
        const isCasing = seenParcel.has(mesh.expressId);
        seenParcel.add(mesh.expressId);
        const base = isCasing ? palette.parcelCasing : palette.parcel;
        return { ...mesh, color: [base[0], base[1], base[2], base[3]] };
      });
    }

    managedStyledMeshArrays.add(nextMeshes);
    const nextGeometry = { ...geometry, meshes: nextMeshes };
    if (renderer?.isReady()) {
      const modelIndex = indices.get(modelId) ?? 0;
      const entityIds = [...new Set(nextMeshes.map((m) => m.expressId))];
      renderer.getScene().removeMeshesForEntities(entityIds);
      renderer.addMeshes(nextMeshes.map((m) => ({ ...m, modelIndex })), false);
      renderer.requestRender();
    }
    const latest = useViewerStore.getState();
    if (latest.geometryResult === geometry) latest.setGeometryResult(nextGeometry);
    latest.updateModel(modelId, { geometryResult: nextGeometry });
    if (imageryPatch.hasPatch) latest.updateSiteContextModel(modelId, { imagery: imageryPatch.value });
  }

  for (const target of terrainsToDrape) {
    if (target.isSwiss) {
      void import('./site-context-imagery')
        .then(({ drapeSiteContextTerrain }) => drapeSiteContextTerrain(target.modelId, { imagery: true }))
        .catch((err: unknown) => console.warn('[site-context] auto aerial drape skipped:', err));
    } else {
      void import('@/hooks/ingest/terrainImageryTiles')
        .then(({ drapeWorldwideSatelliteImagery }) => drapeWorldwideSatelliteImagery(target.modelId))
        .catch((err: unknown) => console.warn('[site-context] auto satellite drape skipped:', err));
    }
  }
}
