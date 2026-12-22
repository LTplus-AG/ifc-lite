/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fetch an XYZ mosaic or a WMS image over one terrain and drape it (#5942,
 * mapping spec §15.1). Viewer-only by construction: the raster carries no
 * `image` bytes, so the export has nothing to ship (§15.2 item 7).
 */

import proj4 from 'proj4';
import { localViewerToProjected } from '@ifc-lite/geometry';
import { useViewerStore, type FederatedModel } from '@/store';
import { totalYupOffset } from '@/lib/geo/coordinate-frame.js';
import { resolveProjectionOperation } from '@/lib/geo/reproject.js';
import type { GeoRasterPlacement, Parsed } from '@/lib/terrain-imagery/georaster.js';
import { borderedTexture } from '@/lib/terrain-imagery/raster-texture.js';
import {
  MAX_MOSAIC_TILES_PER_SIDE, validateTileSource, wmsRequest, xyzPlacement, xyzTileRange, xyzTileUrl,
  type PlanBounds, type TileSourceSpec,
} from '@/lib/terrain-imagery/tile-source.js';
import { isFeatureEnabled } from '@/lib/features';
import { drapeRasterOnTerrains, type DrapeOutcome } from './terrainImageryDrape.js';
import { worldwideImageryAllowed } from '@/lib/site-context/context-services';
import { siteContextTerrainCrs, terrainCrsOf } from './terrainImageryPlan.js';

/** Default worldwide satellite XYZ tile template (Esri World Imagery, Web Mercator). */
const WORLDWIDE_SATELLITE_XYZ_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

/** Shown in the viewport while the imagery is draped; Esri asks for both parts. */
export const WORLDWIDE_SATELLITE_ATTRIBUTION = {
  datasetId: 'esri-world-imagery',
  text: 'Powered by Esri · Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
  licence: 'Esri terms, confirmation pending',
  termsUrl: 'https://developers.arcgis.com/documentation/esri-and-data-attribution/',
  restrictions: ['Esri terms confirmation pending'],
  termsVerifiedOn: null,
};

/** The plan extent of a terrain's rendered surfaces, native units, easting/northing. */
export function terrainPlanBounds(
  model: Pick<FederatedModel, 'landXmlDocument' | 'geometryResult' | 'spatialReference' | 'preAlignment'>,
): PlanBounds | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const surface of model.landXmlDocument?.surfaces ?? []) {
    if (surface.renderState !== 'rendered') continue;
    for (const point of surface.points) {
      minX = Math.min(minX, point.easting); maxX = Math.max(maxX, point.easting);
      minY = Math.min(minY, point.northing); maxY = Math.max(maxY, point.northing);
    }
  }
  if (Number.isFinite(minX)) return [minX, minY, maxX, maxY];

  const ref = model.spatialReference;
  const geometry = model.geometryResult;
  if (!ref?.horizontal?.id || !geometry) return null;
  const coordInfo = model.preAlignment?.coordinateInfo ?? geometry.coordinateInfo;
  const yupOffset = totalYupOffset(coordInfo);
  for (let i = 0; i < geometry.meshes.length; i += 1) {
    const mesh = geometry.meshes[i]!;
    if (mesh.material?.roughness === 0.97) continue;
    const positions = model.preAlignment?.positions[i] ?? mesh.positions;
    const origin = model.preAlignment ? model.preAlignment.origins[i] : mesh.origin;
    const ox = origin ? origin[0] : 0;
    const oy = origin ? origin[1] : 0;
    const oz = origin ? origin[2] : 0;
    for (let v = 0; v < positions.length; v += 3) {
      const projected = localViewerToProjected(ref, [ox + positions[v]!, oy + positions[v + 1]!, oz + positions[v + 2]!], yupOffset);
      if (!projected) continue;
      if (projected[0] < minX) minX = projected[0];
      if (projected[0] > maxX) maxX = projected[0];
      if (projected[1] < minY) minY = projected[1];
      if (projected[1] > maxY) maxY = projected[1];
    }
  }
  return Number.isFinite(minX) && minX < maxX && minY < maxY ? [minX, minY, maxX, maxY] : null;
}

/**
 * The server answered, but not with an image. Distinct from a fetch that never
 * got an answer (a cross-origin refusal or a network failure surfaces as a
 * bare TypeError), so the two are reported apart (#5942 follow-up): a WMS
 * reports a CRS it does not serve as an XML `ServiceException` with HTTP 200,
 * which was being blamed on cross-origin rules.
 */
class TileServerAnswer extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = 'TileServerAnswer';
  }
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** The first OGC exception in a WMS/OWS error document: WMS 1.1.1/1.3.0 `ServiceException`, OWS `ExceptionText`. */
function ogcException(body: string): { code?: string; text: string } | null {
  const service = /<ServiceException\b([^>]*)>([\s\S]*?)<\/ServiceException>/i.exec(body);
  const ows = service ? null : /<(?:\w+:)?Exception\b([^>]*)>[\s\S]*?<(?:\w+:)?ExceptionText>([\s\S]*?)<\/(?:\w+:)?ExceptionText>/i.exec(body);
  const match = service ?? ows;
  if (!match) return null;
  const code = /\b(?:code|exceptionCode)\s*=\s*["']([^"']+)["']/i.exec(match[1])?.[1];
  const text = match[2].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => XML_ENTITIES[name]).replace(/\s+/g, ' ').trim();
  return { ...(code ? { code } : {}), text: text.slice(0, 300) };
}

async function fetchBitmap(url: string): Promise<ImageBitmap> {
  const response = await fetch(url, { mode: 'cors', credentials: 'omit' });
  const host = new URL(url).host;
  if (!response.ok) throw new TileServerAnswer(`${host} answered HTTP ${response.status}`);
  const type = response.headers.get('content-type') ?? '';
  if (!/^image\//i.test(type.trim())) {
    const exception = ogcException(await response.text());
    throw exception
      ? new TileServerAnswer(`${host} answered with an OGC exception${exception.code ? ` (${exception.code})` : ''}: ${exception.text}`, exception.code)
      : new TileServerAnswer(`${host} answered ${type || 'without a content type'}, not an image`);
  }
  return createImageBitmap(await response.blob());
}

/** The tile mosaic over `bounds` (terrain CRS), stitched onto one canvas. */
async function xyzMosaic(spec: Extract<TileSourceSpec, { kind: 'xyz' }>, terrainCrs: string, bounds: PlanBounds) {
  const operation = await resolveProjectionOperation(terrainCrs);
  if (operation.kind === 'refused') return { ok: false as const, reason: `${terrainCrs} cannot be resolved (${operation.reason.replace(/-/g, ' ')}).` };
  const toLonLat = proj4(operation.definition, 'EPSG:4326');
  const [minX, minY, maxX, maxY] = bounds;
  const corners = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]].map((corner) => toLonLat.forward(corner) as number[]);
  const range = xyzTileRange([
    Math.min(...corners.map(([lon]) => lon)), Math.min(...corners.map(([, lat]) => lat)),
    Math.max(...corners.map(([lon]) => lon)), Math.max(...corners.map(([, lat]) => lat)),
  ], spec.zoom);
  const columns = range.xMax - range.xMin + 1;
  const rows = range.yMax - range.yMin + 1;
  if (columns > MAX_MOSAIC_TILES_PER_SIDE || rows > MAX_MOSAIC_TILES_PER_SIDE) {
    return { ok: false as const, reason: `Zoom ${spec.zoom} needs ${columns} × ${rows} tiles over this terrain; choose a lower zoom.` };
  }
  const placement = xyzPlacement(range);
  const canvas = new OffscreenCanvas(placement.width, placement.height);
  const context = canvas.getContext('2d');
  if (!context) return { ok: false as const, reason: 'This browser cannot compose a tile mosaic (no 2D canvas).' };
  const jobs: Array<Promise<void>> = [];
  for (let x = range.xMin; x <= range.xMax; x += 1) {
    for (let y = range.yMin; y <= range.yMax; y += 1) {
      jobs.push(fetchBitmap(xyzTileUrl(spec.urlTemplate, spec.zoom, x, y)).then((tile) => {
        context.drawImage(tile, (x - range.xMin) * 256, (y - range.yMin) * 256, 256, 256);
        tile.close();
      }));
    }
  }
  await Promise.all(jobs);
  return { ok: true as const, value: { bitmap: canvas.transferToImageBitmap(), placement } };
}

/** Fetch, place and drape a tile source on one terrain model. */
export async function drapeTileSource(model: FederatedModel, spec: TileSourceSpec): Promise<Parsed<DrapeOutcome[]>> {
  const invalid = validateTileSource(spec);
  if (invalid) return { ok: false, reason: invalid };
  const crs = model.landXmlDocument ? terrainCrsOf(model.landXmlDocument) : siteContextTerrainCrs(model.spatialReference);
  if (!crs.ok) return crs;
  const bounds = terrainPlanBounds(model);
  if (!bounds) return { ok: false, reason: 'The terrain has no rendered surface to request imagery for.' };
  let source: Parsed<{ bitmap: ImageBitmap; placement: GeoRasterPlacement }>;
  try {
    if (spec.kind === 'xyz') {
      source = await xyzMosaic(spec, crs.value, bounds);
    } else {
      const request = wmsRequest(spec, crs.value, bounds);
      source = request.ok
        ? { ok: true, value: { bitmap: await fetchBitmap(request.value.url), placement: request.value.placement } }
        : request;
    }
  } catch (error) {
    if (error instanceof TileServerAnswer) {
      // A WMS drape is requested in the terrain's own CRS (§15.1): a server
      // that does not offer it says so with InvalidSRS (1.1.1) / InvalidCRS (1.3.0).
      const crsHint = spec.kind === 'wms' && /^Invalid(SRS|CRS)$/i.test(error.code ?? '')
        ? ` This WMS does not serve ${crs.value}; a WMS drape is requested in the terrain's own CRS, so use a service that offers it.`
        : '';
      return { ok: false, reason: `The imagery server refused the request: ${error.message.replace(/\.$/, '')}.${crsHint}` };
    }
    // No answer at all: a cross-origin refusal surfaces as a bare TypeError from fetch.
    return {
      ok: false,
      reason: `The tiles could not be fetched (${error instanceof Error ? error.message : String(error)}). `
        + 'The server must allow cross-origin requests from this viewer.',
    };
  }
  if (!source.ok) return source;
  const { bitmap, placement } = source.value;
  const host = new URL(spec.kind === 'xyz' ? spec.urlTemplate.replace(/[{}]/g, '') : spec.url).host;
  const name = spec.kind === 'xyz' ? `${host} tiles, zoom ${spec.zoom}` : `${host} WMS ${spec.layers}`;
  const outcomes = await drapeRasterOnTerrains({
    name, source: 'tiles', placement,
    texture: async (border) => borderedTexture(bitmap, placement.width, placement.height, border),
  }, [model.id]);
  return { ok: true, value: outcomes };
}

/** Pick the sharpest XYZ zoom (10..19) keeping the mosaic within the GPU tile cap, then drape satellite imagery. */
export async function drapeWorldwideSatelliteImagery(modelId: string): Promise<Parsed<DrapeOutcome[]>> {
  if (!isFeatureEnabled('privacy.third-party')) return { ok: false, reason: 'Third-party imagery services are disabled by privacy settings.' };
  if (!worldwideImageryAllowed()) return { ok: false, reason: 'Worldwide aerial imagery is not enabled in this build.' };
  const model = useViewerStore.getState().models.get(modelId);
  if (!model) return { ok: false, reason: 'Terrain model is no longer loaded.' };
  const crs = model.landXmlDocument ? terrainCrsOf(model.landXmlDocument) : siteContextTerrainCrs(model.spatialReference);
  if (!crs.ok) return crs;
  const bounds = terrainPlanBounds(model);
  if (!bounds) return { ok: false, reason: 'The terrain has no rendered surface to request imagery for.' };
  const operation = await resolveProjectionOperation(crs.value);
  if (operation.kind === 'refused') {
    return { ok: false, reason: `${crs.value} cannot be resolved (${operation.reason.replace(/-/g, ' ')}).` };
  }
  const toLonLat = proj4(operation.definition, 'EPSG:4326');
  const [minX, minY, maxX, maxY] = bounds;
  const corners = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]].map((c) => toLonLat.forward(c) as number[]);
  const lonLatBounds: PlanBounds = [
    Math.min(...corners.map(([lon]) => lon!)), Math.min(...corners.map(([, lat]) => lat!)),
    Math.max(...corners.map(([lon]) => lon!)), Math.max(...corners.map(([, lat]) => lat!)),
  ];
  let zoom = 19;
  while (zoom > 10) {
    const range = xyzTileRange(lonLatBounds, zoom);
    if (range.xMax - range.xMin + 1 <= MAX_MOSAIC_TILES_PER_SIDE && range.yMax - range.yMin + 1 <= MAX_MOSAIC_TILES_PER_SIDE) break;
    zoom -= 1;
  }
  const result = await drapeTileSource(model, { kind: 'xyz', urlTemplate: WORLDWIDE_SATELLITE_XYZ_URL, zoom });
  const state = useViewerStore.getState();
  const draped = state.models.get(modelId)?.terrainImagery;
  if (result.ok && draped && state.siteContextModels.has(modelId)) {
    state.updateSiteContextModel(modelId, { imagery: { attribution: WORLDWIDE_SATELLITE_ATTRIBUTION, groundSampleDistance: draped.displayedGsd } });
  }
  return result;
}
