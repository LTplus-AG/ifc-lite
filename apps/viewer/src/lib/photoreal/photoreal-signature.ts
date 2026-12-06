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
import { PHOTOREAL_PRESETS, type PhotorealPresetId } from './photoreal-material-presets.js';

const PRESET_CODES = Object.keys(PHOTOREAL_PRESETS);

const WORDS_PER_STEP = 65_536;

export class PhotorealSignature {
  private pieces = 0;
  private vertices = 0;
  private indices = 0;
  private hash = 0;
  private readonly numberBits = new DataView(new ArrayBuffer(8));

  private mix(n: number): void {
    this.numberBits.setFloat64(0, n);
    this.hash = Math.imul(this.hash ^ this.numberBits.getInt32(0), 16777619);
    this.hash = Math.imul(this.hash ^ this.numberBits.getInt32(4), 16777619);
  }

  private mixWords(words: Uint32Array, start: number, end: number): void {
    let hash = this.hash;
    for (let i = start; i < end; i++) hash = Math.imul(hash ^ words[i], 16777619);
    this.hash = hash;
  }

  private *mixLargeBuffer(words: Uint32Array): Generator<void> {
    for (let start = 0; start < words.length; start += WORDS_PER_STEP) {
      const end = Math.min(start + WORDS_PER_STEP, words.length);
      this.mixWords(words, start, end);
      if (end < words.length) yield;
    }
  }

  *add(md: MeshData, preset?: PhotorealPresetId): Generator<void> {
    this.pieces++;
    this.vertices += md.positions.length;
    this.indices += md.indices.length;
    // A renamed material changes the trace without touching the mesh (#12436).
    this.mix(preset ? PRESET_CODES.indexOf(preset) : -1);
    this.mix(md.expressId);
    this.mix(md.modelIndex ?? 0);
    this.mix(md.positions.length);
    this.mix(md.indices.length);
    this.mix(md.origin?.[0] ?? 0); this.mix(md.origin?.[1] ?? 0); this.mix(md.origin?.[2] ?? 0);
    const positions = new Uint32Array(md.positions.buffer, md.positions.byteOffset, md.positions.length);
    const normals = new Uint32Array(md.normals.buffer, md.normals.byteOffset, md.normals.length);
    // Most IFC pieces fit in a slice. Hash them directly without allocating
    // a generator for each position, normal and index buffer.
    if (Math.max(positions.length, normals.length, md.indices.length) <= WORDS_PER_STEP) {
      this.mixWords(positions, 0, positions.length);
      this.mixWords(normals, 0, normals.length);
      this.mixWords(md.indices, 0, md.indices.length);
    } else {
      yield* this.mixLargeBuffer(positions);
      yield* this.mixLargeBuffer(normals);
      yield* this.mixLargeBuffer(md.indices);
    }
    this.mix(md.color[0]); this.mix(md.color[1]); this.mix(md.color[2]); this.mix(md.color[3]);
    this.mix(md.material?.metallic ?? -1); this.mix(md.material?.roughness ?? -1);
  }

  value(): string {
    return `${this.pieces}:${this.vertices}:${this.indices}:${this.hash}`;
  }
}
