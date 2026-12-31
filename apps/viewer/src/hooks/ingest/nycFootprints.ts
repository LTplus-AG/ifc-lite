/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CityModelData } from '@ifc-lite/site-context';
import { NYC_CREDIT } from '@/lib/site-context/nyc-coverage';
import type { RequestBox } from '@/lib/site-context/request-boxes';

const ENDPOINT = 'https://data.cityofnewyork.us/resource/5zhs-2jue.json';
const MAX_BUILDINGS = 4_000;
const MAX_BYTES = 6 * 1024 * 1024;
const MAX_POINTS = 100_000;
const MAX_BUILDING_POINTS = 2048;
const METRES_PER_FOOT = 0.3048;

function query([w, s, e, n]: RequestBox): string {
  // Intersect rather than contain: a building crossing the edge keeps its full footprint.
  const polygon = `POLYGON ((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`;
  const params = new URLSearchParams({
    $select: 'doitt_id,feature_code,height_roof,the_geom',
    $where: `feature_code = '2100' AND intersects(the_geom, '${polygon}')`,
    $order: 'doitt_id',
    $limit: String(MAX_BUILDINGS + 1),
  });
  return `${ENDPOINT}?${params}`;
}

async function readBody(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  if (response.status !== 200 || response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    || Number(response.headers.get('Content-Length')) > MAX_BYTES || !response.body) {
    await response.body?.cancel();
    throw new Error('NYC building response unavailable');
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MAX_BYTES);
  let used = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, used);
      if (used + value.length > MAX_BYTES) throw new Error('NYC building response over budget');
      bytes.set(value, used);
      used += value.length;
    }
  } finally { await reader.cancel(); }
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid or incomplete NYC building data');
}

/** Encode the complete MultiPolygon for the shared footprint reader. Each polygon
 * stays one part, with its own ground sample and all of its courtyard rings. */
function outline(geometry: unknown, bounds: RequestBox, budget: { points: number; binary: DataView }) {
  check(geometry && typeof geometry === 'object' && 'type' in geometry && geometry.type === 'MultiPolygon'
    && 'coordinates' in geometry && Array.isArray(geometry.coordinates));
  const polygons: unknown[] = geometry.coordinates;
  check(polygons.length && polygons.length <= 64);
  const { binary } = budget;
  let cursor = 0, points = 0;
  function header(kind: number, length: number) {
    binary.setUint8(cursor++, 1);
    binary.setUint32(cursor, kind, true);
    binary.setUint32(cursor + 4, length, true);
    cursor += 8;
  }
  header(6, polygons.length);
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const polygon of polygons) {
    check(Array.isArray(polygon) && polygon.length && polygon.length <= 64);
    header(3, polygon.length);
    for (const ring of polygon) {
      check(Array.isArray(ring) && ring.length >= 4);
      points += ring.length;
      budget.points += ring.length;
      check(points <= MAX_BUILDING_POINTS && budget.points <= MAX_POINTS);
      binary.setUint32(cursor, ring.length, true);
      cursor += 4;
      for (const point of ring) {
        check(Array.isArray(point) && point.length === 2);
        const [x, y] = point;
        check(Number.isFinite(x) && Number.isFinite(y));
        west = Math.min(west, x);
        east = Math.max(east, x);
        south = Math.min(south, y);
        north = Math.max(north, y);
        binary.setFloat64(cursor, x, true);
        binary.setFloat64(cursor + 8, y, true);
        cursor += 16;
      }
      const last = ring[ring.length - 1];
      check(ring[0][0] === last[0] && ring[0][1] === last[1]);
    }
  }
  check(west < east && south < north && east - west <= 0.03 && north - south <= 0.03
    && west <= bounds[2] && east >= bounds[0] && south <= bounds[3] && north >= bounds[1]);
  const hex = Array.from(new Uint8Array(binary.buffer, 0, cursor), byte => byte.toString(16).padStart(2, '0')).join('');
  return { west, south, hex };
}

/** OTI's HEIGHT_ROOF is relative to grade in feet. Zero and null are unknown.
 * https://github.com/CityOfNewYork/nyc-geo-metadata/blob/master/Metadata/Metadata_BuildingFootprints.md */
function intermediate(rows: unknown, bounds: RequestBox): CityModelData {
  check(Array.isArray(rows) && rows.length && rows.length <= MAX_BUILDINGS);
  // Reuse one WKB buffer. At least four vertices share each polygon and ring header.
  const budget = { points: 0, binary: new DataView(new ArrayBuffer(9 + MAX_BUILDING_POINTS * 20)) };
  const ids = new Set<string>();
  let stated = 0;
  const features = rows.map((row): CityModelData['features'][number] => {
    check(row && row.feature_code === '2100' && typeof row.doitt_id === 'string'
      && /^[1-9]\d{0,15}$/.test(row.doitt_id) && !ids.has(row.doitt_id));
    ids.add(row.doitt_id);
    const { west, south, hex } = outline(row.the_geom, bounds, budget);
    const raw = row.height_roof;
    check(raw == null || (typeof raw === 'string' && /^\d{1,6}(?:\.\d{1,16})?$/.test(raw)));
    const feet = Number(raw ?? 0);
    const height = feet > 0 && feet < 2000 ? feet * METRES_PER_FOOT : null;
    if (height !== null) stated++;
    return {
      id: `nyc-${row.doitt_id}`, object_type: 'Building', parents: [], children: [],
      attributes: { source_id: row.doitt_id, source_wkb_hex: hex, height_roof_ft: raw ?? null,
        source_height: height, source_min_height: null },
      // 3D only. The shared massing path projects the WKB and tessellates in Rust.
      origin: [west, south, 0], mesh: { positions: [], indices: [], normals: [], parts: [] },
    };
  });
  check(stated > 0);
  return {
    version: '2.0', complete: true, diagnostics: [], features,
    metadata: {
      artifact_kind: 'context-footprint-intermediate-v1', horizontal_crs: 'OGC:CRS84',
      height_reference: 'unknown', massing: 'disabled', trusted_placement: false,
      attribution: NYC_CREDIT.text, license: NYC_CREDIT.licence, terms_url: NYC_CREDIT.termsUrl,
    },
  };
}

export async function readNycFootprints(
  bounds: RequestBox, signal?: AbortSignal, fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = fetch,
) {
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetchImpl(query(bounds), {
    mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const bytes = await readBody(response);
  const value = intermediate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), bounds);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return {
    value, source: { id: NYC_CREDIT.datasetId, name: 'NYC Building Footprints' }, providerId: 'nyc-oti',
    provenance: {
      transport: 'browser-direct', bytes: bytes.length, retrievedAt: new Date().toISOString(),
      inputDigest: 'sha256:' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''),
      heightReference: 'HEIGHT_ROOF in feet above ground, converted to metres on context terrain',
    },
  };
}
