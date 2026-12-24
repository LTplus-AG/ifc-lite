/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { resolve as translate } from '@/i18n/registry';
import proj4 from 'proj4';
import { lookupEpsgByCode, yieldForPaint } from '@ifc-lite/data';
import type { ModelSpatialReference } from '@ifc-lite/geometry';
import { useViewerStore, type ViewerState } from '@/store';
import { placementFrameFields, placementFrameKey } from '@/lib/model-placement/persistence';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import { resolveProjectionOperation } from '@/lib/geo/reproject';
import { projectedDefinitionInMetres } from '@ifc-lite/geo/proj4';
import { appearanceAssets } from '@/lib/appearance/model-assets';
import { planOrthophotoBackground, sampleBackgroundRow, backgroundCalibration, type BackgroundProjection } from '@/lib/terrain-imagery/background-plan';
import { decodeDrapeTexture } from '@/lib/terrain-imagery/raster-texture';
import type { LoadedGeoRaster } from '@/lib/terrain-imagery/read-raster';
import { toast } from '@/components/ui/toast';

/** Read the committed engineering frame, including explicit federation
 * realignment. Proposed georeference edits must not move a background before
 * the model itself has moved. The key is produced by placement persistence. */
export function backgroundReference(frameKey: string): ModelSpatialReference {
  const value = placementFrameFields(frameKey)?.spatialReference;
  if (!value || typeof value !== 'object') throw new Error(translate('terrainImagery.background.needsModel'));
  const fields = value as Record<string, unknown>;
  if (typeof fields.horizontal !== 'string' || !/^EPSG:\d+$/.test(fields.horizontal)
    || !fields.localToProjected || typeof fields.localToProjected !== 'object') {
    throw new Error(translate('terrainImagery.background.needsConversion'));
  }
  const operation = fields.localToProjected as Record<string, unknown>;
  const number = (key: string) => {
    const n = operation[key];
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(translate('terrainImagery.background.conversionInvalid', { field: key }));
    return n;
  };
  const reference: ModelSpatialReference = {
    source: { axes: ['east', 'up', 'south'], horizontalUnitToMetres: 1, verticalUnitToMetres: 1 },
    horizontal: { id: fields.horizontal, provenance: { source: 'committed workspace frame' } },
    localToProjected: { kind: 'local-projected-affine', eastings: number('eastings'), northings: number('northings'),
      orthogonalHeight: number('orthogonalHeight'), xAxisAbscissa: number('xAxisAbscissa'), xAxisOrdinate: number('xAxisOrdinate'),
      scaleX: number('scaleX'), scaleY: number('scaleY'), scaleZ: number('scaleZ') },
    confidence: 'declared',
  };
  return reference;
}

/** A same-CRS image needs only native-unit conversion, never a datum grid.
 * Cross-CRS placement retains federation's exact-operation requirement. */
export async function orthophotoProjection(sourceCrs: string, targetCrs: string): Promise<BackgroundProjection> {
  if (sourceCrs.toUpperCase() === targetCrs.toUpperCase()) {
    const entry = await lookupEpsgByCode(sourceCrs.split(':')[1]);
    if (!entry?.proj4 || entry.kind !== 'Projected') throw new Error(translate('terrainImagery.background.notProjected'));
    const parsed = new proj4.Proj(entry.proj4);
    const unit = 'to_meter' in parsed && typeof parsed.to_meter === 'number' ? parsed.to_meter : 1;
    if (!(unit > 0) || !Number.isFinite(unit)) throw new Error(translate('terrainImagery.background.unitsInvalid'));
    return { forward: p => [p[0] * unit, p[1] * unit], inverse: p => [p[0] / unit, p[1] / unit] };
  }
  const [source, target] = await Promise.all([resolveProjectionOperation(sourceCrs), resolveProjectionOperation(targetCrs)]);
  if (source.kind !== 'exact' || target.kind !== 'exact') throw new Error(translate('terrainImagery.background.notExact'));
  // Raster tags use native CRS units; the model spatial contract uses metres.
  const converter = proj4(source.definition, projectedDefinitionInMetres(target.definition));
  return { forward: p => converter.forward([p[0], p[1]]) as [number, number],
    inverse: p => converter.inverse([p[0], p[1]]) as [number, number] };
}

/** All model bounds must be complete and compared in IFC-world metres,
 * not their possibly different shifted render frames. */
export function orthophotoElevation(state: Pick<ViewerState, 'models' | 'geometryResult' | 'geometryStreamingActive'>): number {
  if (state.geometryStreamingActive) throw new Error(translate('terrainImagery.background.waitForModels'));
  let minimum = Infinity;
  const include = (geometry: ViewerState['geometryResult']) => {
    if (!geometry) throw new Error(translate('terrainImagery.background.noBounds'));
    const info = geometry.coordinateInfo;
    const { min, max } = info.shiftedBounds;
    const height = min.y + totalYupOffset(info).y;
    if (!Number.isFinite(height) || !Number.isFinite(max.y) || min.y > max.y) {
      throw new Error(translate('terrainImagery.background.boundsInvalid'));
    }
    minimum = Math.min(minimum, height);
  };
  for (const model of state.models.values()) {
    if (model.loadState && model.loadState !== 'complete') throw new Error(translate('terrainImagery.background.waitForModels'));
    include(model.geometryResult);
  }
  if (state.models.size === 0) include(state.geometryResult);
  return minimum - 0.05;
}

/** An imagery load owns no IFC entities and never resets the model session. */
export async function addOrthophotoBackground(raster: LoadedGeoRaster): Promise<void> {
  const initial = useViewerStore.getState();
  const frameKey = placementFrameKey(initial);
  const reference = backgroundReference(frameKey);
  const crs = raster.placement.crs;
  if (!crs) throw new Error(translate('terrainImagery.background.noCrs'));
  const converter = await orthophotoProjection(crs, reference.horizontal!.id);
  const elevation = orthophotoElevation(initial);
  const plan = planOrthophotoBackground(raster.placement, reference, {
    forward: p => converter.forward([p[0], p[1]]) as [number, number],
    inverse: p => converter.inverse([p[0], p[1]]) as [number, number],
  }, elevation);
  const current = () => {
    const live = useViewerStore.getState();
    if (live.models !== initial.models || placementFrameKey(live) !== frameKey || orthophotoElevation(live) !== elevation) throw new Error(translate('terrainImagery.background.modelsChanged'));
  };
  current();
  const texture = await decodeDrapeTexture(raster, [0, 0, 0]);
  let png: Uint8Array;
  try {
    current();
    const canvas = new OffscreenCanvas(texture.imageWidth, texture.imageHeight);
    const context = canvas.getContext('2d');
    if (!context) throw new Error(translate('terrainImagery.background.noCanvas'));
    context.drawImage(texture.bitmap, 1, 1, texture.imageWidth, texture.imageHeight, 0, 0, texture.imageWidth, texture.imageHeight);
    const pixels = context.getImageData(0, 0, texture.imageWidth, texture.imageHeight).data;
    const output = new Uint8ClampedArray(plan.width * plan.height * 4);
    for (let row = 0; row < plan.height; row++) {
      sampleBackgroundRow(plan, row, pixels, texture.imageWidth, texture.imageHeight, raster.placement.width, raster.placement.height, output);
      if (row % 32 === 0) { await yieldForPaint(); current(); }
    }
    canvas.width = plan.width; canvas.height = plan.height;
    context.putImageData(new ImageData(output, plan.width, plan.height), 0, 0);
    png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  } finally { texture.bitmap.close(); }
  const id = `orthophoto:${crypto.randomUUID()}`;
  const owner = { kind: 'draft' as const, id };
  try {
    const asset = await appearanceAssets.add(png, { owner });
    current();
    const state = useViewerStore.getState();
    state.addAppearanceReference({ id, sourceId: id, assetId: asset.id, cornersIfcWorld: plan.corners,
      frameKey, visible: true, locked: false, opacity: 1, calibration: backgroundCalibration(plan) });
    appearanceAssets.retain(asset.id, { kind: 'source', id: `appearance:${id}` });
    state.addAppearanceSource({ id, assetId: asset.id, name: `${raster.name} (${crs})`, width: plan.width, height: plan.height });
    state.selectAppearanceReference(id);
    state.requestAppearanceReference({});
    state.openPanelInHome('appearance', 'programmatic');
    toast.success(translate('terrainImagery.background.placed', { image: raster.name, crs: reference.horizontal!.id }));
  } finally { appearanceAssets.releaseOwner(owner); }
}
