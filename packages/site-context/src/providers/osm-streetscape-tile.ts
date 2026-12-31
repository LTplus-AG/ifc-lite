/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { VectorTileLayer } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { ContextBounds } from '../catalog/types.js';
import { clipStreetscapeGeometry } from './osm-streetscape-geometry.js';
import type { StreetscapeFeature, StreetscapeKind, StreetscapeMeshRole } from './osm-streetscape.js';

export type Tile = readonly [x: number, y: number];
export const STREETSCAPE_ZOOM = 14;
const TILE_COUNT = 2 ** STREETSCAPE_ZOOM;
const MAX_TILE_FEATURES = 20000;
const MAX_FEATURE_POINTS = 20000;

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

// OpenMapTiles groups trams, metros and light rail under transit. Skip platforms
// and other non-track features even when they share a transport layer.
const URBAN_RAIL = new Set(['tram', 'subway', 'light_rail', 'monorail', 'funicular']);

function classify(layer: string, cls: string, brunnel: string, subclass: string, type: number): [StreetscapeKind, StreetscapeMeshRole] | null {
  if (layer === 'transportation' && type === 2 && (cls === 'rail' || (cls === 'transit' && URBAN_RAIL.has(subclass)))) {
    return ['rail', null];
  }
  if (layer === 'transportation' && ROAD_CLASSES.has(cls)) {
    return brunnel === 'bridge' ? ['bridge', 'bridge'] : ['road', 'road'];
  }
  if (layer === 'water' || layer === 'waterway') return ['water', 'water'];
  if (layer === 'landcover' && VEGETATION_CLASSES.has(cls)) return ['vegetation', cls === 'wood' ? 'canopy' : null];
  if (layer === 'poi' && cls === 'tree') return ['tree', null];
  return null;
}

/** OpenStreetMap's `layer` tells what lies above or below something else where neither a bridge nor a tunnel is tagged. */
function gradeOf(brunnel: string, level: number): StreetscapeFeature['grade'] {
  if (brunnel === 'bridge' || (brunnel !== 'tunnel' && level > 0)) return 'elevated';
  return brunnel === 'tunnel' || level < 0 ? 'subsurface' : 'unknown';
}

const ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'track', 'path', 'raceway']);
const VEGETATION_CLASSES = new Set(['wood', 'grass', 'scrub', 'farmland']);
const LAYERS = ['transportation', 'water', 'waterway', 'landcover', 'poi'];

// Validate recursive protobuf message boundaries before invoking the vector
// decoder, whose length-delimited loops otherwise trust declared lengths.
// Layers that no class reads are skipped, however large their features are.
function readLayers(bytes: Uint8Array, names: readonly string[] = LAYERS): { layer: VectorTileLayer; refused: ReadonlySet<number> }[] {
  const layers: { layer: VectorTileLayer; refused: ReadonlySet<number> }[] = [];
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
  /** Walks one message and hands over the start and end of each length-delimited field. */
  function fields(end: number, message?: (field: number, limit: number) => void) {
    while (offset < end) {
      const tag = scalar(end, 5), wire = tag % 8, field = Math.floor(tag / 8);
      if (!field) throw new Error('Invalid vector-tile field');
      if (wire === 0) { scalar(end, 10); continue; }
      if (wire !== 1 && wire !== 2 && wire !== 5) throw new Error('Unsupported vector-tile field encoding');
      const size = wire === 2 ? scalar(end, 5) : wire === 1 ? 8 : 4, limit = offset + size;
      if (limit > end) throw new Error('Truncated vector-tile field');
      if (wire === 2) message?.(field, limit);
      offset = limit;
    }
  }
  /** Whether a geometry is well formed and within the point limit. The decoder adds a point for each repeat of any command. */
  function drawable(end: number): boolean {
    let points = 0;
    while (offset < end) {
      const command = scalar(end, 5), kind = command % 8, count = Math.floor(command / 8);
      points += count;
      if (points > MAX_FEATURE_POINTS || (kind === 7 ? count !== 1 : kind !== 1 && kind !== 2)) return false;
      if (kind !== 7) for (let i = 0; i < count * 2; i++) scalar(end, 5);
    }
    return true;
  }
  fields(bytes.length, (field, end) => {
    if (field !== 3) return;
    const start = offset, refused = new Set<number>();
    let index = 0;
    let name = '';
    fields(end, (part, limit) => { if (part === 1) name = new TextDecoder().decode(bytes.subarray(offset, limit)); });
    if (!names.includes(name)) return;
    offset = start;
    fields(end, (part, limit) => {
      if (part === 4) fields(limit);
      if (part !== 2) return;
      if (++features > MAX_TILE_FEATURES) throw new Error('Vector-tile feature budget exceeded');
      const feature = index++;
      fields(limit, (packed, last) => {
        if (packed === 4 && !drawable(last)) refused.add(feature);
        if (packed !== 2) return;
        let count = 0;
        while (offset < last) { scalar(last, 5); count++; }
        if (count % 2) throw new Error('Invalid vector-tile tag pair');
      });
    });
    layers.push({ layer: new VectorTileLayer(new PbfReader(bytes.subarray(start, end)), end - start), refused });
  });
  return layers;
}

/** Decodes until `expires`, a `performance.now()` time: decoding holds the thread, so no timer can fire meanwhile. */
export function decodeStreetscapeTile(bytes: Uint8Array, tile: Tile, release: string, bounds: ContextBounds,
  kinds: ReadonlySet<StreetscapeKind>, expires: number): { features: StreetscapeFeature[]; rejected: number; expired: boolean } {
  const [col, row] = tile;
  const tileBounds: ContextBounds = [lon(col), lat(row + 1), lon(col + 1), lat(row)];
  const features: StreetscapeFeature[] = [];
  let rejected = 0;
  for (const { layer, refused } of readLayers(bytes)) {
    const { name } = layer;
    for (let i = 0; i < layer.length; i++) {
      if (performance.now() > expires) return { features, rejected, expired: true };
      try {
        const item = layer.feature(i);
        const cls = item.properties.class;
        const brunnel = String(item.properties.brunnel ?? '');
        const role = classify(name, String(cls ?? ''), brunnel, String(item.properties.subclass ?? ''), item.type);
        if (!role || !kinds.has(role[0])) continue;
        // Refuse unreasonable geometry before it is read, projected and clipped.
        if (refused.has(i)) throw new Error('Invalid or oversized tile feature');
        const [x0, y0, x1, y1] = item.bbox();
        if (![x0, y0, x1, y1].every(v => Number.isFinite(v) && Math.abs(v) <= item.extent * 4)
          || item.extent < 1 || item.extent > 65536) throw new Error('Invalid tile feature bounds');
        if (lon(col + x1 / item.extent) < bounds[0] || lon(col + x0 / item.extent) > bounds[2]
          || lat(row + y0 / item.extent) < bounds[1] || lat(row + y1 / item.extent) > bounds[3]) continue;
        const source = item.toGeoJSON(col, row, STREETSCAPE_ZOOM).geometry;
        const clipped = clipStreetscapeGeometry(source, bounds, tileBounds);
        if (!clipped) continue;
        const [kind, meshRole] = role;
        features.push({
          id: `openmaptiles:${release}:${STREETSCAPE_ZOOM}/${col}/${row}:${name}:${i}`,
          sourceFeatureId: item.id !== undefined && Number.isSafeInteger(item.id) ? String(item.id) : null,
          sourceLayer: name, classification: String(cls), kind, meshRole, ...clipped,
          grade: gradeOf(brunnel, Number(item.properties.layer ?? 0)),
          elevation: null, castsShadow: false,
        });
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        rejected++;
      }
    }
  }
  return { features, rejected, expired: false };
}

const MAP_LAYERS = ['landcover', 'landuse', 'park', 'water', 'waterway', 'transportation', 'building'];

export interface StreetMapShape {
  layer: string;
  class: string;
  area: boolean;
  tunnel: boolean;
  /** Rings of an area or parts of a line, in fractions of the tile from its north-west corner. */
  parts: Array<Array<[x: number, y: number]>>;
}

/** Ground cover, water, streets and building outlines of one tile, for drawing. Malformed features are left out. */
export function decodeStreetMapTile(bytes: Uint8Array): StreetMapShape[] {
  const shapes: StreetMapShape[] = [];
  for (const { layer, refused } of readLayers(bytes, MAP_LAYERS)) {
    for (let i = 0; i < layer.length; i++) {
      if (refused.has(i)) continue;
      try {
        const item = layer.feature(i);
        if (item.type !== 2 && item.type !== 3 || !(item.extent >= 1 && item.extent <= 65536)) continue;
        shapes.push({
          layer: layer.name, class: String(item.properties.class ?? ''), area: item.type === 3, tunnel: item.properties.brunnel === 'tunnel',
          parts: item.loadGeometry().map(part => part.map(point => [point.x / item.extent, point.y / item.extent])),
        });
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        // swallow-ok: malformed vector tile features are skipped per feature so remaining shapes still render
      }
    }
  }
  return shapes;
}
