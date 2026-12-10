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

import { isPhotorealExcludedType, visibleMergedMesh } from './photoreal-merged-mesh.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { SceneInstancedPiece } from '@ifc-lite/renderer';
import { yieldForPaint } from '@ifc-lite/data';
import { mixNumber, mixWord, PhotorealSignature } from './photoreal-signature.js';
import { photorealMaterialKey, type PhotorealMaterialInput } from './photoreal-materials.js';
import { copyInstancedPiece, instancedAnchorSample } from './photoreal-instanced-copy.js';
import type { PhotorealPresetId } from './photoreal-material-presets.js';

/** Split merged groups above this many triangles so BVH builds parallelise across workers. */
export const PHOTOREAL_MAX_TRIANGLES_PER_GROUP = 1_000_000;

type Bounds = { min: [number, number, number]; max: [number, number, number] };

/** A group the worker already holds from the previous scene: no arrays, only what the scene needs. */
export interface PhotorealRetainedGroup {
  /** Content fingerprint of material and pieces. Under the same anchor, equal ids hold equal geometry. */
  id: string;
  triangles: number;
  bounds: Bounds | null;
}

export interface PhotorealGroup extends PhotorealRetainedGroup {
  material: PhotorealMaterialInput;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export type PhotorealSceneGroup = PhotorealGroup | PhotorealRetainedGroup;

export const isFreshGroup = (group: PhotorealSceneGroup): group is PhotorealGroup => 'positions' in group;

export interface PhotorealSceneData {
  /** World = anchor + group position. Subtract it from the camera too. */
  anchor: [number, number, number];
  /** Fresh groups carry their arrays; the rest are retained from `reuse`. */
  groups: PhotorealSceneGroup[];
  /** Fingerprint of the traced pieces (see `photoreal-signature.ts`). */
  signature: string;
  /** Anchored bounds of every collected vertex, or null for an empty scene. */
  bounds: Bounds | null;
  triangles: number;
  pieces: number;
  skippedPieces: number;
}

export interface PhotorealSceneSource {
  iterateMeshData(): Iterable<MeshData>;
  iterateFlatMeshData?(): Iterable<MeshData>;
  iterateInstancedPieces?(): Iterable<SceneInstancedPiece>;
}

export interface PhotorealVisibility {
  hiddenIds?: ReadonlySet<number>;
  isolatedIds?: ReadonlySet<number> | null;
  ownerType?: (id: number) => string | undefined;
  /**
   * The name-based preset for one piece (#12436). Never asked about a
   * colour-merged batch: it has many owners and no single material.
   */
  materialPreset?: (md: Pick<MeshData, 'expressId' | 'materialId'>) => PhotorealPresetId | undefined;
}

type CollectedPiece = MeshData | SceneInstancedPiece;

interface PendingGroup {
  material: PhotorealMaterialInput;
  key: string;
  pieces: CollectedPiece[];
  /** Hash over the pieces' own hashes, in order. */
  hash: number;
  vertices: number;
  indices: number;
  /** Set once every chunk is known. */
  id: string;
}

/**
 * Keep the previous anchor while the scene centre stays this close (metres),
 * so unchanged groups keep their baked positions and ids. The drift adds at
 * most this much to vertex offsets: f32 spacing grows by under 0.1 mm.
 */
const ANCHOR_REUSE_M = 1000;

interface MaterialEntry {
  r: number; g: number; b: number; a: number;
  metallic: number | undefined;
  roughness: number | undefined;
  preset: PhotorealPresetId | undefined;
  material: PhotorealMaterialInput;
  key: string;
}

/**
 * One collect's Render materials by appearance. A key string per piece per
 * walk was GC pressure, and a memo kept per piece across walks held heap for
 * as long as the geometry lived (#12593): this allocates per distinct
 * material and is dropped with the collect.
 */
class MaterialTable {
  private readonly entries = new Map<number, MaterialEntry[]>();

  get(md: CollectedPiece, preset?: PhotorealPresetId): MaterialEntry {
    const color = md.color;
    const r = color[0], g = color[1], b = color[2], a = color[3];
    const metallic = 'linear' in md ? undefined : md.material?.metallic;
    const roughness = 'linear' in md ? undefined : md.material?.roughness;
    const hash = mixNumber(mixNumber(mixNumber(mixNumber(mixNumber(mixNumber(0, r), g), b), a), metallic ?? -1), roughness ?? -1);
    let bucket = this.entries.get(hash);
    if (bucket) for (const e of bucket) {
      if (e.r === r && e.g === g && e.b === b && e.a === a && e.metallic === metallic && e.roughness === roughness && e.preset === preset) return e;
    }
    const material: PhotorealMaterialInput = { color, metallic, roughness, preset };
    const entry = { r, g, b, a, metallic, roughness, preset, material, key: photorealMaterialKey(material) };
    if (!bucket) { bucket = []; this.entries.set(hash, bucket); }
    bucket.push(entry);
    return entry;
  }
}

/** The same filter the collector applies: what Render traces of this piece. */
function isPhotorealVisible(md: MeshData, visibility: PhotorealVisibility): boolean {
  if ((md.geometryClass ?? 0) === 2) return false;
  if (md.entityIds?.length) return true;
  if (isPhotorealExcludedType(md.ifcType || visibility.ownerType?.(md.expressId))) return false;
  if (visibility.hiddenIds?.has(md.expressId)) return false;
  if (visibility.isolatedIds && !visibility.isolatedIds.has(md.expressId)) return false;
  return true;
}

// Decoded instance shards contain product occurrences. Synthetic type-only jobs
// arrive as flat meshes, where the geometryClass filter above handles them.
const isInstancedPieceVisible = (piece: SceneInstancedPiece, v: PhotorealVisibility): boolean =>
  !isPhotorealExcludedType(v.ownerType?.(piece.expressId)) && !v.hiddenIds?.has(piece.expressId) && (!v.isolatedIds || v.isolatedIds.has(piece.expressId));

function hasUsableGeometry(md: Pick<MeshData, 'positions' | 'normals' | 'indices'>): boolean {
  const vertexCount = md.positions.length / 3;
  return vertexCount > 0 && Number.isInteger(vertexCount) && md.indices.length >= 3 && md.indices.length % 3 === 0 && md.normals.length === md.positions.length;
}

/** Collect synchronously (tests, small models). */
export function collectPhotorealScene(
  source: PhotorealSceneSource,
  visibility: PhotorealVisibility = {},
  reuse?: PhotorealSceneData,
): PhotorealSceneData {
  const steps = collectSteps(source, visibility, reuse);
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
  /**
   * The scene the worker holds. Groups with the same id are not copied again;
   * they come back as {@link PhotorealRetainedGroup}s.
   */
  reuse?: PhotorealSceneData;
}

/** Leave room for input and viewport work around each main-thread collector slice. */
const SLICE_MS = 6;
const COPY_WORDS_PER_STEP = 65_535;
/**
 * Work between pauses, in words touched plus a fixed cost per piece. A pause
 * per piece cost an iterator result each, most of a walk's garbage (#12593).
 */
const WORK_PER_STEP = 65_536;
const PIECE_WORK = 2_048;
const pieceWords = (md: MeshData) => md.positions.length + md.normals.length + md.indices.length;

/**
 * Collect in slices of about {@link SLICE_MS}, yielding to the event loop
 * between them, so a multi-million-triangle model does not freeze the page.
 * Rejects with an `AbortError` once `signal` aborts.
 */
export async function collectPhotorealSceneAsync(
  source: PhotorealSceneSource,
  visibility: PhotorealVisibility = {},
  { signal, unchangedFrom, onChanged, readGeometryRevision, reuse }: PhotorealCollectOptions = {},
): Promise<PhotorealSceneData | null> {
  signal?.throwIfAborted();
  let steps = collectSteps(source, visibility, reuse);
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
      steps = collectSteps(source, visibility, reuse);
      revision = nextRevision;
    }
    sliceStart = performance.now();
  }
}

/** Walk and copy the snapshot in steps that the async caller can pause. */
function* collectSteps(
  source: PhotorealSceneSource,
  visibility: PhotorealVisibility,
  reuse: PhotorealSceneData | undefined,
): Generator<string | void, PhotorealSceneData> {
  const pieces: CollectedPiece[] = [];
  const piecePresets: Array<PhotorealPresetId | undefined> = [];
  const pieceHashes: number[] = [];
  let skippedPieces = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const fingerprint = new PhotorealSignature();

  let work = 0;
  const useDirectInstancedWalk = Boolean(source.iterateFlatMeshData && source.iterateInstancedPieces);
  const flatSource = useDirectInstancedWalk ? source.iterateFlatMeshData!() : source.iterateMeshData();
  for (const piece of flatSource) {
    work += PIECE_WORK + pieceWords(piece);
    if (work >= WORK_PER_STEP) { work = 0; yield; }
    if (!isPhotorealVisible(piece, visibility)) continue;
    if (!hasUsableGeometry(piece)) { skippedPieces++; continue; }
    const md = piece.entityIds?.length ? yield* visibleMergedMesh(piece, visibility) : piece;
    if (!md) continue;
    const preset = piece.entityIds?.length ? undefined : visibility.materialPreset?.(piece);
    pieces.push(md);
    piecePresets.push(preset);
    pieceHashes.push(fingerprint.tryAdd(md, preset) ?? (yield* fingerprint.add(md, preset)));
    const ox = md.origin?.[0] ?? 0, oy = md.origin?.[1] ?? 0, oz = md.origin?.[2] ?? 0;
    // One vertex per piece is enough for the anchor: it only has to sit near the model.
    minX = Math.min(minX, ox + md.positions[0]); maxX = Math.max(maxX, ox + md.positions[0]);
    minY = Math.min(minY, oy + md.positions[1]); maxY = Math.max(maxY, oy + md.positions[1]);
    minZ = Math.min(minZ, oz + md.positions[2]); maxZ = Math.max(maxZ, oz + md.positions[2]);
  }

  if (useDirectInstancedWalk) {
    for (const piece of source.iterateInstancedPieces!()) {
      yield;
      if (!isInstancedPieceVisible(piece, visibility)) continue;
      if (!hasUsableGeometry(piece)) { skippedPieces++; continue; }
      const preset = visibility.materialPreset?.(piece);
      pieces.push(piece);
      piecePresets.push(preset);
      pieceHashes.push(yield* fingerprint.addInstanced(piece, preset));
      const [wx, wy, wz] = instancedAnchorSample(piece);
      minX = Math.min(minX, wx); maxX = Math.max(maxX, wx); minY = Math.min(minY, wy); maxY = Math.max(maxY, wy); minZ = Math.min(minZ, wz); maxZ = Math.max(maxZ, wz);
    }
  }

  // The walk is done: the caller may stop here when nothing changed.
  const signature = fingerprint.value();
  yield signature;

  const materials = new MaterialTable();
  const pending = new Map<string, PendingGroup[]>();
  for (let p = 0; p < pieces.length; p++) {
    const md = pieces[p];
    work += PIECE_WORK;
    if (work >= WORK_PER_STEP) { work = 0; yield; }
    const { material, key } = materials.get(md, piecePresets[p]);
    let chunks = pending.get(key);
    if (!chunks) { chunks = []; pending.set(key, chunks); }
    let chunk = chunks[chunks.length - 1];
    const tris = md.indices.length / 3;
    if (!chunk || (chunk.indices / 3 + tris > PHOTOREAL_MAX_TRIANGLES_PER_GROUP && chunk.pieces.length > 0)) {
      chunk = { material, key, pieces: [], hash: 0, vertices: 0, indices: 0, id: '' };
      chunks.push(chunk);
    }
    chunk.pieces.push(md);
    chunk.hash = mixWord(chunk.hash, pieceHashes[p]);
    chunk.vertices += md.positions.length / 3;
    chunk.indices += md.indices.length;
  }

  const centre: [number, number, number] = pieces.length > 0
    ? [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
    : [0, 0, 0];
  const anchor = reuse && Math.hypot(centre[0] - reuse.anchor[0], centre[1] - reuse.anchor[1], centre[2] - reuse.anchor[2]) <= ANCHOR_REUSE_M
    ? reuse.anchor
    : centre;
  const held = new Map<string, PhotorealRetainedGroup>();
  if (reuse?.anchor === anchor) for (const { id, triangles, bounds } of reuse.groups) held.set(id, { id, triangles, bounds });

  const groups: PhotorealSceneGroup[] = [];
  const ids = new Set<string>();
  // A repeated id would make retention depend on walk order: never retain one.
  const repeated = new Set<string>();
  for (const chunks of pending.values()) {
    for (const chunk of chunks) {
      chunk.id = `${chunk.key}|${chunk.pieces.length}:${chunk.vertices}:${chunk.indices}:${chunk.hash}`;
      if (ids.has(chunk.id)) repeated.add(chunk.id);
      ids.add(chunk.id);
    }
  }
  let triangles = 0;
  let bx0 = Infinity, by0 = Infinity, bz0 = Infinity;
  let bx1 = -Infinity, by1 = -Infinity, bz1 = -Infinity;
  const include = (bounds: Bounds | null) => {
    if (!bounds) return;
    bx0 = Math.min(bx0, bounds.min[0]); by0 = Math.min(by0, bounds.min[1]); bz0 = Math.min(bz0, bounds.min[2]);
    bx1 = Math.max(bx1, bounds.max[0]); by1 = Math.max(by1, bounds.max[1]); bz1 = Math.max(bz1, bounds.max[2]);
  };
  for (const chunks of pending.values()) {
    for (const chunk of chunks) {
      let id = chunk.id;
      if (repeated.has(id)) for (let copy = 1; ids.has(id); copy++) id = `${chunk.id}#${copy}`;
      ids.add(id);
      const kept = repeated.has(chunk.id) ? undefined : held.get(id);
      if (kept) {
        groups.push(kept);
        triangles += kept.triangles;
        include(kept.bounds);
        continue;
      }
      let gx0 = Infinity, gy0 = Infinity, gz0 = Infinity;
      let gx1 = -Infinity, gy1 = -Infinity, gz1 = -Infinity;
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
        if ('linear' in md) {
          const b: [number, number, number, number, number, number] = [gx0, gy0, gz0, gx1, gy1, gz1];
          yield* copyInstancedPiece(md, positions, normals, v * 3, dx, dy, dz, b, COPY_WORDS_PER_STEP);
          [gx0, gy0, gz0, gx1, gy1, gz1] = b;
        } else {
          for (let start = 0; start < src.length; start += COPY_WORDS_PER_STEP) {
            const end = Math.min(start + COPY_WORDS_PER_STEP, src.length);
            for (let k = start; k < end; k += 3) {
              const x = src[k] + dx, y = src[k + 1] + dy, z = src[k + 2] + dz;
              positions[v * 3 + k] = x; positions[v * 3 + k + 1] = y; positions[v * 3 + k + 2] = z;
              if (x < gx0) gx0 = x; if (x > gx1) gx1 = x;
              if (y < gy0) gy0 = y; if (y > gy1) gy1 = y;
              if (z < gz0) gz0 = z; if (z > gz1) gz1 = z;
            }
            normals.set(md.normals.subarray(start, end), v * 3 + start);
            if (end < src.length) yield;
          }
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
        work += PIECE_WORK + src.length + idx.length;
        if (work >= WORK_PER_STEP) { work = 0; yield; }
      }
      const bounds: Bounds | null = gx0 <= gx1 ? { min: [gx0, gy0, gz0], max: [gx1, gy1, gz1] } : null;
      include(bounds);
      triangles += indices.length / 3;
      groups.push({ id, triangles: indices.length / 3, bounds, material: chunk.material, positions, normals, indices });
    }
  }
  const bounds: Bounds | null = bx0 <= bx1 ? { min: [bx0, by0, bz0], max: [bx1, by1, bz1] } : null;
  return { anchor, groups, signature, bounds, triangles, pieces: pieces.length, skippedPieces };
}
