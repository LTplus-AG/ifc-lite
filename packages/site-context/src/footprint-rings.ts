/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded polygon ring extraction for footprint intermediates:
 * 1. Explicit feature/attribute `polygons` or `rings` (WGS84 CRS84),
 * 2. OGC 2D WKB Polygon / MultiPolygon (`source_wkb_hex`, outer + holes + parts),
 * 3. Directed half-edge boundary recovery from projected planar triangle meshes
 *    (used only when a synthetic fixture carries a stub WKB header).
 */

export type Ring2D = Array<[number, number]>;
export type Polygon2D = Ring2D[];

const MAX_WKB_BYTES = 16 * 1024 * 1024;
const MAX_WKB_VERTICES = 1_000_000;

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length < 18 || hex.length % 2 !== 0 || hex.length / 2 > MAX_WKB_BYTES) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (!Number.isFinite(byte)) return null;
    out[i] = byte;
  }
  return out;
}

/** Decode OGC 2D WKB Polygon (type 3) or MultiPolygon (type 6) into WGS84 rings, or null for stubs. */
export function decodeWkbPolygons(hex: string): Polygon2D[] | null {
  const bytes = hexToBytes(hex);
  if (!bytes) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let cursor = 0;
  let remainingVertices = MAX_WKB_VERTICES;

  const readHeader = (): { little: boolean; kind: number } | null => {
    if (cursor + 5 > bytes.byteLength) return null;
    const order = view.getUint8(cursor);
    if (order !== 0 && order !== 1) return null;
    const little = order === 1;
    const kind = view.getUint32(cursor + 1, little);
    cursor += 5;
    return { little, kind };
  };

  const readPolygon = (little: boolean): Polygon2D | null => {
    if (cursor + 4 > bytes.byteLength) return null;
    const ringCount = view.getUint32(cursor, little);
    cursor += 4;
    if (ringCount === 0 || ringCount > remainingVertices || ringCount > Math.floor((bytes.byteLength - cursor) / 4)) return null;
    const rings: Polygon2D = [];
    for (let r = 0; r < ringCount; r++) {
      if (cursor + 4 > bytes.byteLength) return null;
      const pointCount = view.getUint32(cursor, little);
      cursor += 4;
      if (pointCount < 4 || pointCount > remainingVertices || pointCount > Math.floor((bytes.byteLength - cursor) / 16)) return null;
      remainingVertices -= pointCount;
      const ring: Ring2D = [];
      for (let p = 0; p < pointCount; p++) {
        const lon = view.getFloat64(cursor, little);
        const lat = view.getFloat64(cursor + 8, little);
        cursor += 16;
        if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
        ring.push([lon, lat]);
      }
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) return null;
      rings.push(ring);
    }
    return rings;
  };

  const header = readHeader();
  if (!header) return null;
  const polygons: Polygon2D[] = [];
  if (header.kind === 3) {
    const poly = readPolygon(header.little);
    if (!poly) return null;
    polygons.push(poly);
  } else if (header.kind === 6) {
    if (cursor + 4 > bytes.byteLength) return null;
    const polyCount = view.getUint32(cursor, header.little);
    cursor += 4;
    if (polyCount === 0 || polyCount > remainingVertices || polyCount > Math.floor((bytes.byteLength - cursor) / 9)) return null;
    for (let i = 0; i < polyCount; i++) {
      const member = readHeader();
      if (!member || member.kind !== 3) return null;
      const poly = readPolygon(member.little);
      if (!poly) return null;
      polygons.push(poly);
    }
  } else {
    return null;
  }
  if (cursor !== bytes.byteLength) return null;
  return polygons;
}

function parseRing(value: unknown): Ring2D | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const ring: Ring2D = [];
  for (const pt of value) {
    if (!Array.isArray(pt) || pt.length < 2) return null;
    const x = pt[0];
    const y = pt[1];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (Math.abs(x) > 180 || Math.abs(y) > 90) return null;
    ring.push([x, y]);
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
  return ring.length >= 4 ? ring : null;
}

function parsePolygon(value: unknown): Polygon2D | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const rings: Polygon2D = [];
  for (const item of value) {
    const ring = parseRing(item);
    if (!ring) return null;
    rings.push(ring);
  }
  return rings;
}

/** Extract explicit WGS84 `polygons` or `rings` when attached to a feature or its attributes. */
export function extractExplicitPolygons(
  feature: object,
  attrs: Record<string, unknown>,
): Polygon2D[] | null {
  const rawPolys = ('polygons' in feature ? feature.polygons : undefined) ?? attrs.polygons;
  if (Array.isArray(rawPolys) && rawPolys.length > 0) {
    const polygons: Polygon2D[] = [];
    for (const item of rawPolys) {
      const poly = parsePolygon(item);
      if (!poly) return null;
      polygons.push(poly);
    }
    return polygons;
  }
  const rawRings = ('rings' in feature ? feature.rings : undefined) ?? attrs.rings;
  if (Array.isArray(rawRings) && rawRings.length > 0) {
    const poly = parsePolygon(rawRings);
    return poly ? [poly] : null;
  }
  return null;
}

export function signedRingArea(ring: ReadonlyArray<readonly [number, number]>): number {
  let sum = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return sum * 0.5;
}

function pointInRing(pt: readonly [number, number], ring: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false;
  const [px, py] = pt;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Recover exterior and hole polygon rings from a projected planar triangle mesh via half-edge cancellation. */
export function extractMeshBoundaryPolygons(
  origin: readonly [number, number, number],
  positions: readonly number[],
  indices: readonly number[],
): Polygon2D[] {
  const coords: Array<[number, number]> = [];
  const keyToId = new Map<string, number>();
  const vertToId: number[] = [];
  for (let i = 0; i < positions.length; i += 3) {
    const x = origin[0] + positions[i];
    const y = origin[1] + positions[i + 1];
    const key = `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;
    let id = keyToId.get(key);
    if (id === undefined) {
      id = coords.length;
      keyToId.set(key, id);
      coords.push([x, y]);
    }
    vertToId.push(id);
  }

  const edges = new Map<string, { from: number; to: number; count: number }>();
  const addEdge = (from: number, to: number) => {
    const revKey = `${to}->${from}`;
    const rev = edges.get(revKey);
    if (rev && rev.count > 0) {
      rev.count--;
      if (rev.count === 0) edges.delete(revKey);
      return;
    }
    const key = `${from}->${to}`;
    const existing = edges.get(key);
    if (existing) existing.count++;
    else edges.set(key, { from, to, count: 1 });
  };

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = vertToId[indices[i]];
    let b = vertToId[indices[i + 1]];
    let c = vertToId[indices[i + 2]];
    if (a === undefined || b === undefined || c === undefined || a === b || b === c || c === a) continue;
    const pa = coords[a];
    const pb = coords[b];
    const pc = coords[c];
    const cross = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]);
    if (Math.abs(cross) < 1e-12) continue;
    if (cross < 0) { const tmp = b; b = c; c = tmp; }
    addEdge(a, b);
    addEdge(b, c);
    addEdge(c, a);
  }

  const outgoing = new Map<number, number[]>();
  for (const edge of edges.values()) {
    let list = outgoing.get(edge.from);
    if (!list) { list = []; outgoing.set(edge.from, list); }
    for (let k = 0; k < edge.count; k++) list.push(edge.to);
  }

  const loops: Ring2D[] = [];
  for (const [start, targets] of outgoing) {
    while (targets.length > 0) {
      const chain: number[] = [start];
      let current = targets.pop()!;
      const maxSteps = coords.length + 2;
      let steps = 0;
      while (current !== start && steps < maxSteps) {
        chain.push(current);
        const nextList = outgoing.get(current);
        if (!nextList || nextList.length === 0) break;
        current = nextList.pop()!;
        steps++;
      }
      if (current === start && chain.length >= 3) {
        const ring: Ring2D = chain.map((id) => [coords[id][0], coords[id][1]]);
        ring.push([ring[0][0], ring[0][1]]);
        loops.push(ring);
      }
    }
  }

  const MAX_BOUNDARY_LOOPS = 50_000;
  const MAX_BOUNDARY_CONTAINMENT_CHECKS = 500_000;
  if (loops.length > MAX_BOUNDARY_LOOPS) {
    throw new Error(`Footprint boundary reconstruction exceeds finite loop budget (${MAX_BOUNDARY_LOOPS})`);
  }

  const exteriors: Array<{ ring: Ring2D; area: number; minX: number; minY: number; maxX: number; maxY: number; holes: Ring2D[] }> = [];
  const holes: Ring2D[] = [];
  for (const ring of loops) {
    const area = signedRingArea(ring);
    if (area > 1e-9) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      exteriors.push({ ring, area, minX, minY, maxX, maxY, holes: [] });
    } else if (area < -1e-9) {
      holes.push(ring);
    }
  }
  if (exteriors.length === 0) {
    for (const ring of holes) {
      const reversed = [...ring].reverse();
      exteriors.push({ ring: reversed, area: Math.abs(signedRingArea(reversed)), minX: 0, minY: 0, maxX: 0, maxY: 0, holes: [] });
    }
    return exteriors.map((entry) => [entry.ring]);
  }
  let containmentWork = 0;
  for (const hole of holes) {
    const [hx, hy] = hole[0];
    let best: { ring: Ring2D; area: number; holes: Ring2D[] } | null = null;
    for (const ext of exteriors) {
      if (++containmentWork > MAX_BOUNDARY_CONTAINMENT_CHECKS) {
        throw new Error(`Footprint boundary hole-assignment exceeds finite work budget (${MAX_BOUNDARY_CONTAINMENT_CHECKS})`);
      }
      if (hx < ext.minX || hx > ext.maxX || hy < ext.minY || hy > ext.maxY) continue;
      containmentWork += ext.ring.length;
      if (containmentWork > MAX_BOUNDARY_CONTAINMENT_CHECKS) {
        throw new Error(`Footprint boundary hole-assignment exceeds finite work budget (${MAX_BOUNDARY_CONTAINMENT_CHECKS})`);
      }
      if (pointInRing(hole[0], ext.ring) && (!best || ext.area < best.area)) best = ext;
    }
    if (best) best.holes.push(hole);
  }
  return exteriors.map((entry) => [entry.ring, ...entry.holes]);
}

/** Compute area-weighted centroid of a closed 2D ring (falling back to vertex mean). */
export function ringCentroid(ring: ReadonlyArray<readonly [number, number]>): [number, number] {
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[i + 1];
    const cross = x0 * y1 - x1 * y0;
    area2 += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(area2) > 1e-9) return [cx / (3 * area2), cy / (3 * area2)];
  const count = Math.max(1, ring.length - 1);
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < count; i++) { sx += ring[i][0]; sy += ring[i][1]; }
  return [sx / count, sy / count];
}

/** Sample ground elevation at a polygon's centroid, falling back to mean of valid ring vertices. */
export function samplePolygonGroundElevation(
  exteriorRing: ReadonlyArray<readonly [number, number]>,
  sampler: (x: number, y: number) => number | null,
): number | null {
  const [cx, cy] = ringCentroid(exteriorRing);
  const centerSample = sampler(cx, cy);
  if (typeof centerSample === 'number' && Number.isFinite(centerSample)) return centerSample;
  let sum = 0;
  let count = 0;
  for (let i = 0; i + 1 < exteriorRing.length; i++) {
    const sample = sampler(exteriorRing[i][0], exteriorRing[i][1]);
    if (typeof sample === 'number' && Number.isFinite(sample)) {
      sum += sample;
      count++;
    }
  }
  return count > 0 ? sum / count : null;
}
