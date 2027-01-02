/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveTransformOperation } from '@ifc-lite/geo';
import { contextSnapshotFromCityModel, type CityModelSource } from '../city-model.js';
import { elevationTargetFrame } from '../elevation-snapshot.js';
import type { ContextSnapshot } from '../snapshot-types.js';
import type { TerrainTileOptions } from './mapterhorn.js';

export const HALF_WORLD = 20_037_508.342789244;
export type Bounds = readonly [number, number, number, number];
export interface Lattice extends Window {
  step: number;
  usage: { requests: number; bytes: number };
  /** Height at a world pixel, or null where no tile is published or the pixel holds no height (transparent or damaged). */
  heightAt(px: number, py: number): number | null;
}

export interface Window { zoom: number; left: number; top: number; width: number; height: number }

/** Web Mercator position in pixels from the north-west corner of the world. */
export function worldPixel(lon: number, lat: number, zoom: number, tilePixels: number): [number, number] {
  const world = tilePixels * 2 ** zoom;
  return [(lon + 180) / 360 * world, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * world];
}

/** Pixel window, including the ring of neighbours whose centres enclose the bounds. It ends at the date line. */
export function windowAt([west, south, east, north]: Bounds, zoom: number, tilePixels: number): Window {
  const world = tilePixels * 2 ** zoom;
  const x = (lon: number) => worldPixel(lon, 0, zoom, tilePixels)[0], y = (lat: number) => worldPixel(0, lat, zoom, tilePixels)[1];
  const left = Math.max(0, Math.floor(x(west) - 0.5)), top = Math.max(0, Math.floor(y(north) - 0.5));
  return {
    zoom, left, top,
    width: Math.min(world - 1, Math.ceil(x(east) - 0.5)) - left + 1,
    height: Math.min(world - 1, Math.ceil(y(south) - 0.5)) - top + 1,
  };
}

export function tilesOf({ left, top, width, height }: Window, tilePixels: number): Array<{ x: number; y: number }> {
  const tiles: Array<{ x: number; y: number }> = [];
  for (let y = Math.floor(top / tilePixels); y * tilePixels < top + height; y++) {
    for (let x = Math.floor(left / tilePixels); x * tilePixels < left + width; x++) tiles.push({ x, y });
  }
  return tiles;
}

export async function readBoundedTileBlob(
  response: Response,
  cap: number,
  usage: { bytes: number },
  maxTotalBytes: number,
): Promise<Blob> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength)) {
    const declared = Number(contentLength);
    if (declared > cap || declared > maxTotalBytes - usage.bytes) {
      await response.body?.cancel();
      throw new Error('Terrain tile exceeds transfer byte budget');
    }
  }
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > cap || buffer.byteLength > maxTotalBytes - usage.bytes) {
      throw new Error('Terrain tile exceeds transfer byte budget');
    }
    usage.bytes += buffer.byteLength;
    return new Blob([buffer], { type: response.headers.get('content-type') || 'image/webp' });
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      usage.bytes += chunk.value.byteLength;
      if (length > cap || usage.bytes > maxTotalBytes) {
        throw new Error('Terrain tile exceeds transfer byte budget');
      }
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new Blob([bytes], { type: response.headers.get('content-type') || 'image/webp' });
}

/** Both tile families use a north-west origin and pixel centres. Project in double precision before Rust meshes the valid cells. */
export async function terrainGridSnapshot(options: Pick<TerrainTileOptions, 'bounds' | 'buildHeightGrid' | 'decoderVersion'>, lattice: Lattice, source: {
  providerId: string;
  name: string;
  sourceKind: string;
  credit: NonNullable<CityModelSource['attribution']>[number];
  rights: NonNullable<CityModelSource['rights']>;
  verticalCrs: string | null;
  heightReference: string;
  warning: string;
}): Promise<ContextSnapshot> {
  const { bounds } = options;
  const { zoom, left, top, width, height, step, usage, heightAt } = lattice;
  const target = elevationTargetFrame(bounds);
  const operation = await resolveTransformOperation({
    source: { crs: { name: 'EPSG:3857' }, axisOrder: 'east-north' }, target: { crs: { name: target }, axisOrder: 'east-north' },
    requestedToleranceMetres: 1, accuracyPolicy: 'allow-unestablished', verticalPolicy: 'context-preview-unconverted',
  });
  if (operation.kind === 'refused') throw new Error(`Terrain placement refused: ${operation.reason}`);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let allValid = true;
  const positions: number[][] = [];
  const valid: boolean[] = [];
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const px = left + column, py = top + row;
    const sample = heightAt(px, py), z = sample ?? 0;
    const point = operation.transform([(px + 0.5) * step - HALF_WORLD, HALF_WORLD - (py + 0.5) * step, z]);
    if (!point) throw new Error('Terrain lies outside the admitted projection area');
    // The operation returns a fresh tuple and preserves the unconverted height.
    positions.push(point);
    minX = Math.min(minX, point[0]);
    minY = Math.min(minY, point[1]);
    maxX = Math.max(maxX, point[0]);
    maxY = Math.max(maxY, point[1]);
    if (sample === null) allValid = false;
    valid.push(sample !== null);
  }
  const model = options.buildHeightGrid(new TextEncoder().encode(JSON.stringify({ width, height, positions, valid,
    metadata: { format: 'HeightGrid', referenceSystem: target, sourceKind: source.sourceKind } })));
  const id = `${source.providerId}:${zoom}/${left}/${top}/${width}x${height}`;
  const spacing = step * Math.cos((bounds[1] + bounds[3]) / 2 * Math.PI / 180);
  const complete = model.complete && allValid;
  const extent = (): [number, number, number, number] => [minX, minY, maxX, maxY];
  const snapshot = await contextSnapshotFromCityModel(model, {
    id, name: source.name, format: 'HeightGrid', providerId: source.providerId, datasetId: source.credit.datasetId, release: null,
    rights: source.rights,
    outputFrame: { crs: target, verticalCrs: source.verticalCrs },
    originalFrame: { crs: 'EPSG:3857', verticalCrs: null, horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    operation: { kind: 'converted', description: `${operation.operation.description}; ${source.heightReference}.`, accuracyMetres: null },
    attribution: [source.credit],
    provenance: { decoderVersion: options.decoderVersion, zoom, sampleSpacingMetres: spacing, transport: { ...usage }, requestedBounds: [...bounds] },
  });
  const layer = snapshot.layers[0];
  layer.complete = complete;
  layer.coverage = { status: complete ? 'complete' : 'partial', requestedExtent: extent(), receivedExtent: complete ? extent() : null,
    reasons: complete ? [] : ['Some terrain heights for this area are missing or damaged at the source.'] };
  layer.provenance = { ...layer.provenance,
    ...(complete && source.verticalCrs ? { terrainReplacement: { compatibilityKey: `${target}/unknown/${source.providerId}/${zoom}`, sourceId: id } } : {}),
    receivedTerrainCoverage: { frame: 'EPSG:4326', complete, patches: complete ? [{ bounds: [...bounds], sourceId: id }] : [] } };
  layer.issues.push({ code: 'context-heights-approximate', severity: 'warning',
    message: `Context terrain at about ${spacing.toFixed(1)} m spacing. ${source.warning}` });
  return snapshot;
}
