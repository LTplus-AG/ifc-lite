/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ContextBounds } from '../../catalog/types.js';
import { contextSnapshotFromCityModel, type CityModelData, type CityModelSource } from '../../city-model.js';
import { jsonObject, spend } from '../../snapshot-validation-data.js';
import { validateContextSnapshot } from '../../snapshot-validate.js';
import { BERLIN_COMPOUND, BERLIN_LOD2_DATASET, LOD2_FEED, LOD2_ROOT, berlinSource } from './catalog.js';
import { berlinError, berlinRequest, coverage, type BerlinAreaOptions } from './request.js';
import { inflateBerlinTile } from './zip.js';

const MAX_TILES = 9;
const MAX_TRANSFER = 72 * 1024 * 1024;
const MAX_EXPANDED_TILE = 128 * 1024 * 1024;
const MAX_OUTPUT = 32 * 1024 * 1024;
const PAGE_BYTES = 2 * 1024 * 1024;
const MAX_MEMBER = 2 * 1024 * 1024;
const MAX_OBJECTS = 3000;
const HALO = 150;
const START = '<core:cityObjectMember>';
const END = '</core:cityObjectMember>';
const CLOSE = '</core:CityModel>';
const decoder = () => new TextDecoder('utf-8', { fatal: true });

interface Tile { id: string; x: number; y: number }
type Member = { id: string; xml: string };

function inventory(xml: string) {
  const links = new Set<string>();
  for (const match of xml.matchAll(/<link href="https:\/\/gdi\.berlin\.de\/data\/a_lod2\/atom\/LoD2_(\d{3}_\d{4})\.zip" rel="section"/g)) links.add(match[1]);
  if (!links.size || links.size > 2000) throw new Error('Invalid Berlin LoD2 feed inventory');
  return links;
}

function intersects(a: ContextBounds, b: ContextBounds) {
  return a[0] <= b[2] && a[1] <= b[3] && a[2] >= b[0] && a[3] >= b[1];
}

function selectTiles(bounds: ContextBounds, links: Set<string>, reasons: string[]) {
  const [w, s, e, n] = bounds;
  const tiles: Tile[] = [];
  for (let x = Math.floor((w - HALO) / 1000); x < Math.ceil((e + HALO) / 1000); x++) {
    for (let y = Math.floor((s - HALO) / 1000); y < Math.ceil((n + HALO) / 1000); y++) {
      const id = `${x}_${y}`;
      if (links.has(id)) tiles.push({ id, x, y });
      else if (intersects(bounds, [x * 1000, y * 1000, (x + 1) * 1000, (y + 1) * 1000])) reasons.push(`LoD2 catalogue has no tile ${id}.`);
    }
  }
  // Canonical tile order makes source-ID conflict resolution independent of the core/halo split.
  return tiles;
}

function selectMember(xml: string, bounds: ContextBounds): Member | null {
  const id = /^<core:cityObjectMember>\s*<bldg:Building\s+gml:id="([\w.-]{1,128})"/.exec(xml)?.[1];
  if (!id) throw new Error('Unsupported Berlin LoD2 city object');
  // Terrain-intersection curves are separate from building meshes and can dominate tile XML.
  const building = xml.replace(/<bldg:lod2TerrainIntersection>[\s\S]*?<\/bldg:lod2TerrainIntersection>/g, '');
  const extent: ContextBounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const list of building.matchAll(/<gml:posList srsDimension="3">([^<]+)<\/gml:posList>/g)) {
    const values = list[1].trim().split(/\s+/).map(Number);
    if (!values.length || values.length % 3 || !values.every(Number.isFinite)) throw new Error('Invalid Berlin LoD2 vertex list');
    for (let i = 0; i < values.length; i += 3) {
      extent[0] = Math.min(extent[0], values[i]);
      extent[1] = Math.min(extent[1], values[i + 1]);
      extent[2] = Math.max(extent[2], values[i]);
      extent[3] = Math.max(extent[3], values[i + 1]);
    }
  }
  if (!Number.isFinite(extent[0])) throw new Error('Berlin LoD2 object lacks declared ENU coordinates');
  return intersects(extent, bounds) ? { id, xml: building } : null;
}

async function cropTile(zip: Uint8Array, tile: Tile, bounds: ContextBounds, signal: AbortSignal) {
  const decode = decoder();
  const members: Member[] = [];
  let chars = 0;
  let carry = '';
  let header = '';
  let closed = false;
  for await (const chunk of inflateBerlinTile(zip, `LoD2_33_${tile.id}_1_BE.xml`, MAX_EXPANDED_TILE, signal)) {
    carry += decode.decode(chunk, { stream: true });
    let cursor = 0;
    for (;;) {
      while (/\s/.test(carry[cursor] ?? '')) cursor++;
      if (!header) {
        const start = carry.indexOf(START, cursor);
        if (start < 0) break;
        header = carry.slice(cursor, start);
        if (header.length > 8192 || /<!/.test(header) || !header.includes('xmlns:core="http://www.opengis.net/citygml/1.0"')
          || !header.includes(`srsName="${BERLIN_COMPOUND}"`)) throw new Error('Berlin LoD2 CityGML frame or header changed');
        cursor = start;
      }
      if (!closed && carry.startsWith(CLOSE, cursor)) {
        cursor += CLOSE.length;
        closed = true;
        continue;
      }
      if (closed || !carry.startsWith(START, cursor)) break;
      const end = carry.indexOf(END, cursor + START.length);
      if (end < 0) break;
      const xml = carry.slice(cursor, end + END.length);
      if (xml.length > MAX_MEMBER || /<!|<\?/.test(xml)) throw new Error('Berlin LoD2 member exceeds its XML profile');
      const member = selectMember(xml, bounds);
      if (member) {
        chars += xml.length;
        if (chars > MAX_OUTPUT || members.length >= MAX_OBJECTS) throw new RangeError('Berlin LoD2 crop exceeds its object or output budget');
        members.push(member);
      }
      cursor = end + END.length;
    }
    carry = carry.slice(cursor);
    if (carry.length > (header ? MAX_MEMBER : 8192)) throw new RangeError('Berlin LoD2 XML framing budget exceeded');
  }
  if (!closed || (carry + decode.decode()).trim()) throw new Error('Unexpected Berlin LoD2 XML framing');
  return { header, members };
}

export interface BerlinLod2Result {
  pages: Uint8Array[];
  source: CityModelSource;
  coverage: ReturnType<typeof coverage>;
  usage: { requests: number; bytes: number; tiles: number; buildings: number };
}

/** Run in a disposable worker. Output preserves whole members, linked surfaces and courtyard rings. */
export async function fetchBerlinLod2(options: BerlinAreaOptions): Promise<BerlinLod2Result> {
  const { bounds, client, signal } = berlinRequest(options, MAX_TILES + 1, MAX_TRANSFER, 'no-cache');
  const reasons: string[] = [];
  const pages: Uint8Array[] = [];
  const ids = new Set<string>();
  const usedTiles: string[] = [];
  let bytes = 0;
  let tiles: Tile[] = [];
  try {
    const raw = await client.get(LOD2_FEED);
    tiles = selectTiles(bounds, inventory(decoder().decode(raw)), reasons);
  } catch (error) {
    signal.throwIfAborted();
    reasons.push(`Berlin LoD2 catalogue unavailable: ${berlinError(error)}`);
  }
  const encode = new TextEncoder();
  for (const tile of tiles) {
    try {
      const data = await client.get(`${LOD2_ROOT}LoD2_${tile.id}.zip`);
      const { header, members } = await cropTile(data, tile, bounds, signal);
      const prefix = encode.encode(header), suffix = encode.encode(CLOSE);
      let parts = [prefix];
      let length = prefix.length + suffix.length;
      const flush = () => {
        if (parts.length === 1) return;
        const page = new Uint8Array(length);
        let offset = 0;
        for (const part of parts) {
          page.set(part, offset);
          offset += part.length;
        }
        page.set(suffix, offset);
        pages.push(page);
        bytes += length;
        parts = [prefix];
        length = prefix.length + suffix.length;
      };
      for (const member of members) {
        if (ids.has(member.id)) continue;
        const encoded = encode.encode(member.xml);
        if (length + encoded.length > PAGE_BYTES) flush();
        if (bytes + length + encoded.length > MAX_OUTPUT || ids.size >= MAX_OBJECTS) {
          flush();
          throw new RangeError('Berlin LoD2 output budget exhausted');
        }
        ids.add(member.id);
        length += encoded.length;
        parts.push(encoded);
      }
      flush();
      usedTiles.push(tile.id);
    } catch (error) {
      signal.throwIfAborted();
      reasons.push(`Berlin LoD2 tile ${tile.id} omitted: ${berlinError(error)}`);
      if (client.exhausted()) break;
    }
  }
  signal.throwIfAborted();
  return {
    pages, source: berlinSource(BERLIN_LOD2_DATASET, 'CityGML', { catalogue: LOD2_FEED, tiles: usedTiles, haloMetres: HALO, sourceCompound: BERLIN_COMPOUND, changes: 'AOI-filtered building members; terrain-intersection curves omitted.' }),
    coverage: coverage(bounds, reasons, reasons.length ? null : bounds),
    usage: { requests: client.stats.requests, bytes: client.stats.bytes, tiles: usedTiles.length, buildings: ids.size },
  };
}

/** Compact face ledger for the polygons that actually required a display approximation. */
function displayRepairs(parts: CityModelData['features'][number]['mesh']['parts']) {
  return parts.flatMap(part => {
    if (!('display_tessellation' in part) || part.display_tessellation == null) return [];
    const marker = part.display_tessellation;
    const polygonId = part.semantic && typeof part.semantic === 'object' && !Array.isArray(part.semantic)
      ? part.semantic.polygonId : undefined;
    const xmlNode = part.boundary_path[0];
    if (typeof marker !== 'object' || !('plane_band_m' in marker) || !('grid_limit_m' in marker)
      || typeof marker.plane_band_m !== 'number' || !Number.isFinite(marker.plane_band_m) || marker.plane_band_m <= 0
      || typeof marker.grid_limit_m !== 'number' || !Number.isFinite(marker.grid_limit_m) || marker.grid_limit_m <= 0
      || (polygonId != null && typeof polygonId !== 'string') || !Number.isSafeInteger(xmlNode) || xmlNode < 0) {
      throw new Error('Invalid Berlin display face provenance');
    }
    return [[part.first_index, part.index_count, polygonId ?? null, xmlNode, marker.plane_band_m, marker.grid_limit_m]];
  });
}

/** Admit the exact Berlin compound declaration without converting its heights. */
export async function berlinLod2Snapshot(
  result: BerlinLod2Result,
  parseCityGml: (bytes: Uint8Array) => CityModelData,
  options: { geometryUse?: 'strict' | 'display-only'; signal?: AbortSignal } = {},
) {
  const { signal, geometryUse = 'strict' } = options;
  signal?.throwIfAborted();
  const { originalFrame } = result.source;
  if (originalFrame?.crs !== 'EPSG:25833' || originalFrame.verticalCrs !== 'EPSG:7837') throw new Error('Berlin LoD2 source frame mismatch');
  // Shared import resolves the horizontal label. The exact compound independently admits the native vertical declaration.
  const horizontalSource: CityModelSource = {
    ...result.source,
    originalFrame: { ...originalFrame, verticalCrs: null },
  };
  if (geometryUse === 'display-only') {
    const rights = result.source.rights ?? { display: 'unknown', export: 'unknown', offline: 'unknown', cache: 'unknown' };
    horizontalSource.rights = { ...rights, analysis: 'deny' };
    horizontalSource.provenance = { ...result.source.provenance, geometryUse, analysisMethod: 'Parse the original CityGML in strict mode.' };
  }
  const metadata = { referenceSystem: 'EPSG:25833', sourceCompound: BERLIN_COMPOUND, geometryUse };
  const snapshot = await contextSnapshotFromCityModel({
    version: '1.0', metadata, complete: true, diagnostics: [], features: [],
  }, horizontalSource);
  snapshot.frame.verticalCrs = originalFrame.verticalCrs;
  snapshot.sources[0].frame = originalFrame;
  if (geometryUse === 'display-only') snapshot.sources[0].provenance.geometryUse = geometryUse;

  const layer: typeof snapshot.layers[number] = {
    kind: 'buildings', features: [], attribution: result.source.attribution ?? [], issues: [], complete: true, coverage: result.coverage,
  };
  snapshot.layers.push(layer);
  const reasons = [...result.coverage.reasons];
  const decodedIds = new Set<string>();
  const diagnostics = new Map<string, number>();
  let scalars = 0;
  let metadataRemaining = 1_750_000;
  for (const [index, page] of result.pages.entries()) {
    try {
      signal?.throwIfAborted();
      const decoded = parseCityGml(page);
      signal?.throwIfAborted();
      if ((decoded.metadata.geometryUse === 'display-only') !== (geometryUse === 'display-only')) {
        throw new Error('Berlin CityGML decoder geometry use does not match snapshot mode');
      }
      if (decoded.metadata.referenceSystem !== BERLIN_COMPOUND) throw new Error('decoded CRS mismatch');
      let pageScalars = 0;
      for (const feature of decoded.features) {
        if (decodedIds.has(feature.id)) throw new Error(`repeated CityGML feature ${feature.id}`);
        pageScalars += feature.mesh.positions.length + feature.mesh.normals.length + (feature.mesh.uvs?.length ?? 0) + feature.mesh.indices.length;
      }
      if (scalars + pageScalars > 8 * 1024 * 1024 || layer.features.length + decoded.features.length > 10_000) {
        reasons.push('Berlin LoD2 decoded mesh budget reached.');
        break;
      }
      const imported = await contextSnapshotFromCityModel({
        ...decoded, metadata, diagnostics: decoded.diagnostics.slice(0, 1000 - layer.issues.length),
      }, horizontalSource);
      signal?.throwIfAborted();
      for (const issue of decoded.diagnostics) diagnostics.set(issue.code, (diagnostics.get(issue.code) ?? 0) + 1);
      if (!decoded.complete) reasons.push(`Berlin LoD2 decoder omitted geometry in page ${index + 1}.`);
      const loaded = imported.layers.find(entry => entry.kind === 'buildings');
      if (!loaded) continue;
      const budget = { remaining: metadataRemaining };
      for (const [i, feature] of loaded.features.entries()) {
        const parts = decoded.features[i].mesh.parts;
        const repairs = geometryUse === 'display-only' ? displayRepairs(parts) : [];
        feature.provenance = {
          format: 'CityGML', version: decoded.version, geometryUse, surfaceCount: parts.length,
          ...(repairs.length ? { displayRepairs: repairs } : {}),
        };
        spend(budget, 1);
        jsonObject(feature.attributes, 'Berlin building attributes', budget);
        jsonObject(feature.provenance, 'Berlin building provenance', budget);
      }
      metadataRemaining = budget.remaining;
      scalars += pageScalars;
      for (const feature of loaded.features) {
        decodedIds.add(feature.id);
        layer.features.push(feature);
      }
      layer.issues.push(...loaded.issues);
    } catch (error) {
      signal?.throwIfAborted();
      reasons.push(`Berlin LoD2 page ${index + 1} omitted: ${berlinError(error)}`);
    }
  }
  const origin = layer.features.find(feature => feature.mesh)?.origin;
  if (origin) snapshot.frame.origin = [...origin];
  else if (result.coverage.requestedExtent) {
    const [w, s, e, n] = result.coverage.requestedExtent;
    snapshot.frame.origin = [(w + e) / 2, (s + n) / 2, 0];
  }
  signal?.throwIfAborted();
  layer.provenance = {
    geometryUse, decoderDiagnostics: Object.fromEntries(diagnostics),
    ...(geometryUse === 'display-only' ? {
      displayRepairColumns: ['firstIndex', 'indexCount', 'polygonId', 'xmlNode', 'planeBandMetres', 'gridLimitMetres'],
    } : {}),
  };
  layer.complete = reasons.length === 0 && result.coverage.status === 'complete';
  layer.coverage = reasons.length ? { ...result.coverage, status: 'partial', receivedExtent: null, reasons } : result.coverage;
  validateContextSnapshot(snapshot);
  return snapshot;
}
