/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityVisibilityCache } from './entity-visibility-table.js';
import { sectionExclusions } from './section-exclusions.js';

/** The hide/isolate filter of one pick request. */
export interface PickVisibility {
  hiddenIds?: ReadonlySet<number>;
  isolatedIds?: ReadonlySet<number> | null;
}

/**
 * Puts a pick's own hide/isolate filter into the shared entity table before
 * its pass is recorded. Batch lanes and instanced occurrences are drawn whole
 * and test the table per fragment, so a filtered-out surface neither wins the
 * texel nor writes depth in front of what it hides (#15591).
 */
export class PickVisibilityTable {
  private readonly cache = new EntityVisibilityCache();

  constructor(private readonly device: GPUDevice, private readonly alive: () => boolean) {}

  /**
   * Write the filter's image. False when the table cannot hold it yet: a
   * larger table may be pending (`visibilityPending`), see {@link settle}.
   */
  private write(filter: PickVisibility): boolean {
    return sectionExclusions(this.device).writeVisibility(this.cache.resolve(filter.hiddenIds, filter.isolatedIds));
  }

  /**
   * Wait for a pending growth of the shared table, which this filter's image
   * may need: an unconfirmed table is never bound, and a pick must not fail
   * only because its allocation is still settling. False once the picker can
   * no longer pick. A rejected growth still makes {@link prepare} throw, as an
   * over-limit image does.
   */
  async settle(filter: PickVisibility | undefined): Promise<boolean> {
    while (this.alive()) {
      if (!filter || this.write(filter)) return true;
      const pending = sectionExclusions(this.device).visibilityPending;
      if (!pending || !(await pending)) break;
    }
    return this.alive();
  }

  /** Write shared storage before any bind group referencing it enters the pick pass. */
  prepare(filter: PickVisibility | undefined): void {
    if (filter && !this.write(filter)) throw new RangeError('Pick visibility ids exceed the GPU visibility table (storage limit or rejected allocation)');
  }
}
