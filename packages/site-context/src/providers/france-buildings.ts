/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import earcut, { deviation } from 'earcut';
import { sampleTerrain, type TerrainGrid } from '../terrain-mesh.js';
import type { ContextSnapshotFeature } from '../snapshot-types.js';
import type { SiteContextMesh } from '../types.js';

type Point = [number, number];
type Polygon = Point[][];
const MAX_FEATURE_VERTICES = 2048;
export const FRANCE_MAX_VERTICES = 60_000;
export class FranceFootprintBudgetError extends Error {}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected a BD TOPO object');
  return value as Record<string, unknown>;
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function altitude(value: unknown): number | null {
  const h = number(value);
  return h !== null && h >= -500 && h <= 6000 ? h : null;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function parseFranceBuildingPage(bytes: Uint8Array, pageSize: number) {
  const body = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  const features = body.features;
  const matched = count(body.numberMatched);
  if (body.type !== 'FeatureCollection' ||
      record(record(body.crs).properties).name !== 'urn:ogc:def:crs:EPSG::2154' ||
      !Array.isArray(features) || features.length > pageSize || count(body.numberReturned) !== features.length) {
    throw new Error('Invalid Lambert-93 BD TOPO WFS response');
  }
  const timestamp = typeof body.timeStamp === 'string' ? body.timeStamp : null;
  return { features: features as unknown[], matched, timestamp };
}

function footprint(geometry: unknown): Polygon[] {
  const g = record(geometry);
  const polygons = g.type === 'MultiPolygon' ? g.coordinates : g.type === 'Polygon' ? [g.coordinates] : null;
  if (!Array.isArray(polygons) || polygons.length === 0) throw new Error('Expected polygonal BD TOPO geometry');
  let vertices = 0;
  return polygons.map((polygon: unknown) => {
    if (!Array.isArray(polygon) || !polygon.length) throw new Error('Missing BD TOPO exterior ring');
    return polygon.map((ring: unknown, index: number) => {
      if (!Array.isArray(ring) || ring.length < 4 || (vertices += ring.length) > MAX_FEATURE_VERTICES) {
        throw new Error('Invalid ring or BD TOPO footprint vertex budget exceeded');
      }
      const points: Point[] = [];
      for (const point of ring) {
        if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1]) ||
          point[0] < 0 || point[0] > 1_400_000 || point[1] < 6_000_000 || point[1] > 7_300_000) {
          throw new Error('Invalid Lambert-93 footprint coordinate');
        }
        const previous = points[points.length - 1];
        if (previous?.[0] !== point[0] || previous[1] !== point[1]) points.push([point[0], point[1]]);
      }
      const [x, y] = points[0];
      const last = points.pop();
      if (last?.[0] !== x || last[1] !== y || points.length < 3) throw new Error('Unclosed or degenerate BD TOPO footprint');
      const area = points.reduce((sum, [px, py], i) => {
        const [nx, ny] = points[(i + 1) % points.length];
        return sum + (px - x) * (ny - y) - (nx - x) * (py - y);
      }, 0);
      if (Math.abs(area) < 1e-6) throw new Error('Degenerate BD TOPO ring');
      return (area > 0) === (index === 0) ? points : points.reverse();
    });
  });
}

function volume(polygons: Polygon[], [ox, oy]: Point, height: number): SiteContextMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  const caps: number[] = [];
  const walls: number[] = [];
  for (const polygon of polygons) {
    const xy: number[] = [];
    const holes: number[] = [];
    for (const ring of polygon) {
      if (xy.length) holes.push(xy.length / 2);
      for (const [x, y] of ring) xy.push(x - ox, y - oy);
    }
    const triangles = earcut(xy, holes);
    if (!triangles.length || !(deviation(xy, holes, 2, triangles) < 1e-6)) throw new Error('Could not triangulate BD TOPO footprint');
    const n = xy.length / 2;
    const cap = positions.length / 3;
    for (const z of [height, 0]) {
      for (let i = 0; i < xy.length; i += 2) {
        positions.push(xy[i], xy[i + 1], z);
        normals.push(0, 0, z === 0 ? -1 : 1);
      }
    }
    for (let i = 0; i < triangles.length; i += 3) {
      const [a, b, c] = triangles.slice(i, i + 3);
      caps.push(cap + a, cap + b, cap + c);
      walls.push(cap + n + a, cap + n + c, cap + n + b);
    }
    for (const ring of polygon) {
      for (let k = 0; k < ring.length; k++) {
        const [x, y] = ring[k];
        const [nextX, nextY] = ring[(k + 1) % ring.length];
        const nx = nextY - y;
        const ny = x - nextX;
        const length = Math.hypot(nx, ny);
        const start = positions.length / 3;
        positions.push(x - ox, y - oy, 0, nextX - ox, nextY - oy, 0,
          nextX - ox, nextY - oy, height, x - ox, y - oy, height);
        for (let i = 0; i < 4; i++) normals.push(nx / length, ny / length, 0);
        walls.push(start, start + 1, start + 2, start, start + 2, start + 3);
      }
    }
  }
  return {
    positions: Float32Array.from(positions), normals: Float32Array.from(normals),
    indices: Uint32Array.from([...caps, ...walls]),
    parts: [{ name: 'roof', firstIndex: 0, indexCount: caps.length },
      { name: 'wall', firstIndex: caps.length, indexCount: walls.length }],
  };
}

export function franceBuildingIdentity(value: unknown) {
  const feature = record(value);
  const props = record(feature.properties);
  if (feature.type !== 'Feature' || typeof props.cleabs !== 'string' || !/^BATIMENT[A-Z0-9]{1,64}$/.test(props.cleabs)) {
    throw new Error('Missing stable BD TOPO CLEABS');
  }
  return { id: props.cleabs, props, geometry: feature.geometry };
}

export function buildFranceBuilding(input: ReturnType<typeof franceBuildingIdentity>, sourceId: string,
  remainingVertices: number, terrain?: TerrainGrid): { feature: ContextSnapshotFeature; vertices: number } {
  const polygons = footprint(input.geometry);
  const vertices = polygons.reduce((sum, polygon) => sum + polygon.reduce((total, ring) => total + ring.length, 0), 0);
  if (vertices > remainingVertices) throw new FranceFootprintBudgetError('BD TOPO footprint budget exceeded');
  const [x, y] = polygons[0][0][0];
  const p = input.props;
  const sourceBase = altitude(p.altitude_minimale_sol);
  const sampledBase = terrain && sampleTerrain(terrain, x, y);
  const base = sourceBase ?? (sampledBase !== undefined && Number.isFinite(sampledBase) ? sampledBase : null);
  const height = number(p.hauteur);
  const use = typeof p.usage_1 === 'string' ? p.usage_1 : null;
  const mesh = base !== null && height !== null && height > 0 && height <= 1000
    ? volume(polygons, [x, y], height) : null;
  return { vertices, feature: {
    id: `building:ign:${input.id}`, sourceId, sourceObjectId: input.id,
    ifcType: 'IfcBuilding', name: use ?? 'Bâtiment',
    origin: [x, y, base ?? 0], mesh,
    attributes: { IfcLite_SiteContextBuilding: {
      SourceId: input.id, ObjectType: use, HeightToHighestGutter: height, TerrainPoint: sourceBase,
      RoofMin: altitude(p.altitude_minimale_toit), RoofMax: altitude(p.altitude_maximale_toit),
    } },
    provenance: {
      base: sourceBase !== null ? 'BD TOPO altitude_minimale_sol'
        : base !== null ? 'RGE ALTI sampled at the first exterior vertex' : 'unavailable; anchor Z is a placeholder for a geometry-free record',
      geometry: 'flat footprint extrusion using declared height to the highest gutter',
      ...(!mesh ? { footprintLambert93: polygons } : {}),
      courtyardRings: polygons.reduce((total, polygon) => total + polygon.length - 1, 0),
      dateModification: typeof p.date_modification === 'string' ? p.date_modification : null,
      altimetryMethod: typeof p.methode_d_acquisition_altimetrique === 'string' ? p.methode_d_acquisition_altimetrique : null,
      altimetryPrecisionMetres: number(p.precision_altimetrique),
    },
  } };
}
