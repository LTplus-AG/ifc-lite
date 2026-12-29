/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Drape a georeferenced raster on every loaded LandXML terrain (#5942,
 * mapping spec §15). Reached from `useIfcLoader.loadFile` — the one load path
 * — for a raster bundle, and from the tile-source panel for a tile mosaic.
 *
 * A raster creates no model. Per terrain it is placed through the same CRS
 * contract federation uses (`spatialMetadataFromLandXml`,
 * `resolveProjectionOperation`), projected per vertex (`terrainImageryPlan`),
 * and rendered through the existing textured-mesh path: the drape REPLACES the
 * terrain's meshes with copies carrying `uvs` + `textureRef` + `textureBitmap`,
 * on the GPU and in the store, so a later scene rebuild uploads them textured
 * again rather than reverting to flat.
 */

import { getLocale, resolve as translate } from '@/i18n/registry';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import proj4 from 'proj4';
import type { MeshData } from '@ifc-lite/geometry';
import { toast } from '@/components/ui/toast';
import { useViewerStore, type FederatedModel } from '@/store';
import { resolveProjectionOperation } from '@/lib/geo/reproject.js';
import { modelIndices } from '@/lib/model-placement/model-indices.js';
import { drapeProjection, groundSampleDistance, type PlanTransform } from '@/lib/terrain-imagery/drape-projection.js';
import { coveredFraction, type TerrainImageryDrape } from '@/lib/terrain-imagery/drape-state.js';
import { NO_CRS_SOURCE, type GeoRasterPlacement } from '@/lib/terrain-imagery/georaster.js';
import { projectionRefusalText, type ProjectionRefusal } from '@/lib/terrain-imagery/projection-refusal.js';
import { borderedGpuUvs, decodeDrapeTexture, type DrapeTexture } from '@/lib/terrain-imagery/raster-texture.js';
import type { GeoRasterBundle } from '@/lib/terrain-imagery/raster-bundle.js';
import { readGeoRasterBundle, type GeoRasterMime } from '@/lib/terrain-imagery/read-raster.js';
import { clearSavedSiteContextImagery } from '@/lib/site-context/apply-lookdev-style.js';
import { fitUvs, rememberUndraped, undrapedMesh } from '@/lib/site-context/terrain-undraped.js';
import { hasOwnImage } from '@/lib/terrain-imagery/official-imagery.js';
import { computeFullSourceHash } from '@/utils/sourceContentHash.js';
import { getGlobalRenderer } from '../useBCF.js';
import { isLandXmlSchema } from './landXmlSemantics.js';
import {
  planProjectedTerrainDrape,
  planTerrainDrape,
  siteContextTerrainCrs,
  terrainCrsOf,
  type TerrainDrapePlan,
} from './terrainImageryPlan.js';

/** A raster ready to drape, from a file or a tile mosaic. */
export interface DrapeRaster {
  name: string;
  source: TerrainImageryDrape['source'];
  placement: GeoRasterPlacement;
  /** The file as supplied; absent for tiles, which are never exported. */
  image?: { bytes: Uint8Array; mime: GeoRasterMime };
  /** Produce the bordered GPU texture (§15.4). */
  texture: (border: readonly [number, number, number]) => Promise<DrapeTexture>;
  /** Optional last-moment gate right before writing to the GPU and store. */
  canApply?: (model: FederatedModel) => boolean;
  /** Optional synchronous hook invoked right after the drape is stored, before the render is requested. */
  onApplied?: (modelId: string, drape: TerrainImageryDrape) => void;
}

export interface DrapeOutcome {
  modelId: string;
  modelName: string;
  result: { ok: true; value: TerrainImageryDrape } | Refusal;
  /** The terrain was removed, reloaded or restyled before the image was ready, so nothing was drawn. */
  outdated?: true;
}

/** `message` is the whole sentence for the user. It is made in one step with its reason, so both are in one language (#14786). */
interface Refusal { ok: false; message: string }
type Refuse = (reason: string) => Refusal;

// Renderer cache keys for drape textures. Negative, like the appearance
// preview's, and in their own range so the two never share a GPU texture.
let nextTextureId = -2_000_000_000;

/** The terrain colour drawn outside the image (§15.4): the undraped mesh colour. */
function flatColour(model: FederatedModel, plan: TerrainDrapePlan): [number, number, number] {
  const previous = model.terrainImagery;
  if (previous) return previous.flatColour;
  const [r, g, b] = model.geometryResult!.meshes[plan.meshes[0].index].color;
  return [r, g, b];
}

/** `refused` makes the refusal of the caller, in one step with the reason. */
export async function toTerrainCrs<Refused extends { ok: false }>(
  imageCrs: string, terrainCrs: string, refused: (reason: string) => Refused,
): Promise<{ ok: true; value: PlanTransform | undefined } | Refused> {
  if (imageCrs.toUpperCase() === terrainCrs.toUpperCase()) return { ok: true, value: undefined };
  const [from, to] = await Promise.all([resolveProjectionOperation(imageCrs), resolveProjectionOperation(terrainCrs)]);
  const refuse = (id: string, reason: ProjectionRefusal) =>
    refused(translate('terrainImagery.failure.noReprojection', { imageCrs, terrainCrs, crs: id, reason: projectionRefusalText(reason) }));
  if (from.kind === 'refused') return refuse(imageCrs, from.reason);
  if (to.kind === 'refused') return refuse(terrainCrs, to.reason);
  const converter = proj4(from.definition, to.definition);
  return { ok: true, value: (x, y) => converter.forward([x, y]) as [number, number] };
}

function isSiteContextTerrainModel(model: FederatedModel): boolean {
  const info = useViewerStore.getState().siteContextModels.get(model.id);
  return info?.kind === 'terrain' && Boolean(model.spatialReference?.horizontal?.id);
}

/** Loaded LandXML or georeferenced site-context terrain models. */
function terrainCandidates(): FederatedModel[] {
  return [...useViewerStore.getState().models.values()].filter(model => (
    (model.sourceSchema !== undefined && isLandXmlSchema(model.sourceSchema))
    || isSiteContextTerrainModel(model)
  ));
}

export function terrainModels(modelIds?: readonly string[]): FederatedModel[] {
  return terrainCandidates().filter(model => (
    (model.landXmlDocument || isSiteContextTerrainModel(model))
    && model.geometryResult
    && (!modelIds || modelIds.includes(model.id))
  ));
}

/** Plan one terrain; nothing is touched until every step has succeeded. */
async function planModel(
  model: FederatedModel, raster: DrapeRaster,
): Promise<{ ok: true; value: { plan: TerrainDrapePlan; drape: Omit<TerrainImageryDrape, 'textureId' | 'displayedGsd' | 'flatColour'> } } | Refusal> {
  const refused: Refuse = (reason) => ({ ok: false, message: translate('terrainImagery.report.notDraped', { model: model.name, reason }) });
  const document = model.landXmlDocument;
  const terrainCrs = document ? terrainCrsOf(document) : siteContextTerrainCrs(model.spatialReference);
  if (!terrainCrs.ok) return refused(terrainCrs.reason);
  const imageCrs = raster.placement.crs;
  if (!imageCrs) {
    return refused(translate('terrainImagery.failure.imageWithoutCrs', { image: raster.name, source: raster.placement.crsSource === NO_CRS_SOURCE ? translate('terrainImagery.crsSource.none') : raster.placement.crsSource }));
  }
  const transform = await toTerrainCrs(imageCrs, terrainCrs.value, refused);
  if (!transform.ok) return transform;
  const projection = drapeProjection(raster.placement, terrainCrs.value, transform.value);
  if (!projection.ok) return refused(projection.reason);
  const geometry = model.geometryResult!;
  if (geometry.meshes.some((mesh) => mesh.positions.length === 0 && mesh.indices.length > 0)) {
    return refused(translate('terrainImagery.failure.geometryReleased'));
  }
  const plan = document
    ? planTerrainDrape({
        document, meshes: geometry.meshes, coordinateInfo: geometry.coordinateInfo,
        ...(model.preAlignment ? { preAlignment: model.preAlignment } : {}),
      }, projection.value)
    : planProjectedTerrainDrape({
        spatialReference: model.spatialReference, meshes: geometry.meshes, coordinateInfo: geometry.coordinateInfo,
        ...(model.preAlignment ? { preAlignment: model.preAlignment } : {}),
      }, projection.value);
  if (!plan.ok) return refused(plan.reason);
  return {
    ok: true,
    value: {
      plan: plan.value,
      drape: {
        sourceName: raster.name, source: raster.source, placement: raster.placement.placement,
        imageCrs, imageCrsSource: raster.placement.crsSource, projection: projection.value,
        reprojected: transform.value !== undefined,
        totalVertices: plan.value.totalVertices, coveredVertices: plan.value.coveredVertices,
      },
    },
  };
}

/** Swap the terrain's meshes for textured copies, on the GPU and in the store. */
function applyDrape(
  model: FederatedModel,
  plan: TerrainDrapePlan,
  texture: DrapeTexture,
  drape: TerrainImageryDrape,
  onAdopted: () => void,
  onApplied?: DrapeRaster['onApplied'],
): void {
  const renderer = getGlobalRenderer();
  if (!renderer || !renderer.isReady()) throw new Error(translate('terrainImagery.failure.notReady'));
  const modelIndex = modelIndices(useViewerStore.getState().models).get(model.id) ?? 0;
  const geometry = model.geometryResult!;
  const meshes = [...geometry.meshes];
  const gpu: MeshData[] = [];
  const points: Array<{ image: Float32Array; terrain: Float32Array }> = [];
  const undraped: Array<{ textureRef: NonNullable<MeshData['textureRef']>; color: MeshData['color']; hadUvs: boolean }> = [];
  for (const { index, uvs } of plan.meshes) {
    const mesh = meshes[index];
    const before = undrapedMesh(mesh);
    // A reference for each piece, which has a colour of its own to go back to. The texture is the same.
    const textureRef = { textureId: drape.textureId, url: drape.sourceName, repeatS: false, repeatT: false };
    const draped: MeshData = {
      ...mesh,
      uvs: borderedGpuUvs(uvs, texture.imageWidth, texture.imageHeight),
      textureRef,
      textureBitmap: texture.bitmap,
      // `texture(uv) × baseColor`: white passes the image through untinted.
      color: [1, 1, 1, mesh.color[3]],
    };
    meshes[index] = draped;
    gpu.push({ ...draped, modelIndex });
    if (before?.uvs) points.push({ image: draped.uvs!, terrain: before.uvs });
    undraped.push({ textureRef, color: (before ?? mesh).color, hadUvs: Boolean(before?.uvs) });
  }
  const back = fitUvs(points);
  // All pieces share the way back. One that had no coordinates of the terrain, or unknown ones, gets none.
  for (const { textureRef, color, hadUvs } of undraped) rememberUndraped(textureRef, { color, ...(back && hadUvs ? { uvs: back } : {}) });
  renderer.getScene().removeMeshesForEntities(gpu.map((mesh) => mesh.expressId));
  const uploaded = renderer.addMeshes(gpu, false);
  if (!uploaded.ok) throw new Error(translate('terrainImagery.failure.uploadFailed', { reason: uploaded.reason }));
  // The bitmap is now retained by the live GPU/store meshes: a throwing hook or render must not close it.
  onAdopted();
  const next = { ...geometry, meshes };
  const state = useViewerStore.getState();
  if (state.geometryResult === geometry) state.setGeometryResult(model.id, next);
  state.updateModel(model.id, { geometryResult: next, terrainImagery: drape });
  if (hasOwnImage(drape)) {
    if (state.siteContextModels.get(model.id)?.imagery) state.updateSiteContextModel(model.id, { imagery: undefined });
    clearSavedSiteContextImagery(model.id);
  }
  onApplied?.(model.id, drape);
  renderer.requestRender();
}

/** Drape one raster on every loaded LandXML terrain; one outcome per terrain. */
export async function drapeRasterOnTerrains(raster: DrapeRaster, modelIds?: readonly string[]): Promise<DrapeOutcome[]> {
  const models = terrainModels(modelIds);
  if (models.length === 0) {
    throw new Error(translate('terrainImagery.failure.noTerrain', { image: raster.name }));
  }
  const planned = await Promise.all(models.map(async (model) => ({ model, planned: await planModel(model, raster) })));
  const accepted = planned.filter((entry) => entry.planned.ok);
  const outcomes: DrapeOutcome[] = planned.flatMap(({ model, planned: result }) => (
    result.ok ? [] : [{ modelId: model.id, modelName: model.name, result }]));
  if (accepted.length === 0) return outcomes;
  // Before the decode: an image the viewport cannot show is not worth decoding.
  if (!getGlobalRenderer()?.isReady()) throw new Error(translate('terrainImagery.failure.notReady'));
  const first = accepted[0].planned as { ok: true; value: { plan: TerrainDrapePlan } };
  const colour = flatColour(accepted[0].model, first.value.plan);
  const texture = await raster.texture(colour);
  let adopted = false;
  try {
    const sha256 = raster.image ? await computeFullSourceHash(raster.image.bytes) : null;
    const textureId = nextTextureId++;
    for (const { model, planned: result } of accepted) {
      if (!result.ok) continue;
      const [gsdU, gsdV] = groundSampleDistance(result.value.drape.projection);
      const drape: TerrainImageryDrape = {
        ...result.value.drape,
        textureId,
        flatColour: colour,
        displayedGsd: Math.max(
          (gsdU * raster.placement.width) / texture.imageWidth, (gsdV * raster.placement.height) / texture.imageHeight,
        ),
        ...(raster.image && sha256 ? { image: { ...raster.image, sha256 } } : {}),
      };
      // The CRS and the texture took time: a terrain that left meanwhile must not come back into the scene.
      const current = useViewerStore.getState().models.get(model.id);
      const geometry = current?.geometryResult;
      if (!geometry || geometry !== model.geometryResult || (raster.canApply && !raster.canApply(current))) {
        const message = translate('terrainImagery.report.notDraped', { model: model.name, reason: translate('terrainImagery.failure.terrainChanged') });
        outcomes.push({ modelId: model.id, modelName: model.name, outdated: true, result: { ok: false, message } });
        continue;
      }
      applyDrape(model, result.value.plan, texture, drape, () => { adopted = true; }, raster.onApplied);
      outcomes.push({ modelId: model.id, modelName: model.name, result: { ok: true, value: drape } });
    }
  } finally {
    if (!adopted) texture.bitmap.close?.();
  }
  return outcomes;
}

/** Report outcomes the way every load reports: a toast per result. */
export function reportDrapeOutcomes(outcomes: readonly DrapeOutcome[]): void {
  for (const { modelName, result } of outcomes) {
    if (result.ok) {
      const percent = formatLocaleNumber(getLocale(), coveredFraction(result.value) * 100, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      toast.success(translate('terrainImagery.report.draped', { source: result.value.sourceName, model: modelName, percent }));
    } else {
      toast.error(result.message);
    }
  }
}

/** `loadFile`'s branch for a raster bundle: read, place, drape, report. */
export async function drapeGeoRasterBundle(bundle: GeoRasterBundle): Promise<void> {
  try {
    const read = await readGeoRasterBundle(bundle);
    if (!read.ok) { toast.error(translate('terrainImagery.report.notDrapedAnywhere', { reason: read.reason })); return; }
    const loaded = read.value;
    const terrains = terrainCandidates();
    if (terrains.length === 0) {
      const { addOrthophotoBackground } = await import('./orthophotoBackground.js');
      await addOrthophotoBackground(loaded);
      return;
    }
    if (terrains.some(model => (!model.landXmlDocument && !isSiteContextTerrainModel(model)) || !model.geometryResult
      || (model.loadState !== undefined && model.loadState !== 'complete'))) {
      throw new Error(translate('terrainImagery.failure.terrainNotReady'));
    }
    reportDrapeOutcomes(await drapeRasterOnTerrains({
      name: loaded.name, source: 'file', placement: loaded.placement,
      image: { bytes: loaded.bytes, mime: loaded.mime },
      texture: (border) => decodeDrapeTexture(loaded, border),
    }));
  } catch (error) {
    console.error('[terrain-imagery] drape failed:', error);
    toast.error(translate('terrainImagery.report.notDrapedAnywhere', { reason: error instanceof Error ? error.message : String(error) }));
  }
}
