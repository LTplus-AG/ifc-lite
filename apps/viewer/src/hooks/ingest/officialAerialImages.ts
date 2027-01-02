/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Official aerial images on a surroundings terrain, from the service of the country it lies in.
 *
 * Nothing is asked for outside those countries, and nothing more once the images are no longer
 * wanted: `wanted` is read before every request. The sharpest level is taken that fits the texture,
 * lies flat on the terrain (both known beforehand) and that the service has for the whole terrain.
 */

import { resolve as translate } from '@/i18n/registry';
import { isFeatureEnabled } from '@/lib/features';
import { hasOwnImage, type OfficialImagerySource } from '@/lib/terrain-imagery/official-imagery.js';
import { hasImage, officialImageryFor, terrainPixels } from '@/lib/terrain-imagery/official-imagery-coverage.js';
import { borderedTexture } from '@/lib/terrain-imagery/raster-texture.js';
import {
  MAX_MOSAIC_TILES_PER_SIDE, xyzPlacement, xyzTileRange, type PlanBounds, type TileRange,
} from '@/lib/terrain-imagery/tile-source.js';
import { useViewerStore } from '@/store';
import { drapeRasterOnTerrains, type DrapeOutcome } from './terrainImageryDrape.js';
import { siteContextTerrainCrs } from './terrainImageryPlan.js';
import { fetchBitmap, lonLatBounds, rangeIsPlanar, stitchTiles, terrainPlanBounds, TileServerAnswer } from './terrainImageryTiles.js';

/** Below this level a site is a handful of blurred pixels: no images are better. */
const MIN_ZOOM = 15;

/**
 * `changed`: the images were no longer wanted, or the terrain was removed, reloaded or restyled
 * meanwhile. Nothing was drawn, and there is nothing to tell. `none`: no service has images here,
 * which is no failure.
 */
export type OfficialImagesResult = 'draped' | 'changed' | 'none' | { failure: string };

class NoLongerWanted extends Error {}

const failure = (reason: string): OfficialImagesResult => ({ failure: reason });

/** The levels to try, sharpest first, or why there is none. */
async function usableRanges(source: OfficialImagerySource, box: PlanBounds, terrainCrs: string): Promise<TileRange[] | string> {
  const ranges: TileRange[] = [];
  let refusal = translate('terrainImagery.failure.areaTooLarge');
  for (let zoom = source.maxZoom; zoom >= MIN_ZOOM; zoom -= 1) {
    const range = xyzTileRange(box, zoom);
    if (Math.max(range.xMax - range.xMin, range.yMax - range.yMin) >= MAX_MOSAIC_TILES_PER_SIDE) continue;
    const planar = await rangeIsPlanar(range, terrainCrs);
    if (planar.ok) ranges.push(range);
    else refusal = planar.reason;
  }
  return ranges.length ? ranges : refusal;
}

async function draw(context: OffscreenCanvasRenderingContext2D, source: OfficialImagerySource, range: TileRange, check: () => void): Promise<void> {
  if (!source.url.includes('{bbox}')) return stitchTiles(context, range, source.url, check);
  const { width, height, affine } = xyzPlacement(range);
  check();
  const image = await fetchBitmap(source.url
    .replace('{bbox}', [affine.c, affine.f + affine.e * height, affine.c + affine.a * width, affine.f].join(','))
    .replace('{width}', String(width)).replace('{height}', String(height)));
  try {
    context.drawImage(image, 0, 0);
  } finally {
    image.close();
  }
}

/** The image of `source` over `box` at the sharpest level it has, or `null` where it has none. */
async function fetchImage(source: OfficialImagerySource, ranges: readonly TileRange[], box: PlanBounds, check: () => void) {
  for (const range of ranges) {
    const placement = xyzPlacement(range);
    const canvas = new OffscreenCanvas(placement.width, placement.height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error(translate('terrainImagery.failure.noCanvas'));
    try {
      await draw(context, source, range, check);
    } catch (error) {
      if (error instanceof TileServerAnswer && error.status === 404) continue;
      throw error;
    }
    // A service can return a blank image with HTTP 200 only at its finest levels.
    if (!hasImage(context, terrainPixels(box, range))) continue;
    return { bitmap: canvas.transferToImageBitmap(), placement };
  }
  return null;
}

/** Drape the official aerial images on one surroundings terrain, with their credit. */
export async function drapeOfficialAerialImages(modelId: string, wanted: () => boolean = () => true): Promise<OfficialImagesResult> {
  if (!isFeatureEnabled('privacy.third-party')) return failure(translate('terrainImagery.failure.disabled'));
  const model = useViewerStore.getState().models.get(modelId);
  // The viewport credit is read from the site-context record: without one, the images would show uncredited.
  if (!model || !useViewerStore.getState().siteContextModels.has(modelId) || !wanted() || hasOwnImage(model.terrainImagery)) return 'changed';
  const check = () => {
    const current = useViewerStore.getState().models.get(modelId);
    if (!wanted() || !current || current.geometryResult !== model.geometryResult || hasOwnImage(current.terrainImagery)) {
      throw new NoLongerWanted();
    }
  };
  const crs = siteContextTerrainCrs(model.spatialReference);
  if (!crs.ok) return failure(crs.reason);
  const bounds = terrainPlanBounds(model);
  if (!bounds) return failure(translate('terrainImagery.failure.noSurface'));
  const box = await lonLatBounds(crs.value, bounds);
  if (!box.ok) return failure(box.reason);
  try {
    for (const source of officialImageryFor(box.value)) {
      const ranges = await usableRanges(source, box.value, crs.value);
      if (typeof ranges === 'string') return failure(ranges);
      const image = await fetchImage(source, ranges, box.value, check);
      if (!image) continue;
      const { bitmap, placement } = image;
      let outcome: DrapeOutcome | undefined;
      let credited = false;
      try {
        check();
        [outcome] = await drapeRasterOnTerrains({
          name: source.attribution.text, source: 'tiles', placement,
          canApply: (current) => wanted() && useViewerStore.getState().siteContextModels.has(modelId) && !hasOwnImage(current.terrainImagery),
          onApplied: (appliedModelId, drape) => {
            useViewerStore.getState().updateSiteContextModel(appliedModelId, {
              imagery: { attribution: source.attribution, groundSampleDistance: drape.displayedGsd },
            });
            credited = true;
          },
          texture: async (border) => borderedTexture(bitmap, placement.width, placement.height, border),
        }, [modelId]);
      } finally {
        bitmap.close();
      }
      if (!outcome || outcome.outdated) return 'changed';
      if (!outcome.result.ok) return failure(outcome.result.message);
      return credited ? 'draped' : 'changed';
    }
  } catch (error) {
    if (error instanceof NoLongerWanted) return 'changed';
    // No answer at all is a TypeError, an answer that takes too long a DOMException.
    if (error instanceof TileServerAnswer || error instanceof TypeError || error instanceof DOMException) {
      console.warn('[site-context] official aerial images not readable:', error);
      return failure(translate('terrainImagery.failure.unreachable', { error: error.message }));
    }
    throw error;
  }
  return 'none';
}
