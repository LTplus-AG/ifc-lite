/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { SceneCompactHost } from './scene-compact-host.js';

/** A large burst can span many frames. Avoid copying the untouched suffix each frame. */
export class CompactUploadQueue {
  private cursor = 0;

  constructor(private pending: MeshData[] = []) {}

  get length(): number { return this.pending.length - this.cursor; }
  push(mesh: MeshData): void { this.pending.push(mesh); }
  *[Symbol.iterator](): IterableIterator<MeshData> {
    for (let i = this.cursor; i < this.pending.length; i++) yield this.pending[i];
  }

  /** Take the meshes `selected` names out of the queue, in order. */
  remove(selected: (mesh: MeshData) => boolean): MeshData[] {
    const keep: MeshData[] = [], removed: MeshData[] = [];
    for (const mesh of this) (selected(mesh) ? removed : keep).push(mesh);
    this.pending = keep; this.cursor = 0;
    return removed;
  }

  /**
   * Placement copies compact shells without decoding them. Charge that work to
   * this drain before committing an upload, then reuse those copies for picking.
   * Only consume the prefix we can upload together. A later frame must judge its
   * own meshes again because their id, placement or colour may have changed.
   */
  prepare(
    pageable: (mesh: MeshData) => boolean,
    translations: SceneCompactHost['modelTranslations'], deadline: number,
  ) {
    // Keep ordinary arrivals together. Extra page writes and render turns for
    // small tails can cost more than finishing the batch. Only time-slice
    // bursts above the normal flat upload limit, leaving at least one flat
    // chunk for the next frame.
    const timed = this.length > 4096 && deadline !== Infinity;
    const queue: MeshData[] = [], placed: MeshData[] = [], decoded: MeshData[] = [];
    for (let i = this.cursor; i < this.pending.length; i++) {
      const mesh = this.pending[i];
      if (!pageable(mesh)) {
        decoded.push(mesh);
        continue;
      }
      placed.push(translations.placeMesh(mesh));
      queue.push(mesh);
      // Amortize clock reads and always make progress, including after a long LOD step.
      if (timed && queue.length % 128 === 0 && this.pending.length - i > 512 && performance.now() >= deadline) break;
    }
    return { queue, placed, decoded };
  }

  /** Commit after the upload succeeds. A failed append leaves the entire prefix queued for retry. */
  consume(count: number): void {
    this.cursor += count;
    if (this.cursor === this.pending.length) {
      this.pending = [];
      this.cursor = 0;
    } else if (this.cursor >= 8192 && this.cursor * 2 >= this.pending.length) {
      this.pending = this.pending.slice(this.cursor);
      this.cursor = 0;
    }
  }
}
