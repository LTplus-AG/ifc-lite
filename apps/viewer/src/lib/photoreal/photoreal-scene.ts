/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Gather the viewer's CPU meshes into path-tracer input (#12386).
 *
 * Pure: plain typed arrays in, plain typed arrays out, no MuTracer import.
 * Every visible piece is baked to world space (`origin + positions`), shifted
 * by one f64 anchor so f32 keeps millimetres on georeferenced models, and
 * merged with every other piece of the same material. A few large geometries
 * keep the path tracer's top-level BVH small; a BIM model has 10^4–10^5
 * elements but only tens to hundreds of distinct appearances.
 */

import { visibleMergedMesh } from './photoreal-merged-mesh.js';
import type { MeshData } from '@ifc-lite/geometry';
import { yieldForPaint } from '@ifc-lite/data';
import { PhotorealSignature } from './photoreal-signature.js';
import { photorealMaterialKey, type PhotorealMaterialInput } from './photoreal-materials.js';

/** Split merged groups above this many triangles so BVH builds parallelise across workers. */
export const PHOTOREAL_MAX_TRIANGLES_PER_GROUP = 1_000_000;

export interface PhotorealGroup {
  material: PhotorealMaterialInput;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export interface PhotorealSceneData {
  /** World = anchor + group position. Subtract it from the camera too. */
  anchor: [number, number, number];
  groups: PhotorealGroup[];
  /** Fingerprint of the traced pieces (see `photoreal-signature.ts`). */
  signature: string;
  /** Anchored bounds of every collected vertex, or null for an empty scene. */
  bounds: { min: [number, number, number]; max: [number, number, number] } | null;
  triangles: number;
  pieces: number;
  skippedPieces: number;
}

export interface PhotorealSceneSource {
  iterateMeshData(): Iterable<MeshData>;
}

export interface PhotorealVisibility {
  hiddenIds?: ReadonlySet<number>;
  isolatedIds?: ReadonlySet<number> | null;
}

/**
 * IFC types never rendered in Render mode, whatever the viewer shows: they
 * are documentation or abstract volumes, not built matter. Rendered, spaces
 * and zones fill rooms with opaque boxes and block all light; grids and
 * annotations become floating lines; openings and virtual elements are
 * cutters. Upper-case STEP names, compared case-insensitively.
 */
export const PHOTOREAL_EXCLUDED_TYPES: ReadonlySet<string> = new Set([
  'IFCSPACE', 'IFCSPATIALZONE', 'IFCZONE', 'IFCEXTERNALSPATIALELEMENT',
  'IFCGRID', 'IFCGRIDAXIS', 'IFCANNOTATION',
  'IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCVOIDINGFEATURE',
  'IFCVIRTUALELEMENT',
]);

interface PendingGroup {
  material: PhotorealMaterialInput;
  pieces: MeshData[];
  vertices: number;
  indices: number;
}

/** The same filter the collector applies: what Render traces of this piece. */
function isPhotorealVisible(md: MeshData, visibility: PhotorealVisibility): boolean {
  if ((md.geometryClass ?? 0) === 2) return false;
  if (md.ifcType && PHOTOREAL_EXCLUDED_TYPES.has(md.ifcType.toUpperCase())) return false;
  if (md.entityIds?.length) return true;
  if (visibility.hiddenIds?.has(md.expressId)) return false;
  if (visibility.isolatedIds && !visibility.isolatedIds.has(md.expressId)) return false;
  return true;
}

function hasUsableGeometry(md: MeshData): boolean {
  const vertexCount = md.positions.length / 3;
  return vertexCount > 0 && Number.isInteger(vertexCount) && md.indices.length >= 3 && md.indices.length % 3 === 0 && md.normals.length === md.positions.length;
}

/** Collect synchronously (tests, small models). */
export function collectPhotorealScene(
  source: PhotorealSceneSource,
  visibility: PhotorealVisibility = {},
): PhotorealSceneData {
  const steps = collectSteps(source, visibility);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

export interface PhotorealCollectOptions {
  signal?: AbortSignal;
  /** Changes invalidate a paused iterator before it visits more geometry. */
  readGeometryRevision?: () => number;
  /** Skip the copies when the walk's signature equals this one: resolves null. */
  unchangedFrom?: string;
  /** The walk found a different scene; called once, before copying starts. */
  onChanged?: () => void;
}

/** Leave room for input and viewport work around each main-thread collector slice. */
const SLICE_MS = 6;
const COPY_WORDS_PER_STEP = 65_535;

/**
 * Collect in slices of about {@link SLICE_MS}, yielding to the event loop
 * between them, so a multi-million-triangle model does not freeze the page.
 * Rejects with an `AbortError` once `signal` aborts.
 */
export async function collectPhotorealSceneAsync(
  source: PhotorealSceneSource,
  visibility: PhotorealVisibility = {},
  { signal, unchangedFrom, onChanged, readGeometryRevision }: PhotorealCollectOptions = {},
): Promise<PhotorealSceneData | null> {
  signal?.throwIfAborted();
  let steps = collectSteps(source, visibility);
  let revision = readGeometryRevision?.();
  let notified = false;
  let sliceStart = performance.now();
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (typeof step.value === 'string') {
      if (step.value === unchangedFrom) return null;
      if (!notified) onChanged?.();
      notified = true;
    }
    if (performance.now() - sliceStart < SLICE_MS) continue;
    await yieldForPaint();
    signal?.throwIfAborted();
    const nextRevision = readGeometryRevision?.();
    if (nextRevision !== revision) {
      steps = collectSteps(source, visibility);
      revision = nextRevision;
    }
    sliceStart = performance.now();
  }
}

/** Walk and copy the snapshot in steps that the async caller can pause. */
function* collectSteps(
  source: PhotorealSceneSource,
  visibility: PhotorealVisibility,
): Generator<string | void, PhotorealSceneData> {
  const pieces: MeshData[] = [];
  let skippedPieces = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const fingerprint = new PhotorealSignature();

  for (const piece of source.iterateMeshData()) {
    yield;
    if (!isPhotorealVisible(piece, visibility)) continue;
    if (!hasUsableGeometry(piece)) { skippedPieces++; continue; }
    const md = piece.entityIds?.length ? yield* visibleMergedMesh(piece, visibility) : piece;
    if (!md) continue;
    pieces.push(md);
    yield* fingerprint.add(md);
    const ox = md.origin?.[0] ?? 0, oy = md.origin?.[1] ?? 0, oz = md.origin?.[2] ?? 0;
    // One vertex per piece is enough for the anchor: it only has to sit near the model.
    minX = Math.min(minX, ox + md.positions[0]); maxX = Math.max(maxX, ox + md.positions[0]);
    minY = Math.min(minY, oy + md.positions[1]); maxY = Math.max(maxY, oy + md.positions[1]);
    minZ = Math.min(minZ, oz + md.positions[2]); maxZ = Math.max(maxZ, oz + md.positions[2]);
  }

  // The walk is done: the caller may stop here when nothing changed.
  const signature = fingerprint.value();
  yield signature;

  const pending = new Map<string, PendingGroup[]>();
  for (const md of pieces) {
    yield;
    const material: PhotorealMaterialInput = {
      color: md.color,
      metallic: md.material?.metallic,
      roughness: md.material?.roughness,
    };
    const key = photorealMaterialKey(material);
    let chunks = pending.get(key);
    if (!chunks) { chunks = []; pending.set(key, chunks); }
    let chunk = chunks[chunks.length - 1];
    const tris = md.indices.length / 3;
    if (!chunk || (chunk.indices / 3 + tris > PHOTOREAL_MAX_TRIANGLES_PER_GROUP && chunk.pieces.length > 0)) {
      chunk = { material, pieces: [], vertices: 0, indices: 0 };
      chunks.push(chunk);
    }
    chunk.pieces.push(md);
    chunk.vertices += md.positions.length / 3;
    chunk.indices += md.indices.length;
  }

  const anchor: [number, number, number] = pieces.length > 0
    ? [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
    : [0, 0, 0];

  const groups: PhotorealGroup[] = [];
  let triangles = 0;
  let bx0 = Infinity, by0 = Infinity, bz0 = Infinity;
  let bx1 = -Infinity, by1 = -Infinity, bz1 = -Infinity;
  for (const chunks of pending.values()) {
    for (const chunk of chunks) {
      const vertexWords = chunk.vertices * 3;
      const vertexBytes = vertexWords * Float32Array.BYTES_PER_ELEMENT;
      // One backing allocation per group, transferred with all three views.
      const buffer = new ArrayBuffer(2 * vertexBytes + chunk.indices * Uint32Array.BYTES_PER_ELEMENT);
      const positions = new Float32Array(buffer, 0, vertexWords);
      const normals = new Float32Array(buffer, vertexBytes, vertexWords);
      const indices = new Uint32Array(buffer, 2 * vertexBytes, chunk.indices);
      let v = 0;
      let i = 0;
      for (const md of chunk.pieces) {
        // f64 subtraction before the f32 store: origin and anchor may be km-scale.
        const dx = (md.origin?.[0] ?? 0) - anchor[0];
        const dy = (md.origin?.[1] ?? 0) - anchor[1];
        const dz = (md.origin?.[2] ?? 0) - anchor[2];
        const src = md.positions;
        for (let start = 0; start < src.length; start += COPY_WORDS_PER_STEP) {
          const end = Math.min(start + COPY_WORDS_PER_STEP, src.length);
          for (let k = start; k < end; k += 3) {
            const x = src[k] + dx, y = src[k + 1] + dy, z = src[k + 2] + dz;
            positions[v * 3 + k] = x;
            positions[v * 3 + k + 1] = y;
            positions[v * 3 + k + 2] = z;
            if (x < bx0) bx0 = x;
            if (x > bx1) bx1 = x;
            if (y < by0) by0 = y;
            if (y > by1) by1 = y;
            if (z < bz0) bz0 = z;
            if (z > bz1) bz1 = z;
          }
          normals.set(md.normals.subarray(start, end), v * 3 + start);
          if (end < src.length) yield;
        }
        const base = v;
        const idx = md.indices;
        for (let start = 0; start < idx.length; start += COPY_WORDS_PER_STEP) {
          const end = Math.min(start + COPY_WORDS_PER_STEP, idx.length);
          for (let k = start; k < end; k++) indices[i + k] = idx[k] + base;
          if (end < idx.length) yield;
        }
        v += src.length / 3;
        i += idx.length;
        yield;
      }
      triangles += indices.length / 3;
      groups.push({ material: chunk.material, positions, normals, indices });
    }
  }
  const bounds = bx0 <= bx1
    ? { min: [bx0, by0, bz0] as [number, number, number], max: [bx1, by1, bz1] as [number, number, number] }
    : null;
  return { anchor, groups, signature, bounds, triangles, pieces: pieces.length, skippedPieces };
}
