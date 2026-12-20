/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

interface TerrainGrid {
  size: number;
  step: number;
  /** Metres above the site elevation, row-major from southwest to northeast. */
  heights: number[];
}

export interface TerrainData {
  near: TerrainGrid;
  far: TerrainGrid;
  elevation: number;
  attribution: string;
}

const EARTH_RADIUS = 6_371_008.8;
const TILE_SIZE = 256;
const MAX_LATITUDE = 85.0511287798066;
const MAX_TILES_PER_GRID = 64;
const RADIANS = Math.PI / 180;
const ATTRIBUTION = 'Mapzen Terrain Tiles on AWS Open Data. Source credits: https://github.com/tilezen/joerd/blob/master/docs/attribution.md';
const TILE_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';

type Point = [longitude: number, latitude: number];
type Tile = [zoom: number, x: number, y: number];
type Pixel = [tile: string, offset: number];

function gridPoints(latitude: number, longitude: number, radius: number, halfSize: number): Point[] {
  const points: Point[] = [];
  const step = radius / halfSize;
  const lat = latitude * RADIANS;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  for (let row = -halfSize; row <= halfSize; row++) {
    for (let col = -halfSize; col <= halfSize; col++) {
      const east = col * step;
      const north = row * step;
      const distance = Math.hypot(east, north) / EARTH_RADIUS;
      const bearing = Math.atan2(east, north);
      const sinDistance = Math.sin(distance);
      const targetLat = Math.asin(sinLat * Math.cos(distance) + cosLat * sinDistance * Math.cos(bearing));
      const targetLon = longitude + Math.atan2(
        Math.sin(bearing) * sinDistance * cosLat,
        Math.cos(distance) - sinLat * Math.sin(targetLat),
      ) / RADIANS;
      if (Math.abs(targetLat / RADIANS) > MAX_LATITUDE) {
        throw new Error('Terrain coverage is unavailable beyond the Web Mercator latitude limit');
      }
      points.push([targetLon, targetLat]);
    }
  }
  return points;
}

function planGrid(points: Point[], zoom: number) {
  const worldPixels = TILE_SIZE * 2 ** zoom;
  const tiles = new Map<string, Tile>();
  const pixels = points.map(([longitude, latitude]): Pixel => {
    const x = Math.floor((longitude + 180) / 360 * worldPixels);
    const wrappedX = ((x % worldPixels) + worldPixels) % worldPixels;
    const y = Math.max(0, Math.min(worldPixels - 1,
      Math.floor((1 - Math.asinh(Math.tan(latitude)) / Math.PI) * worldPixels / 2),
    ));
    const tileX = Math.floor(wrappedX / TILE_SIZE);
    const tileY = Math.floor(y / TILE_SIZE);
    const key = `${zoom}/${tileX}/${tileY}`;
    tiles.set(key, [zoom, tileX, tileY]);
    return [key, 4 * ((y % TILE_SIZE) * TILE_SIZE + wrappedX % TILE_SIZE)];
  });
  return { tiles, pixels };
}

async function readTile(tile: Tile, signal: AbortSignal): Promise<Uint8ClampedArray> {
  const path = tile.join('/');
  const response = await fetch(`${TILE_URL}/${path}.png`, { signal });
  if (!response.ok) throw new Error(`Terrain tile ${path} is unavailable (HTTP ${response.status})`);
  const blob = await response.blob();
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    signal.throwIfAborted();
    if (bitmap.width !== TILE_SIZE || bitmap.height !== TILE_SIZE) {
      throw new Error(`Terrain tile ${path} has invalid dimensions`);
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = TILE_SIZE;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Terrain decoding requires a 2D canvas');
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
  } finally {
    bitmap.close();
  }
}

export async function fetchTerrain(
  latitude: number,
  longitude: number,
  radius = 2000,
  horizonRadius = 50_000,
  signal: AbortSignal,
): Promise<TerrainData> {
  signal.throwIfAborted();
  if (!Number.isFinite(latitude) || Math.abs(latitude) > MAX_LATITUDE
    || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
    throw new Error('Site coordinates are outside AWS Terrain Tiles coverage');
  }
  if (!(radius >= 500 && radius <= 5000) || !(horizonRadius >= 10_000 && horizonRadius <= 80_000)) {
    throw new Error('Terrain radii must be 500–5000 m for the near grid and 10–80 km for the horizon');
  }

  function prepare(distance: number, halfSize: number, maxZoom: number) {
    const points = gridPoints(latitude, longitude, distance, halfSize);
    const step = distance / halfSize;
    let zoom = Math.max(0, Math.min(maxZoom, Math.ceil(Math.log2(
      2 * Math.PI * EARTH_RADIUS * Math.cos(latitude * RADIANS) / (TILE_SIZE * step),
    ))));
    let plan = planGrid(points, zoom);
    while (plan.tiles.size > MAX_TILES_PER_GRID) plan = planGrid(points, --zoom);
    return { ...plan, size: 2 * halfSize + 1, step };
  }

  const near = prepare(radius, 64, 14);
  const far = prepare(horizonRadius, 80, 11);
  const tiles = new Map([...near.tiles, ...far.tiles]);
  const pending = tiles.entries();
  const decoded = new Map<string, Uint8ClampedArray>();
  const controller = new AbortController();
  const requestSignal = AbortSignal.any([signal, controller.signal]);
  try {
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (const [key, tile] of pending) {
        requestSignal.throwIfAborted();
        decoded.set(key, await readTile(tile, requestSignal));
      }
    }));
  } catch (error) {
    controller.abort();
    throw error;
  }
  signal.throwIfAborted();

  function elevationAt([key, offset]: Pixel): number {
    const rgba = decoded.get(key);
    if (!rgba || rgba[offset + 3] !== 255) throw new Error(`Terrain coverage is missing in tile ${key}`);
    return rgba[offset] * 256 + rgba[offset + 1] + rgba[offset + 2] / 256 - 32768;
  }

  const elevation = elevationAt(near.pixels[Math.floor(near.pixels.length / 2)]);
  function relativeGrid({ size, step, pixels }: typeof near): TerrainGrid {
    return { size, step, heights: pixels.map(pixel => elevationAt(pixel) - elevation) };
  }
  return { near: relativeGrid(near), far: relativeGrid(far), elevation, attribution: ATTRIBUTION };
}
