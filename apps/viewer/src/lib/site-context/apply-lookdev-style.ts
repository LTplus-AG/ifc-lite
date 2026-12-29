/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Live look-dev preset switcher for loaded site-context models.
 * Re-tints and re-uploads every loaded terrain, building, and parcel context
 * model directly from the user's event handler (no React useEffect needed),
 * and applies holistic preset lighting/draping behaviors.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { toast } from '@/components/ui/toast';
import { registerSiteContextCleanup } from './session-cleanup';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import type { LightingPresetId } from '@/lib/lighting-presets';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { resolve as translate } from '@/i18n/registry';
import { isFeatureEnabled } from '@/lib/features';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { hasOwnImage } from '@/lib/terrain-imagery/official-imagery';
import { buildingColour, surfaceColour } from './context-materials';
import { resolveContextPalette, type ContextVisualStyle } from './context-lookdev';
import { baselineTerrainForCut, reconcileTerrainReplacement, releaseTerrainReplacementForCut } from './terrain-replacement';
import { isSkirtMesh, joinElevationBands, snapshotForMeshes, terrainInStyle } from './terrain-style';
import { stripTexture } from './terrain-undraped';
import { forgetCoveredImages } from './uncut-terrain';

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

/** Drop a cached official credit once a user image replaces it, without touching saved base meshes. */
export function clearSavedSiteContextImagery(modelId: string): void {
  savedImageryMeta.delete(modelId);
}

registerSiteContextCleanup('drapes', clearSavedSiteContextDrapes);

const drapingForStyle = new Map<string, Promise<void>>();

/**
 * Drape the official aerial images on a worldwide terrain that the Natural style shows, also one that
 * loads while it is selected. The one way to them, so that every caller gets the same clean-up when
 * the style changes or the terrain goes; a second call while one runs joins it.
 */
export function drapeWorldwideTerrainForStyle(modelId: string): Promise<void> {
  const running = drapingForStyle.get(modelId);
  if (running) return running;
  const run = drapeOfficialImagesWhileNatural(modelId).finally(() => drapingForStyle.delete(modelId));
  drapingForStyle.set(modelId, run);
  return run;
}

async function drapeOfficialImagesWhileNatural(modelId: string): Promise<void> {
  const state = useViewerStore.getState;
  const wanted = () => {
    const current = state();
    const model = current.models.get(modelId);
    return current.siteContextVisualStyle === 'satellite-natural'
      && model !== undefined
      && !hasOwnImage(model.terrainImagery)
      && isFeatureEnabled('privacy.third-party');
  };
  let failure: string | null = null;
  let none = false;
  try {
    // Again when the terrain changed meanwhile, such as by a style picked and dropped.
    for (let attempt = 0; attempt < 3 && wanted(); attempt += 1) {
      const { drapeOfficialAerialImages } = await import('@/hooks/ingest/officialAerialImages');
      const result = await drapeOfficialAerialImages(modelId, wanted);
      if (result === 'changed') continue;
      if (result === 'none') none = true;
      else if (result !== 'draped') failure = result.failure;
      break;
    }
  } catch (error) {
    console.error('[site-context] aerial images failed:', error);
    failure = error instanceof Error ? error.message : String(error);
  }
  if (none && wanted()) toast.info(translate('terrainImagery.failure.noOfficialImages'));
  if (failure && wanted()) toast.error(failure);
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
  let underRegional = false;

  for (const [modelId, info] of state.siteContextModels) {
    const model = state.models.get(modelId);
    const displayed = model?.geometryResult;
    if (!model || !displayed) continue;
    // The whole terrain is coloured, not what a regional one on top leaves of it. That is taken out again below.
    const base = baselineTerrainForCut(modelId, model);
    const geometry = base.geometry;
    const imagesOff = info.kind === 'terrain' && style !== 'satellite-natural';
    if (imagesOff) forgetCoveredImages(modelId);
    if (!geometry || geometry.meshes.length === 0) {
      // A pad covers all of it. Its image is switched off all the same.
      if (imagesOff && geometry && info.imagery) state.updateSiteContextModel(modelId, { imagery: undefined });
      continue;
    }

    const currentMeshes = geometry.meshes;
    const hasDraped = currentMeshes.some((m) => Boolean(m.textureRef || m.textureBitmap));
    if (!managedStyledMeshArrays.has(currentMeshes)) {
      savedOriginalMeshes.set(modelId, hasDraped ? currentMeshes : joinElevationBands(currentMeshes).map(({ mesh }) => mesh));
      if (hasDraped) savedDrapedMeshes.set(modelId, currentMeshes);
      else savedDrapedMeshes.delete(modelId);
    } else if (hasDraped) {
      savedDrapedMeshes.set(modelId, currentMeshes);
    }
    if (hasOwnImage(model.terrainImagery)) savedImageryMeta.delete(modelId);
    else if (info.imagery) savedImageryMeta.set(modelId, info.imagery);

    const baseMeshes = info.kind === 'terrain' ? (savedOriginalMeshes.get(modelId) ?? currentMeshes) : currentMeshes;
    let imageryPatch: { hasPatch: boolean; value: SiteContextModelInfo['imagery'] } = { hasPatch: false, value: undefined };
    let nextMeshes: MeshData[];

    if (info.kind === 'terrain' && style === 'satellite-natural') {
      const cached = savedDrapedMeshes.get(modelId);
      if (cached && cached.length === baseMeshes.length) {
        nextMeshes = cached;
        if (!info.imagery && !hasOwnImage(model.terrainImagery) && savedImageryMeta.has(modelId)) {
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
        if (!hasDraped && !info.imagery && isFeatureEnabled('privacy.third-party')) {
          if (info.planBox) {
            if (!model.terrainImagery) terrainsToDrape.push({ modelId, isSwiss: true });
          } else if (model.spatialReference?.horizontal?.id && !hasOwnImage(model.terrainImagery)) terrainsToDrape.push({ modelId, isSwiss: false });
        }
      }
    } else if (info.kind === 'terrain') {
      if (info.imagery) imageryPatch = { hasPatch: true, value: undefined };
      nextMeshes = terrainInStyle(baseMeshes, style);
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
    if (base.hadReplacement) {
      releaseTerrainReplacementForCut(modelId, false);
      underRegional = true;
    }
    if (latest.geometryResult === displayed) latest.setGeometryResult(modelId, nextGeometry);
    const preAlignment = snapshotForMeshes(base.preAlignment, currentMeshes, nextMeshes);
    latest.updateModel(modelId, { geometryResult: nextGeometry, ...(preAlignment !== model.preAlignment ? { preAlignment } : {}) });
    if (imageryPatch.hasPatch) latest.updateSiteContextModel(modelId, { imagery: imageryPatch.value });
  }

  if (underRegional) void reconcileTerrainReplacement();

  for (const { modelId, isSwiss } of terrainsToDrape) {
    if (!isSwiss) void drapeWorldwideTerrainForStyle(modelId);
    else void import('./site-context-imagery')
      .then(({ drapeSiteContextTerrain }) => drapeSiteContextTerrain(modelId, { imagery: true }))
      .catch((err: unknown) => console.warn('[site-context] auto aerial drape skipped:', err));
  }
}
