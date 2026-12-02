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

export class PhotorealSignature {
  private pieces = 0;
  private vertices = 0;
  private indices = 0;
  private hash = 0;

  private mix(n: number): void {
    this.hash = (Math.imul(this.hash, 31) + (Math.round(n * 1000) | 0)) | 0;
  }

  private mixBuffer(buffer: Float32Array | Uint32Array): void {
    const words = new Uint32Array(buffer.buffer, buffer.byteOffset, buffer.length);
    let hash = this.hash;
    for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ words[i], 16777619);
    this.hash = hash;
  }

  add(md: MeshData): void {
    this.pieces++;
    this.vertices += md.positions.length;
    this.indices += md.indices.length;
    this.mix(md.expressId);
    this.mix(md.modelIndex ?? 0);
    this.mix(md.origin?.[0] ?? 0); this.mix(md.origin?.[1] ?? 0); this.mix(md.origin?.[2] ?? 0);
    this.mixBuffer(md.positions);
    this.mixBuffer(md.normals);
    this.mixBuffer(md.indices);
    this.mix(md.color[0]); this.mix(md.color[1]); this.mix(md.color[2]); this.mix(md.color[3]);
    this.mix(md.material?.metallic ?? -1); this.mix(md.material?.roughness ?? -1);
  }

  value(): string {
    return `${this.pieces}:${this.vertices}:${this.indices}:${this.hash}`;
  }
}
