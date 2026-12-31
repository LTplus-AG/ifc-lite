/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fetch an XYZ mosaic or a WMS image over one terrain and drape it (#5942,
 * mapping spec §15.1). Viewer-only by construction: the raster carries no
 * `image` bytes, so the export has nothing to ship (§15.2 item 7).
 */

import { resolve as translate } from '@/i18n/registry';
import { translateImageryRefusal } from '@/lib/terrain-imagery/imagery-refusal.js';
import { projectionRefusalText } from '@/lib/terrain-imagery/projection-refusal.js';
import proj4 from 'proj4';
import { localViewerToProjected } from '@ifc-lite/geometry';
import type { FederatedModel } from '@/store';
import { totalYupOffset } from '@/lib/geo/coordinate-frame.js';
import { resolveProjectionOperation } from '@/lib/geo/reproject.js';
import type { GeoRasterPlacement, Parsed } from '@/lib/terrain-imagery/georaster.js';
import { borderedTexture } from '@/lib/terrain-imagery/raster-texture.js';
import {
  MAX_MOSAIC_TILES_PER_SIDE, validateTileSource, wmsRequest, xyzPlacement, xyzTileRange, xyzTileUrl,
  type PlanBounds, type TileRange, type TileSourceSpec,
} from '@/lib/terrain-imagery/tile-source.js';
import { drapeProjection } from '@/lib/terrain-imagery/drape-projection.js';
import { drapeRasterOnTerrains, toTerrainCrs, type DrapeOutcome } from './terrainImageryDrape.js';
import { siteContextTerrainCrs, terrainCrsOf } from './terrainImageryPlan.js';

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
export class TileServerAnswer extends Error {
  constructor(message: string, readonly code?: string, readonly status?: number) {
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

/** A stalled request must not keep a terrain waiting for good. */
const IMAGE_TIMEOUT_MS = 60_000;

export async function fetchBitmap(url: string): Promise<ImageBitmap> {
  const response = await fetch(url, { mode: 'cors', credentials: 'omit', signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
  const host = new URL(url).host;
  if (!response.ok) throw new TileServerAnswer(translateImageryRefusal('imagery.httpStatus', { host, status: response.status }), undefined, response.status);
  const type = response.headers.get('content-type') ?? '';
  if (!/^image\//i.test(type.trim())) {
    const exception = ogcException(await response.text());
    throw exception
      ? new TileServerAnswer(
          exception.code
            ? translateImageryRefusal('imagery.ogcExceptionCode', { host, code: exception.code, text: exception.text })
            : translateImageryRefusal('imagery.ogcException', { host, text: exception.text }),
          exception.code,
        )
      : new TileServerAnswer(
          type
            ? translateImageryRefusal('imagery.notAnImage', { host, type })
            : translateImageryRefusal('imagery.noContentType', { host }),
        );
  }
  return createImageBitmap(await response.blob());
}

/** How many tiles are asked for at the same time. */
const PARALLEL_TILES = 8;

/** Longitude/latitude box of a plan extent. Across the date line it ends beyond 180°. */
export async function lonLatBounds(terrainCrs: string, [minX, minY, maxX, maxY]: PlanBounds): Promise<Parsed<PlanBounds>> {
  const operation = await resolveProjectionOperation(terrainCrs);
  if (operation.kind === 'refused') return { ok: false, reason: translate('terrainImagery.failure.crsUnresolved', { crs: terrainCrs, reason: projectionRefusalText(operation.reason) }) };
  const toLonLat = proj4(operation.definition, 'EPSG:4326');
  const corners = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]].map((corner) => toLonLat.forward(corner) as number[]);
  const lats = corners.map(([, lat]) => lat);
  let lons = corners.map(([lon]) => lon);
  if (Math.max(...lons) - Math.min(...lons) > 180) lons = lons.map((lon) => (lon < 0 ? lon + 360 : lon));
  return { ok: true, value: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)] };
}

/** Whether `range` lies flat enough on the terrain to be draped. Known before any tile is asked for. */
export async function rangeIsPlanar(range: TileRange, terrainCrs: string): Promise<Parsed<unknown>> {
  const placement = xyzPlacement(range);
  const transform = await toTerrainCrs(placement.crs!, terrainCrs, (reason) => ({ ok: false as const, reason }));
  return transform.ok ? drapeProjection(placement, terrainCrs, transform.value) : transform;
}

/**
 * The tiles of `range` stitched onto one canvas, a few at a time, the corners first. Rejects with
 * the first failure, after which no further tile is asked for; so does `check`, called before each.
 */
export async function stitchTiles(
  context: OffscreenCanvasRenderingContext2D, range: TileRange, urlTemplate: string, check: () => void = () => {},
): Promise<void> {
  const tiles: Array<[number, number]> = [];
  for (let x = range.xMin; x <= range.xMax; x += 1) for (let y = range.yMin; y <= range.yMax; y += 1) tiles.push([x, y]);
  const isCorner = ([x, y]: [number, number]) => (x === range.xMin || x === range.xMax) && (y === range.yMin || y === range.yMax);
  const load = async ([x, y]: [number, number]) => {
    check();
    const tile = await fetchBitmap(xyzTileUrl(urlTemplate, range.zoom, x, y));
    try {
      context.drawImage(tile, (x - range.xMin) * 256, (y - range.yMin) * 256, 256, 256);
    } finally {
      tile.close();
    }
  };
  await Promise.all(tiles.filter(isCorner).map(load));
  const rest = tiles.filter((tile) => !isCorner(tile));
  let failed = false;
  await Promise.all(Array.from({ length: PARALLEL_TILES }, async () => {
    for (let tile = rest.shift(); tile && !failed; tile = rest.shift()) {
      try { await load(tile); } catch (error) { failed = true; throw error; }
    }
  }));
}

/** The tile mosaic over `bounds` (terrain CRS), stitched onto one canvas. */
async function xyzMosaic(spec: Extract<TileSourceSpec, { kind: 'xyz' }>, terrainCrs: string, bounds: PlanBounds) {
  const box = await lonLatBounds(terrainCrs, bounds);
  if (!box.ok) return box;
  const range = xyzTileRange(box.value, spec.zoom);
  const columns = range.xMax - range.xMin + 1;
  const rows = range.yMax - range.yMin + 1;
  if (columns > MAX_MOSAIC_TILES_PER_SIDE || rows > MAX_MOSAIC_TILES_PER_SIDE) {
    return { ok: false as const, reason: translate('terrainImagery.failure.tooManyTiles', { zoom: spec.zoom, columns, rows }) };
  }
  const planar = await rangeIsPlanar(range, terrainCrs);
  if (!planar.ok) return planar;
  const placement = xyzPlacement(range);
  const canvas = new OffscreenCanvas(placement.width, placement.height);
  const context = canvas.getContext('2d');
  if (!context) return { ok: false as const, reason: translate('terrainImagery.failure.noCanvas') };
  await stitchTiles(context, range, spec.urlTemplate);
  return { ok: true as const, value: { bitmap: canvas.transferToImageBitmap(), placement } };
}

/** Fetch, place and drape a tile source on one terrain model. */
export async function drapeTileSource(model: FederatedModel, spec: TileSourceSpec): Promise<Parsed<DrapeOutcome[]>> {
  const invalid = validateTileSource(spec);
  if (invalid) return { ok: false, reason: invalid };
  const crs = model.landXmlDocument ? terrainCrsOf(model.landXmlDocument) : siteContextTerrainCrs(model.spatialReference);
  if (!crs.ok) return crs;
  const bounds = terrainPlanBounds(model);
  if (!bounds) return { ok: false, reason: translate('terrainImagery.failure.noSurface') };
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
        ? ` ${translate('terrainImagery.failure.wmsCrs', { crs: crs.value })}`
        : '';
      return { ok: false, reason: translate('terrainImagery.failure.refused', { error: error.message.replace(/\.$/, '') }) + crsHint };
    }
    // No answer at all: a cross-origin refusal surfaces as a bare TypeError from fetch.
    return {
      ok: false,
      reason: translate('terrainImagery.failure.fetchFailed', { error: error instanceof Error ? error.message : String(error) }),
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
