/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A cheap fingerprint of what Render mode traces (#12386), built during the
 * collector's own walk over the pieces. Many scene geometry events change
 * nothing visible (GPU paging, a triangle-count replay, a hidden type Render
 * excludes anyway); an equal fingerprint lets the session skip the copies and
 * the BVH build. Hash all position, normal and index words so local edits
 * anywhere in a piece change its fingerprint.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { PhotorealClipPlane } from './photoreal-clip.js';
import type { SceneInstancedPiece } from '@ifc-lite/renderer';
import { PHOTOREAL_PRESETS, type PhotorealPresetId } from './photoreal-material-presets.js';

import type { SurfaceOptics } from './photoreal-materials.js';

const PRESET_CODES = Object.keys(PHOTOREAL_PRESETS);

const WORDS_PER_STEP = 65_536;
const floatScratch = new Float32Array(1);
const floatBits = new Uint32Array(floatScratch.buffer);
const numberScratch = new Float64Array(1);
const numberBits = new Uint32Array(numberScratch.buffer);

/**
 * FNV-1a step plus a right xorshift. Multiplication carries a difference only
 * upward, so plain FNV keeps a top-bit difference in the top bit, and two sign
 * flips cancel. Group ids rely on this hash to retain geometry (#12593).
 */
export function mixWord(hash: number, word: number): number {
  const h = Math.imul(hash ^ word, 16777619);
  return h ^ (h >>> 15);
}

/** {@link mixWord} over both words of a float64. */
export function mixNumber(hash: number, n: number): number {
  numberScratch[0] = n;
  return mixWord(mixWord(hash, numberBits[0]), numberBits[1]);
}

/** Include the SELECT arm so an authored ratio and an RGB triple stay distinct. */
function mixOpticalSelect(hash: number, value: SurfaceOptics['TransmissionColour']): number {
  if (value === undefined) return mixWord(hash, 0);
  if (typeof value === 'number') return mixNumber(mixWord(hash, 1), value);
  return mixNumber(mixNumber(mixNumber(mixWord(hash, 3), value[0]), value[1]), value[2]);
}

export function mixSurfaceOptics(hash: number, optics: SurfaceOptics | undefined): number {
  if (optics === undefined) return hash;
  const surface = mixOpticalSelect(hash, optics.SurfaceColour);
  const transmitted = mixOpticalSelect(surface, optics.TransmissionColour);
  const reflected = mixOpticalSelect(transmitted, optics.ReflectionColour);
  return mixOpticalSelect(reflected, optics.DiffuseTransmissionColour);
}

export class PhotorealSignature {
  private pieces = 0;
  private vertices = 0;
  private indices = 0;
  private hash = 0;
  private readonly bufferHashes = new Map<Float32Array | Uint32Array, number>();

  private mix(n: number): void {
    this.hash = mixNumber(this.hash, n);
  }

  private mixWords(values: Float32Array | Uint32Array, start: number, end: number): void {
    let hash = this.hash;
    if (values instanceof Uint32Array) {
      for (let i = start; i < end; i++) hash = mixWord(hash, values[i]);
    } else {
      // Read each float's bits through one scratch word: a view per piece per
      // walk, or one kept per buffer, was most of the collector's garbage or
      // retained heap on large models (#12593).
      for (let i = start; i < end; i++) {
        floatScratch[0] = values[i];
        hash = mixWord(hash, floatBits[0]);
      }
    }
    this.hash = hash;
  }

  private *mixLarge(array: Float32Array | Uint32Array): Generator<void> {
    for (let from = 0; from < array.length; from += WORDS_PER_STEP) {
      const to = Math.min(from + WORDS_PER_STEP, array.length);
      this.mixWords(array, from, to);
      if (to < array.length) yield;
    }
  }

  private begin(md: MeshData, preset?: PhotorealPresetId): number {
    this.pieces++;
    this.vertices += md.positions.length;
    this.indices += md.indices.length;
    const scene = this.hash;
    this.hash = 0;
    // A renamed material changes the trace without touching the mesh (#12436).
    this.mix(preset ? PRESET_CODES.indexOf(preset) : -1);
    this.mix(md.expressId);
    this.mix(md.modelIndex ?? 0);
    this.mix(md.positions.length);
    this.mix(md.indices.length);
    this.mix(md.origin?.[0] ?? 0); this.mix(md.origin?.[1] ?? 0); this.mix(md.origin?.[2] ?? 0);
    return scene;
  }

  private end(md: MeshData, scene: number, optics?: SurfaceOptics): number {
    this.mix(md.color[0]); this.mix(md.color[1]); this.mix(md.color[2]); this.mix(md.color[3]);
    this.mix(md.material?.metallic ?? -1); this.mix(md.material?.roughness ?? -1);
    this.hash = mixSurfaceOptics(this.hash, optics);
    const piece = this.hash;
    this.hash = scene;
    this.mix(piece);
    return piece;
  }

  /**
   * Fold a piece into the scene fingerprint and return the piece's own hash,
   * or undefined without folding anything when the piece is too large for one
   * step: then use {@link add}. Most IFC pieces fit, and this path allocates nothing.
   */
  tryAdd(md: MeshData, preset?: PhotorealPresetId, optics?: SurfaceOptics): number | undefined {
    if (Math.max(md.positions.length, md.normals.length, md.indices.length) > WORDS_PER_STEP) return undefined;
    const scene = this.begin(md, preset);
    this.mixWords(md.positions, 0, md.positions.length);
    this.mixWords(md.normals, 0, md.normals.length);
    this.mixWords(md.indices, 0, md.indices.length);
    return this.end(md, scene, optics);
  }

  /** Fold any piece in slices; returns the piece's own hash. Equals {@link tryAdd} for small pieces. */
  *add(md: MeshData, preset?: PhotorealPresetId, optics?: SurfaceOptics): Generator<void, number> {
    const scene = this.begin(md, preset);
    yield* this.mixLarge(md.positions);
    yield* this.mixLarge(md.normals);
    yield* this.mixLarge(md.indices);
    return this.end(md, scene, optics);
  }

  *addClipOwners(owners: Uint32Array): Generator<void> {
    this.mix(owners.length);
    yield* this.mixLarge(owners);
  }

  addClipPlanes(planes: readonly PhotorealClipPlane[] | undefined): void {
    if (!planes?.length) return;
    this.mix(planes.length);
    for (const p of planes) {
      this.mix(p.box ? 1 : 0);
      this.mix(p.normal[0]);
      this.hash ^= this.hash >>> 16;
      this.mix(p.normal[1]);
      this.hash ^= this.hash >>> 16;
      this.mix(p.normal[2]);
      this.hash ^= this.hash >>> 16;
      this.mix(p.distance);
      this.hash ^= this.hash >>> 16;
    }
  }

  private *mixCachedBuffer(buffer: Float32Array | Uint32Array): Generator<void> {
    let cached = this.bufferHashes.get(buffer);
    if (cached === undefined) {
      let h = 0;
      if (buffer instanceof Uint32Array) {
        for (let start = 0; start < buffer.length; start += WORDS_PER_STEP) {
          const end = Math.min(start + WORDS_PER_STEP, buffer.length);
          for (let i = start; i < end; i++) h = mixWord(h, buffer[i]);
          if (end < buffer.length) yield;
        }
      } else {
        for (let start = 0; start < buffer.length; start += WORDS_PER_STEP) {
          const end = Math.min(start + WORDS_PER_STEP, buffer.length);
          for (let i = start; i < end; i++) {
            floatScratch[0] = buffer[i];
            h = mixWord(h, floatBits[0]);
          }
          if (end < buffer.length) yield;
        }
      }
      cached = h;
      this.bufferHashes.set(buffer, cached);
    }
    this.hash = mixWord(this.hash, cached);
  }

  *addInstanced(piece: SceneInstancedPiece, preset?: PhotorealPresetId, optics?: SurfaceOptics): Generator<void, number> {
    this.pieces++;
    this.vertices += piece.positions.length;
    this.indices += piece.indices.length;
    const scene = this.hash;
    this.hash = 0;
    this.mix(1);
    this.mix(preset ? PRESET_CODES.indexOf(preset) : -1);
    this.mix(piece.expressId);
    this.mix(piece.modelIndex);
    this.mix(piece.positions.length);
    this.mix(piece.indices.length);
    this.mix(piece.origin[0]); this.mix(piece.origin[1]); this.mix(piece.origin[2]);
    for (let i = 0; i < 9; i++) this.mix(piece.linear[i]);
    yield* this.mixCachedBuffer(piece.positions);
    yield* this.mixCachedBuffer(piece.normals);
    yield* this.mixCachedBuffer(piece.indices);
    this.mix(piece.color[0]); this.mix(piece.color[1]); this.mix(piece.color[2]); this.mix(piece.color[3]);
    this.mix(-1); this.mix(-1);
    this.hash = mixSurfaceOptics(this.hash, optics);
    const pieceHash = this.hash;
    this.hash = scene;
    this.mix(pieceHash);
    return pieceHash;
  }

  value(): string {
    return `${this.pieces}:${this.vertices}:${this.indices}:${this.hash}`;
  }
}
