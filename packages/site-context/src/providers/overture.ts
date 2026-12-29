/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { decompress } from 'fzstd';
import { parquetMetadataAsync, parquetReadObjects, type AsyncBuffer, type FileMetaData, type RowGroup } from 'hyparquet';
import type { CityModelData } from '../city-model.js';
import { decodeWkbPolygons } from '../footprint-rings.js';

/**
 * Overture buildings read straight from the public GeoParquet release with HTTP ranges.
 * Produces the same `context-footprint-intermediate-v1` an operator service prepares.
 */
const CATALOG_ORIGIN = 'https://stac.overturemaps.org';
const ASSET_ORIGIN = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com';
/** Covers the footer of every current file (0.6 to 1.5 MB) in one request. */
const TAIL_BYTES = 1_600_000;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_PARQUET_SIZE = 2 * 1024 * 1024 * 1024;
const COLUMNS = ['id', 'height', 'min_height', 'num_floors', 'is_underground', 'sources', 'geometry'];

type Bounds = readonly [number, number, number, number];
type Row = Record<string, unknown>;

export interface OvertureBudget { maxRequests: number; maxBytes: number; maxFeatures: number }
export const DEFAULT_OVERTURE_BUDGET: OvertureBudget = { maxRequests: 64, maxBytes: 48 * 1024 * 1024, maxFeatures: 20_000 };

export interface OvertureFootprintOptions {
  bounds: Bounds;
  /** Shared Rust CityJSON decoder (`parseCityJsonBytes`); tessellates the footprints. */
  parseCityJson(bytes: Uint8Array): CityModelData;
  budget?: Partial<OvertureBudget>;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

export interface OvertureFootprints {
  model: CityModelData;
  release: string;
  transport: { requests: number; bytes: number };
}

const overlaps = (a: Bounds, b: Bounds) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

function isBounds(value: unknown): value is Bounds {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isFinite);
}

function validateOvertureUrl(raw: string, expectedOrigin: string, expectedPathPrefix: string, suffix = ''): string {
  if (!raw || raw.includes('..') || raw.includes('\\')) throw new Error('Overture index names an unexpected URL');
  let parsed: URL;
  try { parsed = new URL(raw); }
  catch { throw new Error('Overture index names an unexpected URL'); }
  if (parsed.origin !== expectedOrigin || parsed.username || parsed.password || parsed.search || parsed.hash
    || !parsed.pathname.startsWith(expectedPathPrefix) || (suffix && !parsed.pathname.endsWith(suffix))) {
    throw new Error('Overture index names an unexpected URL');
  }
  return parsed.href;
}

function rowBounds(value: unknown): Bounds {
  const box = value as Record<'xmin' | 'ymin' | 'xmax' | 'ymax', unknown> | null;
  const bounds = [box?.xmin, box?.ymin, box?.xmax, box?.ymax];
  if (!isBounds(bounds)) throw new Error('Overture row has no usable bounding box');
  return bounds;
}

/** Null when the group carries no statistics: it must then be read, not skipped. */
function groupBounds(group: RowGroup): Bounds | null {
  const edge = (name: string, side: 'min' | 'max') => {
    const statistics = group.columns.find(column => column.meta_data?.path_in_schema.join('.') === `bbox.${name}`)?.meta_data?.statistics;
    return statistics?.[`${side}_value`] ?? statistics?.[side];
  };
  const bounds = [edge('xmin', 'min'), edge('ymin', 'min'), edge('xmax', 'max'), edge('ymax', 'max')];
  return isBounds(bounds) ? bounds : null;
}

const BUDGET_ERROR = 'Overture buildings exceed the request or download budget for one site';

interface StreamBudget {
  remaining(): number;
  charge(bytes: number): void;
}

async function readBoundedBytes(
  response: Response,
  maxBytes: number,
  streamBudget?: StreamBudget,
): Promise<Uint8Array<ArrayBuffer>> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength)) {
    const declared = Number(contentLength);
    if (declared > maxBytes || (streamBudget && declared > streamBudget.remaining())) {
      await response.body?.cancel();
      throw new Error(BUDGET_ERROR);
    }
  }
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) throw new Error(BUDGET_ERROR);
    streamBudget?.charge(buffer.byteLength);
    return new Uint8Array(buffer);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > maxBytes) throw new Error(BUDGET_ERROR);
      streamBudget?.charge(chunk.value.byteLength);
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const bytes = new Uint8Array(new ArrayBuffer(length));
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

function client(options: OvertureFootprintOptions) {
  const budget = { ...DEFAULT_OVERTURE_BUDGET, ...options.budget };
  if (!Object.values(budget).every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('Overture budget limits must be positive safe integers');
  }
  const timeoutMs = options.timeoutMs ?? 60_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('Overture timeout must be a positive safe integer');
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const request = options.fetch ?? fetch;
  const usage = { requests: 0, bytes: 0, reserved: 0 };
  const streamBudget: StreamBudget = {
    remaining: () => budget.maxBytes - usage.reserved,
    charge(byteLength: number) {
      if (byteLength > budget.maxBytes - usage.reserved) throw new Error(BUDGET_ERROR);
      usage.reserved += byteLength;
      usage.bytes += byteLength;
    },
  };
  const get = async (url: string, range?: string, reserve = 0): Promise<Response> => {
    signal.throwIfAborted();
    if (usage.requests >= budget.maxRequests || reserve > budget.maxBytes - usage.reserved) {
      throw new Error(BUDGET_ERROR);
    }
    usage.requests += 1;
    usage.reserved += reserve;
    const response = await request(url, {
      signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: range ? { Range: range } : {},
    });
    if (response.status !== (range ? 206 : 200)) {
      await response.body?.cancel();
      throw new Error(`Overture buildings unavailable (HTTP ${response.status})`);
    }
    return response;
  };
  return {
    budget, usage, signal,
    async json(url: string): Promise<Record<string, unknown>> {
      const remaining = budget.maxBytes - usage.reserved;
      const cap = Math.min(MAX_JSON_BYTES, remaining);
      if (cap <= 0) throw new Error(BUDGET_ERROR);
      const response = await get(url);
      const bytes = await readBoundedBytes(response, cap, streamBudget);
      const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Malformed Overture metadata JSON');
      return parsed as Record<string, unknown>;
    },
    /** The last bytes hold the footer; Content-Range also gives the size, so no HEAD is needed. */
    async open(url: string): Promise<AsyncBuffer> {
      const remaining = budget.maxBytes - usage.reserved;
      const tailCap = Math.min(TAIL_BYTES, remaining);
      if (tailCap <= 0) throw new Error(BUDGET_ERROR);
      const response = await get(url, `bytes=-${tailCap}`);
      const contentRange = response.headers.get('content-range') ?? '';
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange);
      const size = match ? Number(match[3]) : NaN;
      const rangeStart = match ? Number(match[1]) : NaN;
      const rangeEnd = match ? Number(match[2]) : NaN;
      const etag = response.headers.get('etag');
      const tailBytes = await readBoundedBytes(response, tailCap, streamBudget);
      if (!Number.isSafeInteger(size) || size < 1 || size > MAX_PARQUET_SIZE || !etag
        || rangeEnd !== size - 1 || rangeEnd - rangeStart + 1 !== tailBytes.byteLength) {
        throw new Error('Overture file size or identity is not readable');
      }
      const tail = tailBytes.buffer.slice(tailBytes.byteOffset, tailBytes.byteOffset + tailBytes.byteLength);
      const tailStart = size - tail.byteLength;
      return {
        byteLength: size,
        async slice(start, end = size) {
          signal.throwIfAborted();
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > size) {
            throw new Error('Invalid Overture byte slice');
          }
          if (start >= tailStart) return tail.slice(start - tailStart, end - tailStart);
          const expectedLength = end - start;
          const part = await get(url, `bytes=${start}-${end - 1}`, expectedLength);
          if (part.headers.get('etag') !== etag) {
            await part.body?.cancel();
            throw new Error('Overture file changed while it was read');
          }
          if (part.headers.get('content-range') !== `bytes ${start}-${end - 1}/${size}`) {
            await part.body?.cancel();
            throw new Error('Unexpected Overture byte range');
          }
          const bytes = await readBoundedBytes(part, expectedLength);
          usage.bytes += bytes.byteLength;
          if (bytes.byteLength !== expectedLength) throw new Error('Truncated Overture range');
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
      };
    },
  };
}

type Client = ReturnType<typeof client>;

const compressors = { ZSTD: (input: Uint8Array, length: number) => decompress(input, new Uint8Array(length)) };

async function readFile(http: Client, url: string, bounds: Bounds, columns: string[]): Promise<Row[]> {
  http.signal.throwIfAborted();
  const file = await http.open(url);
  // Raw WKB is kept as source evidence, so hyparquet must not decode the geometry.
  const metadata: FileMetaData = await parquetMetadataAsync(file, { geoparquet: false });
  const groups: Array<{ rowStart: number; rowEnd: number }> = [];
  let rowStart = 0;
  for (const group of metadata.row_groups) {
    const rowEnd = rowStart + Number(group.num_rows);
    const extent = groupBounds(group);
    if (!extent || overlaps(extent, bounds)) groups.push({ rowStart, rowEnd });
    rowStart = rowEnd;
  }
  const read = (range: { rowStart: number; rowEnd: number }, names: string[]) =>
    parquetReadObjects({ file, metadata, ...range, columns: names, compressors, utf8: false, geoparquet: false });
  const found = await Promise.all(groups.map(async (range) => {
    http.signal.throwIfAborted();
    // Bounding boxes first: a group whose extent overlaps can still hold no matching row.
    const hits = (await read(range, ['bbox'])).flatMap((row, index) => (overlaps(rowBounds(row.bbox), bounds) ? [index] : []));
    if (!hits.length) return [];
    const rows = await read(range, columns);
    return hits.map(index => rows[index]);
  }));
  return found.flat();
}

async function readType(http: Client, release: string, type: 'building' | 'building_part', bounds: Bounds): Promise<Row[]> {
  const collection = await http.json(`${CATALOG_ORIGIN}/${release}/buildings/${type}/collection.json`) as {
    extent?: { spatial?: { bbox?: unknown[] } }; links?: Array<{ rel: string; href: string }>;
  };
  // The first box is the whole collection; the rest pair with the item links.
  const boxes = collection.extent?.spatial?.bbox?.slice(1) ?? [];
  const items = collection.links?.filter(link => link.rel === 'item') ?? [];
  if (!items.length || (boxes.length !== items.length && items.length > 1)) {
    throw new Error('Overture index does not list one extent per file');
  }
  const selected = items.filter((_, index) => { const box = boxes[index]; return !isBounds(box) || overlaps(box, bounds); });
  const rows = await Promise.all(selected.map(async ({ href }) => {
    const itemUrl = validateOvertureUrl(href, CATALOG_ORIGIN, `/${release}/`);
    const item = await http.json(itemUrl) as { assets?: { aws?: { href?: string } } };
    const asset = validateOvertureUrl(item.assets?.aws?.href ?? '', ASSET_ORIGIN, `/release/${release}/`, '.parquet');
    return readFile(http, asset, bounds, [...COLUMNS, type === 'building' ? 'has_parts' : 'building_id']);
  }));
  return rows.flat();
}

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
/** What identifies and licenses each source record; the rest of the struct is empty or Overture-internal. */
const sourceRecords = (value: unknown) => (Array.isArray(value) ? value as Row[] : []).map(({ property, dataset, record_id, license }) => (
  Object.fromEntries(Object.entries({ property, dataset, record_id, license }).filter(([, item]) => typeof item === 'string' && item))));

/** Every Overture building that touches the bounds, with its source height, storeys, parts and sources. */
export async function readOvertureFootprints(options: OvertureFootprintOptions): Promise<OvertureFootprints> {
  const { bounds } = options;
  if (!isBounds(bounds) || bounds[0] > bounds[2] || bounds[1] > bounds[3]
    || bounds[0] < -180 || bounds[2] > 180 || bounds[1] < -90 || bounds[3] > 90
    || bounds[2] - bounds[0] > 0.25 || bounds[3] - bounds[1] > 0.25) {
    throw new Error('Overture buildings need site bounds of at most 0.25 degrees that do not cross the dateline');
  }
  const http = client(options);
  const release = (await http.json(`${CATALOG_ORIGIN}/catalog.json`)).latest;
  if (typeof release !== 'string' || !/^\d{4}-\d{2}-\d{2}\.\d+$/.test(release)) {
    throw new Error('Overture does not name a current release');
  }
  const [buildings, parts] = await Promise.all([
    readType(http, release, 'building', bounds), readType(http, release, 'building_part', bounds),
  ]);
  if (buildings.length + parts.length > http.budget.maxFeatures) {
    throw new Error('Too many Overture buildings for one site; use a smaller radius');
  }

  const objects: Record<string, unknown> = {};
  const seenIds = new Set<string>();
  const vertices: number[][] = [];
  const datasets = new Set<string>();
  const parents = new Map<string, string>();
  const firstPoint = new Map<string, readonly [number, number]>();
  let underground = 0, unreadable = 0;
  for (const [type, rows] of [['Building', buildings], ['BuildingPart', parts]] as const) for (const row of rows) {
    if (typeof row.id !== 'string' || !row.id || seenIds.has(row.id)) {
      throw new Error('Overture building has no unique id');
    }
    seenIds.add(row.id);
    const sources = sourceRecords(row.sources);
    if (row.is_underground === true) {
      for (const { dataset } of sources) if (typeof dataset === 'string') datasets.add(dataset);
      underground++;
      continue;
    }
    if (!(row.geometry instanceof Uint8Array)) { unreadable++; continue; }
    const wkb = hex(row.geometry);
    const polygons = decodeWkbPolygons(wkb);
    if (!polygons || !polygons.length || !polygons[0]?.length || !polygons[0][0]?.length) { unreadable++; continue; }
    for (const { dataset } of sources) if (typeof dataset === 'string') datasets.add(dataset);
    if (typeof row.building_id === 'string') parents.set(row.id, row.building_id);
    firstPoint.set(row.id, polygons[0][0][0]);
    objects[row.id] = {
      type,
      attributes: {
        source_id: row.id, source_wkb_hex: wkb, source_height: row.height ?? null, source_min_height: row.min_height ?? null,
        source_num_floors: row.num_floors ?? null, source_has_parts: row.has_parts ?? null, source_building_id: row.building_id ?? null, sources,
        height_policy: 'visualization-plane-only; source heights retained, never used as measured elevation',
      },
      geometry: [{ type: 'MultiSurface', lod: '0', boundaries: polygons.map(rings => rings.map(ring => ring.map(([x, y]) => vertices.push([x, y, 0]) - 1))) }],
    };
  }
  if (unreadable > 0) {
    throw new Error(`Overture returned ${unreadable} ${unreadable === 1 ? 'building' : 'buildings'} with unreadable geometry`);
  }
  const metadata: CityModelData['metadata'] = {
    artifact_kind: 'context-footprint-intermediate-v1', horizontal_crs: 'OGC:CRS84', height_reference: 'unknown', massing: 'disabled', trusted_placement: false,
    release: `Overture ${release}`, license: 'ODbL-1.0', terms_url: 'https://docs.overturemaps.org/attribution/',
    attribution: `© OpenStreetMap contributors, Overture Maps Foundation. Building sources here: ${[...datasets].sort().join(', ') || 'not stated'}`,
  };
  if (!Object.keys(objects).length) {
    const diagnostic = underground > 0
      ? {
        code: 'overture-buildings-underground-only',
        object_id: null,
        count: underground,
        message: underground === 1
          ? 'Overture lists only 1 underground building in this area; underground buildings are omitted.'
          : `Overture lists only ${underground} underground buildings in this area; underground buildings are omitted.`,
      }
      : {
        code: 'overture-buildings-empty',
        object_id: null,
        message: 'Overture lists no buildings in this area.',
      };
    return {
      model: { version: '2.0', complete: true, diagnostics: [diagnostic], metadata, features: [] },
      release,
      transport: { requests: http.usage.requests, bytes: http.usage.bytes },
    };
  }
  const model = options.parseCityJson(new TextEncoder().encode(JSON.stringify({
    type: 'CityJSON', version: '2.0', CityObjects: objects, vertices, metadata,
  })));
  // Survey points on a straight wall can leave a triangle too thin to draw flat. The outline in
  // source_wkb_hex was decoded above and is what massing extrudes, so the building is kept.
  const flat = new Set(model.diagnostics.flatMap(entry => (entry.code === 'surface_refused' && entry.object_id && Object.hasOwn(objects, entry.object_id) ? [entry.object_id] : [])));
  if (model.diagnostics.every(entry => entry.object_id !== null && flat.has(entry.object_id))) model.complete = true;
  const features = new Map(model.features.map(feature => [feature.id, feature]));
  let withoutOutline = 0;
  for (const id of flat) {
    const feature = features.get(id), start = firstPoint.get(id);
    // Surviving positions are relative to the decoder's origin, the first surface it accepted. Only a
    // feature with no positions has no origin of its own.
    if (!feature || !start || feature.mesh.positions.length) continue;
    feature.origin = [start[0], start[1], 0];
    withoutOutline++;
  }
  for (const [child, parent] of parents) {
    features.get(child)?.parents.push(parent);
    features.get(parent)?.children.push(child);
  }
  const note = (count: number, code: string, message: string) => { if (count) model.diagnostics.push({ code, object_id: null, message: `${count} ${message}` }); };
  note(withoutOutline, 'overture-flat-outline-missing', 'buildings have no flat outline; their full source outline is kept for massing.');
  note(flat.size - withoutOutline, 'overture-flat-outline-partial', 'buildings have only part of their flat outline; their full source outline is kept for massing.');
  note(underground, 'overture-underground-omitted', 'underground buildings were left out.');
  return { model, release, transport: { requests: http.usage.requests, bytes: http.usage.bytes } };
}
