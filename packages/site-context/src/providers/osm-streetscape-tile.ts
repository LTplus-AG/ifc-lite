/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { ContextBounds } from '../catalog/types.js';
import { clipStreetscapeGeometry } from './osm-streetscape-geometry.js';
import type { StreetscapeFeature, StreetscapeKind, StreetscapeMeshRole } from './osm-streetscape.js';

export type Tile = readonly [x: number, y: number];
export const STREETSCAPE_ZOOM = 14;
const TILE_COUNT = 2 ** STREETSCAPE_ZOOM;
const MAX_TILE_FEATURES = 20000;

function x(lon: number): number { return (lon + 180) / 360 * TILE_COUNT; }
function y(lat: number): number { return (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * TILE_COUNT; }
function lon(x: number): number { return x / TILE_COUNT * 360 - 180; }
function lat(y: number): number { return Math.atan(Math.sinh(Math.PI * (1 - 2 * y / TILE_COUNT))) * 180 / Math.PI; }

export function streetscapeTiles([west, south, east, north]: ContextBounds): Tile[] {
  const tiles: Tile[] = [];
  for (let row = Math.floor(y(north)); row < Math.ceil(y(south)); row++) {
    for (let col = Math.floor(x(west)); col < Math.ceil(x(east)); col++) tiles.push([col, row]);
  }
  return tiles;
}

function classify(layer: string, cls: string, brunnel: string): [StreetscapeKind, StreetscapeMeshRole] | null {
  if (layer === 'transportation' && ROAD_CLASSES.has(cls)) {
    return brunnel === 'bridge' ? ['bridge', 'bridge'] : ['road', 'road'];
  }
  if (layer === 'water' || layer === 'waterway') return ['water', 'water'];
  if (layer === 'landcover' && VEGETATION_CLASSES.has(cls)) return ['vegetation', cls === 'wood' ? 'canopy' : null];
  if (layer === 'poi' && cls === 'tree') return ['tree', null];
  return null;
}

const ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'track', 'path', 'raceway']);
const VEGETATION_CLASSES = new Set(['wood', 'grass', 'scrub', 'farmland']);
const LAYERS = ['transportation', 'water', 'waterway', 'landcover', 'poi'];

// Validate recursive protobuf message boundaries before invoking the vector
// decoder, whose length-delimited loops otherwise trust declared lengths.
function validateEnvelope(bytes: Uint8Array) {
  let offset = 0, features = 0;
  function scalar(end: number, count: number): number {
    let value = 0;
    for (let i = 0; i < count && offset < end; i++) {
      const byte = bytes[offset++];
      value += (byte & 127) * 128 ** i;
      if (byte < 128) return value;
    }
    throw new Error('Invalid vector-tile varint');
  }
  function fields(end: number, kind: 'tile' | 'layer' | 'feature' | 'value') {
    while (offset < end) {
      const tag = scalar(end, 5), wire = tag % 8, field = Math.floor(tag / 8);
      if (!field) throw new Error('Invalid vector-tile field');
      if (wire === 0) { scalar(end, 10); continue; }
      if (wire === 1 || wire === 5) {
        offset += wire === 1 ? 8 : 4;
        if (offset > end) throw new Error('Truncated vector-tile field');
        continue;
      }
      if (wire !== 2) throw new Error('Unsupported vector-tile field encoding');
      const size = scalar(end, 5), limit = offset + size;
      if (limit > end) throw new Error('Truncated vector-tile field');
      if (kind === 'tile' && field === 3) fields(limit, 'layer');
      else if (kind === 'layer' && field === 2) {
        if (++features > MAX_TILE_FEATURES || size > 65536) throw new Error('Vector-tile feature budget exceeded');
        fields(limit, 'feature');
      } else if (kind === 'layer' && field === 4) fields(limit, 'value');
      else if (kind === 'feature' && (field === 2 || field === 4)) {
        let count = 0;
        while (offset < limit) { scalar(limit, 5); count++; }
        if (field === 2 && count % 2) throw new Error('Invalid vector-tile tag pair');
      } else offset = limit;
    }
  }
  fields(bytes.length, 'tile');
}

export function decodeStreetscapeTile(bytes: Uint8Array, tile: Tile, release: string, bounds: ContextBounds,
  kinds: ReadonlySet<StreetscapeKind>, signal: AbortSignal): { features: StreetscapeFeature[]; rejected: number } {
  validateEnvelope(bytes);
  const [col, row] = tile;
  const tileBounds: ContextBounds = [lon(col), lat(row + 1), lon(col + 1), lat(row)];
  const decoded = new VectorTile(new PbfReader(bytes));
  const features: StreetscapeFeature[] = [];
  let rejected = 0;
  for (const name of LAYERS) {
    const layer = decoded.layers[name];
    if (!layer) continue;
    for (let i = 0; i < layer.length; i++) {
      signal.throwIfAborted();
      try {
        const item = layer.feature(i);
        const cls = item.properties.class;
        const brunnel = String(item.properties.brunnel ?? '');
        const role = classify(name, String(cls ?? ''), brunnel);
        if (!role || !kinds.has(role[0])) continue;
        // Reject unreasonable coordinates before GeoJSON projection and polygon clipping.
        const [x0, y0, x1, y1] = item.bbox();
        if (![x0, y0, x1, y1].every(v => Number.isFinite(v) && Math.abs(v) <= item.extent * 4)
          || item.extent < 1 || item.extent > 65536) throw new Error('Invalid tile feature bounds');
        if (lon(col + x1 / item.extent) < bounds[0] || lon(col + x0 / item.extent) > bounds[2]
          || lat(row + y0 / item.extent) < bounds[1] || lat(row + y1 / item.extent) > bounds[3]) continue;
        const geometry = clipStreetscapeGeometry(item.toGeoJSON(col, row, STREETSCAPE_ZOOM).geometry, bounds, tileBounds);
        if (!geometry) continue;
        const [kind, meshRole] = role;
        features.push({
          id: `openmaptiles:${release}:${STREETSCAPE_ZOOM}/${col}/${row}:${name}:${i}`,
          sourceFeatureId: item.id !== undefined && Number.isSafeInteger(item.id) ? String(item.id) : null,
          sourceLayer: name, classification: String(cls), kind, meshRole, geometry,
          grade: brunnel === 'bridge' ? 'elevated' : brunnel === 'tunnel' ? 'subsurface' : 'unknown',
          elevation: null, castsShadow: false,
        });
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        rejected++;
      }
    }
  }
  return { features, rejected };
}
