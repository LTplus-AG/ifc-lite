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

const WORDS_PER_STEP = 65_536;

export class PhotorealSignature {
  private pieces = 0;
  private vertices = 0;
  private indices = 0;
  private hash = 0;

  private mix(n: number): void {
    this.hash = (Math.imul(this.hash, 31) + (Math.round(n * 1000) | 0)) | 0;
  }

  private *mixBuffer(buffer: Float32Array | Uint32Array): Generator<void> {
    const words = new Uint32Array(buffer.buffer, buffer.byteOffset, buffer.length);
    let hash = this.hash;
    for (let start = 0; start < words.length; start += WORDS_PER_STEP) {
      const end = Math.min(start + WORDS_PER_STEP, words.length);
      for (let i = start; i < end; i++) hash = Math.imul(hash ^ words[i], 16777619);
      if (end < words.length) yield;
    }
    this.hash = hash;
  }

  *add(md: MeshData): Generator<void> {
    this.pieces++;
    this.vertices += md.positions.length;
    this.indices += md.indices.length;
    this.mix(md.expressId);
    this.mix(md.modelIndex ?? 0);
    this.mix(md.origin?.[0] ?? 0); this.mix(md.origin?.[1] ?? 0); this.mix(md.origin?.[2] ?? 0);
    yield* this.mixBuffer(md.positions);
    yield* this.mixBuffer(md.normals);
    yield* this.mixBuffer(md.indices);
    this.mix(md.color[0]); this.mix(md.color[1]); this.mix(md.color[2]); this.mix(md.color[3]);
    this.mix(md.material?.metallic ?? -1); this.mix(md.material?.roughness ?? -1);
  }

  value(): string {
    return `${this.pieces}:${this.vertices}:${this.indices}:${this.hash}`;
  }
}
