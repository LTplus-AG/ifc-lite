/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { FEATURE_METADATA_WORK_LIMIT } from '../snapshot-validation-data.js';
import { AreaPageLimit, cityObjectWork, geometryWork, PAGE_METADATA_WORK_LIMIT } from './three-d-bag-area-work.js';
import { bagObject, THREE_D_BAG_ID, THREE_D_BAG_ITEMS_URL } from './three-d-bag.js';

export type BagBounds = [number, number, number, number];
const CRS = 'https://www.opengis.net/def/crs/EPSG/0/7415';

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`3DBAG ${label} must be an array`);
  return value;
}

function triple(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

/** CityJSON index rebasing. Rings, winding and quantized coordinates are preserved. */
function offsetBoundaries(value: unknown, length: number, out: PageAssembly, depth = 0): unknown {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < length) {
    out.indices += 1;
    if (out.indices > PAGE_INDICES) throw new AreaPageLimit('3DBAG page exceeds its boundary reference cap');
    return out.vertexOffset + value;
  }
  if (Array.isArray(value) && depth < 5) {
    out.boundaryLists += 1;
    if (out.boundaryLists > PAGE_INDICES) throw new AreaPageLimit('3DBAG page exceeds its boundary list cap');
    return value.map(child => offsetBoundaries(child, length, out, depth + 1));
  }
  throw new TypeError('Invalid 3DBAG CityJSON boundary index or nesting');
}

export function nextPage(links: unknown, bounds: BagBounds, offset: number, limit: number): URL | null {
  const entries = array(links, 'links');
  if (entries.length > 32) throw new Error('3DBAG page exceeds its link cap');
  const next = entries.map(link => bagObject(link, 'link')).filter(link => link.rel === 'next');
  if (!next.length) return null;
  if (next.length !== 1 || typeof next[0].href !== 'string') throw new Error('Ambiguous 3DBAG next link');
  const url = new URL(next[0].href, THREE_D_BAG_ITEMS_URL);
  const bbox = url.searchParams.get('bbox')?.split(',').map(Number);
  if (url.origin + url.pathname !== THREE_D_BAG_ITEMS_URL || url.username || url.password || url.hash
    || [...url.searchParams].length !== 3 || !bbox || bbox.length !== 4 || !bbox.every((v, i) => v === bounds[i])
    || url.searchParams.get('limit') !== String(limit) || url.searchParams.get('offset') !== String(offset + limit)) {
    throw new Error('3DBAG next link changed the query scope or pagination cursor');
  }
  return url;
}

function pageTransform(metadata: Record<string, unknown>) {
  const transform = bagObject(metadata.transform, 'page transform');
  const reference = bagObject(metadata.metadata, 'source metadata').referenceSystem;
  if (metadata.type !== 'CityJSON' || metadata.version !== '2.0'
    || (reference !== CRS && reference !== CRS.replace('https:', 'http:'))
    || !triple(transform.scale) || transform.scale.some(v => v <= 0 || v > 0.001) || !triple(transform.translate)) {
    throw new Error('3DBAG requires CityJSON 2.0 with a positive grid scale of at most 1 mm and declared EPSG:7415 (RD New + NAP)');
  }
  return { scale: transform.scale, translate: transform.translate };
}

interface PageAssembly {
  parents: Map<string, string[]>;
  objects: Map<string, Record<string, unknown>>;
  vertices: unknown[];
  indices: number;
  boundaryLists: number;
  metadataWork: number;
  vertexOffset: number;
  missingLod: number;
}


const PAGE_VERTICES = 80_000;
const PAGE_OBJECTS = 512;
const PAGE_INDICES = 80_000;
const PAGE_OUTPUT_BYTES = 3 * 1024 * 1024;

export function readAreaPage(raw: Uint8Array, limit: number) {
  const page = bagObject(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)), 'area response');
  const features = array(page.features, 'features');
  const matched = page.numberMatched;
  if (page.type !== 'FeatureCollection' || features.length > limit || page.numberReturned !== features.length
    || typeof matched !== 'number' || !Number.isSafeInteger(matched) || matched < features.length) {
    throw new Error('Invalid 3DBAG area response counts or collection type');
  }
  return { page, features, matched };
}

function emptyAssembly(vertexOffset = 0): PageAssembly {
  return { parents: new Map(), objects: new Map(), vertices: [], indices: 0, boundaryLists: 0, metadataWork: 0, missingLod: 0, vertexOffset };
}

function appendFeature(feature: Record<string, unknown>, id: string, entries: ReadonlyArray<[string, unknown]>, out: PageAssembly, seenObjects: ReadonlySet<string>): void {
  if (entries.length > 128 || out.objects.size + entries.length > PAGE_OBJECTS) throw new AreaPageLimit('3DBAG page exceeds its CityObject cap');
  if (!entries.some(([key]) => key === id)) throw new Error('3DBAG feature is missing its parent CityObject');
  const source = array(feature.vertices, 'vertices');
  if (out.vertices.length + source.length > PAGE_VERTICES) throw new AreaPageLimit('3DBAG page exceeds its vertex cap');
  if (!source.every(vertex => triple(vertex) && vertex.every(Number.isSafeInteger))) throw new Error('Invalid 3DBAG quantized vertex');
  let hasLod22 = false;
  let missingPart = false;
  for (const [key, value] of entries) {
    const object = bagObject(value, 'CityObject');
    if (seenObjects.has(key) || out.objects.has(key) || (key === id ? object.type !== 'Building' : object.type !== 'BuildingPart')) {
      throw new Error('Conflicting 3DBAG object identity or unsupported CityObject type');
    }
    out.metadataWork += cityObjectWork(object);
    const geometry = array(object.geometry ?? [], 'geometry')
      .map(value => bagObject(value, 'geometry'))
      .filter(g => g.lod === '2.2' || g.lod === 2.2)
      .map(g => {
        const boundaries = offsetBoundaries(g.boundaries, source.length, out);
        out.metadataWork += geometryWork({ ...g, boundaries });
        return { ...g, boundaries };
      });
    if (out.metadataWork > PAGE_METADATA_WORK_LIMIT) throw new AreaPageLimit('3DBAG page exceeds its snapshot metadata work cap');
    hasLod22 ||= geometry.length > 0;
    missingPart ||= key !== id && geometry.length === 0;
    out.objects.set(key, { ...object, geometry });
  }
  if (!hasLod22 || missingPart) out.missingLod += 1;
  for (const vertex of source) out.vertices.push(vertex);
}

export function assembleAreaPage(
  { page, features }: ReturnType<typeof readAreaPage>,
  knownParents: ReadonlyMap<string, string[]>,
  knownObjects: ReadonlySet<string>,
  windowParents: ReadonlySet<string>,
  remainingMetadata: number,
) {
  const out = emptyAssembly();
  let omittedForMetadata = 0;
  const observed = new Set<string>();
  let cursorDuplicates = 0;
  let windowOverlaps = 0;
  let membershipConflicts = 0;
  const transform = features.length ? pageTransform(bagObject(page.metadata, 'CityJSON header')) : null;
  for (const value of features) {
    const feature = bagObject(value, 'CityJSON feature');
    const id = feature.id;
    if (feature.type !== 'CityJSONFeature' || typeof id !== 'string' || !THREE_D_BAG_ID.test(id)) {
      throw new Error('Invalid 3DBAG parent BAG identifier');
    }
    const entries = Object.entries(bagObject(feature.CityObjects, 'CityObjects'));
    const keys = entries.map(([key]) => key).sort();
    if (keys.length > 128 || keys.some(key => key.length > 128)) throw new AreaPageLimit('3DBAG feature exceeds its CityObject identity cap');
    const known = out.parents.get(id) ?? knownParents.get(id);
    if (known) {
      if (windowParents.has(id) || observed.has(id)) cursorDuplicates += 1;
      else windowOverlaps += 1;
      if (known.length !== keys.length || known.some((key, index) => key !== keys[index])) membershipConflicts += 1;
    } else {
      // Stage a whole parent and its parts before committing their remapped indices.
      const group = emptyAssembly(out.vertices.length);
      appendFeature(feature, id, entries, group, knownObjects);
      // Each object becomes a snapshot feature, which brings its own allowance.
      const allowance = FEATURE_METADATA_WORK_LIMIT * (out.objects.size + group.objects.size);
      if (out.metadataWork + group.metadataWork > remainingMetadata + allowance) {
        omittedForMetadata += 1;
        continue;
      }
      if (out.metadataWork + group.metadataWork > PAGE_METADATA_WORK_LIMIT) throw new AreaPageLimit('3DBAG page exceeds its snapshot metadata work cap');
      if (out.indices + group.indices > PAGE_INDICES || out.boundaryLists + group.boundaryLists > PAGE_INDICES ||
        out.vertices.length + group.vertices.length > PAGE_VERTICES || out.objects.size + group.objects.size > PAGE_OBJECTS) {
        throw new AreaPageLimit('3DBAG page exceeds its assembled geometry cap');
      }
      for (const [objectId, object] of group.objects) {
        if (out.objects.has(objectId)) throw new Error('Conflicting 3DBAG object identity');
        out.objects.set(objectId, object);
      }
      for (const vertex of group.vertices) out.vertices.push(vertex);
      out.indices += group.indices;
      out.boundaryLists += group.boundaryLists;
      out.metadataWork += group.metadataWork;
      out.missingLod += group.missingLod;
      out.parents.set(id, keys);
    }
    observed.add(id);
  }
  const bytes = out.objects.size ? new TextEncoder().encode(JSON.stringify({
    type: 'CityJSON', version: '2.0', metadata: { referenceSystem: CRS }, transform,
    CityObjects: Object.fromEntries(out.objects), vertices: out.vertices,
  })) : null;
  if (bytes && bytes.byteLength > PAGE_OUTPUT_BYTES) throw new AreaPageLimit('3DBAG page exceeds its assembled byte cap');
  return { ...out, bytes, transform, observed, omittedForMetadata, cursorDuplicates, windowOverlaps, membershipConflicts };
}
