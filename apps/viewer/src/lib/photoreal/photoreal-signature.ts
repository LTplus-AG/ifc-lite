/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A cheap fingerprint of what Render mode traces (#12386), built during the
 * collector's own walk over the pieces. Many scene geometry events change
 * nothing visible (GPU paging, a triangle-count replay, a hidden type Render
 * excludes anyway); an equal fingerprint lets the session skip the copies and
 * the BVH build. It samples each piece instead of hashing every vertex, so it
 * stays a small fraction of the walk on multi-million-triangle models.
 */

import type { MeshData } from '@ifc-lite/geometry';

/** Vertices sampled per piece, spread evenly across its position buffer. */
const SAMPLES_PER_PIECE = 8;

export class PhotorealSignature {
  private pieces = 0;
  private vertices = 0;
  private indices = 0;
  private hash = 0;

  private mix(n: number): void {
    this.hash = (Math.imul(this.hash, 31) + (Math.round(n * 1000) | 0)) | 0;
  }

  add(md: MeshData): void {
    this.pieces++;
    this.vertices += md.positions.length;
    this.indices += md.indices.length;
    this.mix(md.expressId);
    this.mix(md.modelIndex ?? 0);
    this.mix(md.origin?.[0] ?? 0); this.mix(md.origin?.[1] ?? 0); this.mix(md.origin?.[2] ?? 0);
    const p = md.positions;
    const count = p.length / 3;
    const stride = Math.max(1, Math.floor(count / SAMPLES_PER_PIECE));
    for (let v = 0; v < count; v += stride) { this.mix(p[v * 3]); this.mix(p[v * 3 + 1]); this.mix(p[v * 3 + 2]); }
    if (count > 0) { this.mix(p[p.length - 3]); this.mix(p[p.length - 2]); this.mix(p[p.length - 1]); }
    this.mix(md.color[0]); this.mix(md.color[1]); this.mix(md.color[2]); this.mix(md.color[3]);
    this.mix(md.material?.metallic ?? -1); this.mix(md.material?.roughness ?? -1);
  }

  value(): string {
    return `${this.pieces}:${this.vertices}:${this.indices}:${this.hash}`;
  }
}
